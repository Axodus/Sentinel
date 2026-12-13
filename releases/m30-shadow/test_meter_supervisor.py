import importlib.machinery
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = pathlib.Path(__file__).resolve().parent
installer = importlib.machinery.SourceFileLoader("meter_installer", str(HERE / "installer.in")).load_module()


class MeterSupervisor(unittest.TestCase):
    def test_measurement_channel(self):
        for outcome in ("success", "revoked", "priority", "changed", "no-owner"):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory() as scratch:
                self.measure(outcome, scratch)

    def measure(self, outcome, scratch):
        children, stops, calls = [], [], []
        pid_offset = 0
        real_popen = subprocess.Popen
        module = (HERE / "supervisor-control.mjs").as_uri()
        program = f'''
            import {{supervisorControl}} from {module!r};
            const control = supervisorControl(process.stdin, process.stdout);
            try {{
                await control.route(); await control.route();
                const reply = await control.get('/fapi/v1/exchangeInfo', {{}}, 1000);
                if (reply.status !== 200 || (await reply.json()).fixture !== true) process.exitCode = 2;
                else console.log(JSON.stringify({{event:'SHADOW_FINISHED',result:'CURRENT'}}));
            }} finally {{ control.close(); }}
        '''

        def spawn(args, **kwargs):
            self.assertIn("--pipe", args)
            self.assertIn("--property=IPAddressDeny=any", args)
            child = real_popen(["/usr/bin/node", "--input-type=module", "-e", program], **kwargs)
            children.append(child)
            return child

        def properties():
            return dict(MainPID=str(children[-1].pid + pid_offset), ActiveState="active",
                        NoNewPrivileges="yes", DynamicUser="yes", ProtectSystem="strict", Restart="no",
                        RestrictAddressFamilies="AF_INET AF_UNIX", IPAddressDeny="any",
                        IPAddressAllow="127.0.0.1/32 8.8.8.8/32")

        def exchange(request, deadline):
            nonlocal pid_offset
            calls.append(request)
            self.assertEqual(request, dict(id=1, op="get", path="/fapi/v1/exchangeInfo", query={}, timeoutMs=1000))
            if outcome == "changed":
                pid_offset = 1
            if outcome in {"revoked", "priority"}:
                return dict(id=1, ok=False)
            return dict(id=1, ok=True, status=200, body={"fixture": True})

        temp = tempfile.TemporaryDirectory
        errors = dict(revoked="TRIAL_METER_DENIED", priority="TRIAL_METER_DENIED",
                      changed="TRIAL_PROCESS_CHANGED", **{"no-owner": "TRIAL_METER_UNAVAILABLE"})
        with (patch.object(installer.tempfile, "TemporaryDirectory", side_effect=lambda **_: temp(dir=scratch)),
              patch.object(installer, "write_new", side_effect=lambda path, data, *_: path.write_bytes(data)),
              patch.object(installer.subprocess, "Popen", side_effect=spawn),
              patch.object(installer, "unit_properties_trial", side_effect=properties),
              patch.object(installer, "systemctl", side_effect=lambda *args: stops.append(args))):
            broker = None if outcome == "no-owner" else exchange
            if outcome == "success":
                installer.measurement(["8.8.8.8"], meter_exchange=broker)
            else:
                with self.assertRaisesRegex(RuntimeError, errors[outcome]):
                    installer.measurement(["8.8.8.8"], meter_exchange=broker)
        self.assertEqual(len(calls), 0 if outcome == "no-owner" else 1)
        self.assertEqual(stops, [] if outcome == "success" else [("stop", installer.TRIAL)])
        self.assertIsNotNone(children[0].poll())
        self.assertFalse(list(pathlib.Path(scratch).iterdir()))


if __name__ == "__main__":
    unittest.main(verbosity=2)
