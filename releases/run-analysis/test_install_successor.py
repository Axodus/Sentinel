"""Exercise the installer against the verified snapshot and disposable state."""
import json
import os
import socket
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import install_successor as installer
from build_release import read_predecessor

PREDECESSOR = Path(os.environ["SENTINEL_R1_ARCHIVE"])


class FakeSystemd:
    def __init__(self, fixture, *, initial="active", fail_start=False):
        self.fixture = fixture
        self.calls = []
        self.active = initial
        self.result = "start-limit-hit" if initial == "failed" else "success"
        self.exhausted = initial == "failed"
        self.fail_start = fail_start
        self.loaded = installer.OLD

    def __call__(self, *args):
        self.calls.append(args)
        verb = args[0]
        if verb != "daemon-reload" and args[1] != installer.SERVICE:
            raise AssertionError(args)
        if verb == "show":
            return SimpleNamespace(stdout=f"ActiveState={self.active}\nResult={self.result}\n"
                f"MainPID={123 if self.active == 'active' else 0}\n"
                f"WorkingDirectory={self.loaded}/{installer.WORKDIR}\n"
                f"FragmentPath={installer.UNIT}\nUser=ax-sentinel\nGroup=ax-sentinel\n"
                "NeedDaemonReload=no\nDropInPaths=\n")
        if verb == "stop":
            self.active = "inactive"
            self.result = "success"  # Keep the counter, even when the result clears.
        elif verb == "daemon-reload":
            text = self.fixture.unit.read_text()
            self.loaded = installer.NEW if installer.NEW in text else installer.OLD
        elif verb == "reset-failed":
            self.result = "success"
            self.exhausted = False
            self.active = "inactive"
        elif verb == "start":
            if self.exhausted:
                raise RuntimeError("start-limit still exhausted")
            if self.loaded == installer.NEW and self.fail_start:
                self.active = "failed"
                self.result = "start-limit-hit"
                self.exhausted = True
                raise RuntimeError("fixture exhausted start-limit")
            self.active = "active"
        else:
            raise AssertionError(args)


class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix="sentinel-v02-tx-")))
        self.root.chmod(0o755)
        self.uid, self.gid = os.getuid(), os.getgid()
        self.old = installer.p(self.root, installer.OLD)
        self.new = installer.p(self.root, installer.NEW)
        self.old.mkdir(parents=True)
        self.old.chmod(0o755)
        manifest, files = read_predecessor(PREDECESSOR)
        documents = {"MANIFEST.json": manifest,
                     "STAGE-BINDING.json": installer.json_bytes(installer.binding(installer.BASE, installer.BASE_MANIFEST))}
        for name, content in (files | documents).items():
            target = self.old / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
            target.chmod(0o444)
        for directory in self.old.rglob("*"):
            if directory.is_dir():
                directory.chmod(0o555)
                self.addCleanup(directory.chmod, 0o755)
        installer.verify_stage(self.old, self.uid, self.gid)

        self.unit = installer.p(self.root, installer.UNIT)
        self.unit.parent.mkdir(parents=True)
        address, resolver = "8.8.8.8", "127.0.0.53"  # Only parsed by fixtures.
        self.unit.write_text(
            f"[Service]\nUser=ax-sentinel\nGroup=ax-sentinel\n"
            f"WorkingDirectory={installer.OLD}/{installer.WORKDIR}\n"
            f"ExecStart=/usr/bin/node {installer.OLD}/{installer.SERVER} --systemd-dev-service\n"
            f"ReadOnlyPaths={installer.OLD}\n"
            "IPAddressDeny=any\nIPAddressAllow=127.0.0.0/8\nIPAddressAllow=::1/128\n"
            f"IPAddressAllow={address}/32\nIPAddressAllow={resolver}/32\n"
            "PrivateNetwork=no\nProtectSystem=strict\nRestart=on-failure\n"
        )
        self.unit.chmod(0o644)
        self.policy = installer.p(self.root, installer.POLICY)
        self.policy.parent.mkdir(parents=True)
        self.policy.write_bytes(installer.json_bytes({
            "schemaVersion": 2, "policyVersion": installer.CONTINUOUS, "policyId": "fixture-policy",
            "issuer": "AXODUS_SYSTEM_INSTALLER", "serviceId": "sentinel-profile-watch-dev-v1",
            "environment": "SENTINEL_DEV", "source": "BINANCE_USDM_PUBLIC_REST",
            "purpose": "SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY", "notBefore": 1,
            "endpoints": ["/fapi/v1/exchangeInfo", "/fapi/v1/ticker/24hr", "/fapi/v1/ticker/bookTicker",
                          "/fapi/v1/depth", "/fapi/v1/klines", "/fapi/v1/premiumIndex"],
            "packageSha256": installer.BASE, "roundBudget": "UNBOUNDED", "expiresAt": None,
            "enabled": True, "watchdogAllowed": True, "host": socket.gethostname(),
            "limits": installer.LIMITS, "route": "SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS",
            "routeAddresses": [address], "resolverAddresses": [resolver],
        }))
        self.policy.chmod(0o440)
        self.scope = installer.p(self.root, installer.SCOPE)
        self.scope.write_bytes(installer.json_bytes({
            "schemaVersion": 1, "scopeVersion": "COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V1",
            "packageSha256": installer.BASE, "sentinelPolicyId": "fixture-policy",
            "enabled": True, "host": "fapi.binance.com", "issuer": "AXODUS_SYSTEM_INSTALLER",
            "serviceId": "sentinel-profile-watch-dev-v1", "maxM30Bars": 96, "maxM5Bars": 96,
            "maxWeightPerMinute": 10, "sharedBudgetVersion": 1,
        }))
        self.scope.chmod(0o440)
        for file in (self.old, self.unit, self.policy, self.scope):
            for parent in file.parents:
                if parent == self.root:
                    break
                parent.chmod(0o755)
        self.state = installer.p(self.root, installer.STATE)
        self.lock = self.state / "store/profile-watch-cycle.lock"
        for name, content in {
            "store/profile-watch-state.json": json.dumps({
                "schemaVersion": 1, "source": "FIXED_SYNTHETIC", "cursor": 1,
                "profiles": {"M30": {"pairs": {}, "history": [{"closeAt": "2026-12-10T11:30:00.000Z"}]}},
                "watchdog": {"schemaVersion": 1, "enabled": True, "status": "ARMED",
                             "lastHandledCloseAt": None, "lastOutcome": None, "lastError": None,
                             "lastTrigger": None},
            }),
            "store/profile-watch-cycle.lock": "123\n",
            "receipts/old.json": '{"receipt":"preserve"}',
            "c06/old.consumed.json": '{"consumed":true}',
            "attempts/old.json": '{"attempt":"preserve"}',
            "shared-public-meter-v1.json": '{"kind":"reserve","weight":1}\n',
        }.items():
            file = self.state / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(content)
            file.chmod(0o600)
        for directory in (self.state, self.state / "store", self.state / "c06"):
            directory.chmod(0o700)
        self.configs = (self.unit, self.policy, self.scope, self.old / "STAGE-BINDING.json")
        self.before = self.snapshot(self.configs)
        self.history = self.snapshot(path for path in self.state.rglob("*") if path.is_file())

    @staticmethod
    def snapshot(paths):
        return {p: (p.read_bytes(), stat.S_IMODE(p.stat().st_mode), p.stat().st_uid, p.stat().st_gid)
                for p in paths}

    def assert_history(self):
        self.assertEqual(self.history, self.snapshot(p for p in self.state.rglob("*") if p.is_file()))

    def run_install(self, runner, *, archive=None, probe=lambda: None):
        return installer.install(root=self.root, runner=runner, probe=probe,
                                 uid=self.uid, gid=self.gid, archive=archive)

    def test_predecessor_archive_is_refused_as_successor_before_systemd_actions(self):
        runner = FakeSystemd(self)
        with self.assertRaisesRegex(RuntimeError, "PACKAGE_HASH_MISMATCH"):
            self.run_install(runner, archive=PREDECESSOR.read_bytes())
        self.assertEqual(runner.calls, [])
        self.assertFalse(self.new.exists())
        self.assertEqual(self.snapshot(self.configs), self.before)
        self.assert_history()

    def test_operator_cli_accepts_the_exact_new_seal(self):
        result = subprocess.run(["/usr/bin/python3", "-IB", installer.__file__,
                                 "--validate"], check=True, capture_output=True, text=True, timeout=5)
        self.assertEqual(json.loads(result.stdout), {
            "status": "PACKAGE_VALIDATED", "package": installer.PACKAGE, "manifest": installer.MANIFEST,
        })

    def test_install_preserves_state_lock_and_rebinds_only_expected_fields(self):
        runner = FakeSystemd(self)
        self.assertEqual(self.run_install(runner)["status"], "SUCCESSOR_READY")
        self.assertEqual(stat.S_IMODE(self.new.stat().st_mode), 0o755)
        wd = self.new / installer.WORKDIR
        for directory in (wd, *wd.parents):
            if directory == self.root:
                break
            self.assertTrue(directory.stat().st_mode & stat.S_IXOTH)
        # Actual chdir under the fixture user also runs inside installer.install.
        self.assertEqual(json.loads((self.new / "STAGE-BINDING.json").read_bytes()),
                         installer.binding(installer.PACKAGE, installer.MANIFEST))
        for config in (self.policy, self.scope):
            migrated = json.loads(config.read_bytes())
            self.assertEqual(migrated.pop("packageSha256"), installer.PACKAGE)
            self.assertEqual(migrated, {k: v for k, v in json.loads(self.before[config][0]).items()
                                        if k != "packageSha256"})
            self.assertEqual(self.snapshot([config])[config][1:], self.before[config][1:])
        self.assertEqual(self.unit.read_bytes(), self.before[self.unit][0].replace(
            installer.OLD.encode(), installer.NEW.encode()))
        self.assertEqual(self.snapshot([self.configs[-1]])[self.configs[-1]], self.before[self.configs[-1]])
        self.assert_history()
        self.assertEqual(runner.active, "active")

    def test_sealed_controller_reads_new_stage_and_refuses_predecessor_c06_replay(self):
        def probe():
            script = Path(__file__).with_name("packaged-runtime.test.mjs")
            subprocess.run(["/usr/bin/node", "--unhandled-rejections=strict", str(script),
                            str(self.root), str(self.new), installer.BASE], check=True, timeout=15)
        self.run_install(FakeSystemd(self), probe=probe)
        self.assertEqual(self.lock.read_bytes(), b"123\n")

    def test_http_suite_from_the_installed_successor_bytes(self):
        self.run_install(FakeSystemd(self))
        script = Path(__file__).with_name("manual-analysis.test.mjs")
        subprocess.run(["/usr/bin/node", "--unhandled-rejections=strict", "--test", str(script)],
                       check=True, timeout=20,
                       env={**os.environ, "SENTINEL_TEST_STAGE": str(self.new), "SENTINEL_R1_SHA": installer.BASE})

    def test_start_limit_rollback_restores_configuration_before_reset_then_starts_previous_active(self):
        runner = FakeSystemd(self, fail_start=True)
        def checked_runner(*args):
            if args[0] == "reset-failed":
                self.assertEqual(self.snapshot(self.configs), self.before)
                self.assertEqual(runner.loaded, installer.OLD)
                self.assertTrue(runner.exhausted)
            return runner(*args)
        with self.assertRaisesRegex(RuntimeError, "SUCCESSOR_ROLLED_BACK"):
            self.run_install(checked_runner)
        self.assertEqual(self.snapshot(self.configs), self.before)
        self.assertFalse(self.new.exists())
        self.assertEqual([c for c in runner.calls if c[0] == "reset-failed"], [("reset-failed", installer.SERVICE)])
        self.assertEqual(runner.active, "active")
        self.assert_history()

    def test_previously_failed_unit_is_not_restarted_on_rollback(self):
        runner = FakeSystemd(self, initial="failed", fail_start=True)
        with self.assertRaisesRegex(RuntimeError, "SUCCESSOR_ROLLED_BACK"):
            self.run_install(runner)
        self.assertEqual(self.snapshot(self.configs), self.before)
        self.assertEqual([c for c in runner.calls if c[0] == "start"], [("start", installer.SERVICE)])
        self.assertEqual(runner.active, "inactive")
        self.assertFalse(self.new.exists())
        self.assert_history()

    def test_new_c06_is_preserved_and_predecessor_stays_stopped(self):
        runner = FakeSystemd(self, fail_start=True)
        record = self.state / "c06/new.consumed.json"

        def checked_runner(*args):
            if args[0] == "start":
                record.write_bytes(b'{"consumed":true}')
                record.chmod(0o600)
            return runner(*args)

        with self.assertRaisesRegex(RuntimeError, "ROLLBACK_C06_CHANGED_PREDECESSOR_LEFT_STOPPED"):
            self.run_install(checked_runner)
        self.assertEqual(self.snapshot(self.configs), self.before)
        self.assertEqual(self.snapshot(self.history), self.history)
        self.assertEqual(record.read_bytes(), b'{"consumed":true}')
        self.assertEqual([c for c in runner.calls if c[0] == "start"], [("start", installer.SERVICE)])
        self.assertEqual(runner.active, "inactive")


if __name__ == "__main__":
    unittest.main(verbosity=2)
