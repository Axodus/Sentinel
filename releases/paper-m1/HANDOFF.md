# Sentinel to Trading • PAPER_M1 v1

**Prepared locally. Disabled until an independent six-hour authorization.**
Sentinel owns the public gateway, its quota, the eligibility projection and the
cache. Trading owns both paper arms, position lifetime, strategy warm-up and
simulation. There is no position, account or execution interface on Sentinel.

## Input for the two arms

Read one complete snapshot per poll from
`/var/lib/axodus-public/sentinel-profile-watch-dev-v1/paper-m1-v1.json`.
Use the existing authenticated POSIX reader group `axodus`. The directory is
`ax-sentinel:axodus 0750` and the atomic export is `ax-sentinel:axodus 0640`.
Use a read-only directory mount for a container so renames remain visible.
Never mount private state, policy or the meter. A consumer without the reader
GID has no access. No new port, secret, GET trigger or callback is required.

Validate [the closed schema](paper-m1.schema.json), reject symlinks and
unexpected owner, group, link count or mode. Read from one descriptor, fan
the same bytes out to both arms and join by symbol. Snapshot rows arrive
progressively. A poll every five seconds is sufficient.

- Require `publishedAt <= now < validUntil`, latest fully closed UTC minute,
  distinct symbols and 50 contiguous bars ending at snapshot `closeAt` for
  `AVAILABLE`. Each bar has the same symbol as its row. Open is inclusive,
  close is exclusive (exchange close time plus one millisecond). Require
  `openAt + 60s = closeAt <= receivedAt <= publishedAt`. Prices and base
  volume are decimal strings. Preserve the first availability of cached bars.
  Backfill is only available on receipt. Never backdate a paper decision.
- Use `(symbol, interval, closeAt)` per arm for idempotence. Feed the same
  bar into the existing Trading kline interface using UTC epoch milliseconds
  for openTime and closeTime (exclusive close minus 1 ms), OHLCV and closed=true.
  Keep receivedAt beside the bar. No exchange fallback.
- `CANDIDATE` means currently Sentinel-eligible. Join a separate fresh
  `GET /api/compass?profile=M30` snapshot at the same sentinelCloseAt and
  symbol, using its published side and expiry. Report HOT, OBSERVING, COLD,
  UNKNOWN and absent observations separately. Also count missing M1 data
  by status, independent of Compass state. M1 carries no directional signal.
  An empty array with null sentinelCloseAt means no valid Sentinel snapshot.
- `CONTINUITY_ONLY` permits observation for an already open paper position
  only. Without receiving position data, Sentinel retains previously served
  pairs through at most the next M30 interval after eligibility expires,
  bounded by the session. A stale or incomplete M30 cannot create candidates.
  The cache is in memory. Restart can interrupt continuity and a reserved
  minute stays consumed. Stop evaluating missing evidence and record a gap.
- All statuses other than `AVAILABLE` have empty bars. Pending rows can fill
  later in the minute. No carry-forward of stale readings. Session revocation
  prevents further admission. A previously published snapshot expires within
  one minute. Stop both consumers immediately on revocation.

## Capacity and coverage

One serialized background tick every 5 seconds, at most one request per tick.
The gateway reuses the sealed BinanceUsdMFuturesPublicClient.getKlines and
native transport. Only HTTPS GET fapi.binance.com/fapi/v1/klines, interval 1m,
latest closed endTime, limit 1–50, 4 s deadline, zero retries. Initial window
50, incremental refresh thereafter. A scheduled M30 boundary excludes the
last 10 seconds and first 35 seconds. The controller also cancels in-flight
paper reads before its own work. Late results are discarded.

The existing locked and synced rolling meter assigns 1 weight per such GET.
PAPER_M1 gets up to 10 per 60 s, leaving 200 for Sentinel and 10 for Compass
within 1,200. The budget object reports paper used/remaining/limit, total local
weight, observed exchange weight and global circuitUntil (Unix ms). Other
users of the IP are outside this meter. Header pressure, 418/429, missing
authority, failed checks and priority can reduce coverage to zero.
A successful reservation consumes the minute even on uncertain completion.
The V1 journal records consumer=PAPER_M1 with a conservative legacy COMPASS
bucket. New code bills the named consumer separately. On rollback an older
reader will temporarily overcount Compass and still protect Sentinel.

The cohort holds up to ten served pairs, retaining continuity first, then
admitting sorted eligible pairs to empty slots. Excess candidates report
CAPACITY and may wait for the full trial. Single-character bases outside the
existing Compass allowlist report UNSUPPORTED_SYMBOL. Neither capacity nor
missing evidence constitutes a failed market check.
