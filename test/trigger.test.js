'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NodeHelpers } = require('n8n-workflow');
const { TwelveHappyTrigger, wanted, chosenMonitors } = require('../dist/nodes/TwelveHappyTrigger/TwelveHappyTrigger.node');
const { sign } = require('../dist/nodes/TwelveHappyTrigger/signature');
const { context, FakeApiError } = require('./helpers');

const API = 'https://be.12hpy.com/v1';
const URL_ = 'https://n8n.example.com/webhook/abc/webhook';
const hooks = new TwelveHappyTrigger().webhookMethods.default;

test('activating creates a signed webhook channel for the chosen monitors', async () => {
	const staticData = {};
	const ctx = context({
		staticData,
		params: { options: { monitorIds: ['m1', 'm2'] } },
		routes: { [`POST ${API}/organizations/me/alert-channels`]: (o) => ({ data: { id: 'ch1', ...o.body } }) },
	});
	assert.equal(await hooks.create.call(ctx), true);
	const body = ctx.calls[0].body;
	assert.equal(body.channel_type, 'webhook');
	assert.equal(body.destination, URL_);
	assert.equal(body.name, 'n8n: Page the on-call');
	assert.deepEqual(body.monitor_ids, ['m1', 'm2']);
	assert.match(body.webhook_secret, /^[0-9a-f]{64}$/);
	assert.equal(staticData.channelId, 'ch1');
	assert.equal(staticData.secret, body.webhook_secret);
	assert.equal(ctx.calls.length, 1, 'no test alert when active');
});

test('no monitors chosen routes every monitor (the API default)', async () => {
	const ctx = context({ routes: { [`POST ${API}/organizations/me/alert-channels`]: { data: { id: 'ch1' } } } });
	await hooks.create.call(ctx);
	assert.equal('monitor_ids' in ctx.calls[0].body, false);
});

// 0.1.0–0.1.2 saved the monitors at the top level (296 installs). Those
// workflows must route the same monitors after the update.
const saved012 = { events: ['incident.opened', 'incident.closed'], monitorIds: ['m1', 'm2'] };
const channelRoute = { [`POST ${API}/organizations/me/alert-channels`]: { data: { id: 'ch1' } } };

test('a workflow saved by 0.1.2 keeps its monitors through n8n loading the node', async () => {
	// What n8n does when it loads a saved workflow: keep only declared parameters.
	const { properties } = new TwelveHappyTrigger().description;
	const loaded = NodeHelpers.getNodeParameters(properties, saved012, false, false, null);
	assert.deepEqual(loaded.monitorIds, ['m1', 'm2'], 'the old value is not dropped');
	const ctx = context({ params: loaded, routes: channelRoute });
	await hooks.create.call(ctx);
	assert.deepEqual(ctx.calls[0].body.monitor_ids, ['m1', 'm2']);
});

test('Additional Options wins over the old top-level value; empty options fall back to it', async () => {
	const both = context({ params: { ...saved012, options: { monitorIds: ['m3'] } }, routes: channelRoute });
	await hooks.create.call(both);
	assert.deepEqual(both.calls[0].body.monitor_ids, ['m3']);

	const emptyOptions = context({ params: { ...saved012, options: { monitorIds: [] } }, routes: channelRoute });
	await hooks.create.call(emptyOptions);
	assert.deepEqual(emptyOptions.calls[0].body.monitor_ids, ['m1', 'm2']);
});

test('monitorIds is in Additional Options, and the old one is a hidden field', () => {
	const { properties } = new TwelveHappyTrigger().description;
	const options = properties.find((p) => p.name === 'options');
	assert.equal(options.type, 'collection');
	assert.equal(options.displayName, 'Additional Options');
	assert.equal(options.options.find((o) => o.name === 'monitorIds').type, 'multiOptions');
	assert.equal(properties.find((p) => p.name === 'monitorIds').type, 'hidden');
});

test('chosenMonitors: arrays, comma-separated expressions, and nothing chosen', () => {
	assert.deepEqual(chosenMonitors(['a', 'b'], ['c']), ['a', 'b']);
	assert.deepEqual(chosenMonitors(undefined, ['c']), ['c']);
	assert.deepEqual(chosenMonitors('a, b,', []), ['a', 'b']);
	assert.deepEqual(chosenMonitors([], undefined), []);
	assert.deepEqual(chosenMonitors(undefined, undefined), []);
});

test('listening for a test event routes no real monitor and asks 12happy for a test alert', async () => {
	const ctx = context({
		mode: 'manual',
		params: { options: { monitorIds: ['m1'] } },
		routes: {
			[`POST ${API}/organizations/me/alert-channels`]: { data: { id: 'ch9' } },
			[`POST ${API}/alert-channels/ch9/test`]: { data: { delivered: true } },
		},
	});
	await hooks.create.call(ctx);
	assert.deepEqual(ctx.calls[0].body.monitor_ids, []);
	assert.equal(ctx.calls[1].url, `${API}/alert-channels/ch9/test`);
});

test('checkExists: true for our channel, false (and forgotten) when gone or moved', async () => {
	const ours = context({ staticData: { channelId: 'ch1', secret: 's' }, routes: { [`GET ${API}/alert-channels/ch1`]: { data: { id: 'ch1', destination: URL_ } } } });
	assert.equal(await hooks.checkExists.call(ours), true);

	const gone = { channelId: 'ch1', secret: 's' };
	assert.equal(await hooks.checkExists.call(context({ staticData: gone })), false);
	assert.deepEqual(gone, {});

	const moved = context({ staticData: { channelId: 'ch1' }, routes: { [`GET ${API}/alert-channels/ch1`]: { data: { destination: 'https://elsewhere/' } } } });
	assert.equal(await hooks.checkExists.call(moved), false);

	const broken = context({ staticData: { channelId: 'ch1' }, routes: { [`GET ${API}/alert-channels/ch1`]: new FakeApiError(500, {}) } });
	await assert.rejects(hooks.checkExists.call(broken));
});

test('deactivating deletes the channel; one already gone is fine', async () => {
	const data = { channelId: 'ch1', secret: 's' };
	const ctx = context({ staticData: data, routes: { [`DELETE ${API}/alert-channels/ch1`]: null } });
	assert.equal(await hooks.delete.call(ctx), true);
	assert.equal(ctx.calls[0].method, 'DELETE');
	assert.deepEqual(data, {});
	assert.equal(await hooks.delete.call(context({ staticData: { channelId: 'gone' } })), true);
});

function delivery(payload, { secret = 'x'.repeat(64), events = ['incident.opened', 'incident.closed'], ts = String(Math.floor(Date.now() / 1000)), signature } = {}) {
	const raw = Buffer.from(JSON.stringify(payload));
	return context({
		staticData: { channelId: 'ch1', secret: 'x'.repeat(64) },
		params: { events },
		request: { rawBody: raw, body: payload, headers: { 'x-timestamp': ts, 'x-signature': signature ?? sign(secret, ts, raw) } },
	});
}
const webhook = (ctx) => new TwelveHappyTrigger().webhook.call(ctx);

test('a signed alert for a chosen event starts the workflow with the payload', async () => {
	const payload = { event: 'incident.opened', monitor: 'shop', title: 'shop — DOWN', data: { status: 'down' } };
	const res = await webhook(delivery(payload));
	assert.deepEqual(res.workflowData[0][0].json, payload);
});

test('other events are acknowledged without starting the workflow', async () => {
	const res = await webhook(delivery({ event: 'ssl.expiring' }));
	assert.equal(res.workflowData, undefined);
	assert.equal(res.webhookResponse.ignored, 'ssl.expiring');
	assert.ok((await webhook(delivery({ event: 'ssl.expiring' }, { events: [] }))).workflowData, 'no events chosen = all');
});

test('12happy test alerts always pass, so "Listen for test event" works', async () => {
	const res = await webhook(delivery({ event: 'incident.opened', test: true }, { events: ['ssl.expiring'] }));
	assert.ok(res.workflowData);
});

test('an unsigned, forged or stale delivery gets 401 and starts nothing', async () => {
	for (const ctx of [
		delivery({ event: 'incident.opened' }, { secret: 'y'.repeat(64) }),
		delivery({ event: 'incident.opened' }, { signature: '' }),
		delivery({ event: 'incident.opened' }, { ts: String(Math.floor(Date.now() / 1000) - 600) }),
	]) {
		const res = await webhook(ctx);
		assert.equal(res.noWebhookResponse, true);
		assert.equal(ctx.response.statusCode, 401);
	}
});

test('the event filter: chosen list, or everything when empty', () => {
	assert.equal(wanted('incident.opened', []), true);
	assert.equal(wanted('incident.opened', ['incident.closed']), false);
	assert.equal(wanted(undefined, ['incident.closed']), false);
});
