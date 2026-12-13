#!/usr/bin/python3
"""Run the original transient containment contract with a diagnostic entry point."""
import hashlib, ipaddress, os, pathlib, socket, subprocess, tempfile
UNIT='sentinel-m30-shadow-check.service'
HERE=pathlib.Path(__file__).resolve().parent
PROBE_SHA='3fae31807398ae12599cbc5e31a35d59078c21d33c1ff38e2e0e4cdf7940ebb5'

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
        result=subprocess.run(args,stdin=subprocess.DEVNULL,timeout=15)
        if result.returncode: raise RuntimeError('TRANSIENT_CHECK_FAILED')
if __name__=='__main__':
    try: main()
    except (OSError,subprocess.SubprocessError,RuntimeError) as e:
        print('{"status":"FAIL","code":"'+(str(e) if type(e) is RuntimeError else 'RUNNER_FAILURE')+'"}',flush=True)
        raise SystemExit(2)
