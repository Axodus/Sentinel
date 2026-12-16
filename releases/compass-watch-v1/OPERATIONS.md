# Compass WATCH shadow successor (local DEV candidate)

Status: **packaged and fixture-tested; not installed**. This successor is pinned to the installed Sentinel shadow package `cb8a0a857098aba17ebe5e87f348b265ba0f2794ced96ea13ae734858b1f78cd` and manifest `46c92a027c299233291fefded3a70050299dcdaab5456bb50dd2556d92f33bed`. It changes only the Compass cache provider, its worker and versioned scope, the local read route, the shadow observer/comparison, and the controller's stage binding/C06 compatibility list. The existing Sentinel policy values, egress route, shared meter, watchdog, Run Analysis, Compass v0.3 classifier, and private state are unchanged.

The new `COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V2_WATCH` scope is created at `/etc/axodus/sentinel/compass-public-read-v2-watch.json` and is bound to the successor package and existing policy ID. The V1 scope remains intact for rollback. At most 42 current WATCH symbols warm after current ELIGIBLE symbols. They share the existing 10/minute local cap, six attempts per tick, and the COMPASS reservation in the shared meter. Sentinel activity aborts/blocks Compass transport. The loopback `GET /api/compass-watch-evidence?profile=M30` reads cached bars only, requires the shadow header, refuses Origin, rechecks authority and current state, and exposes incomplete rows without journal access. WATCH rows never publish Compass qualification until Sentinel promotes them.

## Offline validation

From the repository root:

```sh
python3 releases/compass-watch-v1/build.py
cd releases/compass-watch-v1/out && sha256sum -c SHA256SUMS && cd -
python3 releases/compass-watch-v1/test_transaction.py -v
python3 - <<'PY'
import tarfile, tempfile, pathlib, subprocess
archive=pathlib.Path('releases/compass-watch-v1/out/SENTINEL-WATCH.tar.gz')
with tempfile.TemporaryDirectory(prefix='sentinel-watch-http-') as directory:
    with tarfile.open(archive) as source: source.extractall(directory, filter='data')
    subprocess.run(['node','releases/compass-watch-v1/test_service.mjs',directory,directory],check=True)
PY
node --test test/real-store-replay.test.mjs test/compass-shadow.test.mjs
```

The transaction suite uses a disposable root and simulated systemd. The HTTP test runs the **packaged service server** with a fake public transport and no external network. Neither test proves real `ax-sentinel` effective access or a real systemd start. The installed predecessor package and all 44 payload files were verified read-only against the pinned manifest; the installed unit bytes were read-only hashed as `9f436a7a6d9e5d317e9f12ad2bf686ec529086e27c58b78455efd05b891a5551`. Those observations are not activation evidence.

## One future owner operation

This block is for a separately authorized maintenance window, 5–29 minutes after an M30 close, when no cycle lock exists. It performs no action now. Set `ACTION=rollback` in the same block for an explicit later reversal. The operator verifies the exact bytes copied into a fresh root-controlled `/run` directory before executing them. Only one `sudo` invocation is used; the temporary execution copy is removed on all exits. The installer refuses a conflicting destination or changed predecessor and automatically restores the old unit/policy on a failed start. It never removes a lock.

Before stopping the predecessor, the live installer verifies that current REST DNS answers stay within the existing policy route, then runs the same restricted transient unit in **check-only** mode. This preflight performs no WebSocket observation. The full shadow observation is a separate, bounded post-install action; neither its real result nor effective `ax-sentinel` directory traversal has been established by the offline fixture.

```sh
ACTION=install
sudo /usr/bin/python3 -IB - "$ACTION" <<'PY'
import hashlib,os,pathlib,shutil,stat,subprocess,sys,tempfile
source=pathlib.Path('/home/axodus/.codex/worktrees/compass-m30-watch/Sentinel/releases/compass-watch-v1')
action=sys.argv[1]
if action not in ('install','rollback','observe'): raise SystemExit('INVALID_ACTION')
expected={'install_successor.py':'ceb3642a0f48e991b250e7f442c83da1e4f8c2ce25d2c77e7906c6fa8257a052',
          'out/SENTINEL-WATCH.tar.gz':'2d1065a5fa144a46d4d53322d7e0837f21bf428715b47f0246115d06dbf29375'}
protected=pathlib.Path(tempfile.mkdtemp(prefix='sentinel-watch-',dir='/run'))
os.chmod(protected,0o700)
try:
    for name,digest in expected.items():
        fd=os.open(source/name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as stream:
            info=os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_size>2_000_000: raise SystemExit('SOURCE_FILE_INVALID')
            data=stream.read()
        if hashlib.sha256(data).hexdigest()!=digest: raise SystemExit('SOURCE_HASH_MISMATCH')
        target=protected/name;target.parent.mkdir(parents=True,exist_ok=True)
        with target.open('xb') as output:output.write(data);output.flush();os.fsync(output.fileno())
        os.chmod(target,0o400)
        if hashlib.sha256(target.read_bytes()).hexdigest()!=digest: raise SystemExit('COPY_HASH_MISMATCH')
    subprocess.run(['/usr/bin/python3','-IB',str(protected/'install_successor.py'),action],
                   env={'PATH':'/usr/bin:/bin'},check=True)
finally:
    shutil.rmtree(protected)
PY
```

Expected install result: `SUCCESSOR_READY` with the pinned package and manifest. A refusal or rollback is **not** operational acceptance. Confirm `/api/state?profile=M30` preflight PASS and watchdog status, the shadow read route on loopback with its header, and no change to private C06/history. The real trial is accepted only after a scheduled M30 close produces a completed, nonzero-coverage Sentinel receipt and the shadow report uses the matching cutoff. If the original lock is orphaned, stop; ownership/liveness must be proven and the artifact preserved through a separate reversible procedure.

To run one restricted observation after installation, use the same block with `ACTION=observe`. The result requires `SHADOW_FINISHED` with `CURRENT`, and reports `snapshotSource=SENTINEL_REST`. The observer receives M5 WebSocket closes but the Sentinel eligibility snapshot remains produced by the existing REST cycle. It does not validate an independent WS Sentinel snapshot or claim end-to-end WS collection. Runtime is bounded at 2,520 seconds; failed or timed-out trials stop the transient unit.
