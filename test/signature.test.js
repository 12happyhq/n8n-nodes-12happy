'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sign, verify } = require('../dist/nodes/TwelveHappyTrigger/signature');

const SECRET = '0123456789abcdef0123456789abcdef';
const BODY = '{"event":"incident.opened","monitor":"api.example.com"}';
// Computed independently (Python hmac) from 12happy's documented rule:
// hex(hmac_sha256(secret, timestamp + "." + raw_body)).
const EXPECTED = 'b40a2b8ea62bdc9cba790239043e9071afb016fdf6e9f820b021613facbba4f4';

test('signs exactly as 12happy documents', () => {
	assert.equal(sign(SECRET, '1765300000', BODY), EXPECTED);
	assert.equal(sign(SECRET, '1765300000', Buffer.from(BODY)), EXPECTED);
});

test('a genuine, recent delivery passes', () => {
	assert.equal(verify(SECRET, '1765300000', EXPECTED, Buffer.from(BODY), 1765300100), true);
});

test('a changed body, a wrong secret, or a missing header fails', () => {
	assert.equal(verify(SECRET, '1765300000', EXPECTED, BODY + ' ', 1765300000), false);
	assert.equal(verify('another-secret-of-length-32-chars', '1765300000', EXPECTED, BODY, 1765300000), false);
	assert.equal(verify(SECRET, undefined, EXPECTED, BODY, 1765300000), false);
	assert.equal(verify(SECRET, '1765300000', undefined, BODY, 1765300000), false);
	assert.equal(verify(SECRET, '1765300000', 'short', BODY, 1765300000), false);
});

test('a delivery older (or newer) than five minutes is refused as a replay', () => {
	assert.equal(verify(SECRET, '1765300000', EXPECTED, BODY, 1765300301), false);
	assert.equal(verify(SECRET, '1765300000', EXPECTED, BODY, 1765299699), false);
	assert.equal(verify(SECRET, 'not-a-number', EXPECTED, BODY, 1765300000), false);
});
