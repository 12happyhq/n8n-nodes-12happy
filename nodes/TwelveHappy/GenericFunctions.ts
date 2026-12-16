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
import { NodeApiError } from 'n8n-workflow';
import { USER_AGENT } from './version';

export const BASE_URL = 'https://be.12hpy.com/v1';

type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions | IPollFunctions | IWebhookFunctions;

/** The organization the credential acts on: its own ("me") unless an ID is set. */
export async function organizationPath(this: Context): Promise<string> {
	const credentials = await this.getCredentials('twelveHappyApi');
	const id = String(credentials.organization ?? '').trim();
	return `/organizations/${encodeURIComponent(id || 'me')}`;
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
		throw new NodeApiError(this.getNode(), error as JsonObject, { description: problemDetail(error) });
	}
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
	while (next) {
		const page: IDataObject = await apiRequest.call(this, 'GET', next, undefined, qs);
		rows.push(...((page.data as IDataObject[]) ?? []));
		if (limit > 0 && rows.length >= limit) return rows.slice(0, limit);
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
