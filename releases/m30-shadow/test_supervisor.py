import importlib.machinery,subprocess,sys,unittest
m=importlib.machinery.SourceFileLoader('installer','releases/m30-shadow/installer.in').load_module()
class Supervisor(unittest.TestCase):
 def run_case(self, kind):
  code="import os,sys,json,time;print(json.dumps(dict(event='ROUTE_CHECK',pid=os.getpid())),flush=True); x=sys.stdin.readline();print(json.dumps(dict(event='SHADOW_FINISHED',result='CURRENT')),flush=True)"
  if kind=='timeout': code='import time;time.sleep(2)'
  p=subprocess.Popen([sys.executable,'-u','-c',code],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
  def props(): return dict(MainPID=str(p.pid if kind!='identity' else p.pid+1),ActiveState='active',NoNewPrivileges='yes',DynamicUser='yes',ProtectSystem='strict',Restart='no',RestrictAddressFamilies='AF_INET AF_UNIX',IPAddressDeny='any',IPAddressAllow=('127.0.0.1/32 8.8.8.8/32' if kind!='failure' else '127.0.0.1/32'))
  try:
   if kind=='ok': m.supervise(p,['8.8.8.8'],2,props,lambda _: '1')
   else:
    with self.assertRaises(RuntimeError):m.supervise(p,['8.8.8.8'],.2 if kind=='timeout' else 2,props,lambda _: '1')
  finally:
   if p.poll() is None:p.kill()
   p.communicate()
 def test_process_changed_after_first_check(self):
  code="import os,sys,json;print(json.dumps(dict(event='ROUTE_CHECK',pid=os.getpid())),flush=True);sys.stdin.readline()"
  p=subprocess.Popen([sys.executable,'-u','-c',code],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
  def props():return dict(MainPID=str(p.pid),ActiveState='active',NoNewPrivileges='yes',DynamicUser='yes',ProtectSystem='strict',Restart='no',RestrictAddressFamilies='AF_INET AF_UNIX',IPAddressDeny='any',IPAddressAllow='127.0.0.1/32 8.8.8.8/32')
  starts=iter(['1','2'])
  try:
   with self.assertRaisesRegex(RuntimeError,'TRIAL_PROCESS_CHANGED'):m.supervise(p,['8.8.8.8'],2,props,lambda _:next(starts))
  finally:
   p.kill();p.communicate()
 def test_cases(self):
  for x in ['ok','failure','timeout','identity']:
   with self.subTest(x=x):self.run_case(x)
if __name__=='__main__':unittest.main(verbosity=2)
