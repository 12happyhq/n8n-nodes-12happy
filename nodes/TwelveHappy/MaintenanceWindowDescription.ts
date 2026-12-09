import type { INodeProperties } from 'n8n-workflow';

const show = { show: { resource: ['maintenanceWindow'], operation: ['create'] } };

export const maintenanceWindowOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['maintenanceWindow'] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				description: 'Silence alerts (or pause checks) for a deploy or planned work',
				action: 'Create a maintenance window',
			},
		],
		default: 'create',
	},
];

export const maintenanceWindowFields: INodeProperties[] = [
	{
		displayName: 'Duration (Minutes)',
		name: 'durationMinutes',
		type: 'number',
		required: true,
		typeOptions: { minValue: 1, maxValue: 10080 },
		default: 30,
		description: 'How long the window lasts',
		displayOptions: show,
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: show,
		options: [
			{
				displayName: 'Monitor IDs',
				name: 'monitorIds',
				type: 'string',
				default: '',
				description: 'Comma-separated monitor IDs. Leave empty for every monitor in the account.',
			},
			{
				displayName: 'Starts At',
				name: 'startsAt',
				type: 'dateTime',
				default: '',
				description: 'When the window starts. Defaults to now.',
			},
			{
				displayName: 'Suppress',
				name: 'suppress',
				type: 'options',
				default: 'alerts',
				options: [
					{ name: 'Alerts', value: 'alerts', description: 'Keep checking, alert nobody' },
					{ name: 'Checks', value: 'checks', description: 'Stop checking altogether' },
				],
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				placeholder: 'Deploy v2.4',
				description: 'What the work is',
			},
		],
	},
];
