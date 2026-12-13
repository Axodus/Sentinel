"""Reproduce the additive M30 shadow package for transaction fixtures from the sealed active Shadow archive."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
OUT=HERE/'out'
BASE='cb8a0a857098aba17ebe5e87f348b265ba0f2794ced96ea13ae734858b1f78cd'
BASE_MANIFEST='46c92a027c299233291fefded3a70050299dcdaab5456bb50dd2556d92f33bed'
BASE_NAME='SENTINEL-SHADOW.tar.gz'
OLD='/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1-compass-hot-v03-paper-m1-v1-shadow1'
NEW=OLD+'-meter-trial'
PREFIX='trading-core/services/trading-core/dev/sentinel-profile-watch/'
sha=lambda b:hashlib.sha256(b).hexdigest()

def once(source,old,new):
    if source.count(old)!=1:
        raise ValueError('SOURCE_DRIFT '+old[:35])
    return source.replace(old,new)

def pack(entries):
    stream=io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w') as archive:
        for name,data in entries.items():
            member=tarfile.TarInfo(name)
            member.mode,member.size=0o444,len(data)
            member.uname=member.gname='root'
            archive.addfile(member,io.BytesIO(data))
    return gzip.compress(stream.getvalue(),compresslevel=9,mtime=0)

def build(base):
    data=(base/BASE_NAME).read_bytes()
    if sha(data)!=BASE: raise ValueError('WRONG_PREDECESSOR')
    OUT.mkdir(exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        files={i.name:archive.extractfile(i).read() for i in archive}
    if sha(files.pop('MANIFEST.json'))!=BASE_MANIFEST or len(files)!=44: raise ValueError('WRONG_MANIFEST')
    controller=PREFIX+'dev-service-successor-v1.mjs'
    marker='const LEGACY_PACKAGE_SHA256S = Object.freeze([\n'
    files[controller]=once(once(files[controller].decode(), OLD,NEW),marker,marker+f"  '{BASE}',\n").encode()
    for name in ['observe.mjs','supervisor-control.mjs']:
        files[PREFIX+'shadow/'+name]=(HERE/name).read_bytes()
    manifest=(json.dumps({'schemaVersion':1,'files':[
        dict(path=k,sha256=sha(v),size=len(v),mode=292) for k,v in sorted(files.items())]},
        separators=(',',':'))+'\n').encode()
    payload=pack({'MANIFEST.json':manifest,**dict(sorted(files.items()))})
    operator=(HERE/'installer.in').read_bytes().replace(b'@PACKAGE@',sha(payload).encode()).replace(b'@MANIFEST@',sha(manifest).encode())
    release={'SENTINEL-SHADOW.tar.gz':payload,'install_successor.py':operator}
    bundle=pack(release)
    hashes=''
    for name,content in {**release,'MANIFEST.json':manifest,'UPDATE.tar.gz':bundle}.items():
        (OUT/name).write_bytes(content)
        hashes+=sha(content)+'  '+name+'\n'
    script=(HERE/'apply.in').read_text().replace('@BUNDLE@',sha(bundle))
    (OUT/'apply.sh').write_text(script)
    hashes+=sha(script.encode())+'  apply.sh\n'
    (OUT/'SHA256SUMS').write_text(hashes)
    print(hashes,end='')
if __name__=='__main__':
    build(Path(sys.argv[1]))
