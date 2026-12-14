# Continuous depth input

Binance routes USD-M depth through `/public` and candles and ticker through
`/market`. The diff order book joins a REST snapshot to streamed updates by
update ID. It requires an overlapping first event and a continuous chain
thereafter. Quantities replace the level and zero removes it.

The DEV adapter accepts a snapshot supplied by the caller and never requests
one. It keeps the session generation, checks exchange and receipt times,
and supplies the existing Sentinel scanner with exactly twenty bids and
asks. Crossing the known snapshot frontier, a missing update, stale data,
an inconsistent book or a disconnected socket makes the book unavailable.
A new connection needs a new verified seed.

The 517-symbol fixture sends the output through the wide scanner and store.
It compares the per-symbol result with a REST fixture at equivalent book
values. The transport fails the test if the Shadow tries a market GET.
The fixture supplies all initial snapshots. Production Sentinel presently
requests only twenty levels for screened symbols. Those snapshots can be
reused when present, but a level removal can make such a narrow seed
insufficient. Binance's documented 1,000-level seed costs 20 weight, above
the existing Compass cap of 10 per minute. Partial depth must be qualified
against actual exchange payloads and the scanner contract before it is used
as a complete top-twenty snapshot.

This increment is exercised in DEV. The installed finite observation
scope does not establish authority for a continuous 24-hour trial or for
adding depth routes to the running service. The wide Shadow and the live
dashboard still need the same continuously available data, the coincident
close handoff and an event path through the installed API. Local replay
timing and resource usage do not measure exchange-to-panel performance.

```sh
node --test test/ws-depth.test.mjs test/shadow-market-service.test.mjs
```

## Dashboard notification in DEV

The loopback dashboard subscribes to `/api/round-events?profile=M30`.
The stream sends an empty notification after the sanitized read model is
published. The browser refreshes using the existing read endpoints.
Manual and scheduled runs share the same notification path. The polling
reconciliation still covers Compass and missed notifications. The test
`node --test test/round-events.test.mjs` exercises loopback publication
ordering and verifies that subscriptions do not start a scan.

## Partial depth pilot replay

The partial-depth adapter defaults to 500 ms. The 100 ms cadence is available by explicit configuration. It checks each frame as a full replacement of both
top-20 sides. It rejects sparse frames, crossed books, invalid decimal
levels, old session callbacks and stale snapshots. The diff adapter
remains available for cases that require sequence reconstruction.

Run the integrated replay and the 517-symbol synthetic depth load with:

```sh
node --test test/p0-integrated-replay.test.mjs test/ws-depth.test.mjs
node shadow/depth20-replay-budget.mjs 100
node shadow/depth20-replay-budget.mjs 500
```

The integrated replay exercises one symbol across two closes. It sends real
store output into the Compass worker, warms the WATCH symbol before
promotion and verifies both results through the served dashboard's event
stream. The baseline uses the same candle series, books and prior close.
The 517-symbol depth load reports decoded JSON bytes, process CPU and
sampled RSS. Those measurements exclude TLS, exchange traffic and browser
rendering.


## IdeaPad authorization preflight

The installed stage reviewed for this preflight is package `64ec780c…`.
Its scope uses the closed V1 schema and binds the REST endpoint list to the
package. The sealed observer connects to `/market/stream`. Even an unexpired
V1 scope does not describe the added `/public/stream` depth20 destination.
An integrated trial needs explicit approval for both public stream paths,
the package being exercised, and a validity window of at most one hour.

`python3 -IB releases/m30-shadow/scope-status.py` checks the installed
binding and V1 scope without writing files or calling the network.
Only an identity already allowed to read the protected file can see the
validity and expiry fields. The ordinary checkout user gets a sanitized
refusal. Fixture checks are available through
`python3 -IB releases/m30-shadow/test_scope_status.py`.
