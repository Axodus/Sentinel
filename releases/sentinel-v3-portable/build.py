#!/usr/bin/env python3
"""Build the portable Sentinel V3 DEV distribution from the public R1 seal."""
import gzip, hashlib, io, json, sys, tarfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
BASE=HERE.parent/'source/SENTINEL-V02-WATCHDOG-CONTINUOUS-R1.tar.gz'
BASE_SHA='c886743800a776e05e3c5b8eadd38c4a17ee78d6260ab09a76e576d18676ed2b'
BASE_MANIFEST='09490d38a3038b32888dd2c198681187c127ad28c4ecf55d74dc62a3a8641373'
CORE='trading-core/services/trading-core'
PROFILE=CORE+'/dev/sentinel-profile-watch'
# Only the runtime dependencies of the local V3 entry; omit host operators.
RUNTIME={PROFILE+'/'+n for n in ('server.mjs','profile-watch.mjs','m30-close-watchdog.mjs',
    'receipt-read-model.mjs','index.html','assets/Inter-OFL.txt','assets/favicon.png',
    'assets/inter-roman-latin.woff2','assets/sentinel-optical-unit.webp')}
RUNTIME.update({CORE+'/compass/bridge.mjs',CORE+'/compass/compass.py',
    CORE+'/compass/shared-public-meter.mjs',
    CORE+'/scripts/asset-selection-offline.mjs','dist-test/package.json'})
RUNTIME.update('dist-test/'+CORE+'/src/market-data/binance/'+n for n in
    ('AssetSelectionM30.js','BinanceUniverseScanner.js','BinanceUsdMFuturesPublicClient.js'))
V3=('selection.mjs','service.mjs','loading.mjs','transport.mjs','local-entry.mjs','test-selection.mjs')

def sha(b): return hashlib.sha256(b).hexdigest()
def build(out):
    from server_adapter import adapt
    from watchdog_adapter import adapt as watchdog
    from receipt_adapter import adapt as receipt
    provenance=json.loads((HERE/'PROVENANCE.json').read_text())
    expected={'source/v3/'+name for name in V3}
    expected.add('source/'+PROFILE+'/shadow/bars.mjs')
    digests=provenance['sourceSha256']
    if set(digests)!=expected or any(sha((HERE/name).read_bytes())!=digests[name] for name in expected):
        raise ValueError('SOURCE_DIGEST_MISMATCH')
    raw=BASE.read_bytes()
    if sha(raw)!=BASE_SHA: raise ValueError('BASE_ARCHIVE_MISMATCH')
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tar:
        manifest=tar.extractfile('MANIFEST.json').read()
        if sha(manifest)!=BASE_MANIFEST: raise ValueError('BASE_MANIFEST_MISMATCH')
        spec={r['path']:(r['size'],r['sha256'],r['mode']) for r in json.loads(manifest)['files']}
        files={}
        for m in tar:
            if m.name=='MANIFEST.json': continue
            if not m.isfile(): raise ValueError('BASE_MEMBER_INVALID')
            data=tar.extractfile(m).read()
            if spec.get(m.name)!=(len(data),sha(data),m.mode): raise ValueError('BASE_PAYLOAD_MISMATCH')
            if m.name in RUNTIME: files[m.name]=data
    if files.keys()!=RUNTIME: raise ValueError('RUNTIME_MISSING')
    files[PROFILE+'/server.mjs']=adapt(files[PROFILE+'/server.mjs'].decode()).encode()
    from ui_adapter import adapt as ui
    files[PROFILE+'/index.html']=ui(files[PROFILE+'/index.html'].decode()).encode()
    files[PROFILE+'/m30-close-watchdog.mjs']=watchdog(files[PROFILE+'/m30-close-watchdog.mjs'].decode()).encode()
    files[PROFILE+'/receipt-read-model.mjs']=receipt(files[PROFILE+'/receipt-read-model.mjs'].decode()).encode()
    files[PROFILE+'/shadow/bars.mjs']=(HERE/'source'/PROFILE/'shadow/bars.mjs').read_bytes()
    for name in V3: files['v3/'+name]=(HERE/'source/v3'/name).read_bytes()
    manifest=(json.dumps({'schemaVersion':1,'baseSha256':BASE_SHA,'files':[
        {'path':n,'size':len(b),'sha256':sha(b),'mode':0o444} for n,b in sorted(files.items())]},
        separators=(',',':'))+'\n').encode()
    files['MANIFEST.json']=manifest
    stream=io.BytesIO()
    with tarfile.open(fileobj=stream,mode='w',format=tarfile.PAX_FORMAT) as tar:
        for name,data in sorted(files.items()):
            item=tarfile.TarInfo(name);item.mode=0o444;item.size=len(data)
            tar.addfile(item,io.BytesIO(data))
    payload=gzip.compress(stream.getvalue(),mtime=0)
    out.mkdir(parents=True,exist_ok=True)
    (out/'MANIFEST.json').write_bytes(manifest)
    (out/'SENTINEL-V3-DEV.tar.gz').write_bytes(payload)
    print('packageSha256='+sha(payload));print('manifestSha256='+sha(manifest))
if __name__=='__main__':
    if len(sys.argv)!=2: raise SystemExit('usage: build.py OUTPUT_DIRECTORY')
    build(Path(sys.argv[1]))
