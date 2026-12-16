// A finite, non-privileged unit. systemd limits peers and pins the name in a private mount.
import { supervisorControl } from './supervisor-control.mjs';
import { lookup } from 'node:dns/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { comparison } from './compare.mjs';
import { evaluator } from './evaluator.mjs';
import { M30, cutoff, iso, check } from './bars.mjs';

const host='fstream.binance.com';
const unit='sentinel-m30-shadow-check.service';
export function verifyRoute(fields,ips,resolved){
  const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
  check(fields.ActiveState==='active' && fields.NoNewPrivileges==='yes' &&
    fields.DynamicUser==='yes' && fields.ProtectSystem==='strict' &&
    fields.Restart==='no' && Number(fields.MainPID)===process.pid &&
    same(fields.RestrictAddressFamilies.split(' '),['AF_INET','AF_UNIX']) &&
    (fields.IPAddressDeny==='any'||same(fields.IPAddressDeny.split(' '),['0.0.0.0/0','::/0'])) &&
    same(fields.IPAddressAllow.split(' '),['127.0.0.1/32',...ips.map(x=>x+'/32')]) &&
    ips.length>0 && ips.length<=16 && resolved.length>0 && resolved.every(ip=>ips.includes(ip)));
}
async function route(ips, control){
  check(process.getuid()!==0 && process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0');
  await control.route();
  const resolved=await lookup(host,{family:4,all:true});
  check(ips.length>0 && ips.length<=16 && resolved.length>0 && resolved.every(r=>ips.includes(r.address)));
}
async function local(){
  const response=await fetch('http://127.0.0.1:4177/api/compass-shadow?profile=M30',
    {redirect:'error',headers:{'x-sentinel-shadow':'1'},signal:AbortSignal.timeout(4000)});
  check(response.ok);
  const body=await response.json();
  check(body.status!=="READY"||body.liveSource==="BINANCE_USDM_PUBLIC_REST");
  return body;
}
export async function observe({read,clock,wait,openSocket,evaluate,report,checkRoute}){
  const start=clock();
  let target=cutoff(start,M30)+M30;
  if(target-start<240000)target+=M30;
  const trial=comparison(target,clock,evaluate);
  report({event:'SHADOW_WAITING',target:iso(target),startedAt:iso(start)});
  let last;
  while(clock()<target-60000){
    if(clock()>=target-295000){
      const seed=await read();
      if(seed.status==='READY')last=trial.prime(seed);
    }
    await wait(12000);
  }
  await checkRoute();
  const streams=trial.streams(await read());
  check(clock()<target);
  const ws=openSocket('wss://'+host+'/market/stream?streams='+streams);
  try {
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('WS_OPEN_TIMEOUT')),10000);
      ws.onmessage=e=>trial.receive(e.data);
      ws.onerror=ws.onclose=()=>{clearTimeout(timeout);reject(Error('WS_NOT_AVAILABLE'));};
      ws.onopen=()=>{clearTimeout(timeout);resolve();};
    });
    report({event:'SUBSCRIBED',at:iso(clock()),...last});
    await wait(Math.max(0,target+15000-clock()));
  }finally{ws.close();}
  let lastReport;
  while(clock()<target+280000){
    const seed=await read();
    if(seed.status==='READY' && Date.parse(seed.lastRound.closeAt)===target){
      const result=await trial.compare(seed);
      const key=JSON.stringify(result.rows.map(r=>[r.symbol,r.state,r.reason,r.comparison]));
      if(lastReport!==key)report(result);
      lastReport=key;
      if(result.status==='CURRENT')return result.status;
    }
    await wait(10000);
  }
  return lastReport?'DEGRADED':'NO_FRESH_SNAPSHOT';
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  let pool;
  const control=supervisorControl(process.stdin,process.stdout);
  try {
    const ips=process.argv.slice(2);
    const wide=ips.at(-1)==='--wide';
    if(wide)ips.pop();
    const checkOnly=ips.at(-1)==='--check';
    if(checkOnly)ips.pop();
    await route(ips,control);
    if(checkOnly){
      console.log('TRANSIENT_ROUTE_PRECHECK_PASS');
      process.exit(0);
    }
    if(wide){
      const {observeWide}=await import('./observe-wide.mjs');
      let result;
      try{
        result=await observeWide({clock:Date.now,wait:sleep,openSocket:url=>new WebSocket(url),
          report:value=>console.log(JSON.stringify(value)),checkRoute:()=>route(ips,control),
          readReference:async closeAt=>{
            const response=await fetch('http://127.0.0.1:4177/api/shadow-round?closeAt='+encodeURIComponent(closeAt),
              {redirect:'error',headers:{'x-sentinel-shadow':'1'},signal:AbortSignal.timeout(4000)});
            if(response.status===503)return null;
            check(response.ok);
            return response.json();
          }});
      }catch(error){
        const code=typeof error.message==='string'&&/^M30_[A-Z_]+$/.test(error.message)
          ?error.message:'M30_WIDE_UNVERIFIED';
        console.log(JSON.stringify({event:'SHADOW_WIDE_DEGRADED',code}));
        result='DEGRADED';
      }
      console.log(JSON.stringify({event:'SHADOW_FINISHED',result,basis:'ROUND_SCANNER_PROOF',
        accumulatedStateComparison:'NOT_COMPARED',at:iso(Date.now())}));
      if(result!=='CURRENT')process.exitCode=2;
    }else{
    pool=evaluator(1);
    const result=await observe({read:local,clock:Date.now,wait:sleep,openSocket:url=>new WebSocket(url),
      evaluate:pool.evaluate,report:v=>console.log(JSON.stringify(v)),checkRoute:()=>route(ips,control)});
    console.log(JSON.stringify({event:'SHADOW_FINISHED',result,at:iso(Date.now())}));
    if(result!=='CURRENT')process.exitCode=2;
    }
  }catch{
    console.error(JSON.stringify({event:'SHADOW_UNVERIFIED',at:iso(Date.now())}));
    process.exitCode=2;
  }finally{pool?.close();control.close();}
}
