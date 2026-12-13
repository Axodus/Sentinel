# Compass M30 rollover trial

## Successor transaction fixture

The current checkout validates transaction mechanics against the immutable
`cb8a0a857098aba17ebe5e87f348b265ba0f2794ced96ea13ae734858b1f78cd`
predecessor. Pass the directory containing that exact `SENTINEL-SHADOW.tar.gz`
to `bash releases/m30-shadow/verify.sh`. The generated files in `out/` are
test fixtures. Their wrapper refuses apply and rollback before privilege escalation.
The transaction tests simulate systemd with temporary state.

The installed Compass scope covers closed candles. The wide M30 collector
also needs exchange metadata and depth. At weight two per depth read,
517 instruments need 1,034 weight for depth alone. The existing Compass
budget is ten per minute. A complete parallel run with that budget needs
a protected handoff of those inputs from the Sentinel collector at the same
cutoff. The checkout captures exchange metadata and per-symbol depth when the
Sentinel collector decodes their responses. The scoped loopback endpoint
serves them by cutoff while the round is still running. Absent fields,
missing symbols, old cutoffs and revoked authority fail closed. This path
does not change the collector response or bill another REST request.

Run `node --test test/shadow-market-service.test.mjs test/shadow-m30-history.test.mjs test/ticker-service-entry.test.mjs`
from the repository root. The service fixture compares 517 symbols with
the same cutoff. Its synthetic clock puts metadata at 60 ms and the first
and last depth responses at 5,250 and 10,410 ms. This fixture feeds the new
WebSocket finals after depth arrives. It does not establish faster arrival
or a production latency target. The separate 517-symbol cache fixture
checks that reusing the previous 12-bar window cannot substitute for a
missing new WebSocket final. A real shadow classification still depends on
the latest required depth response, which the Sentinel baseline requests after
its candle screen. The existing transient observation still subscribes to M5
for the comparison cohort. It needs a contiguous independently received M30
window for the wide universe before it can use the producer and publish a
validated real observation.

## Historical release record

The steps and hashes below describe the original `cb8a0a85…` release.

Local DEV, one boundary. The installed dashboard stays on REST. No order path,
new REST allowance, subscription daemon, manual scan or watchdog change.

## Inputs and reproduction

- Exact PAPER_M1 archive `SENTINEL-PAPER-M1-V1.tar.gz` SHA-256
  `8207730560997c7f1f287c82e6b9daa1799ea1a02c5f3b99b0b18d48600ab791`.
  Its manifest is `919b7dc36c2dbce1b37dcc88ca29b12151b6a7b917824a97899010eec16dc03e`.
  The transaction adapts the earlier installer `5e724ac88e0a96c25b343711f48dc5070713a5142af2079646c93ccb100f8b82`.
- Local sources at `86c3b61`, with imports relocated during build
  - `shadow/bars.mjs` — `94b391606571f9a0fb94f1fb89219fd6da4ca966539fdedcd15acab0408a1f81`
  - `shadow/m30-evidence.mjs` — `191025c3589cdc2922d1772ce30fae1295f53bc95223cb5f9da023f345608ab1`
  - `shadow/evaluator.mjs` — `2cfa2edfca399dd322668127a207d956b3c6157a746885713dee3b07a802fd45`
- From the repository root run `bash releases/m30-shadow/verify.sh /absolute/path/to/paper-m1/out`.
  It writes local artifacts in `releases/m30-shadow/out`, checks both seals and runs
  the transaction, loopback fixture and shadow suites. See [SHA256SUMS](SHA256SUMS).
  Only the controller binding and mock marker, guarded receipt tap and local GET
  handler change in the original 38 files. Six modules are added. No installed
  state belongs in this repository.

## Owner operation

Use the operator account that owns the existing trial. Run once in a trusted
terminal, from 05:00 through 29:00 elapsed since the latest half hour.
Allow at least four minutes before the target close or the following boundary
will be selected. Do not request manual analysis during the switch. Keep the
terminal open through the result. The only argument to change for an offline
archive check is the final `apply` to `validate`. The reviewed operator verifies
the bytes before executing them, then verifies the embedded archive again
inside the privileged process. No account secrets are passed to the trial.

```bash
cd /home/axodus/.codex/worktrees/sentinel-compass-m5-shadow/Sentinel/releases/m30-shadow/out &&
/usr/bin/python3 -IB -c '
import hashlib, os, pathlib, sys
raw = pathlib.Path("apply.sh").read_bytes()
if hashlib.sha256(raw).hexdigest() != "1d50736825a79d6c434e9cd5ba45139a6759810872a8b6bc86ffec5e462c4c8f":
    raise SystemExit("WRAPPER_HASH_MISMATCH")
os.execv("/bin/bash", ["bash", "-c", raw.decode(), "./apply.sh", sys.argv[1]])
' apply
```

The wrapper records a private transition log under the invoking user's home
and, if running, copies the current prefix of that user's 24-hour observation
next to it with a byte count and SHA-256. It leaves that process running.
`NO_ACTIVE_OWNER_TRIAL_FOUND` means no such process was seen. Treat
`PREDECESSOR_STOP_REQUESTED` through `SUCCESSOR_READY` as an observation gap.
The in-memory cache may require further warm-up. Keep the log private.

The installer requires the exact old stage, unit and active policy/scope,
expired or absent PAPER_M1 authority, no active writer or trial, a completed
current round and an armed watchdog. It refuses route drift, conflicts and
unverifiable state. It checks a real chdir and entry file read after dropping
to ax-sentinel, then runs a constrained transient route probe before stopping
the existing unit. Only the two package bindings and unit stage paths change.
C06 must remain unchanged through startup. No receipt or lock is reset.

Startup failure triggers configuration restoration and a targeted reset of
the start limit if hit. An unexpected C06 change prevents unsafe restart.
For a later explicit reversal, use the same block with final argument
`rollback` in the same maintenance window after the transient trial has exited
and a completed current close has been persisted. It preserves both stages and
history. Do not force a rollback over active work, remove locks or reapply to
a conflicting stage. Incomplete rollback requires inspection of the terminal
reason and effective unit before any intervention.

## Measurement and interpretation

The tap timestamps complete decoded M30 responses, verifies the 12-bar
sequence and matches the canonical close, snapshot, receipt and eligible set.
Only current evidence is projected in memory. The restricted loopback GET
`/api/compass-shadow?profile=M30` requires the literal loopback Host and
`X-Sentinel-Shadow: 1` with no Origin. This header prevents simple browser
reads, it is not a user credential. Local processes can read this subset of
public market data. No GET triggers a market fetch.

A separate transient DynamicUser unit uses a private hosts mount and verified
deny-all with loopback and resolved public fstream IPv4 /32 exceptions only.
The fixed TLS client uses `wss://fstream.binance.com/market/stream` on 443
for one combined set of at most 42 eligible 5m kline streams, without retries.
The kernel filters addresses, not ports. No change to the Sentinel unit's
network rules. The trial is bounded to 2500 seconds. It opens near the final
minute and closes the socket at +15 seconds. It observes the existing REST
cache and snapshot at ten-second intervals until +280 seconds at most.
The report measures terminal availability, including polling, not browser paint.

Check `SHADOW_FINISHED` and the last JSON result. Require a newly completed
automatic M30 close with positive coverage in the usual dashboard, watchdog
armed, `CURRENT`, and matched = classified = eligible > 0 for full parity.
Compare 96 aligned bars, M5 taker volume, v0.3 states and reasons. A warm
classification can appear before the corresponding REST reference. An
existing current REST window can supply only the 95 prior bars on cold start.
Missing, changed, new or expired evidence cannot establish parity. A partial
result is `DEGRADED`; `INSTALLED_TRIAL_UNVERIFIED` means installation completed
but verification did not. The standard REST panel remains authoritative.
Never read a report past its validity as current. The console trial ends on
its own. No timer, new login or automatic retry is installed.

Offline tests use a simulated service manager, unprivileged fixture traversal,
real staged application code, synthetic exchange frames and local HTTP.
They cannot qualify the host namespace, effective service identity, live
exchange transit or the next automatic close.
