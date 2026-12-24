'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const pkg = require('../package.json');
const { VERSION, USER_AGENT } = require('../dist/nodes/TwelveHappy/version');
const { TwelveHappy } = require('../dist/nodes/TwelveHappy/TwelveHappy.node');
const { TwelveHappyTrigger } = require('../dist/nodes/TwelveHappyTrigger/TwelveHappyTrigger.node');
const { TwelveHappyIncidentTrigger } = require('../dist/nodes/TwelveHappyIncidentTrigger/TwelveHappyIncidentTrigger.node');
const { TwelveHappyApi } = require('../dist/credentials/TwelveHappyApi.credentials');
const { context } = require('./helpers');

test('the version constant is the package version, and the User-Agent says so', () => {
	assert.equal(VERSION, pkg.version, 'bump nodes/TwelveHappy/version.ts with package.json');
	assert.equal(USER_AGENT, `12happy-n8n/${pkg.version}`);
	assert.match(USER_AGENT, /^12happy-n8n\/\d+\.\d+\.\d+$/);
});

test('the credential test request carries the User-Agent too', () => {
	assert.equal(new TwelveHappyApi().test.request.headers['User-Agent'], USER_AGENT);
});

/** A stand-in for be.12hpy.com that records what it is sent. The key is a test value, never a real one. */
async function stub() {
	const seen = [];
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (c) => (body += c));
		req.on('end', () => {
			seen.push({ method: req.method, url: req.url, headers: req.headers });
			const path = req.url.split('?')[0];
			res.setHeader('Content-Type', 'application/json');
			if (req.method === 'POST' && path.endsWith('/alert-channels')) return res.end(JSON.stringify({ data: { id: 'ch1', destination: 'https://n8n.example.com/webhook/abc/webhook' } }));
			if (req.method === 'POST' && path.endsWith('/monitors')) return res.end(JSON.stringify({ data: { id: 'm9', check_type: 'http' } }));
			if (path.endsWith('/events')) return res.end(JSON.stringify({ data: [], meta: { next_cursor: 'evt_0000000000000000000', has_more: false, limit: 1000 } }));
			if (path.endsWith('/incidents')) return res.end(JSON.stringify({ data: [], links: { next: null } }));
			if (path.includes('/alert-channels/')) return res.end(JSON.stringify({ data: { id: 'ch1', destination: 'https://n8n.example.com/webhook/abc/webhook' } }));
			res.end(JSON.stringify({ data: [{ id: 'm1', name: 'Shop', target: 'https://shop.example.com', check_type: 'http', status: 'up' }], links: { next: null } }));
		});
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const base = `http://127.0.0.1:${server.address().port}`;
	// What n8n's helper does with the options it is given, against the stand-in instead of the internet.
	const via = (ctx) => {
		ctx.helpers.httpRequestWithAuthentication = async (_cred, options) => {
			const url = new URL(options.url.replace('https://be.12hpy.com', base));
			for (const [k, v] of Object.entries(options.qs ?? {})) url.searchParams.set(k, String(v));
			const res = await fetch(url, {
				method: options.method,
				headers: { ...options.headers, Authorization: 'Bearer TEST-KEY-NOT-REAL', ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
				body: options.body ? JSON.stringify(options.body) : undefined,
			});
			return res.json();
		};
		return ctx;
	};
	return { seen, via, close: () => server.close() };
}

test('every request carries the User-Agent: a read, a write, the webhook trigger and the incident trigger', async () => {
	const s = await stub();
	try {
		await new TwelveHappy().execute.call(s.via(context({ params: { resource: 'monitor', operation: 'getAll', returnAll: false, limit: 5, simplify: true } })));
		await new TwelveHappy().execute.call(s.via(context({
			params: { resource: 'monitor', operation: 'create', target: 'https://shop.example.com', additionalFields: {} },
			routes: {},
		})));
		const hooks = new TwelveHappyTrigger().webhookMethods.default;
		const staticData = {};
		await hooks.create.call(s.via(context({ staticData })));
		await hooks.checkExists.call(s.via(context({ staticData })));
		await hooks.delete.call(s.via(context({ staticData })));
		await new TwelveHappyTrigger().methods.loadOptions.getMonitors.call(s.via(context()));
		await new TwelveHappyIncidentTrigger().poll.call(s.via(context({ params: { event: 'opened' } })));
		await new TwelveHappyIncidentTrigger().poll.call(s.via(context({ params: { event: 'resolved' } })));
	} finally {
		s.close();
	}

	assert.ok(s.seen.length >= 9, `the stand-in saw ${s.seen.length} requests`);
	for (const r of s.seen) {
		assert.equal(r.headers['user-agent'], USER_AGENT, `${r.method} ${r.url}`);
	}
});
