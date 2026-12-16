#!/usr/bin/python3
"""Run the original transient containment contract with a diagnostic entry point."""
import hashlib, ipaddress, json, os, pathlib, socket, subprocess, tempfile, select, time
UNIT='sentinel-m30-shadow-check.service'
HERE=pathlib.Path(__file__).resolve().parent
PROBE_SHA='2c98857a747e2866818a3667c0a577fe69e54ff2e522850186ddae89ab934827'

def read_effective():
    keys=['MainPID','ActiveState','NoNewPrivileges','DynamicUser','ProtectSystem','Restart','RestrictAddressFamilies','IPAddressDeny','IPAddressAllow']
    r=subprocess.run(['/usr/bin/systemctl','show',UNIT,*['--property='+k for k in keys]],capture_output=True,text=True,check=True,timeout=4)
    return dict(x.split('=',1) for x in r.stdout.splitlines() if '=' in x)

def verify_effective(f,pid,ips):
    expected={'MainPID':str(pid),'ActiveState':'active','NoNewPrivileges':'yes','DynamicUser':'yes','ProtectSystem':'strict','Restart':'no'}
    for key,value in expected.items():
        if f.get(key)!=value: raise RuntimeError('PROPERTY_'+key.upper())
    if sorted(f.get('RestrictAddressFamilies','').split())!=['AF_INET','AF_UNIX']: raise RuntimeError('PROPERTY_ADDRESS_FAMILIES')
    if f.get('IPAddressDeny')!='any' and sorted(f.get('IPAddressDeny','').split())!=['0.0.0.0/0','::/0']: raise RuntimeError('PROPERTY_DENY')
    if sorted(f.get('IPAddressAllow','').split())!=sorted(['127.0.0.1/32']+[x+'/32' for x in ips]): raise RuntimeError('PROPERTY_ALLOW')

def main():
    if os.geteuid()!=0: raise RuntimeError('ADMIN_REQUIRED')
    probe=(HERE/'probe.mjs').read_bytes()
    if hashlib.sha256(probe).hexdigest()!=PROBE_SHA: raise RuntimeError('PROBE_HASH_MISMATCH')
    result=subprocess.run(['/usr/bin/systemctl','show',UNIT,'--property=LoadState','--property=MainPID'],capture_output=True,text=True,check=True,timeout=5)
    fields=dict(x.split('=',1) for x in result.stdout.splitlines() if '=' in x)
    if fields.get('LoadState')!='not-found' or fields.get('MainPID')!='0': raise RuntimeError('TRANSIENT_CONFLICT')
    try: ips=sorted({r[4][0] for r in socket.getaddrinfo('fstream.binance.com',443,socket.AF_INET,socket.SOCK_STREAM)})
    except OSError: raise RuntimeError('HOST_RESOLUTION_ERROR') from None
    if not ips or len(ips)>16 or any(not ipaddress.IPv4Address(x).is_global or ipaddress.IPv4Address(x).is_multicast or ipaddress.IPv4Address(x).is_reserved for x in ips): raise RuntimeError('HOST_RESOLUTION_INVALID')
    with tempfile.TemporaryDirectory(dir='/run',prefix='compass-shadow-diagnostic-') as name:
        root=pathlib.Path(name); root.chmod(0o755)
        hosts=root/'hosts'; hosts.write_text('127.0.0.1 localhost\n'+''.join(x+' fstream.binance.com\n' for x in ips)); hosts.chmod(0o444)
        script=root/'probe.mjs'; script.write_bytes(probe); script.chmod(0o444)
        opts=['DynamicUser=yes','Restart=no','RuntimeMaxSec=2500','TimeoutStopSec=5','NoNewPrivileges=yes','PrivateDevices=yes','ProtectSystem=strict','ProtectHome=yes','PrivateTmp=yes','ProtectKernelTunables=yes','ProtectControlGroups=yes','ProtectKernelModules=yes','RestrictSUIDSGID=yes','LockPersonality=yes','CapabilityBoundingSet=','UMask=0077','RestrictAddressFamilies=AF_UNIX AF_INET','MemoryMax=256M','TasksMax=32','CPUQuota=50%','KillMode=control-group','InaccessiblePaths=-/var/lib/axodus -/var/lib/axodus-public -/etc/axodus','BindReadOnlyPaths='+str(hosts)+':/etc/hosts','IPAddressDeny=any','IPAddressAllow=127.0.0.1/32',*['IPAddressAllow='+x+'/32' for x in ips]]
        args=['/usr/bin/systemd-run','--unit='+UNIT,'--wait','--pipe','--collect','--service-type=exec',*['--property='+o for o in opts],'/usr/bin/env','-i','PATH=/usr/bin:/bin','/usr/bin/node',str(script),*ips]
        child=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        try:
            if not select.select([child.stdout],[],[],5)[0]: raise RuntimeError('PROBE_NOT_READY')
            ready=json.loads(child.stdout.readline())
            if ready.get('event')!='READY' or type(ready.get('pid')) is not int: raise RuntimeError('PROBE_NOT_READY')
            pid=ready['pid']
            start=pathlib.Path(f'/proc/{pid}/stat').read_text().rsplit(')',1)[1].split()[19]
            fields=read_effective()
            verify_effective(fields,pid,ips)
            again=read_effective()
            verify_effective(again,pid,ips)
            if pathlib.Path(f'/proc/{pid}/stat').read_text().rsplit(')',1)[1].split()[19]!=start: raise RuntimeError('PROCESS_CHANGED')
            child.stdin.write('PROPERTIES_VERIFIED\n');child.stdin.flush()
            output=child.communicate(timeout=10)[0]
            for line in output.splitlines():
                try:
                    item=json.loads(line)
                    if item.get('code') in {'PRECHECK_PASSED','IDENTITY_INVALID','RESOLUTION_ERROR','RESOLUTION_MISMATCH','SUPERVISOR_TIMEOUT','SUPERVISOR_DENIED'}: print(json.dumps(item),flush=True)
                except (ValueError,AttributeError): pass
            if child.returncode: raise RuntimeError('TRANSIENT_CHECK_FAILED')
        finally:
            if child.poll() is None:
                child.kill();child.wait(timeout=5)
if __name__=='__main__':
    try: main()
    except (OSError,subprocess.SubprocessError,RuntimeError) as e:
        print('{"status":"FAIL","code":"'+(str(e) if type(e) is RuntimeError else 'RUNNER_FAILURE')+'"}',flush=True)
        raise SystemExit(2)
