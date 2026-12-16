#!/usr/bin/env python3
"""Exercise the installer and installed HTTP entry in a disposable directory."""
import hashlib, io, json, os, select, subprocess, sys, tarfile, tempfile, time, urllib.request
import re
from pathlib import Path
from install import verify

HERE=Path(__file__).resolve().parent
def sha(data): return hashlib.sha256(data).hexdigest()
def request(url,body=None,headers=None):
    with urllib.request.urlopen(urllib.request.Request(url,data=body,headers=headers or {}),timeout=8) as r:
        return r.read()
def prior_fixture(raw):
    # A distinct, valid predecessor for pointer/rollback testing only.
    files=verify(raw,sha(raw))
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tar:
        manifest=json.loads(tar.extractfile('MANIFEST.json').read())
    name='fixture-predecessor.txt'; files[name]=b'Offline rollback fixture\n'
    manifest['files'].append({'path':name,'size':len(files[name]),'sha256':sha(files[name]),'mode':0o444})
    files['MANIFEST.json']=(json.dumps(manifest,separators=(',',':'))+'\n').encode()
    out=io.BytesIO()
    with tarfile.open(fileobj=out,mode='w:gz') as tar:
        for n,b in sorted(files.items()):
            m=tarfile.TarInfo(n);m.size=len(b);m.mode=0o444
            tar.addfile(m,io.BytesIO(b))
    return out.getvalue()
def main(archive):
    raw=Path(archive).read_bytes(); verify(raw,sha(raw))
    with tempfile.TemporaryDirectory(prefix='sentinel-portable-test-') as tmp:
        root=Path(tmp); prefix=root/'install'; prior=root/'prior.tar.gz'; prior.write_bytes(prior_fixture(raw))
        def cli(*args,check=True):
            return subprocess.run([sys.executable,str(HERE/'install.py'),*map(str,args)],
                                  text=True,capture_output=True,check=check,timeout=30)
        def install(path,digest):
            return cli('install','--prefix',prefix,'--archive',path,'--sha256',digest)
        install(prior,sha(prior.read_bytes()))
        state=prefix/'state';state.mkdir(mode=0o700);(state/'preserve.txt').write_text('unchanged')
        install(Path(archive).resolve(),sha(raw))
        assert os.readlink(prefix/'current')=='releases/'+sha(raw)
        subprocess.run(['node',str(prefix/'current/v3/test-selection.mjs')],check=True,timeout=20)
        bad=cli('install','--prefix',prefix,'--archive',archive,'--sha256','0'*64,check=False)
        assert bad.returncode and 'ARCHIVE_HASH_MISMATCH' in bad.stderr
        p=subprocess.Popen(['node',str(prefix/'current/v3/local-entry.mjs'),'--fixture',
                            '--state-dir',str(state),'--port','0'],stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE,text=True)
        try:
            if not select.select([p.stdout],[],[],12)[0]: raise RuntimeError('READY_TIMEOUT')
            line=p.stdout.readline()
            if not line: raise RuntimeError(p.stderr.read())
            ready=json.loads(line); assert ready['mode']=='FIXTURE'
            base=ready['url'].removesuffix('/app')
            deadline=time.monotonic()+10
            while True:
                loading=json.loads(request(base+'/api/v3-loading?profile=M30'))
                snapshot=json.loads(request(base+'/api/v3-dashboard?profile=M30'))
                if loading.get('initial',{}).get('loaded')==3 and (snapshot.get('lastRound') or {}).get('terminalState')=='COMPLETED': break
                if time.monotonic()>deadline: raise RuntimeError('ROUND_TIMEOUT '+str(loading.get('worker')))
                time.sleep(.05)
            assert snapshot['coverage']=={'supported':3,'evaluated':3,'missing':0}
            assert {r['state'] for r in snapshot['rows']}=={'ELIGIBLE','WATCHING'}
            html=request(base+'/app')
            assert b'Load Data' in html
            token=re.search(rb'name="sentinel-csrf-token" content="([a-f0-9]+)"',html).group(1).decode()
            headers={'origin':base,'sec-fetch-site':'same-origin','content-type':'application/json',
                     'x-sentinel-csrf':token}
            load=json.loads(request(base+'/api/v3-loading?profile=M30',b'',headers))
            assert load['status']=='UP_TO_DATE'
            manual=json.loads(request(base+'/api/refresh?profile=M30',b'',headers))
            assert manual['source']=='MANUAL' and manual['state']['coverage']['evaluated']==3
            after=json.loads(request(base+'/api/v3-dashboard?profile=M30'))
            assert after['snapshotId']==snapshot['snapshotId']
            compass=json.loads(request(base+'/api/compass?profile=M30'))
            assert compass['sentinelCloseAt']==snapshot['lastRound']['closeAt']
            assert (state/'preserve.txt').read_text()=='unchanged'
            print('HTTP_FIXTURE_PASS coverage=3/3 compass=READ_ONLY')
        finally:
            p.terminate()
            try: p.communicate(timeout=10)
            except subprocess.TimeoutExpired: p.kill();p.communicate();raise
        cli('rollback','--prefix',prefix)
        assert os.readlink(prefix/'current')=='releases/'+sha(prior.read_bytes())
        assert (state/'preserve.txt').read_text()=='unchanged'
        print('INSTALL_ROLLBACK_PASS hash_rejection=PASS state_preserved=PASS')
    print('BUNDLE_SHA256',sha(raw))
if __name__=='__main__':
    if len(sys.argv)!=2: raise SystemExit('usage: test_bundle.py ARCHIVE')
    main(sys.argv[1])
