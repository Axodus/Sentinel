"""Create a deterministic Run Analysis successor from the pinned R1 archive."""
import argparse
import gzip
import io
import subprocess
import tarfile
import tempfile
from pathlib import Path

import install_successor as release

HERE = Path(__file__).resolve().parent


def read_predecessor(path):
    data = path.read_bytes()
    if release.sha(data) != release.BASE:
        raise RuntimeError("BASE_ARCHIVE_HASH_MISMATCH")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for item in archive:
            if (not item.isfile() or item.name in files or item.name.startswith("/")
                    or any(part in {"", ".", ".."} for part in item.name.split("/"))
                    or (item.mode, item.uid, item.gid) != (0o444, 0, 0)):
                raise RuntimeError("BASE_ARCHIVE_MEMBER_INVALID")
            files[item.name] = archive.extractfile(item).read()
    manifest = files.pop("MANIFEST.json")
    if release.sha(manifest) != release.BASE_MANIFEST:
        raise RuntimeError("BASE_MANIFEST_HASH_MISMATCH")
    release.verify_payload(release.manifest_entries(manifest), files)
    return manifest, files


def build(predecessor):
    _, originals = read_predecessor(predecessor)
    with tempfile.TemporaryDirectory(prefix="sentinel-run-analysis-build-") as temporary:
        root = Path(temporary)
        for name, content in originals.items():
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        subprocess.run(["/usr/bin/patch", "-s", "--batch", "--forward", "-F", "0", "-p1",
                        "-i", str(HERE / "run-analysis.patch")], cwd=root, check=True)
        files = {item.relative_to(root).as_posix(): item.read_bytes() for item in root.rglob("*") if item.is_file()}
    if files.keys() != originals.keys():
        raise RuntimeError("PATCH_FILESET_MISMATCH")
    if {n for n in files if files[n] != originals[n]} != release.DELTA:
        raise RuntimeError("PATCH_DELTA_MISMATCH")
    files[release.CONTROLLER] = release.successor_controller(files[release.CONTROLLER])
    release.verify_runtime_contract(files)
    manifest = release.json_bytes({"schemaVersion": 1, "files": [
        {"path": name, "sha256": release.sha(content), "size": len(content), "mode": 0o444}
        for name, content in sorted(files.items())
    ]})
    content = io.BytesIO()
    with tarfile.open(fileobj=content, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for name, data in [("MANIFEST.json", manifest), *sorted(files.items())]:
            info = tarfile.TarInfo(name)
            info.mode, info.size = 0o444, len(data)
            info.uname = info.gname = "root"
            archive.addfile(info, io.BytesIO(data))
    output = io.BytesIO()
    with gzip.GzipFile(filename="", fileobj=output, mode="wb", compresslevel=9, mtime=0) as gzip_file:
        gzip_file.write(content.getvalue())
    return manifest, output.getvalue()


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("predecessor", type=Path)
    args.add_argument("--out", type=Path, default=HERE)
    options = args.parse_args()
    manifest, archive = build(options.predecessor)
    release.verify_archive(archive)
    if (HERE / "MANIFEST.json").read_bytes() != manifest:
        raise RuntimeError("RELEASE_MANIFEST_DOES_NOT_MATCH_BUILD")
    for target, data in [(options.out / release.ARCHIVE.name, archive)]:
        if target.exists():
            if target.read_bytes() != data:
                raise RuntimeError("RELEASE_DESTINATION_CONFLICT")
        else:
            with target.open("xb") as handle:
                handle.write(data)
    print(f"PACKAGE_BUILT sha256={release.sha(archive)}")


if __name__ == "__main__":
    main()
