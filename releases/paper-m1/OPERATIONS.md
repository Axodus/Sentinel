# PAPER_M1 • local DEV release

This candidate is based on the verified Compass v0.3 installation. The service
and trial are unchanged by building and testing. No real authorization is
included. Run from this directory with system Python 3.14, jsonschema,
GNU patch and Node 22.22.

```bash
bash verify.sh
```

The build verifies the predecessor and rebuilds the package, manifest and
operator in `out/`. The tracked SHA256SUMS pins all three. Tests use a private
temporary layout, real manifest and policy validators, local HTTP, native
request construction with intercepted fetch, a simulated systemd manager and
a fixture identity. The watchdog and prior C06 are exercised. No production
DNS, service management or market access is part of verification.

## Source inventory

Input in this repository | SHA-256 | Use
---|---|---
Compass v0.3 archive reconstructed by ../compass-hot-v03/build.py | 0dce6abdbb5021da682ae38d8213f86d5f5fd31d053638a8af2f05a18e98e40d | 37 original entries
Compass v0.3 MANIFEST.json | 3472fd90ab61fabe9888051a3a28dd626125bfcc724d9905843a3e13490d2c8a | original member list and digests
../compass-hot-v03/install_successor.py | 1b41628e554a1de7c64230576a00e3fc9cacdf1fca9ec1692f830d0f94cac83d | installer.patch adds dormant release and separate authority
shared-public-meter.mjs | 32eb9a1d68dabfa112c1e9824e846c2a98cd3eeedf4a351d7753906b7daa40fc | meter.patch
server.mjs | db6a1dc1f7f95f15532a1d81e844d3994c2d2eb89c7c6dc40bbf6a3fe4e50895 | server.patch
dev-service-successor-v1.mjs | 1d8cfca2b39a03686592f732dc5f0cf0016e15981c82cd7fd2fb430d07434d63 | stage path and prior C06 prefix only
BinanceUsdMFuturesPublicClient.js | 373322cee40b7b13ce99d014b164df83575120da6cc23939fe1ac2b0ba22cb2e | unchanged public client

Only paper-m1.mjs is added to the payload, beside the server. The classifier,
watchdog, original limits and endpoints, user interface and public client
remain byte-identical. See [the handoff](HANDOFF.md) for the consumer boundary.

## Future owner operation only

Wait for the 24-hour Compass observation to finish and be confirmed complete
(13 December 2026, 12:46 Brasília or later). Never interrupt that observation.
Verify the operator hashes independently and run the offline suite first.
The owner must authorize the protected service update separately. Run the
following in an already authorized administrative shell **from the verified
release directory**. The default action only verifies the protected copies.
Select one action per invocation by setting ACTION in the shell first.

* `--apply` requires a healthy, armed predecessor, no manual activity or
  active writer, 12–20 minutes after the last M30 boundary. It checks the
  route, scope, package, C06 and stage traversal as the service user. It
  changes the existing unit's stage references and rebinds package hashes,
  starts the successor and requires local readiness. M1 remains disabled.
  Startup failure rolls back the exact configuration and resets start-limit
  only for this unit. A concurrent C06 change preserves evidence and leaves
  the predecessor stopped for inspection.
* Check loopback /api/state?profile=M30 for PASS and armed watchdog, and
  /api/compass?profile=M30 for v0.3. Confirm the intended reader sees the
  group directory, the sealed worker runs under ax-sentinel and the output
  filename is unused. Keep the normal M30 health and coverage under review.
* Only after explicit authorization for the paper test, `--arm-6h` creates
  one root-controlled 0440 package/policy-bound permission. The six-hour
  clock starts on creation. It expires without renewal. Verify a fresh
  group-readable snapshot against the schema and compare identical bars in
  both arms. No paper clock or coverage is claimed from fixture results.
* `--revoke` archives this exact permission and closes admission. This is the
  normal operational stop. No restart, erasure, meter reset or automatic
  rearming. Automatic configuration rollback covers failed installation,
  not a later downgrade of a running trial.

```bash
/usr/bin/python3 -IB - "${ACTION:---validate}" <<'PY'
import hashlib, os, stat, subprocess, sys, tempfile
from pathlib import Path
action = sys.argv[1]
if action not in ('--validate', '--apply', '--arm-6h', '--revoke'):
    raise SystemExit('Unsupported action')
pins = {
    'install_successor.py': '5e724ac88e0a96c25b343711f48dc5070713a5142af2079646c93ccb100f8b82',
    'SENTINEL-PAPER-M1-V1.tar.gz': '8207730560997c7f1f287c82e6b9daa1799ea1a02c5f3b99b0b18d48600ab791',
}
with tempfile.TemporaryDirectory(dir='/run' if action != '--validate' else None) as tmp:
    for name, expected in pins.items():
        with os.fdopen(os.open(Path('out') / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise SystemExit('Invalid input')
            data = f.read(2000001)
        if hashlib.sha256(data).hexdigest() != expected:
            raise SystemExit('Input digest mismatch')
        path = Path(tmp) / name
        with path.open('xb') as copy:
            copy.write(data)
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise SystemExit('Protected copy mismatch')
    raise SystemExit(subprocess.call(['/usr/bin/python3','-IB',str(Path(tmp)/'install_successor.py'),action],
                                    env={'PATH':'/usr/bin:/bin'}))
PY
```
