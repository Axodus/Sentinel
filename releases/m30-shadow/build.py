"""Reproduce the additive M30 shadow package from the sealed PAPER_M1 archive."""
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
BASE='8207730560997c7f1f287c82e6b9daa1799ea1a02c5f3b99b0b18d48600ab791'
BASE_MANIFEST='919b7dc36c2dbce1b37dcc88ca29b12151b6a7b917824a97899010eec16dc03e'
BASE_NAME='SENTINEL-PAPER-M1-V1.tar.gz'
OLD='/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1-compass-hot-v03-paper-m1-v1'
NEW=OLD+'-shadow1'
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
    if sha(files.pop('MANIFEST.json'))!=BASE_MANIFEST or len(files)!=38: raise ValueError('WRONG_MANIFEST')
    controller=PREFIX+'dev-service-successor-v1.mjs'
    marker='const LEGACY_PACKAGE_SHA256S = Object.freeze([\n'
    files[controller]=once(once(files[controller].decode(), OLD,NEW),marker,marker+f"  '{BASE}',\n").encode()
    files[controller]=once(files[controller].decode(),'return { get: async (path, query, timeout, signal) => {',
        'return { offlineMock: offlineMock && upstream.offlineMock === true, get: async (path, query, timeout, signal) => {').encode()
    manual=PREFIX+'manual-public-r1m3.mjs'
    text="""import { captureM30 } from './shadow/m30-evidence.mjs';
import { commitCapture } from './shadow/feed.mjs';
"""+files[manual].decode()
    text=once(text,'  let roundResult = null;', '  let capture;\n  let roundResult = null;')
    text=once(text,'const adapter = createBoundedPublicRound({ transport: guarded,',"""capture=captureM30(guarded,evaluatedAt,now);
    const adapter = createBoundedPublicRound({ transport: capture.transport,""")
    text=once(text,'  return { status: receipt.status, terminalState:',"""  if (capture) commitCapture(capture,roundResult,receipt);
  return { status: receipt.status, terminalState:""")
    files[manual]=text.encode()
    server=PREFIX+'server.mjs'
    marker="      } else if (request.method === 'GET' && url.pathname === '/api/compass') {"
    text="import { projectSeed, schema as shadowSchema } from './shadow/feed.mjs';\n"+files[server].decode()
    files[server]=once(text,marker,(HERE/'route.inc').read_text()+marker).encode()
    for name in ['bars.mjs','m30-evidence.mjs','evaluator.mjs']:
        source=(ROOT/'shadow'/name).read_text()
        source=source.replace('../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/','../')
        source=source.replace('../releases/compass-hot-v03/overlay/','../../../compass/')
        files[PREFIX+'shadow/'+name]=source.encode()
    for name in ['feed.mjs','compare.mjs','observe.mjs','supervisor-control.mjs']:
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
    script=(HERE/'apply.in').read_text().replace('@BUNDLE@',sha(bundle)).replace('@CHECKPOINT@',(HERE/'checkpoint.py').read_text())
    (OUT/'apply.sh').write_text(script)
    hashes+=sha(script.encode())+'  apply.sh\n'
    (OUT/'SHA256SUMS').write_text(hashes)
    print(hashes,end='')
if __name__=='__main__':
    build(Path(sys.argv[1]))
