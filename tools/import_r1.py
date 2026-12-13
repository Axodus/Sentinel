#!/usr/bin/env python3
"""Verify and extract the allowlisted Sentinel payload from the R1 archive."""

import argparse
import hashlib
import io
import json
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGE_SHA = "c886743800a776e05e3c5b8eadd38c4a17ee78d6260ab09a76e576d18676ed2b"
MANIFEST_SHA = "09490d38a3038b32888dd2c198681187c127ad28c4ecf55d74dc62a3a8641373"
SERVICE = "trading-core/services/trading-core"
WATCH = f"{SERVICE}/dev/sentinel-profile-watch"
MARKET = f"dist-test/{SERVICE}/src/market-data/binance"
SOURCES = (
    "dist-test/package.json",
    f"{MARKET}/AssetSelectionM30.js",
    f"{MARKET}/BinanceUniverseScanner.js",
    f"{MARKET}/BinanceUsdMFuturesPublicClient.js",
    f"{SERVICE}/compass/bridge.mjs",
    f"{SERVICE}/compass/compass.py",
    f"{SERVICE}/compass/evidence-provider.mjs",
    f"{SERVICE}/compass/installed-worker.mjs",
    f"{SERVICE}/compass/scope.mjs",
    f"{SERVICE}/compass/shared-public-meter.mjs",
    f"{SERVICE}/dev/sentinel-five-pair-budget/five-pair-budget.mjs",
    f"{WATCH}/assets/Inter-OFL.txt",
    f"{WATCH}/assets/favicon.png",
    f"{WATCH}/assets/inter-roman-latin.woff2",
    f"{WATCH}/assets/sentinel-optical-unit.webp",
    f"{WATCH}/dev-service-successor-v1.mjs",
    f"{WATCH}/dev-session-r1-ui-successor.mjs",
    f"{WATCH}/index.html",
    f"{WATCH}/m30-close-watchdog.mjs",
    f"{WATCH}/m30-closed-candle-collector.mjs",
    f"{WATCH}/m30-volume-selection.mjs",
    f"{WATCH}/m30-wide-round.mjs",
    f"{WATCH}/manual-binding-r1m.mjs",
    f"{WATCH}/manual-protected-r1m3.mjs",
    f"{WATCH}/manual-public-r1m3.mjs",
    f"{WATCH}/profile-watch.mjs",
    f"{WATCH}/receipt-read-model.mjs",
    f"{WATCH}/sentinel-inconclusive-publication.mjs",
    f"{WATCH}/server.mjs",
    f"{SERVICE}/scripts/asset-selection-administrative-grant.mjs",
    f"{SERVICE}/scripts/asset-selection-authorization-ledger.mjs",
    f"{SERVICE}/scripts/asset-selection-offline.mjs",
    f"{SERVICE}/scripts/asset-selection-public-adapter-r1m3.mjs",
)
EXCLUDED = {
    "operator/install-dev-service-v1.py",
    f"{SERVICE}/scripts/asset-selection-operational-offline.mjs",
    f"{SERVICE}/scripts/asset-selection-public-adapter.mjs",
}
LOCAL_ADAPTERS = {
    f"{WATCH}/server.mjs": (
        b"\nif (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {",
        ((b"fileURLToPath, pathToFileURL", b"fileURLToPath"), (b"dirname, join, resolve", b"dirname, join")),
    ),
    f"{WATCH}/manual-public-r1m3.mjs": (
        b"\nexport async function runManualProduction(",
        (
            (b"import { pathToFileURL } from 'node:url';\n", b""),
            (b"const STAGE_PLAN = '/opt/axodus/sentinel-profile-watch-manual-r1m3/PLAN.json';\n", b""),
            (b"const STATE_ROOT = '/var/lib/axodus/sentinel/profile-watch-manual-r1m3';\n", b""),
        ),
    ),
    f"{WATCH}/dev-session-r1-ui-successor.mjs": (
        b"\nexport async function startSuccessor(",
        (
            (b"lstat, open, readFile, readdir", b"lstat, open, readdir"),
            (b"import { pathToFileURL } from 'node:url';\n", b""),
            (b"const R1 = '/opt/axodus/sentinel-profile-watch-dev-session-r1/trading-core/services/trading-core/dev/sentinel-profile-watch';\n", b""),
        ),
    ),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_archive(path):
    encoded = path.read_bytes()
    if sha(encoded) != PACKAGE_SHA:
        raise ValueError("R1 archive digest mismatch")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(encoded), mode="r:gz") as archive:
        for member in archive:
            if (member.name in files or member.name not in set(SOURCES) | EXCLUDED | {"MANIFEST.json"}
                    or not member.isfile() or (member.mode, member.uid, member.gid) != (0o444, 0, 0)):
                raise ValueError("Unexpected R1 archive member")
            files[member.name] = archive.extractfile(member).read()
    manifest = files.pop("MANIFEST.json")
    if sha(manifest) != MANIFEST_SHA:
        raise ValueError("R1 manifest digest mismatch")
    document = json.loads(manifest)
    entries = {row["path"]: row for row in document["files"]}
    if document["schemaVersion"] != 1 or len(document["files"]) != 36 or files.keys() != entries.keys():
        raise ValueError("R1 manifest file set mismatch")
    for name, payload in files.items():
        row = entries[name]
        if (row["mode"], row["size"], row["sha256"]) != (0o444, len(payload), sha(payload)):
            raise ValueError(f"R1 payload mismatch at {name}")
    return files


def adapt(name, data):
    if name not in LOCAL_ADAPTERS:
        return data
    marker, edits = LOCAL_ADAPTERS[name]
    if data.count(marker) != 1:
        raise ValueError(f"Activation boundary mismatch at {name}")
    data = data.split(marker, 1)[0]
    for before, after in edits:
        if data.count(before) != 1:
            raise ValueError(f"Activation dependency mismatch at {name}")
        data = data.replace(before, after, 1)
    return data.rstrip() + b"\n"


def write_verified(root, name, data):
    target = root / name
    if target.is_symlink() or (target.exists() and target.read_bytes() != data):
        raise ValueError(f"Conflicting destination {name}")
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as stream:
            stream.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    files = read_archive(args.archive)
    record = []
    for name in SOURCES:
        data = adapt(name, files[name])
        target = f"runtime/r1/{name}"
        write_verified(ROOT, target, data)
        record.append({"path": target, "r1SourceSha256": sha(files[name]), "sha256": sha(data)})
    provenance = {"schemaVersion": 1, "source": "Sentinel Watchdog Continuous R1",
                  "packageSha256": PACKAGE_SHA, "manifestSha256": MANIFEST_SHA, "files": record}
    write_verified(ROOT, "provenance/r1-import.json",
                   (json.dumps(provenance, indent=2) + "\n").encode())
    print(f"Verified 36 R1 files. Imported {len(record)} files, including {len(LOCAL_ADAPTERS)} with host launchers removed.")


if __name__ == "__main__":
    main()
