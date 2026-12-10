# Changelog

## 0.1.1

- Published from GitHub Actions with npm provenance (trusted publishing), as n8n's Creator Portal requires for verified nodes.
- The package no longer ships TypeScript's build cache (dist/tsconfig.tsbuildinfo).

## 0.1.0

- First release.
- **12happy** node: monitors (create, get, get many, pause, resume, delete) and maintenance windows (create).
- **12happy Trigger** node: starts a workflow on 12happy alerts (down, back up, degraded, SSL and domain expiry, and more) through a signed webhook channel it creates and removes itself.
