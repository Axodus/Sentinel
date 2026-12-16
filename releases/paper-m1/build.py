"""Rebuild the opt-in M1 release from the exact v0.3 archive."""
import gzip
import io
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out'
BASE_DIR = HERE.parent / 'compass-hot-v03'
sys.path.insert(0, str(BASE_DIR))
import install_successor as base


def patched(source, name):
    with tempfile.TemporaryDirectory() as directory:
        target = Path(directory) / 'target'
        target.write_bytes(source)
        subprocess.run(['/usr/bin/patch', '--batch', '--fuzz=0', str(target)],
                       input=(HERE / name).read_bytes(), check=True, capture_output=True)
        return target.read_bytes()


def build():
    OUT.mkdir(exist_ok=True)
    source = (BASE_DIR / 'install_successor.py').read_bytes()
    if base.sha(source) != '1b41628e554a1de7c64230576a00e3fc9cacdf1fca9ec1692f830d0f94cac83d':
        raise RuntimeError('PREDECESSOR_INSTALLER_MISMATCH')
    _, files = base.verify_archive(base.ARCHIVE.read_bytes())
    meter = base.COMPASS + '/shared-public-meter.mjs'
    files[meter] = patched(files[meter], 'meter.patch')
    files[base.SERVER] = patched(files[base.SERVER], 'server.patch')
    files[base.PROFILE + '/paper-m1.mjs'] = (HERE / 'paper-m1.mjs').read_bytes()
    stage = base.NEW.encode()
    controller = files[base.CONTROLLER]
    marker = b'const LEGACY_PACKAGE_SHA256S = Object.freeze([\n'
    if controller.count(stage) != 1 or controller.count(marker) != 1:
        raise RuntimeError('CONTROLLER_BINDING_MISMATCH')
    files[base.CONTROLLER] = controller.replace(stage, stage+b'-paper-m1-v1').replace(
        marker, marker + f"  '{base.PACKAGE}',\n".encode())
    manifest = base.json_bytes({"schemaVersion": 1, "files": [
        {"path": name, "sha256": base.sha(data), "size": len(data), "mode": 0o444}
        for name, data in sorted(files.items())]})
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w') as archive:
        for name, data in [('MANIFEST.json', manifest), *sorted(files.items())]:
            entry = tarfile.TarInfo(name)
            entry.mode, entry.size = 0o444, len(data)
            entry.uname = entry.gname = 'root'
            archive.addfile(entry, io.BytesIO(data))
    data = gzip.compress(stream.getvalue(), compresslevel=9, mtime=0)
    operator = patched(source, 'installer.patch').replace(b'@PACKAGE@', base.sha(data).encode()).replace(
        b'@MANIFEST@', base.sha(manifest).encode())
    for name, contents in [('MANIFEST.json', manifest), ('SENTINEL-PAPER-M1-V1.tar.gz', data),
                           ('install_successor.py', operator)]:
        (OUT / name).write_bytes(contents)
        print(base.sha(contents), name)


if __name__ == '__main__':
    build()
