"""Disposable upgrade and rollback through the same install() entry point."""
import io,json,os,socket,tarfile,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
import install_successor as tx

SOURCE=Path('/home/axodus/.codex/worktrees/sentinel-compass-m5-shadow/Sentinel/releases/m30-shadow/out/SENTINEL-SHADOW.tar.gz')
class FakeSystemd:
    def __init__(self,fixture,fail=False):
        self.fixture=fixture;self.fail=fail;self.calls=[];self.active='active';self.result='success';self.loaded=tx.OLD;self.exhausted=False
    def __call__(self,*args):
        self.calls.append(args);verb=args[0]
        if verb!='daemon-reload' and args[1]!=tx.SERVICE:raise AssertionError(args)
        if verb=='show':
            return SimpleNamespace(stdout=f'ActiveState={self.active}\nResult={self.result}\nMainPID={123 if self.active=="active" else 0}\nWorkingDirectory={self.loaded}/{tx.WORKDIR}\nUser=ax-sentinel\nGroup=ax-sentinel\nFragmentPath={tx.UNIT}\nDropInPaths=\nNeedDaemonReload=no\nIPAddressDeny=::/0 0.0.0.0/0\nIPAddressAllow=127.0.0.0/8 ::1/128 8.8.8.8/32\n')
        if verb=='stop':self.active='inactive'
        elif verb=='daemon-reload':self.loaded=tx.NEW if tx.NEW in self.fixture.unit.read_text() else tx.OLD
        elif verb=='reset-failed':self.exhausted=False;self.result='success'
        elif verb=='start':
            if self.exhausted:raise RuntimeError('START_LIMIT')
            if self.loaded==tx.NEW and self.fail:
                self.active='failed';self.result='start-limit-hit';self.exhausted=True;raise RuntimeError('START_LIMIT')
            self.active='active';self.result='success'
        return SimpleNamespace(stdout='')

class Transaction(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.root.chmod(0o755)
        self.uid=os.getuid();self.gid=os.getgid()
        stage=tx.under(self.root,tx.OLD);stage.mkdir(parents=True)
        with tarfile.open(SOURCE) as tar:
            data={m.name:tar.extractfile(m).read() for m in tar}
        self.assertEqual(tx.sha(SOURCE.read_bytes()),tx.BASE)
        data['STAGE-BINDING.json']=tx.canonical({'schemaVersion':1,'packageSha256':tx.BASE,'manifestSha256':tx.BASE_MANIFEST})
        for name,raw in data.items():
            p=stage/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(raw);p.chmod(0o444)
        for p in stage.rglob('*'):
            if p.is_dir():p.chmod(0o555);self.addCleanup(p.chmod,0o755)
        stage.chmod(0o755)
        tx.stage(self.root,tx.OLD,tx.BASE,tx.BASE_MANIFEST,self.uid,self.gid)
        self.unit=tx.under(self.root,tx.UNIT);self.unit.parent.mkdir(parents=True)
        self.unit.write_text(f'[Service]\nUser=ax-sentinel\nGroup=ax-sentinel\nWorkingDirectory={tx.OLD}/{tx.WORKDIR}\nExecStart=/usr/bin/node {tx.OLD}/{tx.PREFIX}dev/sentinel-profile-watch/server.mjs --systemd-dev-service\nReadOnlyPaths={tx.OLD}\nIPAddressDeny=any\nIPAddressAllow=127.0.0.0/8\nIPAddressAllow=::1/128\nIPAddressAllow=8.8.8.8/32\nIPAddressAllow=127.0.0.53/32\n');self.unit.chmod(0o644)
        self.policy=tx.under(self.root,tx.POLICY);self.policy.parent.mkdir(parents=True)
        policy=dict(schemaVersion=2,policyVersion='SENTINEL_DEV_INSTALL_CONTINUOUS_V3',policyId='fixture-policy',issuer='AXODUS_SYSTEM_INSTALLER',serviceId='sentinel-profile-watch-dev-v1',environment='SENTINEL_DEV',source='BINANCE_USDM_PUBLIC_REST',purpose='SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY',notBefore=1,endpoints=['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/ticker/bookTicker','/fapi/v1/depth','/fapi/v1/klines','/fapi/v1/premiumIndex'],packageSha256=tx.BASE,roundBudget='UNBOUNDED',expiresAt=None,enabled=True,watchdogAllowed=True,host=socket.gethostname(),limits=dict(requests=2002,durationMs=600000,shortlist=1000,closedM30Candles=50,retries=0),route='SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS',routeAddresses=['8.8.8.8'],resolverAddresses=['127.0.0.53'])
        self.policy.write_bytes(tx.canonical(policy));self.policy.chmod(0o440)
        self.scope=tx.under(self.root,tx.SCOPE)
        self.scope.write_bytes(tx.canonical(dict(schemaVersion=1,scopeVersion='COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V1',issuer='AXODUS_SYSTEM_INSTALLER',serviceId='sentinel-profile-watch-dev-v1',packageSha256=tx.BASE,sentinelPolicyId='fixture-policy',enabled=True,host='fapi.binance.com',maxM30Bars=96,maxM5Bars=96,maxWeightPerMinute=10,sharedBudgetVersion=1)));self.scope.chmod(0o440)
        self.files=(self.unit,self.policy,self.scope)
        self.originals=tuple(p.read_bytes() for p in self.files)
        state=tx.under(self.root,tx.STATE)
        for name,raw in [('store/profile-watch-state.json',b'{"history":["previous"]}'),('receipts/old.json',b'{"previous":true}'),('c06/old.json',b'{"consumed":true}'),('shared-public-meter-v1.json',b'{"reserve":1}')]:
            p=state/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(raw);p.chmod(0o600)
        self.state_before={p.relative_to(state):p.read_bytes() for p in state.rglob('*') if p.is_file()}
        for p in (stage,self.unit,self.policy,self.scope,state):
            parent=p.parent
            while parent.is_relative_to(self.root):
                parent.chmod(0o755)
                if parent==self.root:break
                parent=parent.parent
    def unchanged(self):
        state=tx.under(self.root,tx.STATE)
        self.assertEqual({p.relative_to(state):p.read_bytes() for p in state.rglob('*') if p.is_file()},self.state_before)
    def test_success_with_filled_state_and_workdir(self):
        r=FakeSystemd(self);self.assertEqual(tx.install(root=self.root,runner=r,probe=lambda:None,clock=lambda:1797088320)['status'],'SUCCESSOR_READY')
        tx.workdir(self.root,tx.NEW)
        self.assertEqual(tuple(p.read_bytes() for p in self.files)[:1],(self.originals[0].replace(tx.OLD.encode(),tx.NEW.encode()),))
        self.assertTrue(tx.under(self.root,tx.NEW_SCOPE).is_file())
        self.assertEqual(r.active,'active');self.unchanged()
    def test_failed_start_rolls_back_and_resets_only_sentinel(self):
        r=FakeSystemd(self,fail=True)
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_ROLLED_BACK'):
            tx.install(root=self.root,runner=r,probe=lambda:None,clock=lambda:1797088320)
        self.assertEqual(tuple(p.read_bytes() for p in self.files),self.originals)
        self.assertFalse(tx.under(self.root,tx.NEW_SCOPE).exists())
        self.assertEqual(r.loaded,tx.OLD);self.assertEqual(r.active,'active')
        self.assertEqual([x for x in r.calls if x[0]=='reset-failed'],[('reset-failed',tx.SERVICE)])
        self.unchanged()
    def test_explicit_rollback_preserves_old_bytes_and_state(self):
        r=FakeSystemd(self)
        tx.install(root=self.root,runner=r,probe=lambda:None,clock=lambda:1797088320)
        result=tx.rollback(root=self.root,runner=r,probe=lambda:None,clock=lambda:1797088320)
        self.assertEqual(result['status'],'PREDECESSOR_RESTORED')
        self.assertEqual(tuple(p.read_bytes() for p in self.files),self.originals)
        self.assertTrue(tx.under(self.root,tx.NEW).exists())
        self.assertFalse(tx.under(self.root,tx.NEW_SCOPE).exists())
        self.assertEqual(r.loaded,tx.OLD);self.assertEqual(r.active,'active')
        self.unchanged()
    def test_lock_refuses_without_mutation(self):
        lock=tx.under(self.root,tx.STATE)/'store/profile-watch-cycle.lock';lock.write_text('active')
        r=FakeSystemd(self)
        with self.assertRaisesRegex(RuntimeError,'CYCLE_LOCK_PRESENT'):tx.install(root=self.root,runner=r,probe=lambda:None,clock=lambda:1797088320)
        self.assertTrue(lock.exists());self.assertTrue(all(call[0]=='show' for call in r.calls))
        self.assertEqual(tuple(p.read_bytes() for p in self.files),self.originals)
    def test_conflict_or_revocation_refuses_before_stop(self):
        for kind in ('stage','scope','revoked'):
            with self.subTest(kind=kind):
                target=tx.under(self.root,tx.NEW if kind=='stage' else tx.NEW_SCOPE)
                if kind=='stage':target.mkdir()
                elif kind=='scope':target.write_text('occupied')
                else:
                    self.scope.chmod(0o640)
                    value=json.loads(self.scope.read_bytes());value['enabled']=False
                    self.scope.write_bytes(tx.canonical(value));self.scope.chmod(0o440)
                r=FakeSystemd(self)
                with self.assertRaises(RuntimeError):
                    tx.install(root=self.root,runner=r,probe=lambda:None,clock=lambda:1797088320)
                self.assertTrue(all(call[0]=='show' for call in r.calls))
                self.assertEqual(self.unit.read_bytes(),self.originals[0])
                self.assertEqual(self.policy.read_bytes(),self.originals[1])
                self.unchanged()
                if kind=='stage':target.rmdir()
                elif kind=='scope':target.unlink()
                else:self.scope.chmod(0o640);self.scope.write_bytes(self.originals[2]);self.scope.chmod(0o440)

if __name__=='__main__':unittest.main()
