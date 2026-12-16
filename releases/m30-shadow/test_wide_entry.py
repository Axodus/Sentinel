"""Run the packaged Node entry through the release supervisor, offline."""
import importlib.machinery
import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = pathlib.Path(__file__).resolve().parent
installer = importlib.machinery.SourceFileLoader("wide_installer", str(HERE / "installer.in")).load_module()


class WideEntry(unittest.TestCase):
    def test_packaged_entry(self):
        for scenario in ("complete", "history", "mismatch", "gap", "disconnect"):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as scratch:
                self.run_entry(pathlib.Path(scratch), scenario)

    def run_entry(self, root, scenario):
        _, files = installer.unpack((HERE / "out/SENTINEL-SHADOW.tar.gz").read_bytes())
        for name, data in files.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        entry = root / installer.PROFILE / "shadow/observe.mjs"
        children, stops, reports = [], [], []
        spawn = subprocess.Popen

        def launch(args, **options):
            self.assertIn("--wide", args)
            child = spawn(["/usr/bin/node", "--import", str(HERE / "wide-entry-fixture.mjs"),
                           str(entry), "8.8.8.8", "--wide"],
                          env={"PATH":"/usr/bin:/bin","SHADOW_SCENARIO":scenario,"TMPDIR":str(root)}, **options)
            children.append(child)
            return child

        def properties():
            return dict(MainPID=str(children[-1].pid), ActiveState="active", NoNewPrivileges="yes",
                        DynamicUser="yes", ProtectSystem="strict", Restart="no",
                        RestrictAddressFamilies="AF_INET AF_UNIX", IPAddressDeny="any",
                        IPAddressAllow="127.0.0.1/32 8.8.8.8/32")

        temp = tempfile.TemporaryDirectory
        with (patch.object(installer.tempfile,"TemporaryDirectory",side_effect=lambda **_:temp(dir=root)),
              patch.object(installer,"write_new",side_effect=lambda path,data,*_:path.write_bytes(data)),
              patch.object(installer.subprocess,"Popen",side_effect=launch),
              patch.object(installer,"unit_properties_trial",side_effect=properties),
              patch.object(installer,"systemctl",side_effect=lambda *args:stops.append(args)),
              patch("builtins.print",side_effect=lambda line,**_:reports.append(line))):
            if scenario in {"complete","history"}:
                try: installer.measurement(["8.8.8.8"], wide=True)
                except RuntimeError as error: self.fail(f"{error}: {reports!r}")
            else:
                with self.assertRaisesRegex(RuntimeError,"TRIAL_DEGRADED_OR_UNVERIFIED"):
                    installer.measurement(["8.8.8.8"], wide=True)
        log="".join(reports)
        self.assertIsNotNone(children[0].poll())
        self.assertFalse(list(root.glob("sentinel-wide-*")))
        self.assertEqual(stops, [] if scenario in {"complete","history"} else [("stop",installer.TRIAL)])
        if scenario in {"complete","history"}:
            self.assertIn('"event":"SHADOW_PRODUCER_FINISHED"',log)
            report=next(value for value in map(json.loads,reports)
                        if value.get("event")=="SHADOW_PRODUCER_FINISHED")
            self.assertEqual((report["evaluated"],report["frames"],report["roundComparison"]),(517,517,"MATCH"))
            self.assertEqual([report[key] for key in ("closeToLastWsMs","closeToMetadataMs","closeToTickerMs",
                "closeToLastDepthMs","closeToSnapshot")],[100,25,40,120,15000])
            self.assertEqual(report["accumulatedStateComparison"],"NOT_COMPARED")
            if scenario=="history":
                self.assertIn("FIXTURE_HISTORY_DIVERGED",log)
            self.assertIn('"result":"CURRENT"',log)
            terminal=next(value for value in map(json.loads,reports)
                          if value.get("event")=="SHADOW_FINISHED")
            self.assertEqual(terminal["basis"],"ROUND_SCANNER_PROOF")
            self.assertEqual(terminal["accumulatedStateComparison"],"NOT_COMPARED")
        else:
            self.assertNotIn('"result":"CURRENT"',log)
            self.assertIn({"gap":"M30_WS_GAP","disconnect":"M30_WS_DISCONNECTED",
                           "mismatch":'"roundComparison":"MISMATCH"'}[scenario],log)


if __name__=="__main__":
    unittest.main(verbosity=2)
