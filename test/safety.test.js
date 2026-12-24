'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { apiRequest, apiRequestAll, withoutRequest } = require('../dist/nodes/TwelveHappy/GenericFunctions');
const { context, FakeApiError } = require('./helpers');

const API = 'https://be.12hpy.com/v1';
const KEY = 'SECRET-KEY-VALUE-987';

/** Every string anywhere in a value, own and hidden properties included, cycles guarded. */
function strings(value, seen = new Set(), out = []) {
	if (typeof value === 'string') out.push(value);
	if (value === null || typeof value !== 'object' || seen.has(value)) return out;
	seen.add(value);
	for (const k of Reflect.ownKeys(value)) {
		if (typeof k === 'string') out.push(k);
		let v;
		try { v = value[k]; } catch { continue; }
		strings(v, seen, out);
	}
	return out;
}

function leaky(status) {
	const config = { headers: { Authorization: `Bearer ${KEY}` }, url: `${API}/x` };
	const e = new FakeApiError(status, { detail: 'Something went wrong.' });
	e.config = config;
	e.request = { _header: `GET /v1/x HTTP/1.1\r\nAuthorization: Bearer ${KEY}\r\n`, headers: config.headers };
	e.response.config = config;
	e.response.request = e.request;
	e.cause = { message: 'socket', config };
	return e;
}

test('an error from the API reaches the user with its status and words, and with no field holding the key', async () => {
	for (const status of [400, 404, 422, 429, 500, 502]) {
		const ctx = context({ routes: { [`GET ${API}/organizations/me/monitors`]: leaky(status) }, credentials: { apiKey: KEY } });
		const error = await apiRequest.call(ctx, 'GET', '/organizations/me/monitors').then(() => null, (e) => e);
		assert.ok(error, `${status} throws`);
		assert.equal(String(error.httpCode), String(status));
		assert.ok(error.message && error.message !== 'The request to 12happy failed', `${status}: n8n words the message`);
		assert.match(String(error.description), /Something went wrong/);
		const all = strings(error);
		assert.equal(all.filter((s) => s.includes(KEY)).length, 0, `${status}: no field, nested ones included, holds the key`);
		assert.equal(all.filter((s) => /authorization/i.test(s)).length, 0, `${status}: not even the header's name`);
	}
});

test('withoutRequest keeps the message, the status and the problem body, and nothing else', () => {
	const safe = withoutRequest(leaky(500));
	assert.deepEqual(Object.keys(safe).sort(), ['httpCode', 'message', 'response']);
	assert.deepEqual(Object.keys(safe.response).sort(), ['data', 'status', 'statusText']);
	assert.equal(strings(safe).filter((s) => s.includes(KEY)).length, 0);
	// Odd input does not throw.
	assert.equal(withoutRequest(undefined).message, 'The request to 12happy failed');
	assert.equal(withoutRequest('boom').message, 'The request to 12happy failed');
});

test('a listing stops at an empty page, even one that carries a next link', async () => {
	const ctx = context({
		routes: {
			[`GET ${API}/organizations/me/monitors`]: { data: [{ id: 'a' }], links: { next: `${API}/organizations/me/monitors?cursor=2` } },
			[`GET ${API}/organizations/me/monitors?cursor=2`]: { data: [], links: { next: `${API}/organizations/me/monitors?cursor=2` } },
		},
	});
	const rows = await apiRequestAll.call(ctx, '/organizations/me/monitors');
	assert.deepEqual(rows.map((r) => r.id), ['a']);
	assert.equal(ctx.calls.length, 2, 'it did not loop');
});

test('a listing that never ends is cut at 100 pages', async () => {
	const ctx = context({
		routes: { [`GET ${API}/organizations/me/monitors`]: { data: [{ id: 'x' }], links: { next: `${API}/organizations/me/monitors` } } },
	});
	const rows = await apiRequestAll.call(ctx, '/organizations/me/monitors');
	assert.equal(ctx.calls.length, 100);
	assert.equal(rows.length, 100);
});
