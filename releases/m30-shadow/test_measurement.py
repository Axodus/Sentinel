import importlib.machinery,io,os,pathlib,subprocess,tarfile,tempfile,unittest
from unittest.mock import patch
p=pathlib.Path(__file__).resolve().parent
m=importlib.machinery.SourceFileLoader('measurement_test',str(p/'installer.in')).load_module()
class Measurement(unittest.TestCase):
 def test_real_node_over_pipes(self):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d)
   with tarfile.open(p/'out/SENTINEL-SHADOW.tar.gz') as t:t.extractall(root,filter='data')
   observe=root/m.PROFILE/'shadow/observe.mjs'
   observe.write_bytes((p/'observe.mjs').read_bytes())
   hook=root/'hook.mjs'
   hook.write_text('''import dns from "node:dns/promises";import {syncBuiltinESMExports} from "node:module";dns.lookup=async()=>{process.stdin.destroy();await new Promise(r=>setTimeout(r,100));console.log("NODE_ALIVE_AFTER_STDIN_CLOSED");return [{address:"8.8.8.8"}]};syncBuiltinESMExports();globalThis.fetch=()=>{throw Error("network blocked")};globalThis.WebSocket=class {constructor(){throw Error("network blocked")}};''')
   real_popen=subprocess.Popen; children=[]; stops=[]
   def spawn(args,**kwargs):
    cmd=['/usr/bin/node','--import',str(hook)]
    if scenario[0] in ('full','eof'):cmd+=['--experimental-loader',str(root/'loader.mjs')]
    cmd += [str(observe),'8.8.8.8']
    if scenario[0] not in ('full','eof'):cmd+=['--check']
    child=real_popen(cmd,**kwargs);children.append(child);return child
   scenario=['ok']
   def fields():
    return dict(MainPID=str(children[-1].pid+(1 if scenario[0]=='failure' else 0)),ActiveState='active',NoNewPrivileges='yes',DynamicUser='yes',ProtectSystem='strict',Restart='no',RestrictAddressFamilies='AF_INET AF_UNIX',IPAddressDeny='any',IPAddressAllow='127.0.0.1/32 8.8.8.8/32')
   origtemp=tempfile.TemporaryDirectory
   with patch.object(m.tempfile,'TemporaryDirectory',side_effect=lambda **kw:origtemp(dir=d)),patch.object(m,'write_new',side_effect=lambda path,data,*a:path.write_bytes(data)),patch.object(m.subprocess,'Popen',side_effect=spawn),patch.object(m,'unit_properties_trial',side_effect=fields),patch.object(m,'systemctl',side_effect=lambda *args:stops.append(args)),patch('sys.stdout',new_callable=io.StringIO) as output:
    m.measurement(['8.8.8.8'],True)
    self.assertIn('NODE_ALIVE_AFTER_STDIN_CLOSED',output.getvalue())
    self.assertIn('TRANSIENT_ROUTE_PRECHECK_PASS',output.getvalue())
    self.assertEqual(stops,[])
    scenario[0]='full'
    (root/'loader.mjs').write_text("""export async function resolve(specifier,context,next){if(specifier==='./compare.mjs' && context.parentURL.endsWith('/observe.mjs'))return {url:new URL('./compare-fixture.mjs',import.meta.url).href,shortCircuit:true};return next(specifier,context)}""")
    (root/'compare-fixture.mjs').write_text("""export function comparison(){return {prime(){return {}},streams(){return 'mockusdt@kline_5m'},receive(){},async compare(){return {status:'CURRENT',rows:[],eligible:1}}}}""")
    hook.write_text('''import dns from "node:dns/promises";import timers from "node:timers/promises";import {syncBuiltinESMExports} from "node:module";let now=1800000000000;Date.now=()=>now;dns.lookup=async()=>[{address:"8.8.8.8"}];timers.setTimeout=async(ms)=>{now+=ms};syncBuiltinESMExports();globalThis.fetch=async()=>({ok:true,json:async()=>({status:"READY",liveSource:"BINANCE_USDM_PUBLIC_REST",lastRound:{closeAt:new Date(Math.floor(now/1800000)*1800000).toISOString()}})});globalThis.WebSocket=class {constructor(){queueMicrotask(()=>this.onopen())}close(){}};''')
    m.measurement(['8.8.8.8'],False)
    self.assertIn('"event":"SHADOW_FINISHED","result":"CURRENT"',output.getvalue())
    self.assertEqual(stops,[])
    scenario[0]='eof'
    hook.write_text('''import dns from "node:dns/promises";import timers from "node:timers/promises";import {syncBuiltinESMExports} from "node:module";let now=1800000000000;Date.now=()=>now;dns.lookup=async()=>{process.stdin.destroy();return [{address:"8.8.8.8"}]};timers.setTimeout=async(ms)=>{now+=ms};syncBuiltinESMExports();globalThis.fetch=async()=>({ok:true,json:async()=>({status:"READY",liveSource:"BINANCE_USDM_PUBLIC_REST",lastRound:{closeAt:new Date(Math.floor(now/1800000)*1800000).toISOString()}})});globalThis.WebSocket=class {constructor(){console.log("FORBIDDEN_CONNECTION");throw Error("network blocked")}};''')
    output.seek(0);output.truncate(0)
    actual=m.supervise
    with patch.object(m,'supervise',side_effect=lambda child,ips,timeout,**kw:actual(child,ips,.8,**kw)):
     with self.assertRaises(RuntimeError):m.measurement(['8.8.8.8'],False)
    self.assertNotIn('FORBIDDEN_CONNECTION',output.getvalue())
    self.assertEqual(stops.pop(),('stop',m.TRIAL));self.assertIsNotNone(children[-1].poll())
    scenario[0]='failure'
    hook.write_text('''import dns from "node:dns/promises";import {syncBuiltinESMExports} from "node:module";dns.lookup=async()=>[{address:"8.8.8.8"}];syncBuiltinESMExports();''')
    with self.assertRaisesRegex(RuntimeError,'TRIAL_PROPERTIES_INVALID'):m.measurement(['8.8.8.8'],True)
    self.assertEqual(stops.pop(),('stop',m.TRIAL));self.assertIsNotNone(children[-1].poll())
    scenario[0]='timeout'
    hook.write_text('await new Promise(()=>{setInterval(()=>{},1000)});')
    actual=m.supervise
    with patch.object(m,'supervise',side_effect=lambda child,ips,timeout,**kw:actual(child,ips,.2,**kw)):
     with self.assertRaisesRegex(RuntimeError,'TRIAL_SUPERVISOR_TIMEOUT'):m.measurement(['8.8.8.8'],True)
    self.assertEqual(stops.pop(),('stop',m.TRIAL));self.assertIsNotNone(children[-1].poll())
if __name__=='__main__':unittest.main(verbosity=2)
