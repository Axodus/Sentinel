#!/usr/bin/env python3
"""Pinned WATCH successor. Root execution is reserved for a separate approved operator action."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import shutil
import socket
import stat
import subprocess
import tarfile
import tempfile
import time
import ipaddress
import queue
import threading
import urllib.request

BASE='cb8a0a857098aba17ebe5e87f348b265ba0f2794ced96ea13ae734858b1f78cd'
BASE_MANIFEST='46c92a027c299233291fefded3a70050299dcdaab5456bb50dd2556d92f33bed'
PACKAGE='2d1065a5fa144a46d4d53322d7e0837f21bf428715b47f0246115d06dbf29375'
MANIFEST='e180579a31de1588f12474391307b2a02fd11a77f337f1a865ce2481446f1808'
OLD='/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1-compass-hot-v03-paper-m1-v1-shadow1'
NEW=OLD+'-watch1'
UNIT='/etc/systemd/system/sentinel-profile-watch-dev-v1.service'
POLICY='/etc/axodus/sentinel/sentinel-profile-watch-dev-v2.json'
SCOPE='/etc/axodus/sentinel/compass-public-read-v1.json'
NEW_SCOPE='/etc/axodus/sentinel/compass-public-read-v2-watch.json'
STATE='/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1'
SERVICE='sentinel-profile-watch-dev-v1.service'
WORKDIR='trading-core/services/trading-core'
PREFIX=WORKDIR+'/'
DELTA={PREFIX+'compass/'+n+'.mjs' for n in ('evidence-provider','installed-worker','scope')}
DELTA|={PREFIX+'dev/sentinel-profile-watch/'+n+'.mjs' for n in ('server','dev-service-successor-v1')}
DELTA|={PREFIX+'dev/sentinel-profile-watch/shadow/'+n+'.mjs' for n in ('compare','observe')}
ARCHIVE=Path(__file__).resolve().parent/'out/SENTINEL-WATCH.tar.gz'
TRIAL='sentinel-m30-shadow-check.service'
PROFILE=PREFIX+'dev/sentinel-profile-watch'
UNIT_SHA='9f436a7a6d9e5d317e9f12ad2bf686ec529086e27c58b78455efd05b891a5551'

def sha(b): return hashlib.sha256(b).hexdigest()
def under(root,path):return Path(root)/path.lstrip('/')
def canonical(obj):return (json.dumps(obj,separators=(',',':'),ensure_ascii=False)+'\n').encode()
def fail(code):raise RuntimeError(code)
def regular(path,mode,uid,gid,max_size=2_000_000):
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        s=os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or (stat.S_IMODE(s.st_mode),s.st_uid,s.st_gid)!=(mode,uid,gid) or s.st_size>max_size:fail('TRUST_FILE_INVALID')
        return f.read()
def directory(path,uid,mode):
    s=path.lstat()
    if not stat.S_ISDIR(s.st_mode) or s.st_uid!=uid or stat.S_IMODE(s.st_mode)!=mode:fail('TRUST_DIRECTORY_INVALID')
def parents(root,uid,*paths):
    for item in paths:
        path=under(root,item).parent
        while path.is_relative_to(root):
            s=path.lstat()
            if not stat.S_ISDIR(s.st_mode) or s.st_uid!=uid or stat.S_IMODE(s.st_mode)&0o022:fail('TRUST_PATH_INVALID')
            if path==root:break
            path=path.parent
def unpack(data,package,manifest):
    if sha(data)!=package:fail('PACKAGE_HASH_MISMATCH')
    files={}
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as tar:
        for m in tar:
            if not m.isfile() or m.name in files or m.name.startswith('/') or '..' in m.name.split('/') or (m.uid,m.gid,m.mode)!=(0,0,0o444):fail('ARCHIVE_MEMBER_INVALID')
            files[m.name]=tar.extractfile(m).read()
    info=files.pop('MANIFEST.json',None)
    if info is None or sha(info)!=manifest:fail('MANIFEST_HASH_MISMATCH')
    doc=json.loads(info)
    if doc.get('schemaVersion')!=1 or len(doc.get('files',[]))!=44 or len(files)!=44:fail('MANIFEST_FILESET_INVALID')
    rows={x['path']:x for x in doc['files']}
    if rows.keys()!=files.keys() or len(rows)!=44:fail('MANIFEST_FILESET_INVALID')
    for name,b in files.items():
        if rows[name]!={'path':name,'sha256':sha(b),'size':len(b),'mode':292}:fail('PAYLOAD_HASH_MISMATCH')
    return info,files

def stage(root,path,package,manifest,uid,gid):
    base=under(root,path);directory(base,uid,0o755)
    binding=json.loads(regular(base/'STAGE-BINDING.json',0o444,uid,gid))
    if binding!={'schemaVersion':1,'packageSha256':package,'manifestSha256':manifest}:fail('STAGE_BINDING_MISMATCH')
    info=regular(base/'MANIFEST.json',0o444,uid,gid)
    if sha(info)!=manifest:fail('STAGE_MANIFEST_MISMATCH')
    files={}
    for p in base.rglob('*'):
        if p.is_dir():directory(p,uid,0o555)
        else:files[p.relative_to(base).as_posix()]=regular(p,0o444,uid,gid)
    files.pop('MANIFEST.json');files.pop('STAGE-BINDING.json')
    # Check the complete set and hashes against the sealed manifest, no ignored extras.
    doc=json.loads(info);rows={x['path']:x for x in doc['files']}
    if len(rows)!=44 or rows.keys()!=files.keys():fail('STAGE_FILE_SET_MISMATCH')
    for name,b in files.items():
        if rows[name]!={'path':name,'sha256':sha(b),'size':len(b),'mode':292}:fail('STAGE_PAYLOAD_MISMATCH')
    return files

def write(path,data,mode,uid,gid,exclusive=False):
    if exclusive:
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
        with os.fdopen(fd,'wb') as f:
            if os.geteuid()==0:os.fchown(f.fileno(),uid,gid)
            os.fchmod(f.fileno(),mode);f.write(data);f.flush();os.fsync(f.fileno())
        return
    fd,tmp=tempfile.mkstemp(prefix='.sentinel-watch-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            if os.geteuid()==0:os.fchown(f.fileno(),uid,gid)
            os.fchmod(f.fileno(),mode);f.write(data);f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:Path(tmp).unlink(missing_ok=True)

def prepare(root,info,files,uid,gid):
    base=under(root,NEW);base.mkdir(mode=0o755)
    try:
        for name,b in files.items():
            dest=base/name;dest.parent.mkdir(parents=True,exist_ok=True);write(dest,b,0o444,uid,gid,True)
        write(base/'MANIFEST.json',info,0o444,uid,gid,True)
        write(base/'STAGE-BINDING.json',canonical({'schemaVersion':1,'packageSha256':PACKAGE,'manifestSha256':MANIFEST}),0o444,uid,gid,True)
        for p in sorted((x for x in base.rglob('*') if x.is_dir()),key=lambda x:-len(x.parts)):
            if os.geteuid()==0:os.chown(p,uid,gid)
            p.chmod(0o555)
        if os.geteuid()==0:os.chown(base,uid,gid)
    except BaseException:
        for p in base.rglob('*'):
            if p.is_dir():p.chmod(0o755)
        shutil.rmtree(base);raise

def workdir(root,path,account=None):
    location=under(root,path)/WORKDIR
    if account:
        uid,gid=account.pw_uid,account.pw_gid
        kw={'user':uid,'group':gid,'extra_groups':[]}
    else:uid,gid=os.geteuid(),os.getegid();kw={}
    code="import os,sys;assert (os.geteuid(),os.getegid())==tuple(map(int,sys.argv[2:]));os.chdir(sys.argv[1]);open('dev/sentinel-profile-watch/server.mjs','rb').close()"
    try:subprocess.run(['/usr/bin/python3','-IB','-c',code,str(location),str(uid),str(gid)],capture_output=True,check=True,timeout=5,**kw)
    except (OSError,subprocess.SubprocessError) as e:raise RuntimeError('WORKDIR_NOT_TRAVERSABLE') from e

def scope_v2(old):
    if old.get('schemaVersion')!=1 or old.get('scopeVersion')!='COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V1' or old.get('packageSha256')!=BASE:fail('SCOPE_PREDECESSOR_INVALID')
    return dict(old,schemaVersion=2,scopeVersion='COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V2_WATCH',packageSha256=PACKAGE,maxWatch=42)

def authority(stage_path,policy_raw,scope_raw):
    code="""import {readFileSync} from 'node:fs';import {pathToFileURL} from 'node:url';
const [dir]=process.argv.slice(1),[p,s]=JSON.parse(readFileSync(0,'utf8'));
const ctl=await import(pathToFileURL(dir+'/dev/sentinel-profile-watch/dev-service-successor-v1.mjs'));
const sc=await import(pathToFileURL(dir+'/compass/scope.mjs'));
const root=dir.substring(0,dir.length-'/trading-core/services/trading-core'.length);
const binding=JSON.parse(readFileSync(root+'/STAGE-BINDING.json','utf8'));
ctl.verifyDevServicePolicy(JSON.parse(p),binding,readFileSync(root+'/MANIFEST.json'),Date.now());
sc.verifyCompassScope(JSON.parse(s),JSON.parse(p),binding.packageSha256);"""
    try:subprocess.run(['/usr/bin/node','--input-type=module','-e',code,str(stage_path/WORKDIR)],input=canonical([policy_raw.decode(),scope_raw.decode()]),capture_output=True,check=True,timeout=8,env={'PATH':'/usr/bin:/bin'})
    except (OSError,subprocess.SubprocessError) as e:raise RuntimeError('SEALED_AUTHORITY_INVALID') from e

def check_unit(unit,policy,live):
    if live and sha(unit)!=UNIT_SHA:fail('UNIT_BYTES_DRIFT')
    text=unit.decode()
    if text.count(OLD)!=3 or f'WorkingDirectory={OLD}/{WORKDIR}' not in text or f'ExecStart=/usr/bin/node {OLD}/{PREFIX}dev/sentinel-profile-watch/server.mjs --systemd-dev-service' not in text or f'ReadOnlyPaths={OLD}' not in text:fail('UNIT_STAGE_MISMATCH')
    if 'IPAddressDeny=any' not in text or 'User=ax-sentinel' not in text or 'Group=ax-sentinel' not in text:fail('UNIT_CONTROL_MISMATCH')
    for address in policy.get('routeAddresses',[])+policy.get('resolverAddresses',[]):
        import ipaddress
        ip=ipaddress.ip_address(address)
        if f'IPAddressAllow={ip}/{ip.max_prefixlen}' not in text:fail('UNIT_ROUTE_MISMATCH')

def control(runner,*args):return runner(*args)
def real_runner(*args):return subprocess.run(['/usr/bin/systemctl',*args],check=True,capture_output=True,text=True,timeout=15)
def props(runner):
    keys=('ActiveState','Result','MainPID','WorkingDirectory','User','Group','IPAddressDeny','IPAddressAllow','FragmentPath','DropInPaths','NeedDaemonReload')
    out=control(runner,'show',SERVICE,*(f'--property={k}' for k in keys)).stdout
    return dict(line.split('=',1) for line in out.splitlines() if '=' in line)
def check_props(fields,path,policy):
    if fields.get('WorkingDirectory')!=f'{path}/{WORKDIR}' or fields.get('User')!='ax-sentinel' or fields.get('Group')!='ax-sentinel' or fields.get('FragmentPath')!=UNIT or fields.get('DropInPaths')!='' or fields.get('NeedDaemonReload')!='no' or fields.get('IPAddressDeny') not in ('any','::/0 0.0.0.0/0','0.0.0.0/0 ::/0'):fail('EFFECTIVE_UNIT_MISMATCH')
    if fields.get('ActiveState') not in ('active','inactive','failed'):fail('EFFECTIVE_UNIT_MISMATCH')
    if fields.get('MainPID') is None:fail('EFFECTIVE_UNIT_MISMATCH')
    # Exact IP set is checked against policy; resolver loopback normalization may merge under 127/8.
    expected={'127.0.0.0/8','::1/128'}
    for item in policy.get('routeAddresses',[]):
        import ipaddress
        ip=ipaddress.ip_address(item);expected.add(f'{ip}/{ip.max_prefixlen}')
    observed=set(fields.get('IPAddressAllow','').split())
    if not expected.issubset(observed) or observed-expected-{'127.0.0.53/32'}:fail('EFFECTIVE_ROUTE_MISMATCH')

def ready():
    def get(path):
        with urllib.request.urlopen('http://127.0.0.1:4177'+path,timeout=2) as r:return json.load(r)
    state=get('/api/state?profile=M30')
    compass=get('/api/compass?profile=M30')
    if state.get('preflight',{}).get('status')!='PASS' or compass.get('acquisitionStatus')!='READY':fail('STARTUP_NOT_READY')

def c06_fingerprint(root):
    directory=under(root,STATE)/'c06'
    if not directory.is_dir():fail('C06_UNAVAILABLE')
    digest=hashlib.sha256()
    files=list(directory.iterdir())
    if len(files)>100000:fail('C06_FILESET_INVALID')
    for path in sorted(files):
        if not path.is_file() or path.is_symlink():fail('C06_FILESET_INVALID')
        value=path.read_bytes()
        digest.update(path.name.encode());digest.update(len(value).to_bytes(8,'big'));digest.update(hashlib.sha256(value).digest())
    return digest.digest()

def window(clock):
    elapsed=clock()%1800
    if not 300<=elapsed<1740:fail('M30_MAINTENANCE_WINDOW_CLOSED')

def addresses(host):
    return sorted({row[4][0] for row in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)})


def route_check(policy, resolve=addresses):
    allowed = set(policy["routeAddresses"])
    rest = resolve("fapi.binance.com")
    if not rest or not set(rest).issubset(allowed):
        raise RuntimeError("REST_ROUTE_DRIFT")
    ips = resolve("fstream.binance.com")
    if not ips or len(ips) > 16 or any(not public_ip(ip) for ip in ips):
        raise RuntimeError("WSS_ROUTE_INVALID")
    return sorted(set(ips))


def public_ip(value):
    ip = ipaddress.IPv4Address(value)
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def transient_args(hosts, ips):
    if not ips or len(ips)>16 or not all(public_ip(ip) for ip in ips):
        raise RuntimeError("WSS_ROUTE_INVALID")
    opts = ["DynamicUser=yes", "Restart=no", "RuntimeMaxSec=2500", "TimeoutStopSec=5",
            "NoNewPrivileges=yes", "PrivateDevices=yes", "ProtectSystem=strict", "ProtectHome=yes",
            "PrivateTmp=yes", "ProtectKernelTunables=yes", "ProtectControlGroups=yes",
            "ProtectKernelModules=yes", "RestrictSUIDSGID=yes", "LockPersonality=yes",
            "CapabilityBoundingSet=", "UMask=0077", "RestrictAddressFamilies=AF_UNIX AF_INET",
            "MemoryMax=256M", "TasksMax=32", "CPUQuota=50%", "KillMode=control-group",
            "InaccessiblePaths=-/var/lib/axodus -/var/lib/axodus-public -/etc/axodus",
            "BindReadOnlyPaths="+str(hosts)+":/etc/hosts", "IPAddressDeny=any",
            "IPAddressAllow=127.0.0.1/32", *["IPAddressAllow="+ip+"/32" for ip in ips]]
    return ["/usr/bin/systemd-run","--unit="+TRIAL,"--wait","--pipe","--collect","--service-type=exec",
            *["--property="+opt for opt in opts],"/usr/bin/env","-i","PATH=/usr/bin:/bin",
            "/usr/bin/node",NEW+"/"+PROFILE+"/shadow/observe.mjs",*ips]


def supervise(child, ips, timeout=2520, effective=None, process_start=None, preflight=False):
    effective = effective or (lambda: unit_properties_trial())
    process_start = process_start or (lambda pid: Path(f"/proc/{pid}/stat").read_text().rsplit(")",1)[1].split()[19])
    deadline=time.monotonic()+timeout
    completed=False
    lines=queue.Queue()
    def read_lines():
        try:
            for line in child.stdout: lines.put(line)
        finally: lines.put(None)
    threading.Thread(target=read_lines,daemon=True).start()
    while True:
        remaining=deadline-time.monotonic()
        if remaining<=0: raise RuntimeError("TRIAL_SUPERVISOR_TIMEOUT")
        try: line=lines.get(timeout=remaining)
        except queue.Empty: raise RuntimeError("TRIAL_SUPERVISOR_TIMEOUT") from None
        if line is None: break
        try: value=json.loads(line)
        except ValueError: value={}
        if value.get("event")=="ROUTE_CHECK":
            pid=value.get("pid")
            if type(pid) is not int or pid<=0: raise RuntimeError("TRIAL_IDENTITY_INVALID")
            start=process_start(pid)
            for _ in range(2):
                f=effective()
                expected={"MainPID":str(pid),"ActiveState":"active","NoNewPrivileges":"yes","DynamicUser":"yes","ProtectSystem":"strict","Restart":"no"}
                if any(f.get(k)!=v for k,v in expected.items()): raise RuntimeError("TRIAL_PROPERTIES_INVALID")
                if sorted(f.get("RestrictAddressFamilies","").split())!=["AF_INET","AF_UNIX"]: raise RuntimeError("TRIAL_FAMILIES_INVALID")
                if f.get("IPAddressDeny")!="any" and sorted(f.get("IPAddressDeny","").split())!=["0.0.0.0/0","::/0"]: raise RuntimeError("TRIAL_DENY_INVALID")
                if sorted(f.get("IPAddressAllow","").split())!=sorted(["127.0.0.1/32"]+[x+"/32" for x in ips]): raise RuntimeError("TRIAL_ALLOW_INVALID")
            if process_start(pid)!=start: raise RuntimeError("TRIAL_PROCESS_CHANGED")
            child.stdin.write("PROPERTIES_VERIFIED\n");child.stdin.flush()
        else:
            if preflight and line.strip()=="TRANSIENT_ROUTE_PRECHECK_PASS": completed=True
            if not preflight and value.get("event")=="SHADOW_FINISHED" and value.get("result")=="CURRENT": completed=True
            print(line,end="",flush=True)
    if child.wait(timeout=5) or not completed: raise RuntimeError("TRIAL_DEGRADED_OR_UNVERIFIED")

def unit_properties_trial():
    keys=("MainPID","ActiveState","NoNewPrivileges","DynamicUser","ProtectSystem","Restart","RestrictAddressFamilies","IPAddressDeny","IPAddressAllow")
    r=real_runner("show",TRIAL,*("--property="+k for k in keys))
    return dict(line.split("=",1) for line in r.stdout.splitlines() if "=" in line)

def measurement(ips, preflight=False):
    with tempfile.TemporaryDirectory(dir="/run", prefix="compass-shadow-") as directory:
        file=Path(directory)/"hosts"
        write(file,("127.0.0.1 localhost\n"+"".join(ip+" fstream.binance.com\n" for ip in ips)).encode(),0o444,0,0,True)
        args=transient_args(file,ips)
        if preflight: args.append("--check")
        child=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        completed=False
        try:
            supervise(child,ips,15 if preflight else 2520,preflight=preflight)
            completed=True
        finally:
            try:
                if not completed: real_runner("stop",TRIAL)
            finally:
                if child.poll() is None: child.kill()
                child.wait(timeout=5)

def check_trial_idle():
    for attempt in range(10):
        result = real_runner("show", TRIAL, "--property=LoadState", "--property=MainPID")
        fields = dict(line.split("=",1) for line in result.stdout.splitlines() if "=" in line)
        if fields.get("LoadState")=="not-found" and fields.get("MainPID")=="0":
            return
        time.sleep(0.2)
    raise RuntimeError("TRANSIENT_CONFLICT")


def install(*,root='/',runner=None,probe=None,clock=time.time,uid=None,gid=None,archive=None):
    root=Path(root);live=root==Path('/')
    if live and (os.geteuid()!=0 or runner or probe or archive is not None):fail('ADMIN_REQUIRED')
    if not live and (runner is None or probe is None):fail('FIXTURE_RUNNER_REQUIRED')
    account=pwd.getpwnam('ax-sentinel') if live else None
    uid=0 if live else (os.geteuid() if uid is None else uid)
    gid=0 if live else (os.getegid() if gid is None else gid)
    group=account.pw_gid if live else gid
    runner=runner or real_runner;probe=probe or ready
    info,files=unpack(ARCHIVE.read_bytes() if archive is None else archive,PACKAGE,MANIFEST)
    parents(root,uid,OLD,NEW,UNIT,POLICY,SCOPE,NEW_SCOPE,STATE)
    base=stage(root,OLD,BASE,BASE_MANIFEST,uid,gid)
    if {k for k in files if files[k]!=base[k]}!=DELTA or files.keys()!=base.keys():fail('UNEXPECTED_PAYLOAD_DELTA')
    if os.path.lexists(under(root,NEW)) or os.path.lexists(under(root,NEW_SCOPE)):fail('SUCCESSOR_CONFLICT')
    unit,policy_path,scope_path=(under(root,p) for p in (UNIT,POLICY,SCOPE))
    unit_raw=regular(unit,0o644,uid,gid);policy_raw=regular(policy_path,0o440,uid,group);scope_raw=regular(scope_path,0o440,uid,group)
    policy=json.loads(policy_raw);old_scope=json.loads(scope_raw)
    if policy.get('packageSha256')!=BASE or policy.get('policyVersion')!='SENTINEL_DEV_INSTALL_CONTINUOUS_V3' or policy.get('roundBudget')!='UNBOUNDED' or policy.get('expiresAt') is not None or policy.get('host')!=socket.gethostname() or old_scope.get('sentinelPolicyId')!=policy.get('policyId'):fail('POLICY_PREDECESSOR_INVALID')
    window(clock)
    check_unit(unit_raw,policy,live)
    authority(under(root,OLD),policy_raw,scope_raw)
    initial=props(runner);check_props(initial,OLD,policy)
    if initial['ActiveState']!='active':fail('PREDECESSOR_NOT_ACTIVE')
    # No lock removal or replay. An active or orphaned lock stops the transaction.
    lock=under(root,STATE)/'store/profile-watch-cycle.lock'
    if os.path.lexists(lock):fail('CYCLE_LOCK_PRESENT')
    c06_before=c06_fingerprint(root)
    new_policy=policy_raw.replace(BASE.encode(),PACKAGE.encode())
    if new_policy==policy_raw or new_policy.count(PACKAGE.encode())!=1:fail('POLICY_REBIND_INVALID')
    new_scope=canonical(scope_v2(old_scope));new_unit=unit_raw.replace(OLD.encode(),NEW.encode())
    prepare(root,info,files,uid,gid)
    changed=False;created_scope=False
    try:
        stage(root,NEW,PACKAGE,MANIFEST,uid,gid)
        workdir(root,NEW,account)
        authority(under(root,NEW),new_policy,new_scope)
        if live:
            ips=route_check(policy)
            measurement(ips,preflight=True)
            check_trial_idle()
        window(clock)
        if props(runner)!=initial or regular(unit,0o644,uid,gid)!=unit_raw or regular(policy_path,0o440,uid,group)!=policy_raw or regular(scope_path,0o440,uid,group)!=scope_raw or os.path.lexists(lock) or c06_fingerprint(root)!=c06_before:fail('PREDECESSOR_CHANGED')
        changed=True
        control(runner,'stop',SERVICE)
        if props(runner).get('MainPID')!='0' or os.path.lexists(lock) or c06_fingerprint(root)!=c06_before:fail('STOP_NOT_QUIESCENT')
        write(under(root,NEW_SCOPE),new_scope,0o440,uid,group,True);created_scope=True
        write(policy_path,new_policy,0o440,uid,group)
        write(unit,new_unit,0o644,uid,gid)
        control(runner,'daemon-reload')
        after=props(runner);check_props(after,NEW,json.loads(new_policy))
        if after['Result']=='start-limit-hit':control(runner,'reset-failed',SERVICE)
        control(runner,'start',SERVICE)
        for _ in range(20):
            try:probe();break
            except Exception:time.sleep(.25)
        else:fail('STARTUP_NOT_READY')
        if props(runner).get('ActiveState')!='active':fail('STARTUP_NOT_ACTIVE')
        if c06_fingerprint(root)!=c06_before:fail('C06_CHANGED_DURING_STARTUP')
        if regular(policy_path,0o440,uid,group)!=new_policy or regular(unit,0o644,uid,gid)!=new_unit or regular(under(root,NEW_SCOPE),0o440,uid,group)!=new_scope:fail('CONFIG_READBACK_MISMATCH')
        return {'status':'SUCCESSOR_READY','package':PACKAGE,'manifest':MANIFEST,'historyModified':False}
    except BaseException as cause:
        if not changed:
            # No service mutation. Leave the protected candidate for inspection.
            raise
        try:
            failed=props(runner)
            control(runner,'stop',SERVICE)
            if props(runner).get('MainPID')!='0':fail('ROLLBACK_STOP_UNCONFIRMED')
            write(unit,unit_raw,0o644,uid,gid);write(policy_path,policy_raw,0o440,uid,group)
            if created_scope:under(root,NEW_SCOPE).unlink()
            control(runner,'daemon-reload')
            restored=props(runner);check_props(restored,OLD,policy)
            if failed.get('Result')=='start-limit-hit' or restored.get('Result')=='start-limit-hit':control(runner,'reset-failed',SERVICE)
            if regular(unit,0o644,uid,gid)!=unit_raw or regular(policy_path,0o440,uid,group)!=policy_raw or regular(scope_path,0o440,uid,group)!=scope_raw:fail('ROLLBACK_BYTES_MISMATCH')
            if c06_fingerprint(root)!=c06_before:fail('ROLLBACK_C06_CHANGED')
            if initial['ActiveState']=='active':
                workdir(root,OLD,account);control(runner,'start',SERVICE)
                for _ in range(20):
                    try:probe();break
                    except Exception:time.sleep(.25)
                else:fail('ROLLBACK_NOT_READY')
            fail('SUCCESSOR_ROLLED_BACK')
        except RuntimeError as rollback:
            if str(rollback)=='SUCCESSOR_ROLLED_BACK':raise RuntimeError('SUCCESSOR_ROLLED_BACK') from cause
            raise RuntimeError('ROLLBACK_INCOMPLETE:'+str(rollback)) from cause

def rollback(*,root='/',runner=None,probe=None,clock=time.time,uid=None,gid=None):
    root=Path(root);live=root==Path('/')
    if live and (os.geteuid()!=0 or runner or probe):fail('ADMIN_REQUIRED')
    if not live and (runner is None or probe is None):fail('FIXTURE_RUNNER_REQUIRED')
    account=pwd.getpwnam('ax-sentinel') if live else None
    uid=0 if live else (os.geteuid() if uid is None else uid)
    gid=0 if live else (os.getegid() if gid is None else gid)
    group=account.pw_gid if live else gid
    runner=runner or real_runner;probe=probe or ready
    window(clock)
    parents(root,uid,OLD,NEW,UNIT,POLICY,SCOPE,NEW_SCOPE,STATE)
    base=stage(root,OLD,BASE,BASE_MANIFEST,uid,gid)
    successor=stage(root,NEW,PACKAGE,MANIFEST,uid,gid)
    if base.keys()!=successor.keys() or {k for k in base if base[k]!=successor[k]}!=DELTA:fail('UNEXPECTED_PAYLOAD_DELTA')
    unit,policy_path,old_scope_path,new_scope_path=(under(root,p) for p in (UNIT,POLICY,SCOPE,NEW_SCOPE))
    unit_raw=regular(unit,0o644,uid,gid);policy_raw=regular(policy_path,0o440,uid,group)
    old_scope=regular(old_scope_path,0o440,uid,group)
    new_scope=regular(new_scope_path,0o440,uid,group)
    if policy_raw.count(PACKAGE.encode())!=1 or unit_raw.count(NEW.encode())!=3:fail('REVERSE_BINDING_MISMATCH')
    old_unit=unit_raw.replace(NEW.encode(),OLD.encode());old_policy=policy_raw.replace(PACKAGE.encode(),BASE.encode())
    policy=json.loads(old_policy)
    check_unit(old_unit,policy,live)
    if new_scope!=canonical(scope_v2(json.loads(old_scope))):fail('NEW_SCOPE_CHANGED')
    authority(under(root,OLD),old_policy,old_scope)
    authority(under(root,NEW),policy_raw,new_scope)
    initial=props(runner);check_props(initial,NEW,json.loads(policy_raw))
    if initial['ActiveState']!='active':fail('SUCCESSOR_NOT_ACTIVE')
    lock=under(root,STATE)/'store/profile-watch-cycle.lock'
    if os.path.lexists(lock):fail('CYCLE_LOCK_PRESENT')
    before=c06_fingerprint(root)
    workdir(root,OLD,account)
    if props(runner)!=initial or os.path.lexists(lock):fail('SUCCESSOR_CHANGED')
    try:
        control(runner,'stop',SERVICE)
        if props(runner).get('MainPID')!='0' or os.path.lexists(lock) or c06_fingerprint(root)!=before:fail('STOP_NOT_QUIESCENT')
        write(unit,old_unit,0o644,uid,gid);write(policy_path,old_policy,0o440,uid,group)
        new_scope_path.unlink()
        control(runner,'daemon-reload')
        restored=props(runner);check_props(restored,OLD,policy)
        if initial.get('Result')=='start-limit-hit' or restored.get('Result')=='start-limit-hit':control(runner,'reset-failed',SERVICE)
        control(runner,'start',SERVICE)
        for _ in range(20):
            try:probe();break
            except Exception:time.sleep(.25)
        else:fail('PREDECESSOR_NOT_READY')
        if props(runner).get('ActiveState')!='active' or c06_fingerprint(root)!=before:fail('ROLLBACK_POSTCHECK_FAILED')
        if regular(unit,0o644,uid,gid)!=old_unit or regular(policy_path,0o440,uid,group)!=old_policy or regular(old_scope_path,0o440,uid,group)!=old_scope:fail('ROLLBACK_BYTES_MISMATCH')
        return {'status':'PREDECESSOR_RESTORED','package':BASE,'successorPreserved':True,'historyModified':False}
    except BaseException as cause:
        try:
            failed=props(runner)
            control(runner,'stop',SERVICE)
            if props(runner).get('MainPID')!='0':fail('REVERSE_STOP_UNCONFIRMED')
            write(unit,unit_raw,0o644,uid,gid);write(policy_path,policy_raw,0o440,uid,group)
            if not new_scope_path.exists():write(new_scope_path,new_scope,0o440,uid,group,True)
            control(runner,'daemon-reload')
            restored=props(runner);check_props(restored,NEW,json.loads(policy_raw))
            if failed.get('Result')=='start-limit-hit' or restored.get('Result')=='start-limit-hit':control(runner,'reset-failed',SERVICE)
            control(runner,'start',SERVICE)
            for _ in range(20):
                try:probe();break
                except Exception:time.sleep(.25)
            else:fail('SUCCESSOR_NOT_READY_AFTER_ROLLBACK_FAILURE')
            if regular(unit,0o644,uid,gid)!=unit_raw or regular(policy_path,0o440,uid,group)!=policy_raw or regular(new_scope_path,0o440,uid,group)!=new_scope or c06_fingerprint(root)!=before:fail('REVERSE_RESTORE_MISMATCH')
            raise RuntimeError('ROLLBACK_ABORTED_SUCCESSOR_RESTORED') from cause
        except RuntimeError as recovery:
            if str(recovery)=='ROLLBACK_ABORTED_SUCCESSOR_RESTORED':raise
            raise RuntimeError('ROLLBACK_INCOMPLETE:'+str(recovery)) from cause

def observe_trial():
    if os.geteuid()!=0: fail('ADMIN_REQUIRED')
    account=pwd.getpwnam('ax-sentinel')
    stage('/',NEW,PACKAGE,MANIFEST,0,0)
    policy_raw=regular(Path(POLICY),0o440,0,account.pw_gid)
    scope_raw=regular(Path(NEW_SCOPE),0o440,0,account.pw_gid)
    authority(Path(NEW),policy_raw,scope_raw)
    policy=json.loads(policy_raw)
    fields=props(real_runner);check_props(fields,NEW,policy)
    if fields.get('ActiveState')!='active':fail('SUCCESSOR_NOT_ACTIVE')
    ready()
    check_trial_idle()
    ips=route_check(policy)
    measurement(ips,preflight=True)
    check_trial_idle()
    measurement(ips,preflight=False)
    check_trial_idle()
    return {'status':'SHADOW_CURRENT','snapshotSource':'SENTINEL_REST','maxSeconds':2520}

if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('action',choices=['validate','install','rollback','observe']);args=a.parse_args()
    if args.action=='validate':
        unpack(ARCHIVE.read_bytes(),PACKAGE,MANIFEST)
        print(json.dumps({'status':'PACKAGE_VALIDATED','package':PACKAGE,'manifest':MANIFEST},separators=(',',':')))
    else:print(json.dumps(install() if args.action=='install' else observe_trial() if args.action=='observe' else rollback(),separators=(',',':')))
