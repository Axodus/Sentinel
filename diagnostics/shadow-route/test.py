import os,pathlib,subprocess,tempfile,unittest,json
P=pathlib.Path(__file__).parent/'probe.mjs'
class Probe(unittest.TestCase):
 def test_cases(self):
  with tempfile.TemporaryDirectory() as d:
   stub=pathlib.Path(d)/'stub.mjs'
   stub.write_text('''import cp from "node:child_process";import dns from "node:dns/promises";import {syncBuiltinESMExports} from "node:module";const c=process.env.CASE;cp.execFileSync=()=>{if(c==="systemctl")throw Error("secret");return `ActiveState=active\\nNoNewPrivileges=yes\\nDynamicUser=yes\\nProtectSystem=strict\\nRestart=no\\nMainPID=${process.pid}\\nRestrictAddressFamilies=AF_INET AF_UNIX\\nIPAddressDeny=::/0 0.0.0.0/0\\nIPAddressAllow=127.0.0.1/32 ${c==="allow"?"8.8.4.4/32":"8.8.8.8/32"}\\n`};dns.lookup=async()=>{if(c==="dns")throw Error("secret");return [{address:c==="mismatch"?"8.8.4.4":"8.8.8.8"}]};syncBuiltinESMExports();''')
   for case,expected in [('ok','PRECHECK_PASSED'),('systemctl','SYSTEMCTL_UNAVAILABLE'),('allow','PROPERTY_ALLOW'),('dns','RESOLUTION_ERROR'),('mismatch','RESOLUTION_MISMATCH')]:
    with self.subTest(case=case):
     p=subprocess.run(['/usr/bin/node','--import',str(stub),str(P),'8.8.8.8'],env={'CASE':case},capture_output=True,text=True)
     self.assertEqual(json.loads(p.stdout)['code'],expected);self.assertNotIn('secret',p.stdout+p.stderr)
if __name__=='__main__':unittest.main(verbosity=2)
