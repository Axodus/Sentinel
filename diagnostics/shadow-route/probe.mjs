import {execFileSync} from 'node:child_process';
import {lookup} from 'node:dns/promises';
const fail=(code)=>{console.log(JSON.stringify({status:'FAIL',code}));process.exit(2)};
const ips=process.argv.slice(2);
if(process.getuid()===0||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')fail('IDENTITY_INVALID');
let text;
try {text=execFileSync('/usr/bin/systemctl',['show','sentinel-m30-shadow-check.service',...['MainPID','ActiveState','NoNewPrivileges','DynamicUser','ProtectSystem','Restart','RestrictAddressFamilies','IPAddressDeny','IPAddressAllow'].map(x=>'--property='+x)],{encoding:'utf8',timeout:4000,stdio:['ignore','pipe','pipe']});} catch {fail('SYSTEMCTL_UNAVAILABLE')}
const f=Object.fromEntries(text.trim().split('\n').map(x=>x.split('=')));
const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
for(const [key,value] of Object.entries({ActiveState:'active',NoNewPrivileges:'yes',DynamicUser:'yes',ProtectSystem:'strict',Restart:'no',MainPID:String(process.pid)}))if(f[key]!==value)fail('PROPERTY_'+key.toUpperCase());
if(!same((f.RestrictAddressFamilies||'').split(' '),['AF_INET','AF_UNIX']))fail('PROPERTY_ADDRESS_FAMILIES');
if(!(f.IPAddressDeny==='any'||same((f.IPAddressDeny||'').split(' '),['0.0.0.0/0','::/0'])))fail('PROPERTY_DENY');
if(!same((f.IPAddressAllow||'').split(' '),['127.0.0.1/32',...ips.map(x=>x+'/32')]))fail('PROPERTY_ALLOW');
let resolved;
try{resolved=await lookup('fstream.binance.com',{family:4,all:true})}catch{fail('RESOLUTION_ERROR')}
if(!ips.length||ips.length>16||!resolved.length||!resolved.every(x=>ips.includes(x.address)))fail('RESOLUTION_MISMATCH');
console.log(JSON.stringify({status:'PASS',code:'PRECHECK_PASSED'}));
