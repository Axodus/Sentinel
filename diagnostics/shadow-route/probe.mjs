import {lookup} from 'node:dns/promises';
import {createInterface} from 'node:readline';
const fail=(code)=>{console.log(JSON.stringify({status:'FAIL',code}));process.exit(2)};
const ips=process.argv.slice(2);
if(process.getuid()===0||process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0')fail('IDENTITY_INVALID');
console.log(JSON.stringify({event:'READY',pid:process.pid}));
const lines=createInterface({input:process.stdin});
const timer=setTimeout(()=>fail('SUPERVISOR_TIMEOUT'),5000);
const answer=await new Promise(resolve=>lines.once('line',resolve));
clearTimeout(timer);lines.close();
if(answer!=='PROPERTIES_VERIFIED')fail('SUPERVISOR_DENIED');
let resolved;
try{resolved=await lookup('fstream.binance.com',{family:4,all:true})}catch{fail('RESOLUTION_ERROR')}
if(!ips.length||ips.length>16||!resolved.length||!resolved.every(x=>ips.includes(x.address)))fail('RESOLUTION_MISMATCH');
console.log(JSON.stringify({status:'PASS',code:'PRECHECK_PASSED'}));
