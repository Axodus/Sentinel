#!/usr/bin/env python3
"""Protected, no-network preflight for the isolated V2 trial candidate."""
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import subprocess
import sys
import tarfile
import tempfile
import stat

PACKAGE = 'c8d428950bb1279f8586ae6c7067e446219ce1653ed487389b51b7960468c62a'
PREDECESSOR = '64ec780c6e1871b50df3082b1c170e77ab113b007ab6cf9ae439060f609f5bef'
SCOPE = Path('/etc/axodus/sentinel/m30-shadow-read-v2.json')
STAGE = Path('/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1-compass-hot-v03-paper-m1-v1-shadow1-meter-trial')
STORE = Path('/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1/store')
ARCHIVE = Path(__file__).with_name('SENTINEL-P0-ISOLATED-REHEARSAL.tar.gz')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify_scope(path, package, now_ms, *, owner_uid=0, account=None):
    info=path.stat(follow_symlinks=False)
    account=account or pwd.getpwnam('ax-sentinel')
    if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_uid!=owner_uid or info.st_gid!=account.pw_gid or info.st_mode&0o777!=0o440:
        raise RuntimeError('V2_SCOPE_UNTRUSTED')
    scope=json.loads(path.read_bytes())
    if (set(scope)!={'version','enabled','packageSha256','notBefore','expiresAt','routes','depthIntervalMs'} or
        scope['version']!='SENTINEL_COMPASS_WS_TRIAL_V2' or scope['enabled'] is not True or
        scope['packageSha256']!=package or scope['depthIntervalMs']!=500 or
        scope['routes']!={'wss://fstream.binance.com/public/stream':['depth20'],
                          'wss://fstream.binance.com/market/stream':['kline_30m','kline_5m']} or
        type(scope['notBefore']) is not int or type(scope['expiresAt']) is not int or
        not 0<scope['expiresAt']-scope['notBefore']<=3_600_000 or
        not scope['notBefore']<=now_ms<scope['expiresAt']):
        raise RuntimeError('V2_SCOPE_INVALID_OR_EXPIRED')
    return digest(path.read_bytes())


def stage_archive(archive, root, group):
    raw=archive.read_bytes()
    if digest(raw)!=PACKAGE:raise RuntimeError('PACKAGE_DIGEST_MISMATCH')
    with tarfile.open(fileobj=io.BytesIO(raw),mode='r:gz') as tar:
        members=tar.getmembers()
        if not members or any(not m.isfile() or m.name.startswith('/') or '..' in Path(m.name).parts or
                              m.issym() or m.islnk() for m in members):
            raise RuntimeError('PACKAGE_FILE_SET_INVALID')
        names={m.name for m in members}
        if len(names)!=len(members) or 'REHEARSAL-MANIFEST.json' not in names:
            raise RuntimeError('PACKAGE_FILE_SET_INVALID')
        content={m.name:tar.extractfile(m).read() for m in members}
    manifest=json.loads(content['REHEARSAL-MANIFEST.json'])
    if manifest.get('authority')!='OFFLINE_FIXTURE_ONLY' or set(content)!={
            'REHEARSAL-MANIFEST.json',*(f['path'] for f in manifest['files'])}:
        raise RuntimeError('PACKAGE_MANIFEST_INVALID')
    for f in manifest['files']:
        data=content[f['path']]
        if len(data)!=f['size'] or digest(data)!=f['sha256']:
            raise RuntimeError('PACKAGE_MANIFEST_INVALID')
    for name,data in content.items():
        path=root/name
        path.parent.mkdir(parents=True,exist_ok=True,mode=0o750)
        for parent in path.parents:
            if parent==root or root in parent.parents:
                os.chown(parent,0 if os.geteuid()==0 else os.getuid(),group)
                parent.chmod(0o750)
        with path.open('xb') as out:out.write(data)
        os.chown(path,0 if os.geteuid()==0 else os.getuid(),group)
        path.chmod(0o440)
    return manifest


def preflight(*, archive=ARCHIVE, scope=SCOPE, stage=STAGE, store=STORE,
              root_parent=Path('/run'), now_ms=None, export=None, account=None, scope_owner_uid=0):
    if now_ms is None:
        import time
        now_ms=time.time_ns()//1_000_000
    account=account or pwd.getpwnam('ax-sentinel')
    with tempfile.TemporaryDirectory(prefix='sentinel-p0-v2-',dir=root_parent) as directory:
        root=Path(directory)
        os.chown(root,0 if os.geteuid()==0 else os.getuid(),account.pw_gid)
        root.chmod(0o750)
        stage_archive(archive,root,account.pw_gid)
        latched=verify_scope(scope,PACKAGE,now_ms,owner_uid=scope_owner_uid,account=account)
        command=['/usr/bin/unshare','--net','/usr/bin/setpriv',
                 f'--reuid={account.pw_uid}',f'--regid={account.pw_gid}','--clear-groups',
                 '/usr/bin/node',str(root/'shadow/export-preclose.mjs'),
                 str(stage),str(store),PREDECESSOR,str((now_ms//1_800_000+1)*1_800_000)]
        result=(export or subprocess.run)(command,capture_output=True,text=True,timeout=10)
        if result.returncode or result.stderr or len(result.stdout)>1_000_000:
            raise RuntimeError('PRE_CLOSE_EXPORT_UNAVAILABLE')
        projection=json.loads(result.stdout)
        expected=(now_ms//1_800_000)*1_800_000
        if (projection.get('base',{}).get('schema')!='SENTINEL_PRE_CLOSE_V1' or
            projection['base'].get('priorCloseAt')!=__import__('datetime').datetime.fromtimestamp(
                expected/1000,__import__('datetime').timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z') or
            len(projection.get('sha256',''))!=64):
            raise RuntimeError('PRE_CLOSE_EXPORT_INVALID')
        if verify_scope(scope,PACKAGE,now_ms,owner_uid=scope_owner_uid,account=account)!=latched:
            raise RuntimeError('V2_SCOPE_CHANGED')
        return {'status':'PROJECTION_PREFLIGHT_PASS','packageSha256':PACKAGE,
                'priorStateSha256':projection['sha256'],'priorCloseAt':projection['base']['priorCloseAt']}


if __name__=='__main__':
    try:
        if sys.argv[1:]!=['preflight'] or os.geteuid()!=0:raise RuntimeError('ADMIN_PREFLIGHT_REQUIRED')
        print(json.dumps(preflight(),separators=(',',':')))
    except (OSError,ValueError,KeyError,RuntimeError,subprocess.SubprocessError) as error:
        code=str(error) if type(error) is RuntimeError and str(error).isupper() else 'PREFLIGHT_UNAVAILABLE'
        print(json.dumps({'status':'BLOCKED','code':code}))
        sys.exit(2)
