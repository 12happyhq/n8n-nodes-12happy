# Changelog

## 0.2.0

- **12happy Incident Trigger**, new: a polling trigger that starts a workflow when an incident opens (a monitor goes down) or is resolved. It reads 12happy's event feed from a saved cursor, so no event is lost or repeated, even when n8n is off for days. It works on every plan (the API key needs `events:read`; add `monitors:read` for names), needs no public URL, returns each event once and oldest first, and survives rate limits. It reads the account of the key, or the client organization named by Organization ID (`GET /v1/organizations/{id}/events`). Each item carries the monitor's name, address and type and the incident's times from the event itself (the address needs `monitors:read` or `incidents:read` as well as `events:read`; the console's For automation tools key has them). The first check asks for `since=latest` (Now) or `occurred_after` (24 Hours Ago), so it never reads a long history. The webhook **12happy Trigger** stays as it is, for instant alerts on Pro and Agency.
- Every request to the 12happy API, the credential test included, now sends `User-Agent: 12happy-n8n/<version>`.

## 0.1.3

- **12happy Trigger**: the monitor picker moved into **Additional Options**, as n8n's community-node lint asks for optional fields. Workflows saved with 0.1.0–0.1.2 keep the monitors they chose: the old setting is still read when Additional Options names none.

## 0.1.2

- npm description and keywords only, so the package shows up in npm and n8n-node directory searches for uptime monitoring. No code changes; `status-page` dropped from keywords (the node does not manage status pages).

## 0.1.1

- Published from GitHub Actions with npm provenance (trusted publishing), as n8n's Creator Portal requires for verified nodes.
- The package no longer ships TypeScript's build cache (dist/tsconfig.tsbuildinfo).

## 0.1.0

- First release.
- **12happy** node: monitors (create, get, get many, pause, resume, delete) and maintenance windows (create).
- **12happy Trigger** node: starts a workflow on 12happy alerts (down, back up, degraded, SSL and domain expiry, and more) through a signed webhook channel it creates and removes itself.
