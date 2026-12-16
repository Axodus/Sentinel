# Sentinel V3 Rev.03 portable DEV distribution

Build and install the isolated V3 runtime from a clean Sentinel clone. The installer
only manages files under an explicit local prefix. It never changes a system service,
network policy, credentials, an existing Sentinel store, or market authority.

## Offline installation

Requirements: Python 3.11+ and Node.js 22+. No package download is needed.
From the repository root:

```sh
set -eu
work="$(mktemp -d)"
python3 releases/sentinel-v3-portable/build.py "$work/bundle"
(cd "$work/bundle" && sha256sum SENTINEL-V3-DEV.tar.gz MANIFEST.json)
digest="$(sha256sum "$work/bundle/SENTINEL-V3-DEV.tar.gz" | cut -d' ' -f1)"
python3 releases/sentinel-v3-portable/test_bundle.py "$work/bundle/SENTINEL-V3-DEV.tar.gz"
python3 releases/sentinel-v3-portable/install.py install --prefix "$work/install" \
  --archive "$work/bundle/SENTINEL-V3-DEV.tar.gz" --sha256 "$digest"
node "$work/install/current/v3/local-entry.mjs" --fixture --state-dir "$work/state" --port 4182
```

Open `http://127.0.0.1:4182/app`. This is synthetic data, not a live market feed.
Stop with Ctrl+C. The test uses a separate disposable directory and a loopback HTTP
server; it checks the installed entry, selection, Compass projection, manual API,
hash rejection, state preservation and rollback.

## Rollback

Installing a second distinct verified archive retains the previous release. Stop the
local process first, then run:

```sh
python3 releases/sentinel-v3-portable/install.py status --prefix "$work/install"
python3 releases/sentinel-v3-portable/install.py rollback --prefix "$work/install"
```

Rollback switches the `current` and `previous` pointers; state and release files
are retained. Restart the intended local process explicitly. No rollback is possible
until a previous release exists.

## Authorized live use

The normal entry refuses to start without an explicitly pinned authority adapter.
Use `--adapter /absolute/path/to/adapter.mjs --adapter-sha256 SHA256` instead of
`--fixture` only after the host administrator has provisioned and reviewed that
adapter and the corresponding restricted network policy. The file must be root-owned,
regular, not group/world writable, and match the supplied digest. The adapter exports
`openAuthorizedSession({runtime,directory,calibration,publicRequestWeight,fromKline})`.
It returns `authorize()`, `authorizeWss()`, `instruments`, `arrivalMs`,
`sharedMeter`, `get(path,query,timeoutMs)`, `compassWorker` and optionally
`compassM5` and `close()`. Authorization must bind the deployed manifest, service
identity, permitted destinations, universe, shared meter and revocation; `get`
must use the existing authorized public transport. The runtime reserves actual
request weight through `sharedMeter` before dispatch and uses only the fixed
market-stream route for WSS. The adapter must not create a second meter or grant
unrestricted network access. Revocation stops the process.

Host policy, service registration, authority provisioning, real market access and
operational acceptance are deliberately separate. No live adapter or host state is
bundled. The portable installation does not migrate or replace an existing service.
Selection calibration is explicitly `PROVISIONAL_DEV`; it is not an approved
production configuration.

## Provenance

`PROVENANCE.json` pins the imported source files. The builder verifies these and the
public R1 archive and manifest before constructing the deterministic bundle. The
original runtime layout is retained for module compatibility; it does not include
Trading execution code. The source, adapters and build scripts are reviewable in this
directory. No installed history, host addresses, secrets or operational scopes are
included.
