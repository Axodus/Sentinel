"""Offline-only successor payload. Never executes the installed operator."""
from pathlib import Path
import hashlib, io, gzip, json, tarfile

HERE=Path(__file__).resolve().parent
SOURCE=Path('/home/axodus/.codex/worktrees/sentinel-compass-m5-shadow/Sentinel/releases/m30-shadow/out/SENTINEL-SHADOW.tar.gz')
BASE='cb8a0a857098aba17ebe5e87f348b265ba0f2794ced96ea13ae734858b1f78cd'
BASE_MANIFEST='46c92a027c299233291fefded3a70050299dcdaab5456bb50dd2556d92f33bed'
OLD='/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1-compass-hot-v03-paper-m1-v1-shadow1'
NEW=OLD+'-watch1'
PREFIX='trading-core/services/trading-core/'
def sha(data): return hashlib.sha256(data).hexdigest()
def exactly(data,old,new):
    if data.count(old)!=1: raise ValueError('PREDECESSOR_DRIFT')
    return data.replace(old,new)
def pack(files):
    b=io.BytesIO()
    with tarfile.open(fileobj=b,mode='w') as tar:
        for name,raw in sorted(files.items()):
            i=tarfile.TarInfo(name);i.mode=0o444;i.uid=i.gid=0;i.uname=i.gname='root';i.size=len(raw)
            tar.addfile(i,io.BytesIO(raw))
    return gzip.compress(b.getvalue(),compresslevel=9,mtime=0)
def build():
    raw=SOURCE.read_bytes()
    if sha(raw)!=BASE: raise ValueError('PREDECESSOR_ARCHIVE_CHANGED')
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tar:
        files={m.name:tar.extractfile(m).read() for m in tar}
    manifest=files.pop('MANIFEST.json')
    if sha(manifest)!=BASE_MANIFEST or len(files)!=44: raise ValueError('PREDECESSOR_MANIFEST_CHANGED')
    for name in ('evidence-provider','installed-worker','scope'):
        files[PREFIX+f'compass/{name}.mjs']=(HERE/'overlay'/f'{name}.mjs').read_bytes()
    files[PREFIX+'dev/sentinel-profile-watch/server.mjs']=(HERE/'overlay/server.mjs').read_bytes()
    for name in ('compare','observe'):
        files[PREFIX+f'dev/sentinel-profile-watch/shadow/{name}.mjs']=(HERE/'overlay'/f'{name}.mjs').read_bytes()
    ctl=PREFIX+'dev/sentinel-profile-watch/dev-service-successor-v1.mjs'
    data=files[ctl]
    data=exactly(data,f"stage: '{OLD}',".encode(),f"stage: '{NEW}',".encode())
    data=exactly(data,b'const LEGACY_PACKAGE_SHA256S = Object.freeze([\n',
        b'const LEGACY_PACKAGE_SHA256S = Object.freeze([\n  '+f"'{BASE}',\n".encode())
    files[ctl]=data
    entries=[dict(path=k,sha256=sha(v),size=len(v),mode=292) for k,v in sorted(files.items())]
    new_manifest=(json.dumps({'schemaVersion':1,'files':entries},separators=(',',':'))+'\n').encode()
    payload=pack({'MANIFEST.json':new_manifest,**files})
    out=HERE/'out';out.mkdir(exist_ok=True)
    for name,data in [('SENTINEL-WATCH.tar.gz',payload),('MANIFEST.json',new_manifest)]: (out/name).write_bytes(data)
    installer=(HERE/'install_successor.py').read_bytes()
    (out/'SHA256SUMS').write_text(f'{sha(payload)}  SENTINEL-WATCH.tar.gz\n{sha(new_manifest)}  MANIFEST.json\n{sha(installer)}  ../install_successor.py\n')
    print((out/'SHA256SUMS').read_text(),end='')
if __name__=='__main__':build()
