"""Seal the isolated integrated rehearsal; this archive has no host installer."""
import gzip
import hashlib
import io
import json
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent / 'out'
SOURCES = (
    'shadow',
    'runtime/r1/trading-core/services/trading-core/scripts',
    'runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch',
    'runtime/r1/dist-test/trading-core/services/trading-core/src/market-data/binance',
    'releases/compass-hot-v03/overlay',
    'releases/compass-hot-v03/test',
    'test/p0-integrated-replay.test.mjs',
    'test/export-preclose.test.mjs',
)
SUFFIXES = {'.mjs', '.js', '.py', '.html', '.json'}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source_files():
    paths = []
    for entry in SOURCES:
        item = ROOT / entry
        paths.extend(item.rglob('*') if item.is_dir() else [item])
    files = {}
    for item in sorted(set(paths)):
        if item.suffix not in SUFFIXES or not item.is_file() or item.is_symlink():
            continue
        relative = str(item.relative_to(ROOT))
        files[relative] = item.read_bytes()
    return files


def main():
    files = source_files()
    manifest = {'schema': 'SENTINEL_ISOLATED_REHEARSAL_V1',
                'authority': 'OFFLINE_FIXTURE_ONLY',
                'files': [{'path': path, 'sha256': sha(data), 'size': len(data)}
                          for path, data in files.items()]}
    files['REHEARSAL-MANIFEST.json'] = (json.dumps(manifest, sort_keys=True,
                                                  separators=(',', ':')) + '\n').encode()
    payload = io.BytesIO()
    with tarfile.open(fileobj=payload, mode='w') as tar:
        for path, data in sorted(files.items()):
            info = tarfile.TarInfo(path)
            info.size = len(data)
            info.mode = 0o444
            info.mtime = 0
            tar.addfile(info, io.BytesIO(data))
    archive = gzip.compress(payload.getvalue(), mtime=0)
    OUT.mkdir(exist_ok=True)
    target = OUT / 'SENTINEL-P0-ISOLATED-REHEARSAL.tar.gz'
    target.write_bytes(archive)
    (OUT / 'REHEARSAL-MANIFEST.json').write_bytes(files['REHEARSAL-MANIFEST.json'])
    (OUT / 'REHEARSAL-SHA256SUMS').write_text(
        f'{sha(archive)}  {target.name}\n'
        f'{sha(files["REHEARSAL-MANIFEST.json"])}  REHEARSAL-MANIFEST.json\n')
    print(sha(archive), target)


if __name__ == '__main__':
    main()
