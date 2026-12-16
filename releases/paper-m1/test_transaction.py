"""Reuse the v0.3 transaction suite with the actual v0.3 predecessor and M1 release."""
import json
import jsonschema
from pathlib import Path
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
V03 = HERE.parent / 'compass-hot-v03'
sys.path[:0] = [str(HERE / 'out'), str(V03)]
import install_successor as installer
import test_install_successor as prior

# The upstream fixture asks for the 36-member R1. Supply the pinned 37-member
# v0.3 input to the same strict stage verification, leaving the installer intact.
prior.R1 = V03 / 'SENTINEL-COMPASS-M5-HOT-R1-SUCCESSOR.tar.gz'
read_release = prior.read_release
prior.read_release = lambda path, digest, manifest, count: read_release(path, digest, manifest, 37)


class TransactionTests(prior.TransactionTests):
    def test_readiness_failure_restores_exact_configs_and_checks_r1_api(self):
        # Both predecessor and successor have the same Compass model.
        calls = []
        def probe(model):
            calls.append(model)
            if len(calls) == 1:
                raise RuntimeError("SERVICE_READINESS_INVALID")
        with self.assertRaisesRegex(RuntimeError, 'SUCCESSOR_ROLLED_BACK:SERVICE_READINESS_INVALID'):
            self.run_install(prior.FakeSystemd(self), probe=probe)
        self.assertEqual(calls, [installer.MODEL, installer.MODEL])
        self.assertEqual(self.snapshot(self.configs), self.before)
        self.assertFalse(self.new.exists())
        self.assert_history()

    def test_dormant_arm_paper_and_revoke(self):
        runner = prior.FakeSystemd(self)
        self.assertFalse(self.run_install(runner)['paperEnabled'])
        paper = installer.p(self.root, installer.PAPER)
        self.assertFalse(paper.exists())
        def permission(action):
            return installer.permission(action, root=self.root, uid=self.uid, gid=self.gid,
                                        clock=lambda: prior.NOW, runner=runner, probe=lambda m: self.assertEqual(m, installer.MODEL))
        self.assertEqual(permission('arm')['expiresAt'], (prior.NOW + 21600) * 1000)
        self.assertEqual(paper.stat().st_mode & 0o777, 0o440)
        with self.assertRaisesRegex(RuntimeError, 'AUTHORITY_CONFLICT'):
            permission('arm')
        subprocess.run(['/usr/bin/node', '--unhandled-rejections=strict', HERE / 'test-paper.mjs',
                        self.root, self.new, self.old, str(prior.NOW)], check=True, timeout=45,
                       env={'PATH': '/usr/bin:/bin'})
        schema = json.loads((HERE / 'paper-m1.schema.json').read_bytes())
        validator = jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker())
        models = list(self.root.glob('paper-*/case-*/paper-m1-v1.json'))
        self.assertGreaterEqual(len(models), 2)
        for path in models:
            if path.is_symlink():
                continue
            model = json.loads(path.read_bytes())
            validator.validate(model)
            self.assertFalse(validator.is_valid({**model, 'extra': True}))
        self.assertEqual(permission('revoke')['status'], 'PAPER_REVOKED')
        self.assertFalse(paper.exists())
        with self.assertRaisesRegex(RuntimeError, 'AUTHORITY_CONFLICT'):
            permission('arm')
        self.assert_history()


if __name__ == '__main__':
    unittest.main(verbosity=2)
