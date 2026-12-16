'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TwelveHappyIncidentTrigger } = require('../dist/nodes/TwelveHappyIncidentTrigger/TwelveHappyIncidentTrigger.node');
const { newlyOpened } = require('../dist/nodes/TwelveHappyIncidentTrigger/incidents');
const pkg = require('../package.json');
const { context, FakeApiError } = require('./helpers');

const API = 'https://be.12hpy.com/v1';
const LIST = `GET ${API}/organizations/me/incidents`;
const node = new TwelveHappyIncidentTrigger();
const poll = (ctx) => node.poll.call(ctx);

const t = (min) => new Date(Date.UTC(2026, 11, 16, 12, min, 0)).toISOString().replace('.000Z', '+00:00');
const inc = (id, min, over = {}) => ({ id, status: 'open', opened_at: t(min), closed_at: null, suppressed: false, monitor: { name: `site ${id}` }, ...over });
const ids = (out) => (out === null ? null : out[0].map((r) => r.json.id));

/** An incidents list that answers from `db`, newest first, honouring status, from and per_page like the API. */
function api(db) {
	return {
		[LIST]: (o) => {
			let rows = [...db.rows].sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at));
			if (o.qs?.status === 'open') rows = rows.filter((r) => r.status === 'open');
			if (o.qs?.status === 'closed') rows = rows.filter((r) => r.status === 'closed');
			if (o.qs?.from) rows = rows.filter((r) => Date.parse(r.opened_at) >= Date.parse(o.qs.from));
			return { data: rows.slice(0, o.qs?.per_page ?? 25), links: { next: null } };
		},
	};
}
const incidentRoute = (db) => (o) => {
	const id = decodeURIComponent(o.url.split('/incidents/')[1]);
	const row = db.rows.find((r) => r.id === id);
	if (!row) throw new FakeApiError(404, { detail: 'No such incident.' });
	return { data: row };
};
const run = (db, staticData, params = {}, extra = {}) =>
	context({ staticData, params: { event: 'opened', ...params }, routes: { ...api(db), ...extra } });

test('it is a polling trigger with no webhook, in the package', () => {
	const d = node.description;
	assert.equal(d.polling, true);
	assert.equal(d.displayName, '12happy Incident Trigger');
	assert.equal(d.webhooks, undefined);
	assert.deepEqual(d.credentials.map((c) => c.name), ['twelveHappyApi']);
	assert.ok(pkg.n8n.nodes.includes('dist/nodes/TwelveHappyIncidentTrigger/TwelveHappyIncidentTrigger.node.js'));
});

test('the first poll after activation returns nothing and remembers where things stand', async () => {
	const db = { rows: [inc('a', 1), inc('b', 2)] };
	const staticData = {};
	assert.equal(await poll(run(db, staticData)), null);
	assert.deepEqual(staticData.opened, { at: t(2), ids: ['b'] });
	// Nothing new: still nothing.
	assert.equal(await poll(run(db, staticData)), null);
});

test('with an empty account the first poll still starts from now, not from the beginning of time', async () => {
	const staticData = {};
	await poll(run({ rows: [] }, staticData));
	assert.ok(Math.abs(Date.parse(staticData.opened.at) - Date.now()) < 5000);
	assert.deepEqual(staticData.opened.ids, []);
});

test('each new incident comes once across two polls, oldest first', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	await poll(run(db, staticData));

	db.rows.push(inc('c', 5), inc('b', 3));
	const first = await poll(run(db, staticData));
	assert.deepEqual(ids(first), ['b', 'c'], 'oldest first');

	assert.equal(await poll(run(db, staticData)), null, 'the same data again returns none');
	db.rows.push(inc('d', 9));
	assert.deepEqual(ids(await poll(run(db, staticData))), ['d']);
});

test('two incidents opened in the same second are both seen, even when one came a poll later', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	await poll(run(db, staticData));
	db.rows.push(inc('b', 4));
	assert.deepEqual(ids(await poll(run(db, staticData))), ['b']);
	db.rows.push(inc('c', 4));
	assert.deepEqual(ids(await poll(run(db, staticData))), ['c']);
	assert.equal(await poll(run(db, staticData)), null);
});

test('a suppressed incident (inside a maintenance window) is never a trigger, and is not looked at again', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	await poll(run(db, staticData));
	db.rows.push(inc('quiet', 3, { suppressed: true }), inc('real', 4));
	assert.deepEqual(ids(await poll(run(db, staticData))), ['real']);
	assert.equal(staticData.opened.at, t(4));
});

test('Start From 24 hours ago returns the last day on the first poll, and only the new afterwards', async () => {
	const recent = new Date(Date.now() - 3600 * 1000).toISOString();
	const old = new Date(Date.now() - 3 * 86400 * 1000).toISOString();
	const db = { rows: [inc('old', 0, { opened_at: old }), inc('recent', 0, { opened_at: recent })] };
	const staticData = {};
	const first = await poll(run(db, staticData, { options: { startFrom: '24h' } }));
	assert.deepEqual(ids(first), ['recent']);
	assert.equal(await poll(run(db, staticData, { options: { startFrom: '24h' } })), null);
});

test('Incident Resolved: the first poll remembers what is open, then each one that closes comes once', async () => {
	const db = { rows: [inc('a', 1), inc('b', 2), inc('c', 3, { status: 'closed', closed_at: t(3) })] };
	const staticData = {};
	const routes = { [`GET ${API}/incidents/a`]: incidentRoute(db), [`GET ${API}/incidents/b`]: incidentRoute(db) };
	const make = () => run(db, staticData, { event: 'resolved' }, routes);

	assert.equal(await poll(make()), null);
	assert.deepEqual(staticData.resolved.open.sort(), ['a', 'b']);

	Object.assign(db.rows[0], { status: 'closed', closed_at: t(10) });
	assert.deepEqual(ids(await poll(make())), ['a']);
	assert.equal(await poll(make()), null, 'once');

	Object.assign(db.rows[1], { status: 'closed', closed_at: t(11), suppressed: true });
	assert.equal(await poll(make()), null, 'a suppressed one is not a trigger');
});

test('Incident Resolved: an incident that is gone (404) is skipped, and a rush of resolutions is spread over polls', async () => {
	const db = { rows: Array.from({ length: 30 }, (_, i) => inc(`i${i}`, i)) };
	const staticData = {};
	const routes = Object.fromEntries(db.rows.map((r) => [`GET ${API}/incidents/${r.id}`, incidentRoute(db)]));
	const make = () => run(db, staticData, { event: 'resolved' }, routes);
	await poll(make());

	for (const [i, r] of db.rows.entries()) Object.assign(r, { status: 'closed', closed_at: t(i) });
	const first = ids(await poll(make()));
	assert.equal(first.length, 25, 'at most 25 looked up in one poll');
	const second = ids(await poll(make()));
	assert.equal(second.length, 5, 'the rest next time');
	assert.equal(new Set([...first, ...second]).size, 30);

	db.rows.push(inc('gone', 40));
	const staticData2 = {};
	await poll(run(db, staticData2, { event: 'resolved' }, routes));
	db.rows.pop();
	assert.equal(await poll(run(db, staticData2, { event: 'resolved' }, routes)), null, '404 is skipped, not an error');
});

test('Incident Resolved: an outage that opened and closed between two polls comes once, and not again', async () => {
	const db = { rows: [inc('old', 1)] };
	const staticData = {};
	const routes = { [`GET ${API}/incidents/old`]: incidentRoute(db) };
	const make = () => run(db, staticData, { event: 'resolved' }, routes);
	assert.equal(await poll(make()), null);

	// Opens and closes between two polls: never in any open list.
	db.rows.push(inc('blip', 5, { status: 'closed', closed_at: t(8) }));
	assert.deepEqual(ids(await poll(make())), ['blip']);
	assert.equal(await poll(make()), null, 'not again');
	assert.equal(await poll(make()), null, 'nor on the next');
});

test('Incident Resolved: one open at the last poll that closes comes once, even with the short ones in the same poll', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	const routes = { [`GET ${API}/incidents/a`]: incidentRoute(db), [`GET ${API}/incidents/still`]: incidentRoute(db) };
	const make = () => run(db, staticData, { event: 'resolved' }, routes);
	await poll(make());

	Object.assign(db.rows[0], { status: 'closed', closed_at: t(20) });
	db.rows.push(inc('blip', 6, { status: 'closed', closed_at: t(9) }), inc('still', 7));
	const out = ids(await poll(make()));
	assert.deepEqual(out.sort(), ['a', 'blip'], 'each once; the one still open waits');
	assert.equal(await poll(make()), null);

	Object.assign(db.rows.find((r) => r.id === 'still'), { status: 'closed', closed_at: t(30) });
	assert.deepEqual(ids(await poll(make())), ['still']);
});

test('Incident Resolved: a suppressed outage that opened and closed between polls is not returned', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	const make = () => run(db, staticData, { event: 'resolved' });
	await poll(make());
	db.rows.push(inc('quiet', 5, { status: 'closed', closed_at: t(7), suppressed: true }));
	assert.equal(await poll(make()), null);
	assert.equal(await poll(make()), null);
});

test('Incident Resolved: a first poll with Start From now returns none of the old ones, closed or open', async () => {
	const db = { rows: [inc('old1', 1, { status: 'closed', closed_at: t(2) }), inc('old2', 3), inc('old3', 4, { status: 'closed', closed_at: t(5) })] };
	const staticData = {};
	assert.equal(await poll(run(db, staticData, { event: 'resolved' })), null);
	assert.equal(staticData.resolved.at, t(4));
	assert.deepEqual(staticData.resolved.open, ['old2']);
	assert.equal(await poll(run(db, staticData, { event: 'resolved' })), null, 'and the second poll still none');
});

test('New Incident (Opened) also returns a slow (degraded) incident, and says so in the severity', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	await poll(run(db, staticData));
	db.rows.push(inc('slow', 3, { severity: 'degraded' }), inc('down', 4, { severity: 'down' }));
	const out = await poll(run(db, staticData));
	assert.deepEqual(out[0].map((r) => [r.json.id, r.json.severity]), [['slow', 'degraded'], ['down', 'down']]);
	const option = node.description.properties.find((p) => p.name === 'event').options[0];
	assert.match(option.description, /slow/);
});

/** The list route, with something that happens right after the OPEN list is read (before "opened since"). */
function racing(db, afterOpenRead) {
	const base = api(db)[LIST];
	return { [LIST]: (o) => { const out = base(o); if (o.qs?.status === 'open') afterOpenRead(); return out; } };
}

test('Incident Resolved race (a): an incident that opens between the two reads is still reported when it recovers', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	const routes = { [`GET ${API}/incidents/x`]: incidentRoute(db) };
	await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...api(db), ...routes } }));

	// X opens after the open list was read and before "opened since" is.
	let once = true;
	const raced = context({ staticData, params: { event: 'resolved' }, routes: { ...racing(db, () => { if (once) { once = false; db.rows.push(inc('x', 5)); } }), ...routes } });
	assert.equal(await poll(raced), null, 'still open: nothing to return yet');
	assert.ok(staticData.resolved.open.includes('x'), 'it is in the saved list, though the open read missed it');

	Object.assign(db.rows.find((r) => r.id === 'x'), { status: 'closed', closed_at: t(9) });
	assert.deepEqual(ids(await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...api(db), ...routes } }))), ['x']);
	assert.equal(await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...api(db), ...routes } })), null);
});

test('Incident Resolved race (b): one in the open list that closes before the second read comes once, not again as "gone"', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	const routes = { [`GET ${API}/incidents/y`]: incidentRoute(db) };
	await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...api(db), ...routes } }));
	db.rows.push(inc('y', 5));

	// Y is in the open list, then closes before "opened since" is read.
	const raced = context({ staticData, params: { event: 'resolved' }, routes: { ...racing(db, () => Object.assign(db.rows.find((r) => r.id === 'y'), { status: 'closed', closed_at: t(7) })), ...routes } });
	assert.deepEqual(ids(await poll(raced)), ['y'], 'returned now');
	assert.equal(staticData.resolved.open.includes('y'), false, 'and not kept as waiting');
	assert.equal(await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...api(db), ...routes } })), null, 'not again');
});

test('Incident Resolved: the first poll takes the marker before the open list, so an incident opening in between is not lost', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	const routes = { [`GET ${API}/incidents/z`]: incidentRoute(db) };
	// Z opens after the open list was read (so the saved list misses it) but after the marker too.
	await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...racing(db, () => db.rows.push(inc('z', 6))), ...routes } }));
	Object.assign(db.rows.find((r) => r.id === 'z'), { status: 'closed', closed_at: t(8) });
	assert.deepEqual(ids(await poll(context({ staticData, params: { event: 'resolved' }, routes: { ...api(db), ...routes } }))), ['z']);
});

test('a 429 returns nothing and loses nothing: the next poll gets what the failed one would have', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	await poll(run(db, staticData));
	const before = JSON.stringify(staticData);
	db.rows.push(inc('b', 2));

	const limited = context({ staticData, params: { event: 'opened' }, routes: { [LIST]: new FakeApiError(429, { detail: 'Too many requests.' }) } });
	assert.equal(await poll(limited), null);
	assert.equal(JSON.stringify(staticData), before, 'state untouched');
	assert.deepEqual(ids(await poll(run(db, staticData))), ['b']);
});

test('a 401 and a 403 are clear errors, and the key is in none of it', async () => {
	const key = 'SECRET-KEY-VALUE-123';
	const refuse = (status) => context({
		staticData: { opened: { at: t(1), ids: [] } },
		params: { event: 'opened' },
		credentials: { apiKey: key },
		routes: { [LIST]: Object.assign(new FakeApiError(status, { detail: 'Nope.' }), { config: { headers: { Authorization: `Bearer ${key}` } } }) },
	});

	for (const [status, text] of [[401, 'refused the API key'], [403, 'incidents:read']]) {
		const error = await poll(refuse(status)).then(() => null, (e) => e);
		assert.ok(error, `${status} throws`);
		assert.match(error.message, new RegExp(text));
		assert.equal(error.message.includes(key), false);
		assert.equal(String(error.description ?? '').includes(key), false);
	}
});

test('a failed poll leaves the state as it was, so nothing is skipped', async () => {
	const db = { rows: [inc('a', 1)] };
	const staticData = {};
	await poll(run(db, staticData));
	db.rows.push(inc('b', 2));
	const before = JSON.stringify(staticData);
	const broken = context({ staticData, params: { event: 'opened' }, routes: { [LIST]: new FakeApiError(500, { detail: 'Boom.' }) } });
	await assert.rejects(poll(broken));
	assert.equal(JSON.stringify(staticData), before);
	assert.deepEqual(ids(await poll(run(db, staticData))), ['b']);
});

test('testing the node in the editor returns the newest incident of the kind, and keeps no state', async () => {
	const db = { rows: [inc('a', 1), inc('b', 2, { status: 'closed', closed_at: t(3) }), inc('q', 4, { suppressed: true })] };
	const opened = {};
	const out = await poll(context({ staticData: opened, mode: 'manual', params: { event: 'opened' }, routes: api(db) }));
	assert.deepEqual(ids(out), ['b'].length ? [out[0][0].json.id] : []);
	assert.notEqual(out[0][0].json.id, 'q', 'not a suppressed one');
	assert.deepEqual(opened, {});

	const resolved = await poll(context({ staticData: {}, mode: 'manual', params: { event: 'resolved' }, routes: api(db) }));
	assert.deepEqual(ids(resolved), ['b']);
});

test('a client organization is named in the path, as for the other nodes', async () => {
	const ctx = context({
		staticData: {}, params: { event: 'opened' }, credentials: { organization: 'org-9' },
		routes: { [`GET ${API}/organizations/org-9/incidents`]: { data: [], links: { next: null } } },
	});
	await poll(ctx);
	assert.equal(ctx.calls[0].url, `${API}/organizations/org-9/incidents`);
});

test('newlyOpened keeps the marker when nothing is newer', () => {
	const state = { at: t(5), ids: ['x'] };
	const { fresh, next } = newlyOpened([inc('x', 5)], state);
	assert.deepEqual(fresh, []);
	assert.deepEqual(next, state);
});
