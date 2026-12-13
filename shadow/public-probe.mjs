// Explicit finite telemetry only. No backfill, trading, subscription changes or retries.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {M5,iso} from './bars.mjs';
import {cohortOf,receiveFinals} from './probe-source.mjs';
import {fileURLToPath} from 'node:url';

if(process.argv.length!==3 || process.argv[2]!=='--public-m5-three-closes') throw Error('EXPLICIT_OPT_IN_REQUIRED');
if(process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw Error('TLS_REQUIRED');
const response=await fetch('http://127.0.0.1:4177/api/state?profile=M30',{redirect:'error',signal:AbortSignal.timeout(3000)});
if(!response.ok) throw Error('LOCAL_SNAPSHOT_UNAVAILABLE');
const cohort=cohortOf(await response.json(),Date.now());
const {snapshot,symbols,eligible}=cohort;
console.log({snapshot,eligible,subscribed:symbols.length,unsupported:eligible-symbols.length});
const child=spawn('unshare',['--user','--map-current-user','--keep-caps','--net','/bin/bash','-euc',
  'ip link set lo up; test "$(ip -o link | wc -l)" -eq 1; test -z "$(ip route show)"; exec /usr/bin/node shadow/probe-view.mjs'],
  {cwd:fileURLToPath(new URL('..',import.meta.url)),stdio:['pipe','pipe','inherit'],env:{PATH:'/usr/bin:/bin'}});
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
const send=msg=>child.stdin.write(JSON.stringify(msg)+'\n');
try {
  send({type:'start',snapshot,count:symbols.length});
  if((await lines.next()).value!=='READY') throw Error('PROBE_VIEW_FAILED');
  const {first,last,...result}=await receiveFinals(cohort,send,url=>new WebSocket(url));
  console.log(result);
  await sleep(1100);
  send({type:'end'});
  const samples=JSON.parse((await lines.next()).value);
  function report(at,arr){
    const row={at,received:arr.length};
    for(const field of ['receive','api','apiToUi','ui','total']){
      const values=arr.map(x=>field==='total'?(x.ui===null?null:x.receive+x.ui):x[field]).filter(Number.isFinite).sort((a,b)=>a-b);
      row[field]=[values.length,...[.5,.95,1].map(p=>values[Math.ceil(p*values.length)-1])];
    }
    console.log(JSON.stringify(row));
  }
  for(let close=first;close<=last;close+=M5)report(iso(close),samples.filter(x=>x.at===iso(close)));
  report('aggregate',samples);
  if(result.status!=='COMPLETE'||samples.length!==symbols.length*(1+(last-first)/M5)||
     samples.some(x=>![x.receive,x.api,x.ui,x.apiToUi].every(v=>Number.isFinite(v)&&v>=0)))process.exitCode=1;
} finally {child.stdin.end();}
