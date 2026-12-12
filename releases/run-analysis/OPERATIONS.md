# Sentinel Run Analysis R1 for DEV

This successor updates Watchdog Continuous R1
`c886743800a776e05e3c5b8eadd38c4a17ee78d6260ab09a76e576d18676ed2b`.
The repository contains the source diff and reproducible release tooling. Supply
the exact R1 archive kept by the operator to build the new archive next to this
runbook. The installed stage alone is insufficient to reproduce the original
archive digest.

From this release directory, run `bash verify.sh /absolute/path/to/pinned-watchdog-r1.tar.gz`.
The build checks the predecessor, reapplies the diff, verifies the new seal and
runs the installer and HTTP suites in disposable directories. Systemd responses,
DNS answers and market responses are fixtures. The staged code reads the actual
fixture policy, scope, manifest and binding files and exercises the existing
route verifier, durable C06, shared meter, watchdog, and sanitized publication.
The fixture subprocess checks directory traversal with its own UID. The operator
performs that check as `ax-sentinel` on the deployment host.

## Future administrator operation

From this release directory after verification, run the block during minutes
12–20 after an M30 close. Keep the manual control idle for the transaction. The
installer checks the exact predecessor stage, policy/scope bindings, loaded unit,
conflicts and collection locks before changing the service. It validates the
archive and stages a distinct immutable tree, then probes its WorkingDirectory
under the service account. Existing route, limits and protection settings carry
over byte for byte in the unit except for its three stage path references.
The policy and scope rebind only their package digest. A failed startup triggers
automatic restoration and checks the previous settings. If systemd reports
start-limit exhaustion, the operator resets only the target unit after restoring
the predecessor configuration. The installer can restart a previously active
predecessor once it verifies C06 has not changed. A C06 change leaves the unit
stopped for reconciliation and preserves the records. A conflicting destination
causes refusal. Review the reported reason if a transaction is refused or
rollback is incomplete.

```bash
sudo -- /usr/bin/python3 -IB - "$(pwd -P)" <<'PY'
import hashlib
import os
import stat
import sys
from pathlib import Path

operator = Path(sys.argv[1]) / "install_successor.py"
with os.fdopen(os.open(operator, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as file:
    info = os.fstat(file.fileno())
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 65536:
        raise SystemExit("OPERATOR_FILE_INVALID")
    code = file.read(65537)
if hashlib.sha256(code).hexdigest() != "1ee0d9eda040f07bfa76766f1a63616bb4b7ef44f06077bc684ad6d8b423481f":
    raise SystemExit("OPERATOR_HASH_MISMATCH")
sys.argv = [str(operator), "--apply"]
exec(compile(code, str(operator), "exec"), {"__name__": "__main__", "__file__": str(operator)})
PY
```

`SUCCESSOR_READY` confirms startup. Check the local panel at
`http://127.0.0.1:4177/app` and confirm `preflight.status=PASS`,
`watchdog.enabled=true` and a `manualAnalysis` status object via
`GET /api/state?profile=M30`. Observe the next automatic M30 under the existing
cadence, with a completed scheduled receipt and nonzero coverage. For the
manual acceptance, request a refresh in the same M30 and confirm a new timestamp,
a manual receipt and one history row for that close. Run Analysis accepts up to
eight waiting requests while the service is running. The queue is in memory.

## Authorization and compatibility

Manual grant/enable use schema 2, bound to policy, stage, canonical close,
run ID, route, bounds and deadline. Each manual attempt consumes a separate C06
record before transport. Scheduled grants retain schema 1 and close based C06.
The successor recognizes both the R1 package prefix and earlier trusted prefixes.
Existing receipts retain their original wire format. New receipts identify
`MANUAL` and `SCHEDULE` without exposing authorization identifiers in the public
model. The latest completed manual refresh replaces the per-close row. Failure
preserves last successful evidence as historical and retains the existing
fail-closed cancellation path.

The release validation covered five HTTP/runtime scenarios and eight installer
tests. The installer fixture includes populated store, receipts, attempts,
shared meter and C06 state plus an existing store lock. Real systemd activation,
kernel enforcement and market traffic remain outside this release validation.
