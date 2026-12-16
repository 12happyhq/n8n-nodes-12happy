import type {
	IDataObject,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { apiRequest, apiRequestAll, organizationPath } from '../TwelveHappy/GenericFunctions';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Events per request (the API's most), and requests per poll: 100 pages is 100,000 events. */
const PAGE = 1000;
const MAX_PAGES = 100;

/** What a poll remembers: where in the event feed it got to. Nothing else. */
interface PollData {
	/** The feed's own cursor (incident_events.id, which only grows and is never backdated). */
	cursor?: string;
	/** The first poll has not reached the end of the feed yet (the page cap): keep walking, return nothing old. */
	starting?: boolean;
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
					'This trigger checks 12happy at the interval set under Poll Times, so it works on every plan and behind a firewall. It reads the account of the API key, which needs the events:read scope (add monitors:read to also get each monitor\'s name and address). For instant alerts on the Pro and Agency plans, use the 12happy Trigger instead.',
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
			// The feed has no organization in its path: it is the key's own. An Organization ID in the credential
			// (an agency acting for a client) would be ignored by the API and the wrong account's events returned,
			// so it is refused here rather than read.
			const credentials = await this.getCredentials('twelveHappyApi');
			if (String(credentials.organization ?? '').trim() !== '') {
				throw new NodeOperationError(
					this.getNode(),
					'The Incident Trigger reads the account of the API key, not a client organization. Leave Organization ID empty and use a key made in that account.',
				);
			}

			const rows =
				this.getMode() === 'manual'
					? await sample.call(this, type)
					: await walk.call(this, type, data, startFrom);

			if (!rows.length) return null;

			return [this.helpers.returnJsonArray(await flatten.call(this, rows))];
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
						: 'The 12happy API key may not read events (403). Give the key the events:read scope.',
				);
			}
			throw new NodeApiError(this.getNode(), error as JsonObject);
		}
	}
}

/** One page of the feed after `since`, only events of `type`. */
async function page(this: IPollFunctions, type: string, since?: string): Promise<FeedPage> {
	const qs: IDataObject = { event_type: type, limit: PAGE };
	if (since) qs.since = since;

	return (await apiRequest.call(this, 'GET', '/events', undefined, qs)) as FeedPage;
}

/**
 * The events since the saved cursor, oldest first. The cursor is saved only when the whole walk worked, so a failed or
 * rate-limited poll loses nothing. Past the page cap the cursor is saved where the walk stopped and the next poll goes on.
 */
async function walk(this: IPollFunctions, type: string, data: PollData, startFrom: string): Promise<IDataObject[]> {
	const rows: IDataObject[] = [];
	let cursor = data.cursor;
	let more = true;

	for (let pages = 0; more && pages < MAX_PAGES; pages++) {
		const res = await page.call(this, type, cursor);
		rows.push(...(res.data ?? []));
		cursor = res.meta?.next_cursor ?? cursor;
		more = res.meta?.has_more === true && (res.data ?? []).length > 0;
	}

	const starting = data.cursor === undefined || data.starting === true;
	data.cursor = cursor;
	data.starting = starting && more;

	if (!starting) return rows;
	// The first poll (or the walk to the feed's end that it began): nothing old, unless a day was asked for.
	if (startFrom !== '24h') return [];

	const since = Date.now() - DAY_MS;

	return rows.filter((r) => Date.parse(String(r.occurred_at ?? '')) >= since);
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
 * One flat item per event. The event's own payload has the monitor's id, the severity, the cause and the regions, but
 * not the monitor's name or address: those come from one list of the monitors, when the key may read them (monitors:read),
 * and are left out when it may not.
 */
async function flatten(this: IPollFunctions, rows: IDataObject[]): Promise<IDataObject[]> {
	let monitors = new Map<string, IDataObject>();
	try {
		const org = await organizationPath.call(this);
		const list = await apiRequestAll.call(this, `${org}/monitors`, 1000);
		monitors = new Map(list.map((m) => [String(m.id), m]));
	} catch {
		// No monitors:read, or a busy API: the events are still delivered, without names.
	}

	return rows.map((row) => {
		const payload = (row.data ?? {}) as IDataObject;
		const monitor = monitors.get(String(row.monitor_id));
		const item: IDataObject = {
			event: row.event,
			event_id: row.id,
			cursor: row.cursor,
			occurred_at: row.occurred_at,
			incident_id: row.incident_id,
			monitor_id: row.monitor_id,
			severity: payload.severity ?? null,
			status: payload.status ?? null,
			cause: payload.cause ?? null,
			cause_detail: payload.cause_detail ?? null,
			confirming_regions: payload.confirming_regions ?? [],
			is_flapping: payload.is_flapping ?? false,
		};
		if (monitor) {
			item.monitor_name = monitor.name ?? null;
			item.monitor_target = monitor.target ?? null;
		}

		return item;
	});
}
