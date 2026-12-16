import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IPollFunctions,
	IWebhookFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { USER_AGENT } from './version';

export const BASE_URL = 'https://be.12hpy.com/v1';

/** The most pages one listing follows: 100 pages of 100 rows. */
const MAX_PAGES = 100;

type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions | IPollFunctions | IWebhookFunctions;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The organization the credential acts on: its own ("me") unless an ID is set. Only empty, "me" or an organization's
 * UUID: anything else (".." would climb out of /organizations and read another address) is refused, here, so every node
 * that builds a path from it is covered.
 */
export async function organizationPath(this: Context): Promise<string> {
	const credentials = await this.getCredentials('twelveHappyApi');
	const id = String(credentials.organization ?? '').trim();
	if (id !== '' && id.toLowerCase() !== 'me' && !UUID.test(id)) {
		throw new NodeOperationError(
			this.getNode(),
			'The Organization ID in the 12happy API credential is not an organization ID. Leave it empty for your own account, or paste the client organization\'s ID (it looks like 0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff).',
		);
	}

	return `/organizations/${encodeURIComponent(id.toLowerCase() === 'me' ? 'me' : id || 'me')}`;
}

/** One call to the 12happy API, with the key from the credential. */
export async function apiRequest(
	this: Context,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		method,
		url: path.startsWith('https://') ? path : `${BASE_URL}${path}`,
		// The User-Agent names this node and its version, so 12happy can count n8n's use of the API.
		headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
		json: true,
	};
	if (body !== undefined) options.body = body;
	if (qs !== undefined) options.qs = qs;

	// The key goes only to the 12happy API: a pagination link pointing anywhere
	// else is refused rather than sent the key.
	if (!options.url.startsWith(`${BASE_URL}/`)) {
		throw new NodeApiError(this.getNode(), { message: `Refusing to send the API key to ${options.url}` } as JsonObject);
	}

	try {
		return ((await this.helpers.httpRequestWithAuthentication.call(this, 'twelveHappyApi', options)) ??
			{}) as IDataObject;
	} catch (error) {
		// Without the request that failed: the HTTP library's error carries its config, and the config carries the
		// Authorization header with the API key. Message and status stay.
		throw new NodeApiError(this.getNode(), withoutRequest(error), { description: problemDetail(error) });
	}
}

/**
 * The error as the API answered it, and nothing of the request that was sent: no config, no request, no headers,
 * and none of that in a nested response or cause. What the nodes and the user need is the message, the status and
 * the API's own problem body.
 */
export function withoutRequest(error: unknown): JsonObject {
	const e = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>;
	const cause = (typeof e.cause === 'object' && e.cause !== null ? e.cause : {}) as Record<string, unknown>;
	const response = (e.response ?? cause.response) as Record<string, unknown> | undefined;
	const safe: JsonObject = { message: String(e.message ?? 'The request to 12happy failed') };

	for (const key of ['httpCode', 'status', 'statusCode', 'code'] as const) {
		if (e[key] !== undefined && typeof e[key] !== 'object') safe[key] = e[key] as string | number;
	}
	if (response) {
		safe.response = {
			status: (response.status ?? response.statusCode) as number,
			statusText: response.statusText as string,
			data: (response.data ?? response.body) as JsonObject,
		};
	}

	return safe;
}

/** Follow the API's cursor links until `limit` rows (or every row when limit is 0). */
export async function apiRequestAll(
	this: Context,
	path: string,
	limit = 0,
	filters: IDataObject = {},
): Promise<IDataObject[]> {
	const rows: IDataObject[] = [];
	let next: string | undefined = path;
	let qs: IDataObject | undefined = { per_page: 100, ...filters };
	for (let pages = 0; next && pages < MAX_PAGES; pages++) {
		const page: IDataObject = await apiRequest.call(this, 'GET', next, undefined, qs);
		const data = (page.data as IDataObject[]) ?? [];
		rows.push(...data);
		if (limit > 0 && rows.length >= limit) return rows.slice(0, limit);
		// An empty page ends it, whatever link it carries: a loop that never ends is worse than a short list.
		if (data.length === 0) break;
		next = ((page.links as IDataObject | undefined)?.next as string | null | undefined) ?? undefined;
		// The next link already carries the query.
		qs = undefined;
	}
	return rows;
}

/**
 * The API answers errors as RFC 7807 problems: `detail` says what went wrong
 * (a plan limit, a field that failed validation) in words a person can act on.
 */
export function problemDetail(error: unknown): string | undefined {
	const e = error as { response?: { data?: unknown; body?: unknown }; cause?: { response?: { data?: unknown } } };
	let data = e?.response?.data ?? e?.response?.body ?? e?.cause?.response?.data;
	if (typeof data === 'string') {
		try {
			data = JSON.parse(data);
		} catch {
			return undefined;
		}
	}
	const problem = data as { detail?: unknown; errors?: Record<string, unknown> } | undefined;
	if (!problem || typeof problem.detail !== 'string') return undefined;
	const fields = Object.entries(problem.errors ?? {}).map(
		([field, messages]) => `${field}: ${Array.isArray(messages) ? messages.join(' ') : String(messages)}`,
	);
	return [problem.detail, ...fields].join('\n');
}
