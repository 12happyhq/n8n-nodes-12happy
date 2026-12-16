# Changelog

## 0.2.0

- **12happy Incident Trigger**, new: a polling trigger that starts a workflow when an incident opens or is resolved. It works on every plan (the API key needs `incidents:read`), needs no public URL, returns each incident once and oldest first, skips incidents inside a maintenance window, and survives rate limits. *Incident Resolved* also returns outages that opened and closed between two checks; *New Incident* returns slow (degraded) incidents as well as down ones, and the `severity` field says which. The webhook **12happy Trigger** stays as it is, for instant alerts on Pro and Agency.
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
