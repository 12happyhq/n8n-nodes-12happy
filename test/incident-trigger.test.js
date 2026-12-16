'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TwelveHappyIncidentTrigger } = require('../dist/nodes/TwelveHappyIncidentTrigger/TwelveHappyIncidentTrigger.node');
const pkg = require('../package.json');
const { context, FakeApiError } = require('./helpers');

const API = 'https://be.12hpy.com/v1';
const eventsOf = (org) => `GET ${API}/organizations/${org}/events`;
const EVENTS = eventsOf('me');
const node = new TwelveHappyIncidentTrigger();
const poll = (ctx) => node.poll.call(ctx);

const cursor = (id) => `evt_${String(id).padStart(19, '0')}`;
const t = (min) => new Date(Date.UTC(2026, 11, 16, 12, min, 0)).toISOString().replace('.000Z', '+00:00');
let nextId = 0;
/** An event as GET /events answers it. */
const ev = (event, over = {}) => {
	const id = over.id ?? ++nextId;
	return {
		cursor: cursor(id), id, event, occurred_at: t(id), organization_id: 'o1', incident_id: `inc${id}`, monitor_id: `m${id}`,
		monitor: { name: `Shop ${id}`, target: `https://shop${id}.example.com`, check_type: 'http' },
		incident: { opened_at: '2026-12-16T09:00:00+00:00', closed_at: event === 'incident.closed' ? '2026-12-16T09:30:00+00:00' : null },
		data: { monitor_id: `m${id}`, status: event === 'incident.closed' ? 'up' : 'down', severity: 'down', cause: 'timeout', cause_detail: 'No answer', confirming_regions: ['ams', 'nyc'], is_flapping: false },
		...over,
	};
};
const ids = (out) => (out === null ? null : out[0].map((r) => r.json.event_id));

/**
 * The feed as the API answers it for one account: since (exclusive, or "latest"), occurred_after, event_type and limit, and
 * an empty page's cursor is the end of the feed (with since=latest or occurred_after and no since) or the since it was given.
 */
function feed(db, pageSize = Infinity, org = 'me') {
	return {
		[eventsOf(org)]: (o) => {
			const end = db.events.reduce((m, e) => Math.max(m, e.id), 0);
			const latest = o.qs?.since === 'latest';
			const since = latest ? end : o.qs?.since ? Number(String(o.qs.since).replace(/^evt_/, '')) : 0;
			const after = o.qs?.occurred_after ? Date.parse(o.qs.occurred_after) : null;
			const rows = db.events
				.filter((e) => e.id > since && (!o.qs?.event_type || e.event === o.qs.event_type) && (after === null || Date.parse(e.occurred_at) > after))
				.sort((a, b) => a.id - b.id);
			const limit = Math.min(o.qs?.limit ?? 100, pageSize);
			const out = rows.slice(0, limit);
			const resume = after !== null && !o.qs?.since ? end : since;
			return { data: out, meta: { next_cursor: out.length ? out[out.length - 1].cursor : cursor(resume), has_more: rows.length > limit, limit } };
		},
	};
}
const run = (db, staticData, params = {}, extra = {}, pageSize) =>
	context({ staticData, params: { event: 'opened', ...params }, routes: { ...feed(db, pageSize), ...extra } });

test('it is a polling trigger with no webhook, in the package, and the key needs events:read', () => {
	const d = node.description;
	assert.equal(d.polling, true);
	assert.equal(d.displayName, '12happy Incident Trigger');
	assert.equal(d.webhooks, undefined);
	assert.deepEqual(d.credentials.map((c) => c.name), ['twelveHappyApi']);
	assert.ok(pkg.n8n.nodes.includes('dist/nodes/TwelveHappyIncidentTrigger/TwelveHappyIncidentTrigger.node.js'));
	const notice = d.properties.find((p) => p.name === 'notice').displayName;
	assert.match(notice, /events:read/);
	assert.match(notice, /monitors:read or incidents:read/);
	assert.match(notice, /For automation tools/);
	assert.match(notice, /Organization ID/);
});

test('it asks the feed for one event type, a page of 1000, and resumes after the cursor', async () => {
	const db = { events: [ev('incident.opened'), ev('incident.closed')] };
	const staticData = {};
	const first = run(db, staticData);
	await poll(first);
	assert.equal(first.calls[0].url, `${API}/organizations/me/events`);
	assert.deepEqual(first.calls[0].qs, { event_type: 'incident.opened', limit: 1000, since: 'latest' }, 'the first poll starts from now');

	const saved = staticData.cursor;
	const second = run(db, staticData, { event: 'resolved' });
	await poll(second);
	assert.equal(second.calls[0].qs.event_type, 'incident.closed');
	assert.equal(second.calls[0].qs.since, saved, 'the saved cursor is sent back as since');
	assert.match(saved, /^evt_\d{19}$/);
});

test('the first poll on "now" returns nothing, remembers the end of the feed, and later polls return only what is new', async () => {
	const db = { events: [ev('incident.opened'), ev('incident.opened'), ev('incident.closed')] };
	const staticData = {};
	assert.equal(await poll(run(db, staticData)), null);
	assert.equal(staticData.cursor, db.events[2].cursor, 'the end of the feed, whatever the type of its last event');
	assert.equal(await poll(run(db, staticData)), null, 'nothing new');

	db.events.push(ev('incident.opened'));
	assert.deepEqual(ids(await poll(run(db, staticData))), [db.events[3].id]);
	assert.equal(await poll(run(db, staticData)), null, 'and not again');
});

test('with an empty feed the first poll stores the start, and the first event after it comes', async () => {
	const db = { events: [] };
	const staticData = {};
	assert.equal(await poll(run(db, staticData)), null);
	assert.equal(staticData.cursor, cursor(0));
	db.events.push(ev('incident.opened'));
	assert.equal(ids(await poll(run(db, staticData))).length, 1);
});

test('each event comes once, oldest first; Resolved reads only closes', async () => {
	const db = { events: [] };
	const so = {};
	const sr = {};
	await poll(run(db, so));
	await poll(run(db, sr, { event: 'resolved' }));

	db.events.push(ev('incident.opened'), ev('incident.opened'), ev('incident.closed'), ev('monitor.degraded'), ev('incident.opened'));
	const opened = ids(await poll(run(db, so)));
	assert.deepEqual(opened, db.events.filter((e) => e.event === 'incident.opened').map((e) => e.id));
	assert.deepEqual(opened, [...opened].sort((a, b) => a - b));
	assert.deepEqual(ids(await poll(run(db, sr, { event: 'resolved' }))), [db.events[2].id]);
	assert.equal(await poll(run(db, so)), null);
});

test('an incident the engine backdates is recorded later with an earlier time and still comes once', async () => {
	const db = { events: [ev('incident.opened', { occurred_at: t(30) })] };
	const staticData = {};
	await poll(run(db, staticData));

	// Recorded after the poll, but dated before the newest thing the poll saw (the engine backdates to when trouble began).
	db.events.push(ev('incident.opened', { occurred_at: t(5) }));
	const out = await poll(run(db, staticData));
	assert.deepEqual(ids(out), [db.events[1].id]);
	assert.equal(out[0][0].json.occurred_at, t(5));
	assert.equal(await poll(run(db, staticData)), null);

	// The same for a resolution.
	const sr = {};
	await poll(run(db, sr, { event: 'resolved' }));
	db.events.push(ev('incident.closed', { occurred_at: t(1) }));
	assert.deepEqual(ids(await poll(run(db, sr, { event: 'resolved' }))), [db.events[2].id]);
	assert.equal(await poll(run(db, sr, { event: 'resolved' })), null);
});

test('a simulated feed: 200 events recorded between polls in a scrambled time order, none lost, none twice', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData));
	const seen = [];
	let seed = 7;
	const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	for (let round = 0; round < 20; round++) {
		for (let i = 0; i < 10; i++) db.events.push(ev(rnd() < 0.5 ? 'incident.opened' : 'incident.closed', { occurred_at: t(Math.floor(rnd() * 59)) }));
		for (const [event, key] of [['opened', 'o'], ['resolved', 'r']]) {
			staticData[key] ??= null;
		}
		const out = ids(await poll(run(db, staticData)));
		if (out) seen.push(...out);
	}
	const expected = db.events.filter((e) => e.event === 'incident.opened').map((e) => e.id);
	assert.deepEqual(seen, expected, 'every opened event once, in order');
});

test('more than a page: the walk follows has_more within a poll', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData, {}, {}, 2));
	for (let i = 0; i < 7; i++) db.events.push(ev('incident.opened'));
	const out = ids(await poll(run(db, staticData, {}, {}, 2)));
	assert.deepEqual(out, db.events.map((e) => e.id));
});

test('past the page cap the cursor is saved and the next poll goes on, with nothing lost or doubled', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData, {}, {}, 1));
	for (let i = 0; i < 150; i++) db.events.push(ev('incident.opened'));

	const first = ids(await poll(run(db, staticData, {}, {}, 1)));
	assert.equal(first.length, 100, 'the cap: 100 pages');
	const second = ids(await poll(run(db, staticData, {}, {}, 1)));
	assert.equal(second.length, 50);
	assert.deepEqual([...first, ...second], db.events.map((e) => e.id));
});

test('the first poll on "now" never walks the history: one request, however many old events there are', async () => {
	const db = { events: Array.from({ length: 150 }, () => ev('incident.opened')) };
	const staticData = {};
	const first = run(db, staticData, {}, {}, 1);
	assert.equal(await poll(first), null);
	assert.equal(first.calls.length, 1);
	assert.equal(staticData.cursor, db.events[149].cursor);

	db.events.push(ev('incident.opened'));
	assert.deepEqual(ids(await poll(run(db, staticData, {}, {}, 1))), [db.events[150].id]);
});

test('Start From 24 hours ago returns the events of the last day on the first poll, and only the new afterwards', async () => {
	const recent = new Date(Date.now() - 3600 * 1000).toISOString();
	const old = new Date(Date.now() - 3 * 86400 * 1000).toISOString();
	const db = { events: [ev('incident.opened', { occurred_at: old }), ev('incident.opened', { occurred_at: recent })] };
	const staticData = {};
	const params = { options: { startFrom: '24h' } };
	const first = run(db, staticData, params);
	assert.deepEqual(ids(await poll(first)), [db.events[1].id]);
	// The first request asks only for the last day, by time, from no cursor.
	assert.equal(first.calls[0].qs.since, undefined);
	assert.ok(Math.abs(Date.parse(first.calls[0].qs.occurred_after) - (Date.now() - 86400000)) < 60000);
	assert.equal(await poll(run(db, staticData, params)), null);
	db.events.push(ev('incident.opened'));
	assert.deepEqual(ids(await poll(run(db, staticData, params))), [db.events[2].id]);
});

test('Start From 24 hours ago on a quiet day still saves where the feed ends, so the next poll does not start over', async () => {
	const db = { events: [ev('incident.opened', { occurred_at: new Date(Date.now() - 3 * 86400 * 1000).toISOString() })] };
	const staticData = {};
	const params = { options: { startFrom: '24h' } };
	assert.equal(await poll(run(db, staticData, params)), null);
	assert.equal(staticData.cursor, db.events[0].cursor);
	const next = run(db, staticData, params);
	assert.equal(await poll(next), null);
	assert.equal(next.calls[0].qs.occurred_after, undefined, 'only the first poll asks for the last day');
	assert.equal(next.calls[0].qs.since, db.events[0].cursor);
});

test('the item is flat, and the monitor and the incident come from the event itself: one request, no monitors list', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData, { event: 'resolved' }));
	db.events.push(ev('incident.closed', { id: 50, incident_id: 'inc-a', monitor_id: 'mon-a', monitor: { name: 'Shop', target: 'https://shop.example.com', check_type: 'http' } }));

	const ctx = run(db, staticData, { event: 'resolved' });
	const out = await poll(ctx);
	assert.deepEqual(out[0][0].json, {
		event: 'incident.closed', event_id: 50, cursor: cursor(50), occurred_at: t(50), organization_id: 'o1', incident_id: 'inc-a', monitor_id: 'mon-a',
		monitor_name: 'Shop', monitor_target: 'https://shop.example.com', monitor_type: 'http',
		opened_at: '2026-12-16T09:00:00+00:00', closed_at: '2026-12-16T09:30:00+00:00', duration_seconds: 1800,
		severity: 'down', status: 'up', cause: 'timeout', cause_detail: 'No answer', confirming_regions: ['ams', 'nyc'], is_flapping: false,
	});
	assert.equal(ctx.calls.every((c) => c.url.endsWith('/events')), true, 'nothing but the feed was read');
});

test('a key with only events:read gets the name and the type, and the address is null; an open incident has no close', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData));
	db.events.push(ev('incident.opened', { monitor: { name: 'Shop', target: null, check_type: 'http' }, incident: { opened_at: '2026-12-16T09:00:00+00:00', closed_at: null } }));
	const item = (await poll(run(db, staticData)))[0][0].json;
	assert.equal(item.monitor_name, 'Shop');
	assert.equal(item.monitor_target, null);
	assert.equal(item.monitor_type, 'http');
	assert.equal(item.closed_at, null);
	assert.equal(item.duration_seconds, null);
});

test('an event without a monitor (a maintenance window) and without an incident comes with nulls', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData));
	db.events.push(ev('incident.opened', { monitor_id: null, incident_id: null, monitor: null, incident: null }));
	const item = (await poll(run(db, staticData)))[0][0].json;
	assert.equal(item.monitor_id, null);
	assert.equal(item.monitor_name, null);
	assert.equal(item.monitor_target, null);
	assert.equal(item.monitor_type, null);
	assert.equal(item.opened_at, null);
	assert.equal(item.duration_seconds, null);
});

test('a 429 returns nothing and loses nothing: the next poll gets what the failed one would have', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData));
	const before = JSON.stringify(staticData);
	db.events.push(ev('incident.opened'));

	const limited = context({ staticData, params: { event: 'opened' }, routes: { [EVENTS]: new FakeApiError(429, { detail: 'Too many requests.' }) } });
	assert.equal(await poll(limited), null);
	assert.equal(JSON.stringify(staticData), before, 'cursor untouched');
	assert.deepEqual(ids(await poll(run(db, staticData))), [db.events[0].id]);
});

test('a 429 on the second page of a walk loses none of the first page', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData, {}, {}, 1));
	for (let i = 0; i < 3; i++) db.events.push(ev('incident.opened'));
	let calls = 0;
	const base = feed(db, 1)[EVENTS];
	const flaky = context({ staticData, params: { event: 'opened' }, routes: { [EVENTS]: (o) => { if (++calls === 2) throw new FakeApiError(429, {}); return base(o); } } });
	assert.equal(await poll(flaky), null);
	assert.deepEqual(ids(await poll(run(db, staticData, {}, {}, 1))), db.events.map((e) => e.id));
});

test('a 401 and a 403 are clear errors naming events:read, and the key is in none of it', async () => {
	const key = 'SECRET-KEY-VALUE-123';
	const refuse = (status) => context({
		staticData: { cursor: cursor(1) },
		params: { event: 'opened' },
		credentials: { apiKey: key },
		routes: { [EVENTS]: Object.assign(new FakeApiError(status, { detail: 'Nope.' }), { config: { headers: { Authorization: `Bearer ${key}` } } }) },
	});

	for (const [status, text] of [[401, 'refused the API key'], [403, 'events:read']]) {
		const error = await poll(refuse(status)).then(() => null, (e) => e);
		assert.ok(error, `${status} throws`);
		assert.match(error.message, new RegExp(text));
		assert.equal(JSON.stringify([error.message, error.description]).includes(key), false);
	}
});

test('a failed poll leaves the cursor as it was, so nothing is skipped', async () => {
	const db = { events: [] };
	const staticData = {};
	await poll(run(db, staticData));
	db.events.push(ev('incident.opened'));
	const before = JSON.stringify(staticData);
	const broken = context({ staticData, params: { event: 'opened' }, routes: { [EVENTS]: new FakeApiError(500, { detail: 'Boom.' }) } });
	await assert.rejects(poll(broken));
	assert.equal(JSON.stringify(staticData), before);
	assert.deepEqual(ids(await poll(run(db, staticData))), [db.events[0].id]);
});

test('an Organization ID in the credential reads that client account\'s feed, not the key\'s own, and the cursor is that feed\'s', async () => {
	const clientDb = { events: [ev('incident.opened', { id: 900 })] };
	const ownDb = { events: [ev('incident.opened', { id: 901 })] };
	const routes = { ...feed(ownDb), ...feed(clientDb, Infinity, '0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff') };
	const staticData = {};
	const credentials = { organization: '0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff' };
	const first = context({ staticData, params: { event: 'opened' }, credentials, routes });
	assert.equal(await poll(first), null);
	assert.equal(first.calls[0].url, `${API}/organizations/0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff/events`);
	assert.equal(staticData.cursor, clientDb.events[0].cursor);

	clientDb.events.push(ev('incident.opened', { id: 905, organization_id: '0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff' }));
	ownDb.events.push(ev('incident.opened', { id: 906 }));
	const out = await poll(context({ staticData, params: { event: 'opened' }, credentials, routes }));
	assert.deepEqual(ids(out), [905], 'only the client account\'s event');
	assert.equal(out[0][0].json.organization_id, '0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff');
});

test('an Organization ID that is not "me" or an organization id is refused before any request: "..", a path, a query', async () => {
	for (const bad of ['..', '../x', 'me/monitors?x=', 'a/b c', 'client-1', '%2e%2e', '.']) {
		const ctx = context({ staticData: {}, params: { event: 'opened' }, credentials: { organization: bad }, routes: {} });
		const error = await poll(ctx).then(() => null, (e) => e);
		assert.ok(error, `${bad} is refused`);
		assert.match(error.message, /not an organization ID/, bad);
		assert.equal(ctx.calls.length, 0, `${bad}: nothing was requested`);
	}

	// "me", empty and a UUID (any case, with spaces around it) are fine.
	for (const [value, path] of [['', 'me'], ['  ', 'me'], ['me', 'me'], ['ME', 'me'], ['0194F2C0-AAAA-7BBB-8CCC-DDDDEEEEFFFF  ', '0194F2C0-AAAA-7BBB-8CCC-DDDDEEEEFFFF']]) {
		const ctx = context({ staticData: {}, params: { event: 'opened' }, credentials: { organization: value }, routes: { [eventsOf(path)]: { data: [], meta: { next_cursor: cursor(0), has_more: false } } } });
		await poll(ctx);
		assert.equal(ctx.calls[0].url, `${API}/organizations/${path}/events`, JSON.stringify(value));
	}
});

test('testing the node in the editor returns the newest event of the kind and keeps no state', async () => {
	const db = { events: [ev('incident.opened'), ev('incident.closed'), ev('incident.opened')] };
	const state = {};
	const out = await poll(context({ staticData: state, mode: 'manual', params: { event: 'opened' }, routes: feed(db) }));
	assert.deepEqual(ids(out), [db.events[2].id]);
	assert.deepEqual(state, {});
	assert.deepEqual(ids(await poll(context({ staticData: {}, mode: 'manual', params: { event: 'resolved' }, routes: feed(db) }))), [db.events[1].id]);
	assert.equal(await poll(context({ staticData: {}, mode: 'manual', params: { event: 'opened' }, routes: feed({ events: [] }) })), null);
});
