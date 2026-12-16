import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';
import { USER_AGENT } from '../nodes/TwelveHappy/version';

export class TwelveHappyApi implements ICredentialType {
	name = 'twelveHappyApi';

	displayName = '12happy API';

	icon: Icon = { light: 'file:../icons/12happy.svg', dark: 'file:../icons/12happy.dark.svg' };

	documentationUrl = 'https://github.com/12happyhq/n8n-nodes-12happy?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'A key from the API keys page of the 12happy console (app.12hpy.com). Give it monitors:write to create, pause and resume monitors, channels:write for the webhook trigger, and events:read plus monitors:read or incidents:read for the Incident Trigger. The console\'s "For automation tools" button makes a key with these; a key made before it was added needs replacing.',
		},
		{
			displayName: 'Organization ID',
			name: 'organization',
			type: 'string',
			default: '',
			description:
				"Leave empty to use the key's own account. An agency can enter a client organization's ID to act on that client's monitors and to read that client's events with the Incident Trigger.",
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://be.12hpy.com/v1',
			url: '=/organizations/{{$credentials.organization || "me"}}/monitors',
			qs: { per_page: 1 },
			headers: { 'User-Agent': USER_AGENT },
		},
	};
}
