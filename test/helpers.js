'use strict';
/** A small stand-in for the n8n context the nodes are called with. */

class FakeApiError extends Error {
	constructor(status, body) {
		super(`Request failed with status code ${status}`);
		this.httpCode = String(status);
		this.response = { status, data: body };
	}
}

function context({ params = {}, credentials = {}, routes = {}, items = [{ json: {} }], mode = 'trigger', staticData = {}, webhookUrl = 'https://n8n.example.com/webhook/abc/webhook', request = {} } = {}) {
	const calls = [];
	const node = { name: '12happy', type: 'twelveHappy', typeVersion: 1, parameters: {} };
	const get = (name, fallback) => {
		const parts = name.split('.');
		let v = params;
		for (const p of parts) v = v == null ? undefined : v[p];
		return v === undefined ? fallback : v;
	};
	const response = { statusCode: 200, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
	const ctx = {
		calls,
		response,
		getNode: () => node,
		getInputData: () => items,
		continueOnFail: () => false,
		getMode: () => mode,
		getWorkflow: () => ({ id: 'wf1', name: 'Page the on-call', active: false }),
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => webhookUrl,
		getCredentials: async () => ({ apiKey: 'k', organization: '', ...credentials }),
		getNodeParameter(name, a, b, c) {
			// execute: (name, itemIndex, fallback, options); hooks/webhook: (name, fallback, options)
			const [fallback, options] = typeof a === 'number' ? [b, c] : [a, b];
			let v = get(name, fallback);
			if (options && options.extractValue && v && typeof v === 'object' && 'value' in v) v = v.value;
			return v;
		},
		getHeaderData: () => request.headers ?? {},
		getBodyData: () => request.body ?? {},
		getRequestObject: () => ({ rawBody: request.rawBody }),
		getResponseObject: () => response,
		helpers: {
			async httpRequestWithAuthentication(credentialName, options) {
				calls.push({ credentialName, ...options });
				const key = `${options.method} ${options.url}`;
				const route = routes[key];
				if (route === undefined) throw new FakeApiError(404, { detail: 'not routed in test: ' + key });
				if (route instanceof Error) throw route;
				return typeof route === 'function' ? route(options) : route;
			},
			returnJsonArray: (data) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			constructExecutionMetaData: (rows, { itemData }) => rows.map((r) => ({ ...r, pairedItem: itemData })),
		},
	};
	return ctx;
}

module.exports = { context, FakeApiError };
