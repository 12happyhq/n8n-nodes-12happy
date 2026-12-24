import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { apiRequest, organizationPath } from '../TwelveHappy/GenericFunctions';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Events per request (the API's most), and requests per poll: 100 pages is 100,000 events. */
const PAGE = 1000;
const MAX_PAGES = 100;

/** What a poll remembers: where in the event feed it got to. Nothing else. */
interface PollData {
	/** The feed's own cursor (incident_events.id, which only grows and is never backdated). */
	cursor?: string;
}

/** The event type each option reads. A slow (degraded) incident is a different event, monitor.degraded. */
const EVENT_TYPE: Record<string, string> = { opened: 'incident.opened', resolved: 'incident.closed' };

/** The events as the feed answers them. */
interface FeedPage {
	data?: IDataObject[];
	meta?: { next_cursor?: string; has_more?: boolean };
}

export class TwelveHappyIncidentTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: '12happy Incident Trigger',
		name: 'twelveHappyIncidentTrigger',
		icon: { light: 'file:../../icons/12happy.svg', dark: 'file:../../icons/12happy.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"] === "resolved" ? "Incident resolved" : "New incident"}}',
		description:
			'Starts the workflow when a 12happy incident opens or is resolved, by checking at the interval you set. Works on every plan and needs no public URL.',
		defaults: {
			name: '12happy Incident Trigger',
		},
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'twelveHappyApi',
				required: true,
			},
		],
		properties: [
			{
				displayName:
					'This trigger checks 12happy at the interval set under Poll Times, so it works on every plan and behind a firewall. The API key needs the events:read scope, plus monitors:read or incidents:read to also get each monitor\'s address (without one of them the address is empty; the name and type always come). The key made with "For automation tools" in the 12happy console has all of that. It reads the account of the key, or the client organization named by Organization ID in the credential. For instant alerts on the Pro and Agency plans, use the 12happy Trigger instead.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Trigger On',
				name: 'event',
				type: 'options',
				options: [
					{
						name: 'New Incident (Opened)',
						value: 'opened',
						description: 'A monitor went down (a slow, degraded monitor is not an incident here)',
					},
					{
						name: 'Incident Resolved (Back Up)',
						value: 'resolved',
						description: 'A monitor recovered, from down or from slow',
					},
				],
				default: 'opened',
			},
			{
				displayName: 'Additional Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Start From',
						name: 'startFrom',
						type: 'options',
						options: [
							{
								name: 'Now',
								value: 'now',
								description: 'Only events after the workflow is activated',
							},
							{
								name: '24 Hours Ago',
								value: '24h',
								description: 'Also the events of the last 24 hours, on the first check',
							},
						],
						default: 'now',
						description: 'Where the first check starts. Later checks only return what is new.',
					},
				],
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const event = this.getNodeParameter('event', 'opened') as string;
		const startFrom = this.getNodeParameter('options.startFrom', 'now') as string;
		const data = this.getWorkflowStaticData('node') as PollData;
		const type = EVENT_TYPE[event] ?? EVENT_TYPE.opened;

		try {
			const rows =
				this.getMode() === 'manual'
					? await sample.call(this, type)
					: await walk.call(this, type, data, startFrom);

			if (!rows.length) return null;

			return [this.helpers.returnJsonArray(flatten(rows))];
		} catch (error) {
			if (error instanceof NodeOperationError) throw new NodeOperationError(this.getNode(), error.message);
			const code = (error as NodeApiError).httpCode;
			// Too many requests: nothing is lost, the cursor is only saved after a whole poll, so the next one retries.
			if (code === '429') return null;
			if (code === '401' || code === '403') {
				// Our own words, and none of the original error (which can carry request headers).
				throw new NodeOperationError(
					this.getNode(),
					code === '401'
						? 'The 12happy API refused the API key (401). Check the 12happy API credential.'
						: 'The 12happy API key may not read events (403). Make a key with "For automation tools" in the 12happy console, or give it the events:read scope (a key already made cannot get a scope added: make a new one and replace it in the credential).',
				);
			}
			throw new NodeApiError(this.getNode(), error as JsonObject);
		}
	}
}

/**
 * One page of the feed of the credential's account (its own, or the client organization named in the credential), only
 * events of `type`. `since` is the saved cursor, or "latest" to start from now; `after` is an ISO time for the first
 * read of the last day.
 */
async function page(this: IPollFunctions, type: string, since?: string, after?: string): Promise<FeedPage> {
	const qs: IDataObject = { event_type: type, limit: PAGE };
	if (since) qs.since = since;
	if (after) qs.occurred_after = after;
	const org = await organizationPath.call(this);

	return (await apiRequest.call(this, 'GET', `${org}/events`, undefined, qs)) as FeedPage;
}

/**
 * The events since the saved cursor, oldest first. The cursor is saved only when the whole walk worked, so a failed or
 * rate-limited poll loses nothing. Past the page cap the cursor is saved where the walk stopped and the next poll goes on.
 *
 * The first poll never walks the history: "Now" asks for since=latest, which answers an empty page with the end of the
 * feed as its cursor; "24 Hours Ago" asks for occurred_after a day ago, and the page's cursor is where it ended.
 */
async function walk(this: IPollFunctions, type: string, data: PollData, startFrom: string): Promise<IDataObject[]> {
	const rows: IDataObject[] = [];
	const first = data.cursor === undefined;
	const after = first && startFrom === '24h' ? new Date(Date.now() - DAY_MS).toISOString() : undefined;
	let cursor = first && startFrom !== '24h' ? 'latest' : data.cursor;
	let more = true;

	for (let pages = 0; more && pages < MAX_PAGES; pages++) {
		const res = await page.call(this, type, cursor, after);
		rows.push(...(res.data ?? []));
		cursor = res.meta?.next_cursor ?? cursor;
		more = res.meta?.has_more === true && (res.data ?? []).length > 0;
	}

	// An empty first page still gives the end of the feed; without a cursor at all, "latest" is asked again next time.
	data.cursor = cursor === 'latest' ? undefined : cursor;

	return rows;
}

/** The test step: the newest event of the kind, found by walking the (filtered) feed, with no state kept. */
async function sample(this: IPollFunctions, type: string): Promise<IDataObject[]> {
	let cursor: string | undefined;
	let last: IDataObject | undefined;

	for (let pages = 0; pages < MAX_PAGES; pages++) {
		const res = await page.call(this, type, cursor);
		if (res.data?.length) last = res.data[res.data.length - 1];
		cursor = res.meta?.next_cursor ?? cursor;
		if (res.meta?.has_more !== true || !res.data?.length) break;
	}

	return last ? [last] : [];
}

/**
 * One flat item per event. The event carries the monitor (name, type, and the address when the key may read monitors
 * or incidents) and the incident (opened_at, closed_at) as they are now, null where the event has none (a maintenance
 * window for the whole account has no monitor; a certificate or DNS event has no incident).
 */
function flatten(rows: IDataObject[]): IDataObject[] {
	return rows.map((row) => {
		const payload = (row.data ?? {}) as IDataObject;
		const monitor = (row.monitor ?? null) as IDataObject | null;
		const incident = (row.incident ?? null) as IDataObject | null;
		const opened = (incident?.opened_at ?? null) as string | null;
		const closed = (incident?.closed_at ?? null) as string | null;

		return {
			event: row.event,
			event_id: row.id,
			cursor: row.cursor,
			occurred_at: row.occurred_at,
			organization_id: row.organization_id ?? null,
			incident_id: row.incident_id ?? null,
			monitor_id: row.monitor_id ?? null,
			monitor_name: monitor?.name ?? null,
			monitor_target: monitor?.target ?? null,
			monitor_type: monitor?.check_type ?? null,
			opened_at: opened,
			closed_at: closed,
			duration_seconds: opened !== null && closed !== null ? Math.max(0, Math.round((Date.parse(closed) - Date.parse(opened)) / 1000)) : null,
			severity: payload.severity ?? null,
			status: payload.status ?? null,
			cause: payload.cause ?? null,
			cause_detail: payload.cause_detail ?? null,
			confirming_regions: payload.confirming_regions ?? [],
			is_flapping: payload.is_flapping ?? false,
		};
	});
}
