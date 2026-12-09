import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { apiRequest, apiRequestAll, organizationPath } from './GenericFunctions';
import { maintenanceWindowFields, maintenanceWindowOperations } from './MaintenanceWindowDescription';
import { monitorFields, monitorOperations } from './MonitorDescription';

/** The fields worth keeping when "Simplify" is on; the full record is one Get away. */
export function simplifyMonitor(m: IDataObject): IDataObject {
	const schedule = (m.schedule as IDataObject | undefined) ?? {};
	return {
		id: m.id,
		name: m.name,
		check_type: m.check_type,
		target: m.target,
		status: m.is_paused ? 'paused' : m.status,
		interval_seconds: schedule.interval_seconds,
		last_checked_at: m.last_checked_at,
	};
}

export class TwelveHappy implements INodeType {
	description: INodeTypeDescription = {
		displayName: '12happy',
		name: 'twelveHappy',
		icon: { light: 'file:../../icons/12happy.svg', dark: 'file:../../icons/12happy.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Manage 12happy uptime monitors and maintenance windows',
		defaults: {
			name: '12happy',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'twelveHappyApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Maintenance Window', value: 'maintenanceWindow' },
					{ name: 'Monitor', value: 'monitor' },
				],
				default: 'monitor',
			},
			...monitorOperations,
			...monitorFields,
			...maintenanceWindowOperations,
			...maintenanceWindowFields,
		],
	};

	methods = {
		listSearch: {
			async searchMonitors(this: ILoadOptionsFunctions, filter?: string): Promise<INodeListSearchResult> {
				const org = await organizationPath.call(this);
				const rows = await apiRequestAll.call(this, `${org}/monitors`, 500);
				const needle = (filter ?? '').toLowerCase();
				return {
					results: rows
						.filter((m) => !needle || `${m.name} ${m.target}`.toLowerCase().includes(needle))
						.map((m) => ({ name: `${m.name} (${m.target ?? m.check_type})`, value: String(m.id) })),
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const org = await organizationPath.call(this);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let result: IDataObject | IDataObject[];

				if (resource === 'monitor') {
					result = await monitor.call(this, i, operation, org);
				} else if (resource === 'maintenanceWindow' && operation === 'create') {
					result = await maintenanceWindow.call(this, i, org);
				} else {
					throw new NodeOperationError(this.getNode(), `Unsupported operation "${operation}" for "${resource}"`, {
						itemIndex: i,
					});
				}

				out.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(result), {
						itemData: { item: i },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [out];
	}
}

async function monitor(
	this: IExecuteFunctions,
	i: number,
	operation: string,
	org: string,
): Promise<IDataObject | IDataObject[]> {
	const simplify = (row: IDataObject) =>
		(this.getNodeParameter('simplify', i, true) as boolean) ? simplifyMonitor(row) : row;
	const monitorId = () => this.getNodeParameter('monitorId', i, '', { extractValue: true }) as string;
	const id = () => encodeURIComponent(monitorId());

	switch (operation) {
		case 'getAll': {
			const returnAll = this.getNodeParameter('returnAll', i) as boolean;
			const limit = returnAll ? 0 : (this.getNodeParameter('limit', i) as number);
			let rows = await apiRequestAll.call(this, `${org}/monitors`, limit);
			const status = this.getNodeParameter('filters.status', i, '') as string;
			if (status) {
				rows = rows.filter((m) => (m.is_paused ? 'paused' : m.status) === status);
			}
			return rows.map(simplify);
		}
		case 'get': {
			const res = await apiRequest.call(this, 'GET', `/monitors/${id()}`);
			return simplify(res.data as IDataObject);
		}
		case 'create': {
			const body: IDataObject = { target: this.getNodeParameter('target', i) as string };
			const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
			if (extra.name) body.name = extra.name;
			if (extra.checkType) body.check_type = extra.checkType;
			if (extra.intervalSeconds) body.interval_seconds = extra.intervalSeconds;
			if (extra.keyword) {
				body.keyword_match = extra.keyword;
				body.check_type = body.check_type ?? 'keyword';
			}
			if (extra.keywordAbsent !== undefined) body.keyword_absent = extra.keywordAbsent;
			if (extra.expectedStatusCodes) {
				body.expected_status_codes = String(extra.expectedStatusCodes)
					.split(',')
					.map((c) => parseInt(c.trim(), 10))
					.filter((c) => !Number.isNaN(c));
			}
			const res = await apiRequest.call(this, 'POST', `${org}/monitors`, body);
			const created = res.data as IDataObject;
			// A new monitor reads "unknown" until its first check: ask for one now.
			if (created?.id && created.check_type !== 'heartbeat') {
				await apiRequest
					.call(this, 'POST', `/monitors/${encodeURIComponent(String(created.id))}/check-now`)
					.catch(() => undefined);
			}
			return created;
		}
		case 'pause':
		case 'resume': {
			const res = await apiRequest.call(this, 'POST', `/monitors/${id()}/${operation}`);
			return res.data ? simplify(res.data as IDataObject) : { id: monitorId(), paused: operation === 'pause' };
		}
		case 'delete': {
			await apiRequest.call(this, 'DELETE', `/monitors/${id()}`);
			return { deleted: true, id: monitorId() };
		}
	}
	throw new NodeOperationError(this.getNode(), `Unsupported operation "${operation}" for "monitor"`, { itemIndex: i });
}

async function maintenanceWindow(this: IExecuteFunctions, i: number, org: string): Promise<IDataObject> {
	const body: IDataObject = { duration_minutes: this.getNodeParameter('durationMinutes', i) as number };
	const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	if (extra.title) body.title = extra.title;
	if (extra.suppress) body.suppress = extra.suppress;
	if (extra.startsAt) body.starts_at = new Date(String(extra.startsAt)).toISOString();
	if (extra.monitorIds) {
		body.monitors = String(extra.monitorIds)
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
	}
	const res = await apiRequest.call(this, 'POST', `${org}/maintenance-windows`, body);
	return res.data as IDataObject;
}
