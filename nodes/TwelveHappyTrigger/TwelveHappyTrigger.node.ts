import { randomBytes } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';
import { apiRequest, apiRequestAll, organizationPath } from '../TwelveHappy/GenericFunctions';
import { verify } from './signature';

/** The events a 12happy alert can carry, as the webhook's `event` field names them. */
export const EVENTS: INodePropertyOptions[] = [
	{ name: 'DNS Changed', value: 'dns.changed' },
	{ name: 'DNS Restored', value: 'dns.restored' },
	{ name: 'Domain Expiring', value: 'domain.expiring' },
	{ name: 'Domain Unlocked', value: 'domain.unlocked' },
	{ name: 'Incident Acknowledged', value: 'incident.acknowledged' },
	{ name: 'Incident Closed (Back Up)', value: 'incident.closed' },
	{ name: 'Incident Opened (Down)', value: 'incident.opened' },
	{ name: 'Maintenance Ended', value: 'maintenance.ended' },
	{ name: 'Maintenance Started', value: 'maintenance.started' },
	{ name: 'Monitor Degraded (Slow)', value: 'monitor.degraded' },
	{ name: 'Monitor Flapping', value: 'monitor.flapping' },
	{ name: 'Monitor Recovered', value: 'monitor.recovered' },
	{ name: 'SSL Certificate Expiring', value: 'ssl.expiring' },
	{ name: 'Visual Blank', value: 'visual.blank' },
	{ name: 'Visual Changed', value: 'visual.changed' },
	{ name: 'Visual Restored', value: 'visual.restored' },
];

/** Whether an event passes the node's filter: no events chosen means every event. */
export function wanted(event: unknown, chosen: string[]): boolean {
	return chosen.length === 0 || (typeof event === 'string' && chosen.includes(event));
}

/**
 * The monitors to route: Additional Options first, then the top-level value a
 * workflow saved before 0.1.3. Empty means every monitor.
 */
export function chosenMonitors(fromOptions: unknown, saved: unknown): string[] {
	// An expression may give an array or a comma-separated string.
	const list = (v: unknown): string[] =>
		(Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((s) => String(s).trim()).filter((s) => s !== '');
	const chosen = list(fromOptions);
	return chosen.length ? chosen : list(saved);
}

interface ChannelData {
	channelId?: string;
	secret?: string;
}

export class TwelveHappyTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: '12happy Trigger',
		name: 'twelveHappyTrigger',
		icon: { light: 'file:../../icons/12happy.svg', dark: 'file:../../icons/12happy.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ") || "All events"}}',
		description: 'Starts the workflow when a 12happy monitor goes down, recovers, or raises another alert',
		defaults: {
			name: '12happy Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'twelveHappyApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'12happy sends alerts to a webhook alert channel, which is on the Pro and Agency plans. Activating the workflow creates a signed channel named after it; deactivating removes it. The n8n instance must be reachable from the internet.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: EVENTS,
				default: ['incident.opened', 'incident.closed'],
				description: 'Which alerts start the workflow. Leave empty for every alert.',
			},
			{
				displayName: 'Additional Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Monitor Names or IDs',
						name: 'monitorIds',
						type: 'multiOptions',
						typeOptions: { loadOptionsMethod: 'getMonitors' },
						default: [],
						description:
							'Which monitors alert this workflow. Leave empty for every monitor in the account when the workflow is activated. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
				],
			},
			// Where 0.1.0–0.1.2 kept the monitors. Hidden, but still declared, so
			// n8n keeps the value saved in existing workflows and they route the
			// same monitors as before (n8n drops parameters a node no longer declares).
			{
				displayName: 'Monitor IDs (Before 0.1.3)',
				name: 'monitorIds',
				type: 'hidden',
				default: [],
			},
		],
	};

	methods = {
		loadOptions: {
			async getMonitors(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const org = await organizationPath.call(this);
				const rows = await apiRequestAll.call(this, `${org}/monitors`, 500);
				return rows.map((m) => ({ name: `${m.name} (${m.target ?? m.check_type})`, value: String(m.id) }));
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as ChannelData;
				if (!data.channelId) return false;
				try {
					const res = await apiRequest.call(this, 'GET', `/alert-channels/${encodeURIComponent(data.channelId)}`);
					const channel = (res.data as IDataObject | undefined) ?? {};
					if (channel.destination === this.getNodeWebhookUrl('default')) return true;
				} catch (error) {
					if ((error as NodeApiError).httpCode !== '404') throw new NodeApiError(this.getNode(), error as JsonObject);
				}
				// Gone, or pointing elsewhere: forget it and make a new one.
				delete data.channelId;
				delete data.secret;
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as ChannelData;
				const url = this.getNodeWebhookUrl('default') as string;
				const secret = randomBytes(32).toString('hex');
				const manual = this.getMode() === 'manual';
				const monitorIds = chosenMonitors(
					this.getNodeParameter('options.monitorIds', []),
					this.getNodeParameter('monitorIds', []),
				);

				const body: IDataObject = {
					channel_type: 'webhook',
					name: `n8n: ${this.getWorkflow().name ?? 'workflow'}`.slice(0, 100),
					destination: url,
					webhook_secret: secret,
				};
				// While listening for a test event, route no real monitors: the test
				// alert below is enough, and an outage should not land in a test run.
				if (manual) body.monitor_ids = [];
				else if (monitorIds.length) body.monitor_ids = monitorIds;

				const org = await organizationPath.call(this);
				const res = await apiRequest.call(this, 'POST', `${org}/alert-channels`, body);
				const channel = res.data as IDataObject;
				data.channelId = String(channel.id);
				data.secret = secret;

				if (manual) {
					await apiRequest
						.call(this, 'POST', `/alert-channels/${encodeURIComponent(data.channelId)}/test`)
						.catch(() => undefined);
				}
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node') as ChannelData;
				if (data.channelId) {
					try {
						await apiRequest.call(this, 'DELETE', `/alert-channels/${encodeURIComponent(data.channelId)}`);
					} catch (error) {
						if ((error as NodeApiError).httpCode !== '404') return false;
					}
				}
				delete data.channelId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const data = this.getWorkflowStaticData('node') as ChannelData;
		const req = this.getRequestObject() as unknown as { rawBody?: Buffer };
		const headers = this.getHeaderData();
		const body = this.getBodyData();

		if (
			!data.secret ||
			!req.rawBody ||
			!verify(data.secret, headers['x-timestamp'] as string | undefined, headers['x-signature'] as string | undefined, req.rawBody)
		) {
			const res = this.getResponseObject();
			res.status(401).json({ message: 'Signature missing, wrong or too old.' });
			return { noWebhookResponse: true };
		}

		const events = this.getNodeParameter('events', []) as string[];
		// The test alert from 12happy always passes, so "Listen for test event" works.
		if (body.test !== true && !wanted(body.event, events)) {
			return { webhookResponse: { received: true, ignored: body.event } };
		}

		return { workflowData: [this.helpers.returnJsonArray(body)] };
	}
}
