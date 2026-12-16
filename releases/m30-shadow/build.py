"""Reproduce the additive M30 shadow package for transaction fixtures from the sealed active Shadow archive."""
import gzip
import hashlib
import io
import json
import runpy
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
    transform=runpy.run_path(str(HERE/'installer.in'))['successor_controller']
    files[controller]=transform(files[controller])
    profile=ROOT/'runtime/r1'/PREFIX
    for name in ['ticker-bridge','ticker-capture','m30-shadow-scope','shadow-market-capture']:
        files[PREFIX+name+'.mjs']=(profile/(name+'.mjs')).read_bytes()
    # Match the wide collector's supported symbol syntax. Filter only the
    # projected handoff, leaving the Sentinel transport body untouched.
    ticker=PREFIX+'ticker-bridge.mjs'
    files[ticker]=once(files[ticker].decode(), '[A-Z0-9]{2,20}USDT', '[A-Z0-9]{1,20}USDT').encode()
    ticker=PREFIX+'ticker-capture.mjs'
    files[ticker]=once(files[ticker].decode(), ',rows});',
        ",rows:Array.isArray(rows) ? rows.filter(row=>typeof row?.symbol==='string' && /^[A-Z0-9]{1,20}USDT$/.test(row.symbol)) : rows});").encode()
    manual=PREFIX+'manual-public-r1m3.mjs'
    source=once(files[manual].decode(),'verifyTerminal = async () => {},',
                'verifyTerminal = async () => {}, tickerCaptureFactory = null,')
    source=once(source,'capture=captureM30(guarded,evaluatedAt,now);',
                'capture=captureM30(tickerCaptureFactory?.(guarded,evaluatedAt,now) ?? guarded,evaluatedAt,now);')
    source=once(source,"if (capture) commitCapture(capture,roundResult,receipt);",
                "if (capture) commitCapture(capture,roundResult,receipt);\n  commitRoundProof(roundResult,receipt);")
    files[manual]=("import { commitRoundProof } from './shadow/round-proof.mjs';\n"+source).encode()
    server=PREFIX+'server.mjs'
    route_source=(profile/'server.mjs').read_text()
    start=route_source.index("      } else if (request.method === 'GET' && url.pathname === '/api/shadow-market')")
    end=route_source.index("      } else if (request.method === 'GET' && url.pathname === '/api/compass')",start)
    routes=route_source[start:end].replace('liveController?.shadowTickerBroker','liveController?.readShadowTicker').replace('liveController.shadowTickerBroker.read(','liveController.readShadowTicker(')
    marker="      } else if (request.method === 'GET' && request.url === '/api/compass-shadow?profile=M30') {"
    routes="""      } else if (request.method === 'GET' && url.pathname === '/api/shadow-round') {
        if (!liveController?.readShadowRound || request.headers.host !== '127.0.0.1:'+server.address().port ||
            request.headers.origin || request.headers['x-sentinel-shadow']!=='1' ||
            [...url.searchParams.keys()].length!==1 || url.searchParams.getAll('closeAt').length!==1) {
          return send(403,{error:'LOCAL_ONLY'});
        }
        try { return send(200,await liveController.readShadowRound(url.searchParams.get('closeAt'))); }
        catch { return send(503,{error:'SHADOW_ROUND_UNAVAILABLE'}); }
"""+routes
    files[server]=once(files[server].decode(),marker,routes+marker).encode()
    for name in ['observe.mjs','supervisor-control.mjs','observe-wide.mjs']:
        files[PREFIX+'shadow/'+name]=(HERE/name).read_bytes()
    for name in ['bars.mjs','m30-kline-source.mjs','m30-shadow-producer.mjs',
                 'market-handoff-client.mjs','ticker-http-client.mjs','round-proof.mjs']:
        source=(ROOT/'shadow'/name).read_text()
        source=source.replace('../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/','../')
        source=source.replace('../runtime/r1/trading-core/services/trading-core/scripts/','../../../scripts/')
        files[PREFIX+'shadow/'+name]=source.encode()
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
