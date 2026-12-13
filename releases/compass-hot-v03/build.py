"""Reproduce the separately validated Compass v0.3 variant of R1."""

import gzip
import io
import tarfile

import install_successor as release

HERE = release.ARCHIVE.parent
R1 = HERE.parent / "source/SENTINEL-V02-WATCHDOG-CONTINUOUS-R1.tar.gz"


def read_release(path, digest, manifest_digest, count):
    data = path.read_bytes()
    if release.sha(data) != digest:
        raise RuntimeError("INPUT_ARCHIVE_HASH_MISMATCH")
    manifest, files = release.unpack(data)
    if release.sha(manifest) != manifest_digest:
        raise RuntimeError("INPUT_MANIFEST_HASH_MISMATCH")
    release.verify_payload(release.manifest_entries(manifest, count), files)
    return manifest, files


def build():
    _, original = read_release(R1, release.BASE, release.BASE_MANIFEST, 36)
    files = dict(original)
    for name in release.COMPASS_DELTA | {release.OBSERVER}:
        files[name] = (HERE / "overlay" / name.rsplit("/", 1)[-1]).read_bytes()
    files[release.CONTROLLER] = release.successor_controller(original[release.CONTROLLER])
    release.verify_delta(original, files)
    manifest = release.json_bytes({"schemaVersion": 1, "files": [
        {"path": name, "sha256": release.sha(data), "size": len(data), "mode": 0o444}
        for name, data in sorted(files.items())
    ]})
    if manifest != (HERE / "MANIFEST.json").read_bytes():
        raise RuntimeError("RELEASE_MANIFEST_MISMATCH")
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w", format=tarfile.PAX_FORMAT) as archive:
        for name, data in [("MANIFEST.json", manifest), *sorted(files.items())]:
            member = tarfile.TarInfo(name)
            member.mode, member.size = 0o444, len(data)
            member.uname = member.gname = "root"
            archive.addfile(member, io.BytesIO(data))
    sealed = gzip.compress(stream.getvalue(), compresslevel=9, mtime=0)
    release.verify_archive(sealed)
    if release.ARCHIVE.exists():
        if release.ARCHIVE.read_bytes() != sealed:
            raise RuntimeError("RELEASE_DESTINATION_CONFLICT")
    else:
        with release.ARCHIVE.open("xb") as handle:
            handle.write(sealed)
    print(f"PACKAGE_BUILT sha256={release.sha(sealed)}")


if __name__ == "__main__":
    build()
