# @12happy/n8n-nodes-12happy

<a href="https://www.producthunt.com/posts/12happy?utm_source=badge-featured&utm_medium=badge&ref=github-readme" target="_blank"><img src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1359880&theme=light" alt="12happy - Featured on Product Hunt" width="250" height="54" /></a>

n8n community nodes for [12happy](https://www.12hpy.com/), uptime monitoring for websites, APIs, servers and SSL certificates, and visual monitoring for web pages.

- **12happy**: create, list, pause and resume monitors, and open maintenance windows around a deploy.
- **12happy Trigger**: start a workflow the moment a monitor goes down, comes back up, or raises another alert (a webhook, on the Pro and Agency plans).
- **12happy Incident Trigger**: start a workflow when an incident opens or is resolved, by checking at an interval you choose. It works on every plan, including Free, and needs no public URL.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Trigger](#trigger) · [Incident Trigger](#incident-trigger) · [Compatibility](#compatibility) · [Resources](#resources)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation and install `@12happy/n8n-nodes-12happy`.

On self-hosted n8n, if **Instance settings > Community nodes** shows no **Install** button, set `N8N_UNVERIFIED_PACKAGES_ENABLED=true` and restart n8n. It defaults to `false`, and per the [n8n environment variable docs](https://docs.n8n.io/hosting/configuration/environment-variables/nodes/) it "controls whether to enable the installation and use of unverified community nodes from an NPM registry". n8n Cloud installs only verified community nodes.

## Credentials

1. Sign in to the 12happy console at [app.12hpy.com](https://app.12hpy.com) ([a free account](https://www.12hpy.com/free-uptime-monitoring) works).
2. Open **API keys** and create a key.
   - To read monitors, the key needs `monitors:read`.
   - To create, pause and resume monitors and open maintenance windows, it needs `monitors:write`.
   - For the **12happy Trigger** (webhook), it needs `channels:write`.
   - For the **12happy Incident Trigger** (polling), it needs `events:read`, plus `monitors:read` or `incidents:read` for the monitor's address (without one of them the address is empty).
   - The quickest way to get all of that: create the key with the console's **For automation tools** button. A key that already exists cannot be given a scope afterwards: for the Incident Trigger make a new key and put it in the credential (on the Free plan, which has one key, revoke the old one first).
3. In n8n, create a **12happy API** credential and paste the key.

**Organization ID** is optional, and is either empty, `me` or an organization's ID (a UUID like `0194f2c0-aaaa-7bbb-8ccc-ddddeeeeffff`): anything else is refused with a clear message. Leave it empty to work in your own account. On the Agency plan, enter a client organization's ID to manage that client's monitors, and to read that client's events with the Incident Trigger.

## Operations

**Monitor**

| Operation | What it does |
|---|---|
| Create | Start watching a URL, hostname or `host:port`. Optional: name, check type (HTTP, keyword, ping, TCP port, DNS, SSL certificate), interval, keyword, expected status codes. The first check runs right away. |
| Get | One monitor and its current status. |
| Get Many | All monitors, or up to a limit, optionally only those that are down, degraded, paused, unknown or up. |
| Pause | Stop checks and alerts. The history is kept. |
| Resume | Start checking a paused monitor again. |
| Delete | Delete a monitor and its history. |

**Maintenance Window**

| Operation | What it does |
|---|---|
| Create | Silence alerts (or stop checks) for a number of minutes, starting now or at a set time. It covers every monitor, or the monitor IDs you list. Use it at the start of a deploy workflow. |

**Simplify** (on by default) returns each monitor's ID, name, check type, target, status, interval and last check time. Turn it off to get the full record.

Your plan decides the check types and the shortest interval: Free checks every 5 minutes, Pro every 30 seconds, Agency every 15 seconds. The API's own message is shown when a request goes over the plan.

## Trigger

**12happy Trigger** starts the workflow when 12happy sends an alert.

- **Events:** pick which alerts start the workflow. By default it listens for *Incident Opened (Down)* and *Incident Closed (Back Up)*; leave the list empty for every alert. The options also cover degraded, flapping, acknowledged, SSL certificate and domain expiry, DNS changes, visual changes and maintenance.
- **Visual changes:** choose *Visual Changed*, *Visual Blank* or *Visual Restored* to start a workflow from a [visual monitor](https://www.12hpy.com/visual-monitoring) (Pro and Agency). It takes screenshots of a page on a schedule, compares them with a reference screenshot, and alerts you when the page is blank or changed more than the limit you set. Create it in the 12happy console: the **12happy** node can list, pause, resume and delete visual monitors, but not create them.
- **Monitors** (under Additional Options): pick the monitors that alert the workflow. Leave it empty for every monitor in the account when the workflow is activated. A monitor added later is not included until the workflow is deactivated and activated again, or until you route it to the channel in 12happy.

How it works:

- **Activation** creates a webhook alert channel in 12happy, named `n8n: <workflow name>`. It points at the workflow's webhook URL and has a random signing secret.
- **Deactivation** deletes that channel.
- **Every delivery is verified.** The HMAC-SHA256 signature in `X-Signature` must match, and the `X-Timestamp` must be less than five minutes old. Anything else gets a 401 and starts nothing.
- **Listen for test event** creates a channel that no monitor alerts, and asks 12happy to send its sample alert. The sample has `"test": true`, so it passes any event filter.

Requirements:

- Webhook alert channels are on the 12happy **Pro and Agency** plans.
- 12happy must be able to reach the n8n webhook URL from the internet. n8n Cloud works as it is; a self-hosted instance needs a public URL, and 12happy refuses private and local addresses.

Each item has the fields 12happy sends:

```json
{
  "event": "incident.opened",
  "event_id": 1234,
  "monitor_id": "9b1d7c2e-…",
  "monitor": "shop.example.com",
  "title": "shop.example.com — DOWN",
  "summary": "Confirmed from ams and nyc (2 of 2 locations, 2 required). …",
  "data": { "status": "down", "severity": "down", "cause": "timeout", "confirming_regions": ["ams", "nyc"] }
}
```

## Incident Trigger

**12happy Incident Trigger** checks 12happy at the interval set under **Poll Times** and starts the workflow for each new event. Use it when you are on the Free plan, or when n8n cannot be reached from the internet. For instant alerts on the Pro and Agency plans, use the [12happy Trigger](#trigger) instead; the two can run side by side.

It reads the account's event feed (`GET /v1/organizations/{id}/events`), the same list 12happy's webhooks are made from, so nothing is lost when n8n is off, busy or slow: it carries on from where it stopped, in order.

- **Trigger On:** *New Incident (Opened)*, when a monitor goes down (the `incident.opened` event), or *Incident Resolved (Back Up)*, when it recovers (`incident.closed`, from down or from slow). A slow monitor opening as *degraded* is a different event (`monitor.degraded`) and is not returned. An incident inside a maintenance window raises no event, so it is never returned.
- **Start From** (under Additional Options): *Now* (the default) returns only events after the workflow is activated (the first check asks the feed for `since=latest`, so a long history is never read). *24 Hours Ago* also returns the events of the last 24 hours on the first check (`occurred_after`).
- Each event comes once, oldest first. If 12happy is busy (HTTP 429) the check is skipped and the next one catches up; nothing is lost.
- **Test step** returns the newest event of the chosen kind, so the next nodes have something to work with.
- The key needs the `events:read` scope, plus `monitors:read` or `incidents:read` to get each monitor's address: without one of them `monitor_target` is `null`. The monitor's name and type, and the incident's times, come with every event. The console's **For automation tools** key has all of it; a key made before this was added needs replacing.
- It reads the account the API key belongs to, or, when **Organization ID** is set in the credential (an agency with a client organization's ID), that client's account, and only that account's events. The saved place in the feed belongs to the workflow, so give each client its own workflow or its own credential.
- An event with no monitor (a maintenance window for the whole account) has `null` for the monitor's fields, and one with no incident (a certificate, DNS or domain event) for the incident's times.

Each item is one event:

```json
{
  "event": "incident.opened",
  "event_id": 4821,
  "cursor": "evt_0000000000000004821",
  "occurred_at": "2026-12-16T12:00:00+00:00",
  "incident_id": "5f0c…",
  "monitor_id": "9b1d7c2e-…",
  "organization_id": "0b8f…",
  "monitor_name": "Shop",
  "monitor_target": "https://shop.example.com",
  "monitor_type": "http",
  "opened_at": "2026-12-16T12:00:00+00:00",
  "closed_at": null,
  "duration_seconds": null,
  "severity": "down",
  "status": "down",
  "cause": "timeout",
  "cause_detail": "No answer from 2 of 2 locations",
  "confirming_regions": ["ams", "nyc"],
  "is_flapping": false
}
```

`occurred_at` is when the trouble began, which can be earlier than the time 12happy recorded the event; the feed is ordered by when it was recorded, so no event is missed.

## Compatibility

Built with `@n8n/node-cli` 1.6 against `n8n-workflow` 3.6. No runtime dependencies. Every request to the 12happy API sends `User-Agent: 12happy-n8n/<version>`, so 12happy can see how much n8n is used; the API key is sent only to `be.12hpy.com`.

## Resources

- [12happy API reference](https://be.12hpy.com/docs/api)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- Support: support@12hpy.com

## License

[MIT](LICENSE)
