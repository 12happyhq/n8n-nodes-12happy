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
import type { PollData } from './incidents';
import { newlyOpened, noLongerOpen, resolvedOnly } from './incidents';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Rows read per poll, and incidents looked up per poll when many resolve at once. */
const MAX_ROWS = 500;
const MAX_LOOKUPS = 25;

const ids = (rows: IDataObject[]): string[] => rows.map((r) => String(r.id));

/** A time to the second, a little before now: an incident opened in this second still counts as newer. */
const startOfNow = (): string => new Date(Math.floor(Date.now() / 1000) * 1000 - 1000).toISOString();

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
					'This trigger checks 12happy at the interval set under Poll Times, so it works on every plan and behind a firewall. The API key needs the incidents:read scope. For instant alerts on the Pro and Agency plans, use the 12happy Trigger instead.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Trigger On',
				name: 'event',
				type: 'options',
				options: [
					{ name: 'New Incident (Opened)', value: 'opened', description: 'A monitor went down' },
					{ name: 'Incident Resolved (Back Up)', value: 'resolved', description: 'A monitor recovered' },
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
								description: 'Only incidents after the workflow is activated',
							},
							{
								name: '24 Hours Ago',
								value: '24h',
								description: 'Also the incidents of the last 24 hours, on the first check',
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

		try {
			const org = await organizationPath.call(this);
			let rows: IDataObject[];

			if (this.getMode() === 'manual') {
				// Testing the node: the newest matching incident, so the next nodes have something to work with.
				const sample = await apiRequest.call(
					this,
					'GET',
					`${org}/incidents`,
					undefined,
					event === 'resolved' ? { per_page: 5, status: 'closed' } : { per_page: 5 },
				);
				rows = resolvedOnlyIf(event, (sample.data as IDataObject[]) ?? []).slice(0, 1);
			} else {
				rows = event === 'resolved' ? await pollResolved.call(this, org, data, startFrom) : await pollOpened.call(this, org, data, startFrom);
			}

			return rows.length ? [this.helpers.returnJsonArray(rows)] : null;
		} catch (error) {
			const code = (error as NodeApiError).httpCode;
			// Too many requests: nothing is lost, the state is only saved after a whole poll, so the next one retries.
			if (code === '429') return null;
			if (code === '401' || code === '403') {
				// Our own words, and none of the original error (which can carry request headers).
				throw new NodeOperationError(
					this.getNode(),
					code === '401'
						? 'The 12happy API refused the API key (401). Check the 12happy API credential.'
						: 'The 12happy API key may not read incidents (403). Give the key the incidents:read scope.',
				);
			}
			throw new NodeApiError(this.getNode(), error as JsonObject);
		}
	}
}

/** Manual-run sample: for "resolved", only closed, unsuppressed ones; for "opened", whatever is newest and unsuppressed. */
function resolvedOnlyIf(event: string, rows: IDataObject[]): IDataObject[] {
	return event === 'resolved' ? resolvedOnly(rows) : rows.filter((r) => r.suppressed !== true);
}

async function pollOpened(this: IPollFunctions, org: string, data: PollData, startFrom: string): Promise<IDataObject[]> {
	if (!data.opened) {
		if (startFrom === '24h') {
			const from = new Date(Date.now() - DAY_MS).toISOString();
			const rows = await apiRequestAll.call(this, `${org}/incidents`, MAX_ROWS, { from });
			const { fresh, next } = newlyOpened(rows, { at: from, ids: [] });
			data.opened = next;
			return fresh;
		}
		// Starting now: remember where things stand, return nothing.
		const newest = ((await apiRequest.call(this, 'GET', `${org}/incidents`, undefined, { per_page: 1 })).data as IDataObject[]) ?? [];
		data.opened = newest.length && newest[0].opened_at
			? { at: String(newest[0].opened_at), ids: ids(newest) }
			: { at: startOfNow(), ids: [] };
		return [];
	}

	const rows = await apiRequestAll.call(this, `${org}/incidents`, MAX_ROWS, { from: data.opened.at });
	const { fresh, next } = newlyOpened(rows, data.opened);
	data.opened = next;
	return fresh;
}

async function pollResolved(this: IPollFunctions, org: string, data: PollData, startFrom: string): Promise<IDataObject[]> {
	const open = await apiRequestAll.call(this, `${org}/incidents`, MAX_ROWS, { status: 'open' });

	if (!data.resolved) {
		let first: IDataObject[] = [];
		if (startFrom === '24h') {
			const since = Date.now() - DAY_MS;
			const closed = await apiRequestAll.call(this, `${org}/incidents`, 100, {
				status: 'closed',
				from: new Date(since - 6 * DAY_MS).toISOString(),
			});
			first = resolvedOnly(closed.filter((r) => Date.parse(String(r.closed_at ?? '')) >= since));
		}
		data.resolved = { open: ids(open) };
		return first;
	}

	const gone = noLongerOpen(data.resolved.open, open);
	const looked: IDataObject[] = [];
	for (const id of gone.slice(0, MAX_LOOKUPS)) {
		try {
			const res = await apiRequest.call(this, 'GET', `/incidents/${encodeURIComponent(id)}`);
			if (res.data) looked.push(res.data as IDataObject);
		} catch (error) {
			if ((error as NodeApiError).httpCode !== '404') throw new NodeApiError(this.getNode(), error as JsonObject);
		}
	}
	// More resolved at once than looked up: the rest stay "open" in the state and are looked up next time.
	data.resolved = { open: [...ids(open), ...gone.slice(MAX_LOOKUPS)] };
	return resolvedOnly(looked);
}
