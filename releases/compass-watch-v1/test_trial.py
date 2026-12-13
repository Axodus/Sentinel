"""Static and double-only checks for the restricted transient check unit."""
import tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import install_successor as tx

class Child:
    def __init__(self):self.killed=False;self.waited=False
    def poll(self):return None
    def kill(self):self.killed=True
    def wait(self,timeout=5):self.waited=True;return 2

class Trial(unittest.TestCase):
    def test_only_exact_route_and_new_observer(self):
        args=tx.transient_args('/tmp/fixture-hosts',['8.8.8.8'])
        self.assertIn('--unit='+tx.TRIAL,args)
        self.assertIn('--property=IPAddressDeny=any',args)
        self.assertIn('--property=IPAddressAllow=8.8.8.8/32',args)
        self.assertIn('--property=InaccessiblePaths=-/var/lib/axodus -/var/lib/axodus-public -/etc/axodus',args)
        self.assertIn(tx.NEW+'/'+tx.PROFILE+'/shadow/observe.mjs',args)
        self.assertNotIn(tx.OLD+'/'+tx.PROFILE+'/shadow/observe.mjs',args)
    def test_failed_preflight_stops_only_trial_and_kills_child(self):
        child=Child();calls=[]
        original=tx.tempfile.TemporaryDirectory
        with tempfile.TemporaryDirectory(prefix='trial-double-') as directory:
            def temp(**kw):return original(dir=directory,prefix='owned-')
            with patch.object(tx.tempfile,'TemporaryDirectory',side_effect=temp),\
                 patch.object(tx.subprocess,'Popen',return_value=child),\
                 patch.object(tx,'supervise',side_effect=RuntimeError('TRIAL_FAILURE')),\
                 patch.object(tx,'real_runner',side_effect=lambda *a:calls.append(a)):
                with self.assertRaisesRegex(RuntimeError,'TRIAL_FAILURE'):
                    tx.measurement(['8.8.8.8'],preflight=True)
            self.assertEqual(calls,[('stop',tx.TRIAL)])
            self.assertTrue(child.killed and child.waited)
            self.assertEqual(list(Path(directory).iterdir()),[])

if __name__=='__main__':unittest.main()
