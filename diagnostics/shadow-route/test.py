import importlib.util, pathlib, unittest
p=pathlib.Path(__file__).parent/'run.py'
s=importlib.util.spec_from_file_location('route',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class Route(unittest.TestCase):
 def test_properties(self):
  f=dict(MainPID='42',ActiveState='active',NoNewPrivileges='yes',DynamicUser='yes',ProtectSystem='strict',Restart='no',RestrictAddressFamilies='AF_INET AF_UNIX',IPAddressDeny='::/0 0.0.0.0/0',IPAddressAllow='127.0.0.1/32 8.8.8.8/32')
  m.verify_effective(f,42,['8.8.8.8'])
  for name,value in [('MainPID','43'),('IPAddressDeny','0.0.0.0/0'),('IPAddressAllow','127.0.0.1/32'),('DynamicUser','no')]:
   with self.subTest(name=name),self.assertRaises(RuntimeError):m.verify_effective(dict(f,**{name:value}),42,['8.8.8.8'])
if __name__=='__main__':unittest.main(verbosity=2)
