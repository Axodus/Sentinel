# Compass v0.3 candidate on Sentinel Continuous R1

**State:** sealed and offline validated. The source service observed during the
ownership migration was Compass v0.2. Nothing here activates v0.3 during normal
local startup or starts its 24-hour trial.

Run `bash verify.sh` from this directory. The R1 source archive is in
`../source/`. The build reproduces the reviewed successor digest
`0dce6abdbb5021da682ae38d8213f86d5f5fd31d053638a8af2f05a18e98e40d`.
The manifest digest is
`3472fd90ab61fabe9888051a3a28dd626125bfcc724d9905843a3e13490d2c8a`.

HOT uses a closed M5 pullback into EMA9 or SMA21 after a side-dominant impulse.
Its baseline is the arithmetic mean of the preceding 20 same-side candles and
the multiplier is 1.40. M30 volume and watchdog behavior are unchanged.
Unknown taker volume remains unavailable. The observer compares v0.2 and
v0.3 against the same evidence without collecting more data.

## Separately authorized administrator operation

From this release directory and after verification, use only the accepted
R1 maintenance window, 12–20 minutes after an M30 close, with manual analysis
idle. The installer checks the exact R1 stage, policy, scope, effective route,
active unit, quiescent watchdog and missing writer locks. Before stopping the
unit it checks traversal of the staged WorkingDirectory as `ax-sentinel`.
The installer changes only the package digest in policy and scope and the
three sealed stage references in the unit. It retains the same replay history.

```bash
sudo -- /usr/bin/python3 -IB - "$(pwd -P)" <<'PY'
import hashlib
import os
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

source = Path(sys.argv[1])
pins = {
    "install_successor.py": "1b41628e554a1de7c64230576a00e3fc9cacdf1fca9ec1692f830d0f94cac83d",
    "SENTINEL-COMPASS-M5-HOT-R1-SUCCESSOR.tar.gz": "0dce6abdbb5021da682ae38d8213f86d5f5fd31d053638a8af2f05a18e98e40d",
}
with tempfile.TemporaryDirectory(prefix="sentinel-compass-v03-", dir="/run") as directory:
    scratch = Path(directory)
    for name, digest in pins.items():
        with os.fdopen(os.open(source / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as handle:
            metadata = os.fstat(handle.fileno())
            if not stat.S_ISREG(metadata.st_mode) or not 0 < metadata.st_size <= 2_000_000:
                raise SystemExit("BLOCKED:INPUT_FILE_INVALID")
            data = handle.read(2_000_001)
        if hashlib.sha256(data).hexdigest() != digest:
            raise SystemExit("BLOCKED:INPUT_DIGEST_MISMATCH")
        copy = scratch / name
        with copy.open("xb") as output:
            os.fchmod(output.fileno(), 0o400)
            output.write(data)
        if hashlib.sha256(copy.read_bytes()).hexdigest() != digest:
            raise SystemExit("BLOCKED:COPIED_DIGEST_MISMATCH")
    status = subprocess.run(["/usr/bin/python3", "-IB", str(scratch / "install_successor.py"), "--apply"],
                            env={"PATH": "/usr/bin:/bin"}).returncode
raise SystemExit(status)
PY
```

Startup failure restores the exact R1 configuration and confirms the old local
API. Detected start-limit is reset only for the Sentinel unit after configuration
restoration. If C06 grew, the installer preserves it and leaves the predecessor
stopped for reconciliation. Both stages and live histories remain outside this
repository. Do not use the Compass updater on a Run Analysis successor.

After authorized activation reports `SUCCESSOR_READY`, the ordinary user can
start the observer. The output parent must be a new private directory owned by
that user. The observer polls only the fixed loopback GET and emits
`TRIAL_START` when the first fresh v0.3 classification appears. Keep the process
running for 24 hours and require `TRIAL_END` for full-duration evidence.

```bash
report_dir="$(mktemp -d)"
node overlay/m5-hot-trial.mjs --output "$report_dir/observations.jsonl"
```
