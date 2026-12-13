# Compass shadow • M30 evidence and M5 delivery

The default demo exercises a candidate evidence path on loopback. It never
opens an exchange WebSocket or queries the running Sentinel. All instruments,
candles, eligibility and exchange event times are synthetic. No keys or
installation are needed. Node 22 and system Python 3 are used.

From the repository root:

```bash
/usr/bin/node shadow/demo.mjs
```

Open http://127.0.0.1:4182/app. The demonstration starts with 42 warm pairs.
Five seconds after startup the clock advances to the next M5 boundary.
Each final frame updates one row. The demo paces delivery for visibility.
It deliberately stops emitting finals after this burst. After five minutes
the table must lose coverage. Stop with Ctrl+C. The disposable cache is
removed on exit. The restart test supplies the same private cache directory
to two independent engine instances.

- GET /api/compass returns the current read model. Source is SYNTHETIC_SHADOW.
- GET /api/events streams an initial snapshot, individual row updates with
  a changed symbol and periodic full snapshots. There is no write route.
- Age starts at local receipt. The dashboard displays the time to server
  publication; the benchmark independently measures delivery to a client
  and the browser. A disconnected or silent feed clears the table.

For the synthetic M30 transition run `/usr/bin/node shadow/demo.mjs --m30`
instead. At the boundary the previous decisions expire. Each M5 final
arrives before the fresh Sentinel snapshot. Once the simulated collection
completes, look for **Reused M30 bars 42 / 42** in the same dashboard.
The API includes `m30Reused`, and each classified row includes
`m30CloseAt`, `m30ReceivedAt` and `m30Basis`. No raw candles or private
snapshot identifiers are exposed.

## Reproduction and measurement

```bash
bash shadow/verify.sh
```

The browser benchmark requires Linux unprivileged user/network namespaces,
iproute2 and the installed Chrome binary at /opt/google/chrome/chrome. It
runs in a disposable loopback-only namespace with a temporary browser
profile and a local debugging pipe. No host route is changed. Run
`bash shadow/bench.sh` for the benchmark alone.

The accelerated prewarm starts at 13:00:10 UTC on a synthetic clock with
ten-second service ticks. At 13:15 UTC the benchmark releases 42 final
frames in one burst after an injected 250 ms delay. Wall time is measured
from JS receipt through validation, cache fsync, the unchanged v0.3
classifier and incremental publication. API delivery ends when an independent
HTTP event-stream consumer parses the row. UI delivery ends at the first
Chrome requestAnimationFrame observing the updated DOM, not physical
display scanout. Quantiles use nearest rank. A second HTTP client checks
the full snapshot, and the benchmark checks all DOM states and expiry.

The REST comparison runs the untouched release provider on the same synthetic
market in a separate counterfactual simulation. Its clock advances by ten
seconds per tick; network round-trip time is zero. REST measurements
describe availability of evidence under quota, not live API or UI latency.
Both simulations use the repository's V1 meter on separate disposable
journals. They never run parallel consumption against a live budget.
The existing 10 Compass weight/minute, 6 calls/tick, 1,200 aggregate,
200 Sentinel reserve, global circuit and Sentinel priority apply.
The production PAPER_M1 journal is neither opened nor modified.

## Data contract and cutoffs

- Inject a WebSocket factory into webSocketTransport. The only subscription
  names are lowercase USD-M symbols with @kline_5m. The playback injects
  socket callbacks without a URL or external dialer. Unexpected closes
  trigger at most five reconnects per subscription at 1/2/4/8/16 seconds.
  Callbacks from superseded sockets cannot publish.
- Only final USD-M kline messages with matching symbol, interval, aligned
  timestamps, OHLC, base and quote volumes and taker buy quote are accepted.
  Use local receipt for availability. Exchange event time cannot replace it.
  A symbol's first accepted final wins. Pending out-of-order bars cannot
  bridge missing closes without the contiguous predecessors.
- Persist 96 validated candles per pair/timeframe in 0600 files inside a
  private directory. Atomic rename, directory sync and a checksum protect
  against partial writes and corruption. No classifier output is restored.
  Eligibility changes invalidate pending decisions. A re-entering symbol
  must satisfy current eligibility and both current windows.
- REST is used only for missing history or reconciliation, including a
  missing M5 after five seconds of grace while connected. The scheduler
  calls repair independently of HTTP reads. An in-flight request can be
  aborted by Sentinel; reservations stay spent. The stream never changes
  the watchdog, policy, grants, quota, observer or order boundaries.
- At M30 expiry the outgoing subscription can cache the coincident final
  M5 bar only. Requalification requires a new completed eligibility round,
  the current M30 close and the current M5 close. The installed
  read model exposes round times only. They cannot establish when a
  particular candle was received.

## M30 collector boundary

`m30-evidence.mjs` provides a single-use `SENTINEL_CLOSED_M30_V1` handoff.
Create one capture per admitted wide round around its existing metered
transport. Pass the wrapper to `createBoundedPublicRound` in place of that
transport. The caller retains admission, pacing, cancellations and deadlines.
Only an existing successful 12-row 30m kline response ending at cutoff minus
one millisecond is sampled. The tap timestamps the completed JSON body at
the application boundary before any screening. This is the time the decoded
body becomes usable. Exchange close, HTTP headers and later batch timestamps
cannot stand in for receipt. Repeated, partial and misaligned bodies cannot
produce an observation. The normal collector receives the original rows.

After the collector, pass its result and completed private receipt to
`capture.finish(result, receipt)` exactly once. It validates the collection
revision, snapshot IDs, cancellation and round times, then projects the
receipt through the existing read model. Supply the returned state and
handoff map to the shadow engine together. The private envelope binds the
symbol, decoded last closed bar and local epoch milliseconds to the market
snapshot ID and a hash of source, round times and eligible sides. Require
close ≤ receipt ≤ collection complete ≤ recorded ≤ now < next M30.
Eligibility, side and both latest closed windows are rechecked before display.
A corrected same-close snapshot invalidates a cached handoff from another
snapshot. The previous 95 bars can be retained for a one-bar repair.

Only the isolated playback wires this path today. It uses the repository
wide adapter, screen and receipt projector with simulated admission, bodies,
clock and profile membership. The delayed HTTP test also measures completion
of a loopback-only response. A production integration would require a
producer inside the approved collector and an authorized internal consumer.
The active public read model cannot be used to reconstruct that evidence.
The shadow evaluator still requires synthetic inputs. No production switch
or new entitlement is included.

## Separate public timing probe

`public-probe.mjs` is a **separately authorized** finite diagnostic.
It is excluded from the demo and verification commands. With explicit
`--public-m5-three-closes`, it reads the local M30 state once, validates the
current completed snapshot and subscribes only to its compatible eligible
symbols (up to 42). It stops on the first error, after three closes or at
the coincident M30 boundary, whichever comes first. Allow 12 seconds for
final delivery. The cohort at that boundary belongs to the outgoing round
and has no authority to publish a new decision. There is one combined
connection, no reconnect, no exchange REST or history bootstrap, and no
changes to the installed route or meter.

- [USD-M market streams](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-streams/market)
  specify the market path and the final kline flag. Subscribe to lowercase
  `<symbol>@kline_5m` via `wss://fstream.binance.com/market/stream?streams=…`.
- [USD-M connection limits](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/Connect)
  specify 1,024 streams per connection, ten incoming messages per second
  and a 24-hour connection lifetime. The probe sends no subscription churn.

Only symbol and timing metadata pass to a loopback-only browser process.
It shows RECEIVED and UNCLASSIFIED. Each output vector contains count,
p50, p95 and maximum in milliseconds. `receive` ends at the local message
callback, `api` runs from that callback to the browser's EventSource handler,
`apiToUi` runs from that handler to the first frame observing the new row,
`ui` spans receipt to frame and `total` spans close to frame. Close uses
the exclusive UTC boundary (T + 1). These wall-clock figures include clock
skew. Dashboard timing excludes the classifier in this probe. No live
classification, production delivery or REST parity follows from this sample.

## Evidence and limits

### Real public M5 delivery only · 2026-12-13 UTC

The 12:00 UTC Sentinel snapshot had 18 eligible instruments. The unchanged
Compass symbol contract accepted 17 (94.4%). One combined public socket
delivered 17/17 final frames at each of 12:20, 12:25 and 12:30 UTC.
All 51 reached the isolated browser. 4,846 open updates were ignored.
There were zero invalid or duplicate finals and zero exchange REST requests
from this experiment. The probe closed automatically. Only aggregate timings
are recorded. The diagnostic was subsequently factored for injected transport
tests without opening another public connection.

| Delivery only, ms | p50 | p95 | max |
| --- | ---: | ---: | ---: |
| Close to local receipt | 1,509 | 3,178 | 3,186 |
| Receipt to browser API event | 1 | 2 | 3 |
| API event to UI frame | 1 | 14 | 15 |
| Receipt to UI frame | 2 | 16 | 16 |
| Close to UI frame | 1,511 | 3,192 | 3,192 |

The final sample coincided with a new M30 close. It does not prove
eligibility for the incoming round. This test measured transport and rendering
only. It supplied neither the current M30 series nor a historical bootstrap.
The installed API lacks per-symbol M30 receipt times and bars. No live
shadow decision or like-for-like live REST comparison was possible.

Read-only checks of the existing service showed the outgoing snapshot as
EXPIRED at 12:30:20 UTC. The next M30 round finished 112.685 seconds after
the boundary. At 12:32:10 UTC the installed v0.3 model reported 12 eligible
instruments, five COLD and seven UNKNOWN. Those counts belong exclusively
to the original service. Its round completion time cannot be used as a bar
arrival time. The shadow must wait for renewed eligibility even when all
M5 finals have already arrived.

### Synthetic classification replay · clean clone at 38b0302

| 42 warm instruments, ms | p50 | p95 | max |
| --- | ---: | ---: | ---: |
| Injected close to receipt | 252 | 252 | 252 |
| Receipt to browser API event | 157 | 273 | 284 |
| API event to UI frame | 8 | 14 | 14 |
| Receipt to UI frame | 164 | 281 | 298 |
| Close to UI frame | 416 | 533 | 550 |

84 simulated cold REST reads, zero reads on the warm M5 burst. 42/42 rows
matched the unchanged REST reference including side, reasons and v0.2
baseline. Seven HOT, seven OBSERVING and 28 COLD. REST-only M5 evidence
required 42 simulated reads and 120/190/240 seconds (p50/p95/max).

At the synthetic M30 boundary, the snapshot was delivered at +10 seconds.
The isolated repair path required 42 incremental reads and 130/200/250
seconds on its virtual clock. Replaying that same boundary with the tap
reused all 42 existing Sentinel kline responses, required zero additional
reads and matched all 42 repair-path decisions. All rows were classified
374 ms after snapshot delivery and checked in the DOM by 380 ms. The
pre-snapshot wait is excluded from both of these wall-clock durations.

The warm targets of p95 under one second after receipt and five seconds
after close are replay goals. The two tables measure different paths and
must not be added. A future integrated test requires authorized service
egress, the actual producer handoff and a metered historical bootstrap.
It must measure eligibility delay, clock skew, reconnects, service resource
contention, shared quota pressure and browser load together. No live SLA
is inferred.

## Source inventory

No external data or code was imported. Read-only comparison with installed
package 8207730560997c7f1f287c82e6b9daa1799ea1a02c5f3b99b0b18d48600ab791
matched the release classifier, bridge, provider and four collector files below. The tests pin their SHA-256 digests.

| Repository source | SHA-256 |
| --- | --- |
| releases/compass-hot-v03/overlay/compass.py | 2605ca375755d64b380517cd055d2590d2dcd3dcf87f5fd37cd6a0eed029cd83 |
| releases/compass-hot-v03/overlay/bridge.mjs | 2534dd4cb0bfaccc6232096dcd313ba49d38ce93bcd74e525167500e60514df0 |
| releases/compass-hot-v03/overlay/evidence-provider.mjs | 8b628ea85280f9c7bf0408716eeb4a4b5e96ba14cc1e860fe2a3d076bfbf0df1 |
| releases/compass-hot-v03/test/sample.py | 253bc6f27d84c57fc7aa5e2a4f603195a56817f9ab36010552b19ece1c03a64c |
| runtime/r1/.../compass/shared-public-meter.mjs | 32eb9a1d68dabfa112c1e9824e846c2a98cd3eeedf4a351d7753906b7daa40fc |
| runtime/r1/.../dev/sentinel-profile-watch/m30-closed-candle-collector.mjs | 3c6460af816054598a1d0100cf7b4675e54cee0fcce23829ea1bfe32cf861f54 |
| runtime/r1/.../scripts/asset-selection-public-adapter-r1m3.mjs | 36c7f5b3bf5be249f5692ea974f9990ce0efd29d511368e3195f9cc85eaf8073 |
| runtime/r1/.../dev/sentinel-profile-watch/m30-wide-round.mjs | 68bcf17e840ddfabe2cea5367262fdd313428ea3c1f9514a15e2e64bb125215f |
| runtime/r1/.../dev/sentinel-profile-watch/receipt-read-model.mjs | 1933401bd0a299411279303af4545f0ab814bf7a8ccc1340d8cd52a92c0e9f6f |

### M30 stream and WATCH warm-up

The synthetic shadow subscribes to closed 5m and 30m frames for eligible and
WATCH instruments. WATCH evidence is cached but never published as a Compass
decision. A completed, current Sentinel snapshot must first promote the pair.
Only contiguous closed bars advance a series. Gaps require the existing metered
REST repair, which yields to Sentinel and honors the shared circuit breaker.
The comparison fixture uses identical candle values and the same cutoff for
WebSocket and REST paths. It checks the resulting state and reasons.

M30 kline arrival is not an eligibility snapshot. The wide collector also uses
exchange information, 24-hour ticker and order book data. The isolated replay
does not replace those inputs or qualify a live route. Live coverage and latency
remain unmeasured by these fixtures.
