"""The sealed updater runs against real bytes under a simulated service manager."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE=Path(__file__).resolve().parent
V03=HERE.parent/"compass-hot-v03"
sys.path[:0]=[str(HERE/"out"),str(V03)]
import install_successor as tx
import test_install_successor as prior

prior.R1=Path(sys.argv.pop(1)).resolve()/"SENTINEL-SHADOW.tar.gz"
read_release=prior.read_release
prior.read_release=lambda path,digest,manifest,count:read_release(path,digest,manifest,44)


class Transaction(prior.TransactionTests):
    def setUp(self):
        super().setUp()
        paper=tx.p(self.root,tx.PAPER)
        paper.write_bytes(tx.json_bytes(dict(packageSha256="8207730560997c7f1f287c82e6b9daa1799ea1a02c5f3b99b0b18d48600ab791",consumer="PAPER_M1",
            sentinelPolicyId="fixture-policy",expiresAt=prior.NOW*1000-1000000)))
        paper.chmod(0o440)
        self.paper=paper
        self.paper_before=self.snapshot([paper])
        for n in range(100):
            item=self.state/f"receipts/fixture-{n}.json"
            item.write_bytes(tx.json_bytes(dict(sequence=n,coverage=517)))
            item.chmod(0o600)
        self.history=self.snapshot(p for p in self.state.rglob("*") if p.is_file())

    def assert_history(self):
        super().assert_history()
        self.assertEqual(self.snapshot([self.paper]),self.paper_before)

    @staticmethod
    def state_view():
        v=prior.TransactionTests.state_view()
        return dict(v,health="VALID_DATA",lastRound=dict(closeAt=prior.CLOSE,terminalState="COMPLETED"))

    def test_operator_cli_accepts_the_exact_new_seal(self):
        with tempfile.TemporaryDirectory() as home:
            cmd=['/bin/bash',HERE/'out/apply.sh','validate']
            r=subprocess.run(cmd,check=True,capture_output=True,text=True,env=dict(PATH='/usr/bin:/bin',HOME=home))
            self.assertEqual(json.loads(r.stdout.splitlines()[-1]),dict(status='PACKAGE_VALIDATED',
                package=tx.PACKAGE,manifest=tx.MANIFEST))

    def test_wide_authority_guards_scope_and_observation_deadline(self):
        with self.assertRaisesRegex(RuntimeError,"SHADOW_SCOPE_MISSING"):
            tx.verify_wide_authority(self.root,self.uid,self.gid,prior.NOW)
        path=tx.p(self.root,tx.WIDE_SCOPE)
        body=dict(version="M30_SHADOW_PUBLIC_V1", enabled=True, packageSha256=tx.PACKAGE,
            host="fapi.binance.com", maxRequests=2002, notBefore=prior.NOW*1000-1,
            expiresAt=(prior.NOW+2400)*1000,endpoints=["/fapi/v1/exchangeInfo","/fapi/v1/ticker/24hr",
                "/fapi/v1/depth","/fapi/v1/klines"])
        def write():
            path.write_bytes(tx.json_bytes(body))
            path.chmod(0o440)
        write()
        tx.verify_wide_authority(self.root,self.uid,self.gid,prior.NOW,observe=True)
        body["expiresAt"]=(prior.NOW+60)*1000
        tx.replace(path,tx.json_bytes(body),0o440,self.uid,self.gid)
        with self.assertRaisesRegex(RuntimeError,"SHADOW_SCOPE_WINDOW_SHORT"):
            tx.verify_wide_authority(self.root,self.uid,self.gid,prior.NOW,observe=True)
        self.assertEqual(self.snapshot(self.configs),self.before)
        self.assert_history()

    def test_invalid_window_or_unhandled_close_refuses_before_stop(self):
        for second in (299,1741):
            runner=prior.FakeSystemd(self)
            with self.assertRaisesRegex(RuntimeError,'WINDOW'):
                self.run_install(runner,timestamp=prior.NOW//1800*1800+second)
            self.assertTrue(all(call[0]=='show' for call in runner.calls))
        for status in ['RUNNING','PAUSED']:
            state=self.state_view()
            state['watchdog']['status']=status
            with self.assertRaisesRegex(RuntimeError,'QUIESCENT'):
                self.run_install(prior.FakeSystemd(self),state_probe=lambda:state)

    def test_readiness_failure_restores_exact_configs_and_checks_r1_api(self):
        calls=[]
        def probe(model):
            calls.append(model)
            if len(calls)==1:
                raise RuntimeError("SERVICE_READINESS_INVALID")
        with self.assertRaisesRegex(RuntimeError,"SUCCESSOR_ROLLED_BACK:SERVICE_READINESS_INVALID"):
            self.run_install(prior.FakeSystemd(self),probe=probe)
        self.assertEqual(calls,[tx.MODEL,tx.MODEL])
        self.assertEqual(self.snapshot(self.configs),self.before)
        self.assert_history()

    def test_rollback_after_observed_close(self):
        runner=prior.FakeSystemd(self)
        self.run_install(runner)
        options=dict(root=self.root,runner=runner,clock=lambda:prior.NOW,
                     uid=self.uid,gid=self.gid,probe=lambda m:self.assertEqual(m,tx.MODEL),state_probe=self.state_view)
        with self.assertRaisesRegex(RuntimeError,'CLOSE_NOT_PERSISTED'):
            tx.rollback(**options)
        state=self.state/'store/profile-watch-state.json'
        s=json.loads(state.read_bytes())
        s["profiles"]["M30"]["history"].append(dict(closeAt=prior.CLOSE))
        state.write_bytes(tx.json_bytes(s))
        self.history=self.snapshot(p for p in self.state.rglob("*") if p.is_file())
        self.assertEqual(tx.rollback(**options)["status"],"PREDECESSOR_RESTORED")
        self.assertEqual(self.snapshot(self.configs),self.before)
        self.assert_history()
        self.assertTrue(self.new.is_dir())

    def test_expired_only(self):
        self.paper.chmod(0o640)
        self.paper.write_bytes(tx.json_bytes(dict(json.loads(self.paper.read_bytes()),expiresAt=prior.NOW*1000+1)))
        self.paper.chmod(0o440)
        runner=prior.FakeSystemd(self)
        with self.assertRaisesRegex(RuntimeError,'PAPER_AUTHORITY'):
            self.run_install(runner)
        self.assertEqual(runner.calls,[])

    def test_wss_pins_and_drift(self):
        for invalid in [[],['127.0.0.1'],['10.0.0.1'],['169.254.1.1'],['224.1.2.3']]:
            with self.assertRaisesRegex(RuntimeError,'WSS_ROUTE_INVALID'):
                tx.route_check({'routeAddresses':['8.8.8.8']},lambda h:['8.8.8.8'] if h=='fapi.binance.com' else invalid)
        with self.assertRaisesRegex(RuntimeError,'REST_ROUTE_DRIFT'):
            tx.route_check({'routeAddresses':['8.8.8.8']},lambda h:['1.1.1.1'])
        args=tx.transient_args('/run/fixture/hosts',['1.1.1.1'])
        self.assertEqual([x for x in args if 'IPAddressAllow' in x],
            ['--property=IPAddressAllow=127.0.0.1/32','--property=IPAddressAllow=1.1.1.1/32'])
        for item in ['IPAddressDeny=any','NoNewPrivileges=yes','ProtectSystem=strict','DynamicUser=yes','Restart=no']:
            self.assertIn('--property='+item,args)
        self.assertIn(tx.NEW+'/'+tx.PROFILE+'/shadow/observe.mjs',args)

    def test_large_state_and_conflict(self):
        f=self.state/'store/profile-watch-state.json'
        state=json.loads(f.read_bytes())
        state['profiles']['M30']['history']=[dict(closeAt=prior.CLOSE,coverage=['fixture']*4000) for _ in range(95)]
        f.write_bytes(tx.json_bytes(state))
        self.assertGreater(f.stat().st_size,3000000)
        self.history=self.snapshot(p for p in self.state.rglob('*') if p.is_file())
        runner=prior.FakeSystemd(self)
        self.run_install(runner)
        before=len(runner.calls)
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_CONFLICT'):
            self.run_install(runner)
        self.assertEqual(len(runner.calls),before)
        self.assert_history()

    def test_checkpoint_is_a_private_copy_and_does_not_stop_observation(self):
        sys.path.append(str(HERE))
        from checkpoint import snapshot
        proc=self.root/'fakeproc'
        proc.mkdir(mode=0o700)
        data=proc/'sample.jsonl'
        data.write_bytes(b'{"test":"private fixture"}\n')
        data.chmod(0o600)
        (proc/'cmdline').write_bytes(b'node\0m5-hot-trial.mjs\0--output\0'+bytes(data)+b'\0')
        copy=self.root/'copy'
        self.assertTrue(snapshot(proc,copy))
        self.assertEqual(copy.stat().st_mode & 0o777,0o600)
        self.assertEqual(copy.read_bytes(),data.read_bytes())
        self.assertNotEqual(copy.stat().st_ino,data.stat().st_ino)
        self.assertTrue((proc/'cmdline').is_file())

    def test_bundle_tamper_refuses_before_execution(self):
        out=HERE/'out'
        dest=self.root/'handoff'
        dest.mkdir()
        (dest/'apply.sh').write_bytes((out/'apply.sh').read_bytes())
        (dest/'UPDATE.tar.gz').write_bytes((out/'UPDATE.tar.gz').read_bytes()+b'x')
        result=subprocess.run(['/bin/bash',dest/'apply.sh','validate'],capture_output=True,
            env=dict(PATH='/usr/bin:/bin',HOME=str(self.root)))
        self.assertNotEqual(result.returncode,0)
        self.assertFalse(self.new.exists())

    def test_shadow_http(self):
        self.run_install(prior.FakeSystemd(self))
        subprocess.run(['/usr/bin/node','--unhandled-rejections=strict',HERE/'test_release.mjs',self.root,self.new],
            check=True,timeout=25,env={'PATH':'/usr/bin:/bin'})

if __name__=='__main__':
    unittest.main(verbosity=2)
