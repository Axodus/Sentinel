import importlib.machinery
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
installer = importlib.machinery.SourceFileLoader('trial_v2_installer', str(HERE/'installer.in')).load_module()


class TrialV2(unittest.TestCase):
    def setUp(self):
        self.root=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path=self.root/installer.TRIAL_SCOPE_V2.lstrip('/')
        self.path.parent.mkdir(parents=True)
        for directory in self.path.parents:
            if directory.is_relative_to(self.root):directory.chmod(0o755)
        self.clock=1800000000
        self.package='a'*64
        self.scope=dict(version='SENTINEL_COMPASS_WS_TRIAL_V2',enabled=True,packageSha256=self.package,
                        notBefore=self.clock*1000,expiresAt=(self.clock+3600)*1000,
                        routes={'wss://fstream.binance.com/public/stream':['depth20'],
                                'wss://fstream.binance.com/market/stream':['kline_30m','kline_5m']},
                        depthIntervalMs=500)

    def write(self,**patches):
        if self.path.exists(): self.path.unlink()
        self.path.write_bytes(installer.json_bytes(dict(self.scope,**patches)))
        self.path.chmod(0o440)

    def authority(self):
        return installer.trial_authority_v2(self.root,os.getuid(),os.getgid(),self.package,
                                            clock=lambda:self.clock)

    def test_binding_routes_and_expiry(self):
        self.write(packageSha256='b'*64)
        with self.assertRaisesRegex(RuntimeError,'SCOPE_INVALID'):self.authority()
        self.write(routes={'wss://fstream.binance.com/public/stream':['depth20']})
        with self.assertRaisesRegex(RuntimeError,'SCOPE_INVALID'):self.authority()
        self.write(expiresAt=(self.clock+3600)*1000+1)
        with self.assertRaisesRegex(RuntimeError,'SCOPE_INVALID'):self.authority()
        self.write()
        verify=self.authority()
        self.clock+=3599
        verify()
        self.clock+=1
        with self.assertRaisesRegex(RuntimeError,'OUTSIDE_WINDOW'):verify()

    def test_reissue_cannot_extend_a_latched_run(self):
        self.write()
        verify=self.authority()
        self.clock+=1
        self.write(notBefore=self.clock*1000,expiresAt=(self.clock+3600)*1000)
        with self.assertRaisesRegex(RuntimeError,'SCOPE_CHANGED'):verify()

    def test_measurement_stops_exact_unit_when_scope_closes_during_silence(self):
        for cause in ('revoked','expired'):
            with self.subTest(cause=cause):
                self.idle_child(cause)

    def idle_child(self,cause):
        self.write()
        natural_authority=self.authority()
        checks=0
        children,stops=[],[]
        spawn=subprocess.Popen
        temp=tempfile.TemporaryDirectory

        def authority():
            nonlocal checks
            checks+=1
            if checks==3:
                if cause=='revoked': self.path.unlink()
                else: self.clock+=3600
            natural_authority()

        def launch(args,**options):
            child=spawn([sys.executable,'-c','import time; time.sleep(10)'],**options)
            children.append(child)
            return child

        with (patch.object(installer.tempfile,'TemporaryDirectory',side_effect=lambda **_:temp(dir=self.root)),
              patch.object(installer,'write_new',side_effect=lambda path,data,*_:path.write_bytes(data)),
              patch.object(installer.subprocess,'Popen',side_effect=launch),
              patch.object(installer,'systemctl',side_effect=lambda *args:stops.append(args))):
            with self.assertRaisesRegex(RuntimeError,'SCOPE_UNAVAILABLE' if cause=='revoked' else 'OUTSIDE_WINDOW'):
                installer.measurement(['8.8.8.8'],wide=True,trial_authority=authority)
        self.assertEqual(stops,[('stop',installer.TRIAL)])
        self.assertIsNotNone(children[0].poll())
        self.assertFalse(list(self.root.glob('compass-shadow-*')))


if __name__=='__main__':
    unittest.main(verbosity=2)
