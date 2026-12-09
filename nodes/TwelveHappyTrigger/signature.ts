import { createHmac, timingSafeEqual } from 'crypto';

/** How old a delivery may be before it is refused as a possible replay. */
export const MAX_AGE_SECONDS = 300;

/**
 * 12happy signs every webhook delivery:
 *
 *   X-Signature = hex(hmac_sha256(secret, X-Timestamp + "." + raw body))
 *
 * over the exact bytes sent. A delivery is genuine when the signature matches
 * (compared in constant time) and the timestamp is recent.
 */
export function sign(secret: string, timestamp: string, body: Buffer | string): string {
	return createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest('hex');
}

export function verify(
	secret: string,
	timestamp: string | undefined,
	signature: string | undefined,
	body: Buffer | string,
	nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
	if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
	if (Math.abs(nowSeconds - parseInt(timestamp, 10)) > MAX_AGE_SECONDS) return false;

	const expected = Buffer.from(sign(secret, timestamp, body), 'utf8');
	const given = Buffer.from(signature, 'utf8');
	return expected.length === given.length && timingSafeEqual(expected, given);
}
