import importlib.machinery
import json
import os
from pathlib import Path
import pwd
import tempfile
import unittest

HERE=Path(__file__).resolve().parent
operator=importlib.machinery.SourceFileLoader('trial_entry',str(HERE/'trial-entry.py')).load_module()


class TrialEntry(unittest.TestCase):
    def setUp(self):
        self.temp=self.enterContext(tempfile.TemporaryDirectory(prefix='trial-entry-fixture-'))
        self.root=Path(self.temp)
        self.scope=self.root/'scope.json'
        self.account=pwd.getpwuid(os.getuid())
        self.now=1_800_000_900_000
        self.body={'version':'SENTINEL_COMPASS_WS_TRIAL_V2','enabled':True,
                   'packageSha256':operator.PACKAGE,'notBefore':self.now-1000,
                   'expiresAt':self.now+300_000,'depthIntervalMs':500,
                   'routes':{'wss://fstream.binance.com/public/stream':['depth20'],
                             'wss://fstream.binance.com/market/stream':['kline_30m','kline_5m']}}
        self.archive=HERE/'out/SENTINEL-P0-ISOLATED-REHEARSAL.tar.gz'

    def write_scope(self):
        if self.scope.exists():self.scope.unlink()
        self.scope.write_text(json.dumps(self.body));self.scope.chmod(0o440)

    def run_entry(self,export=None):
        return operator.preflight(archive=self.archive,scope=self.scope,
            root_parent=self.root,now_ms=self.now,export=export,
            account=self.account,scope_owner_uid=os.getuid())

    def projection(self):
        cutoff=self.now//1_800_000*1_800_000
        from datetime import datetime,timezone
        close=datetime.fromtimestamp(cutoff/1000,timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        return {'base':{'schema':'SENTINEL_PRE_CLOSE_V1','priorCloseAt':close},'sha256':'a'*64}

    def result(self,callback=None):
        def fake(command,**kwargs):
            self.assertIn('--net',command)
            self.assertIn('--clear-groups',command)
            if callback:callback()
            return type('Result',(),{'returncode':0,'stderr':'','stdout':json.dumps(self.projection())})()
        return fake

    def test_no_v2_refuses_and_cleans(self):
        with self.assertRaises(FileNotFoundError):self.run_entry(self.result())
        self.assertEqual(list(self.root.iterdir()),[])

    def test_valid_scope_and_private_projection_channel(self):
        self.write_scope()
        result=self.run_entry(self.result())
        self.assertEqual(result['status'],'PROJECTION_PREFLIGHT_PASS')
        self.assertEqual(result['priorStateSha256'],'a'*64)
        self.assertEqual(list(self.root.iterdir()),[self.scope])

    def test_revocation_and_wrong_identity_cleanup(self):
        self.write_scope()
        with self.assertRaises(FileNotFoundError):self.run_entry(self.result(self.scope.unlink))
        self.assertEqual(list(self.root.iterdir()),[])
        self.write_scope()
        def denied(*args,**kwargs):
            return type('Result',(),{'returncode':2,'stderr':'PRE_CLOSE_IDENTITY_INVALID','stdout':''})()
        with self.assertRaisesRegex(RuntimeError,'PRE_CLOSE_EXPORT_UNAVAILABLE'):
            self.run_entry(denied)
        self.assertEqual(list(self.root.iterdir()),[self.scope])

    def test_expiry_and_mismatched_package(self):
        self.write_scope();self.body['expiresAt']=self.now;self.write_scope()
        with self.assertRaisesRegex(RuntimeError,'V2_SCOPE_INVALID_OR_EXPIRED'):
            self.run_entry(self.result())
        self.body['expiresAt']=self.now+300_000
        self.body['packageSha256']='b'*64;self.write_scope()
        with self.assertRaisesRegex(RuntimeError,'V2_SCOPE_INVALID_OR_EXPIRED'):
            self.run_entry(self.result())


if __name__=='__main__':unittest.main()
