# Sentinel Web on Vercel

**Review candidate.** The installed Sentinel remains the source of the M30
observation. This app is a separate, read-only presentation. Compass and the
local controls are outside this public projection. Migration of these source
files did not change an existing project or domain.

## Verified app root

| Vercel setting | Value |
| --- | --- |
| Source repository | Axodus/Sentinel |
| Vercel project | Confirm the authorized project binding before deployment. |
| Root Directory | `apps/sentinel-web` |
| Framework | Other |
| Node.js | 22.x |
| Install Command | Vercel npm default |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Browser entry | `/` or `/app` |
| Functions | `GET /api/state`, server-to-server `POST /api/publish` |

From the app root, run `npm run build && npm test`. The tests require Node 22
and no installed dependencies. They exercise the real request and response
handlers through ephemeral loopback HTTP, a simulated private Blob SDK, the
fixed publisher URL/methods, and browser rendering in an isolated DOM fixture.
The four assets match the sealed Watchdog Continuous R1 manifest. The font's
license is included. The Vercel functions use the documented Web Handler form
and the server adapter pins `@vercel/blob` 2.6.1. Dependency resolution and
function bundling on Vercel still require review. The local build produces the
static assets and local fixtures test the SDK interface without contacting Vercel.

## Access and data model for Fiote to review

With `SENTINEL_PUBLIC_FEED_ENABLED=1`, anyone able to reach the Vercel site
can read the sanitized view. Same-origin describes browser routing. It does
not authorize a private audience. Keep the feed disabled if these fields still
require access control. The allowlist is the M30 close and source observation
timestamps, completion time, evaluated and universe counts, source label, and
symbol plus Eligible/Watching/Excluded for observed rows. It excludes skipped
and stale rows, raw books/candles, historical receipts, private identifiers,
direction and strategy/risk detail. Only a completed, still fresh round can show
rows. Rows expire at the earlier of 30 minutes after observation or 32 minutes
after close. An inconclusive round hides rows immediately. Missing, malformed,
disabled or unreadable storage returns unavailable. A stale view can show
metadata for context. Browser, function, and CDN responses request no-store
for the feed. Private Blob reads bypass storage CDN caching.

Use a dedicated **private** Vercel Blob store if the owner approves this storage
model. The existing store inventory and billing are unresolved. The function
uses a single fixed object, `sentinel-web/v1/m30/latest.json`. An identical
projection performs no write. Older snapshots are rejected, and overwrites
require the ETag observed on the read. A lost concurrent update surfaces as
unavailable without a blind retry. Private Blob and function requests can incur
usage charges. The dashboard polls once per minute while open and on return to
the tab. It never requests a market round.

| Environment setting | Location and purpose |
| --- | --- |
| `SENTINEL_PUBLIC_FEED_ENABLED` | Vercel environment only. Leave unset until the public fields and access model are approved. |
| `BLOB_READ_WRITE_TOKEN` | Vercel server secret scoped to the chosen private store. |
| `SENTINEL_PUBLISH_TOKEN` | A distinct random URL-safe bearer secret of at least 256 bits, injected into the Vercel server and the authorized local publisher. |

The browser receives neither token nor storage URL. The Blob token belongs only
on Vercel. Rotate or remove the separate publisher token to revoke write access.
Remove the feed enable value and roll out the disabled configuration to close
both routes while retaining the stored object. Do not expose the local service
or its administration endpoints through a tunnel or rewrite.

## After separate approval of deployment and data publication

Verify the new root, target environment, private store permissions, estimated
usage, and sanitized fields before applying project settings. With the feed
disabled, verify that the dashboard loads and that `GET /api/state` returns
503 with `FEED_DISABLED`. Keep preview credentials isolated. Confirm the
publisher can reach the production ingress under existing Vercel protection.

Run `npm run publish-snapshot` once as a separate ordinary user with the
publisher secret injected by an approved mechanism. It reads only
`http://127.0.0.1:4177/api/state?profile=M30` by GET and permits only one POST to
`https://sentinel.axod.us/api/publish` using standard TLS and no redirects.
It refuses to run as root. There is no scheduler or long-lived local listener.
A rejected collection or invalid local response cannot be republished as a
completed observation. If publication cannot proceed, the last accepted cloud
observation expires on its original clock. The process prints only a bounded
status. An operator can stop publishing by withholding the next invocation.

Confirm `PUBLISHED` or `UNCHANGED`, then compare close, observation time and
coverage on the same-origin feed to the approved local snapshot. A direct Blob
request without server credentials must fail. Confirm that the dashboard has
no refresh or watchdog controls and that the legacy management routes are
absent. Leave the local Sentinel and Compass services under their existing
operating controls.

## References

- [Vercel Node.js Web Handlers](https://vercel.com/docs/functions/runtimes/node-js)
- [Vercel Private Blob](https://vercel.com/docs/vercel-blob/private-storage)
- [Blob SDK reads and conditional writes](https://vercel.com/docs/vercel-blob/using-blob-sdk)
