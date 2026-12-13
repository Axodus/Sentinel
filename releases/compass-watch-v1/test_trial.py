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

    def test_observe_action_runs_preflight_then_measurement(self):
        from contextlib import ExitStack
        with ExitStack() as stack:
            for name,value in [('stage',None),('authority',None),('check_props',None),('ready',None),('check_trial_idle',None)]:
                stack.enter_context(patch.object(tx,name,return_value=value))
            stack.enter_context(patch.object(tx.os,'geteuid',return_value=0))
            stack.enter_context(patch.object(tx.pwd,'getpwnam',return_value=type('A',(),{'pw_gid':1})()))
            stack.enter_context(patch.object(tx,'regular',side_effect=[b'{"routeAddresses":[]}',b'{}']))
            stack.enter_context(patch.object(tx,'props',return_value={'ActiveState':'active'}))
            stack.enter_context(patch.object(tx,'route_check',return_value=['8.8.8.8']))
            measure=stack.enter_context(patch.object(tx,'measurement'))
            result=tx.observe_trial()
            self.assertEqual(result['snapshotSource'],'SENTINEL_REST')
            self.assertEqual([call.kwargs for call in measure.call_args_list],[{'preflight':True},{'preflight':False}])

if __name__=='__main__':unittest.main()
