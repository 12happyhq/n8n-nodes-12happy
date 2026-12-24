'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TwelveHappy } = require('../dist/nodes/TwelveHappy/TwelveHappy.node');
const { context, FakeApiError } = require('./helpers');

const API = 'https://be.12hpy.com/v1';
const m = (id, over = {}) => ({ id, name: `site ${id}`, check_type: 'http', target: `https://${id}.example.com`, status: 'up', is_paused: false, schedule: { interval_seconds: 300 }, last_checked_at: null, ...over });
const run = (ctx) => new TwelveHappy().execute.call(ctx);

test('Get Many follows the cursor links, simplifies, and filters by status', async () => {
	const ctx = context({
		params: { resource: 'monitor', operation: 'getAll', returnAll: true, simplify: true, filters: { status: 'down' } },
		routes: {
			[`GET ${API}/organizations/me/monitors`]: { data: [m('a'), m('b', { status: 'down' })], links: { next: `${API}/organizations/me/monitors?cursor=2` } },
			[`GET ${API}/organizations/me/monitors?cursor=2`]: { data: [m('c', { status: 'down' }), m('d', { is_paused: true })], links: { next: null } },
		},
	});
	const [out] = await run(ctx);
	assert.deepEqual(out.map((r) => r.json.id), ['b', 'c']);
	assert.deepEqual(Object.keys(out[0].json).sort(), ['check_type', 'id', 'interval_seconds', 'last_checked_at', 'name', 'status', 'target']);
	assert.equal(ctx.calls[0].qs.per_page, 100);
	assert.equal(ctx.calls[1].qs, undefined);
	assert.equal(ctx.calls[0].credentialName, 'twelveHappyApi');
});

test('Get Many stops at the limit, and a client organization is named in the path', async () => {
	const ctx = context({
		params: { resource: 'monitor', operation: 'getAll', returnAll: false, limit: 1, simplify: false },
		credentials: { organization: '0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff' },
		routes: { [`GET ${API}/organizations/0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff/monitors`]: { data: [m('a'), m('b')], links: { next: `${API}/x` } } },
	});
	const [out] = await run(ctx);
	assert.equal(out.length, 1);
	assert.equal(out[0].json.schedule.interval_seconds, 300, 'raw record when Simplify is off');
	assert.equal(ctx.calls.length, 1);
});

test('Create sends the target and options, then asks for the first check', async () => {
	const ctx = context({
		params: { resource: 'monitor', operation: 'create', target: 'https://shop.example.com', additionalFields: { name: 'Shop', keyword: 'Add to cart', intervalSeconds: 60, expectedStatusCodes: '200, 204' } },
		routes: {
			[`POST ${API}/organizations/me/monitors`]: (o) => ({ data: { id: 'new1', check_type: o.body.check_type, ...o.body } }),
			[`POST ${API}/monitors/new1/check-now`]: {},
		},
	});
	const [out] = await run(ctx);
	assert.deepEqual(ctx.calls[0].body, { target: 'https://shop.example.com', name: 'Shop', interval_seconds: 60, keyword_match: 'Add to cart', check_type: 'keyword', expected_status_codes: [200, 204] });
	assert.equal(ctx.calls[1].url, `${API}/monitors/new1/check-now`);
	assert.equal(out[0].json.id, 'new1');
});

test('Pause and Resume take the monitor from the list or by ID', async () => {
	const ctx = context({
		params: { resource: 'monitor', operation: 'pause', simplify: true, monitorId: { mode: 'list', value: 'abc' } },
		routes: { [`POST ${API}/monitors/abc/pause`]: { data: m('abc', { is_paused: true }) } },
	});
	const [out] = await run(ctx);
	assert.equal(out[0].json.status, 'paused');

	const resume = context({
		params: { resource: 'monitor', operation: 'resume', monitorId: { mode: 'id', value: 'abc' } },
		routes: { [`POST ${API}/monitors/abc/resume`]: null },
	});
	const [out2] = await run(resume);
	assert.deepEqual(out2[0].json, { id: 'abc', paused: false });
});

test('a maintenance window for a deploy covers the named monitors', async () => {
	const ctx = context({
		params: { resource: 'maintenanceWindow', operation: 'create', durationMinutes: 15, additionalFields: { title: 'Deploy v2.4', monitorIds: 'a, b', suppress: 'alerts' } },
		routes: { [`POST ${API}/organizations/me/maintenance-windows`]: (o) => ({ data: { id: 'mw1', ...o.body } }) },
	});
	const [out] = await run(ctx);
	assert.deepEqual(ctx.calls[0].body, { duration_minutes: 15, title: 'Deploy v2.4', suppress: 'alerts', monitors: ['a', 'b'] });
	assert.equal(out[0].json.id, 'mw1');
});

test('the API key is never sent to another host, even from a pagination link', async () => {
	const ctx = context({
		params: { resource: 'monitor', operation: 'getAll', returnAll: true },
		routes: { [`GET ${API}/organizations/me/monitors`]: { data: [m('a')], links: { next: 'https://evil.example.com/steal' } } },
	});
	await assert.rejects(run(ctx), /Refusing to send the API key/);
	assert.equal(ctx.calls.length, 1);
});

test('an API error stops the run unless the node continues on fail', async () => {
	const params = { resource: 'monitor', operation: 'get', monitorId: { mode: 'id', value: 'nope' } };
	await assert.rejects(run(context({ params })));
	const ctx = context({ params });
	ctx.continueOnFail = () => true;
	const [out] = await run(ctx);
	assert.ok(out[0].json.error);
});

test("the API's own words reach the user: a plan limit, a field error", async () => {
	const ctx = context({
		params: { resource: 'monitor', operation: 'create', target: 'https://x.example.com', additionalFields: { intervalSeconds: 30 } },
		routes: {
			[`POST ${API}/organizations/me/monitors`]: new FakeApiError(422, {
				detail: 'The Free plan checks every 300 seconds at most often.',
				errors: { interval_seconds: ['Must be at least 300.'] },
			}),
		},
	});
	await assert.rejects(run(ctx), (e) => {
		assert.match(e.description, /Free plan checks every 300 seconds/);
		assert.match(e.description, /interval_seconds: Must be at least 300\./);
		return true;
	});
});
