/**
 * The package version, for the User-Agent every request carries ("12happy-n8n/<version>"): the 12happy API counts
 * that prefix to see how much n8n is used. A constant, not a read of package.json: a verified node may not touch
 * the file system. test/useragent.test.js fails if this and package.json differ.
 */
export const VERSION = '0.2.0';

export const USER_AGENT = `12happy-n8n/${VERSION}`;
