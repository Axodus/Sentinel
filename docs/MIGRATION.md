# Sentinel ownership migration

The source baseline is the active IdeaPad Watchdog Continuous R1, package
`c886743800a776e05e3c5b8eadd38c4a17ee78d6260ab09a76e576d18676ed2b`, manifest
`09490d38a3038b32888dd2c198681187c127ad28c4ecf55d74dc62a3a8641373`.
Read-only verification found an active unit on that stage and
`COMPASS_M5_TREND_V0_2` on the local Compass API. The migration changed no host
configuration and changed no active model.

| Component | Verified source | Sentinel destination and state |
| --- | --- | --- |
| Market collection, compiled scanner and M30 metrics, profiles, watchdog and durable gate logic | 36-member installed R1 payload verified against the pinned manifest | `runtime/r1/` holds the 33 allowlisted runtime files. The compiled modules preserve the tested R1 bytes and local import layout. No Trading execution engine is imported. |
| Local API, UI and assets | R1 server, HTML and sealed static assets | `runtime/r1/` plus the fixture-only `app/start-local.mjs`. Three inherited direct host launchers were removed from the standalone tree. The R1 asset license and upstream source license are carried forward. |
| Compass v0.2 and its M5 Trend Continuation qualification strategy | R1 Compass Python evaluator, bridge, provider, scope, worker and meter | `runtime/r1/`. Source times, eligibility and freshness keep the R1 contract. The preview deliberately has no live evidence. |
| Run Analysis | [Trading PR #4](https://github.com/Axodus/Trading/pull/4), merge `582658d08869745f3ef4702f927772c6c5d7b1ae` | `releases/run-analysis/` contains the original source patch, reproducible builder, installer, rollback and tests. The advanced per-attempt queue is a tested successor, separate from the Run Analysis control already in R1. It was not observed installed. |
| Compass v0.3 | Reviewed R1 HOT successor archive `0dce6abdbb5021da682ae38d8213f86d5f5fd31d053638a8af2f05a18e98e40d` | `releases/compass-hot-v03/` contains only the reviewed overlay, reproducible seal, installer, rollback, observer and fixture tests. The runtime seen on the IdeaPad was still v0.2. The 24-hour trial has not been observed in this migration. |
| Read-only hosted dashboard and publisher | Verified review archive `95e90c81fc913a97ef38c97a776c05982efecfd45b00c09acf690f07d3a5a4f4` | `apps/sentinel-web/` keeps the reviewed sources, fixture tests, English operations and fail-closed Blob contract. Vercel settings and publication are unchanged. |
| Canonical source bytes for rebuilding successors | R1 archive verified against the installed binding and payload hashes | `releases/source/` contains the immutable code-only archive as a build input. It includes the historical R1 operator as source provenance. Use the documented variant operators. |
| Synthetic fixtures, offline validation and API documentation | New local fixture, known Run Analysis fixtures and the reviewed Compass and web test sources | `fixtures/`, `test/`, variant test directories and [Consumer API](CONSUMER-API.md). |

The [explicit extractor](../tools/import_r1.py) and
[per-file provenance](../provenance/r1-import.json) record the original and
imported SHA-256 digests. The three local edits remove the inherited direct
server activation CLI, manual operator CLI and historical local-session
launcher. Standalone launch is always loopback synthetic.

## Verify from a clean clone

```bash
python3 -B tools/import_r1.py releases/source/SENTINEL-V02-WATCHDOG-CONTINUOUS-R1.tar.gz
npm test
bash releases/run-analysis/verify.sh releases/source/SENTINEL-V02-WATCHDOG-CONTINUOUS-R1.tar.gz
bash releases/compass-hot-v03/verify.sh
(cd apps/sentinel-web && npm run build && npm test)
```

Tests can run on Linux in a fresh user/network namespace with only loopback up.
The release suites use sealed payloads and a disposable database-free layout,
simulated systemd, fixed DNS results and typed synthetic market responses. They
cover file traversal as the test identity, policy/scope and package binding,
C06, state/lock preservation and rollback. This does not verify real service
account traversal, kernel egress, or host activation.

## Release boundaries

Both operational successors independently target exact R1. They cannot be applied
in sequence with these installers. A combined release requires a new package and
compatibility validation. An installer against any different installed binding
must refuse. Absolute live paths in retained runtime modules are the original
policy contract, not state or settings copied from the IdeaPad.

There is no greenfield production/systemd provisioner in this migration.
Local installation is the dependency-free fixture entry point. The operational
installers cover an upgrade from an already running exact R1 and automatic
rollback. The two successor archives are reproducible entirely inside this repo.

The historical 16-pair market reconstruction and operating receipts are outside
this repository. Validation here uses synthetic data. The managed web store,
Vercel bundling and live public endpoint still require separate verification.
Trading execution, market data archives, logs, receipts, credentials and the
Trading Git history are outside this migration.
