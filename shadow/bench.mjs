// Browser benchmark is allowed only in an isolated Linux loopback namespace.
import assert from 'node:assert/strict';
import { networkInterfaces, tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { dashboard } from './server.mjs';
import { warmed, reference } from './session.mjs';
import { pairs, frame, target, universe, m30Handoff } from './playback.mjs';
import { iso, M5 } from './bars.mjs';

assert.deepEqual(Object.keys(networkInterfaces()),['lo'],'Run bash shadow/bench.sh in an isolated network namespace');
const until=async fn=>{
  for(let i=0;i<250;i++){const value=await fn();if(value)return value; await sleep(30);}
  throw Error('UI_TIMEOUT');
};
async function browser() {
  const profile=await mkdtemp(join(tmpdir(),'compass-browser-'));
  const chrome=spawn('/opt/google/chrome/chrome',['--headless','--no-first-run','--disable-gpu',
    '--disable-background-networking','--disable-extensions','--disable-sync','--disable-dev-shm-usage',
    '--disable-breakpad','--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',HOME:profile,LANG:'C.UTF-8'}});
  const waiting=new Map();
  let id=0,buffer='',sessionId;
  chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{
    buffer+=chunk;
    const replies=buffer.split('\0');buffer=replies.pop();
    for(const reply of replies){
      const message=JSON.parse(reply);
      waiting.get(message.id)?.(message);
    }
  });
  function call(method,params={}) {
    const key=++id;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('BROWSER_TIMEOUT '+method)),5000);
      waiting.set(key,msg=>{
        clearTimeout(timer); waiting.delete(key);
        if(msg.error||msg.result?.exceptionDetails)reject(Error('BROWSER_ERROR '+method));
        else resolve(msg.result);
      });
      chrome.stdio[3].write(JSON.stringify({id:key,method,params,sessionId})+'\0');
    });
  }
  const run=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
  return {
    async load(url) {
      const {targetId}=await call('Target.createTarget',{url:'about:blank'});
      sessionId=(await call('Target.attachToTarget',{targetId,flatten:true})).sessionId;
      await call('Page.navigate',{url});
      await until(()=>run("document.getElementById('coverage')?.textContent==='42 / 42'"));
      // Test instrumentation only. Timestamp the first animation frame which
      // sees each updated table row, without changing dashboard code.
      await run(`window.seen={};new MutationObserver(records=>{
        const touched=new Set(records.map(r=>r.target));
        requestAnimationFrame(()=>{
          const t=Date.now();
          for(const tr of touched)if(tr.dataset?.close==='${iso(target)}' && tr.dataset.state!=='UNKNOWN')
            window.seen[tr.dataset.symbol]??=t;
        });
      }).observe(document.querySelector('tbody'),{subtree:true,attributes:true,attributeFilter:['data-close']});true`);
    },
    run,
    async close() {
      if(chrome.exitCode===null && !chrome.signalCode) {
        const done=once(chrome,'exit');chrome.kill();await done;
      }
      await rm(profile,{recursive:true,force:true,maxRetries:4});
    },
  };
}

function stats(values) {
  const list=values.slice().sort((a,b)=>a-b);
  assert.equal(list.length,42);
  assert.ok(list.every(v=>Number.isFinite(v)&&v>=0));
  return {n:list.length,p50:list[Math.ceil(.5*list.length)-1],p95:list[Math.ceil(.95*list.length)-1],max:list.at(-1)};
}

let server,client;
const session=await warmed((view,symbol)=>server?.publish(view,symbol));
const {app,socket,time,requests}=session;
const abort=new AbortController();
try {
  const baseline=await reference(session.pool.evaluate);
  server=await dashboard(app.view);
  client=await browser();
  await client.load(server.url+'/app');
  const response=await fetch(server.url+'/api/events',{signal:abort.signal});
  const delivered=new Map();
  const reading=(async()=>{
    let text='';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      text+=chunk;
      const frames=text.split('\n\n'); text=frames.pop();
      for(const part of frames) {
        const msg=JSON.parse(part.slice(6));
        if(msg.changed && msg.results[0].m5CloseAt===iso(target)) delivered.set(msg.changed,Date.now());
      }
      if(delivered.size===pairs.length)break;
    }
  })();
  const initialRequests=requests.length;
  time.anchor=Date.now();time.live=true;
  server.publish(app.view());
  assert.equal(app.view().covered,0);
  await sleep(250);
  await Promise.all(pairs.map(s=>socket.send(frame(s))));
  const api=await (await fetch(server.url+'/api/compass')).json();
  assert.equal(api.covered,42);
  assert.equal(requests.length,initialRequests);
  assert.equal(initialRequests,84);
  for (const [i,r] of requests.entries())
    assert.ok(requests.slice(0,i+1).filter(x=>r.at-x.at<60000).length<=10);
  await until(()=>delivered.size===42);
  await reading;
  const dom=await until(()=>client.run('Object.keys(window.seen).length===42 && window.seen'));
  const states=await client.run("Array.from(document.querySelectorAll('tbody tr'),r=>[r.dataset.symbol,r.dataset.state])");
  const shape=rows=>rows.map(r=>[r.symbol,r.side,r.state,r.reasons,r.baselineState,r.baselineReasons]);
  assert.deepEqual(shape(api.results),shape(baseline.results));
  assert.deepEqual(states,api.results.map(r=>[r.symbol,r.state]));
  const latency=end=>stats(api.results.map(r=>end(r.symbol)-time.anchor-r.closeToReceiveMs));
  const report={mode:'SYNTHETIC_SHADOW',unit:'ms',warmupRest:initialRequests,wsRoundRest:0,
    simulatedCloseToReceipt:stats(api.results.map(r=>r.closeToReceiveMs)),
    receiptToApiClient:latency(s=>delivered.get(s)),receiptToUiFrame:latency(s=>dom[s]),
    closeToApiClient:stats([...delivered.values()].map(v=>v-time.anchor)),
    closeToUiFrame:stats(Object.values(dom).map(v=>v-time.anchor)),
    coverage:[api.covered,api.eligible],sameDecisions:42,
    reference:{requests:baseline.requests,virtualCloseToEvidence:stats(baseline.delays)},
    states:Object.fromEntries(['HOT','OBSERVING','COLD','UNKNOWN'].map(k=>[k,api.results.filter(r=>r.state===k).length]))};
  time.live=false;time.now=target+300000;
  server.publish(app.view());
  await until(()=>client.run("document.querySelectorAll('tr[data-state=UNKNOWN]').length===42"));
  console.log('PASS expiry cleared every old decision in the rendered table');
  // Stress the separate M30 renewal cost, without folding it into the warm M5 measurement.
  for (const n of [1,2,3]) {
    time.now=target+n*M5+250;
    await Promise.all(pairs.map(s=>socket.send(frame(s,target+n*M5))));
  }
  assert.equal(app.view().status,'EXPIRED');
  assert.equal(app.view().covered,0);
  const boundary=target+3*M5;
  time.now=boundary+10000;
  await app.update(universe(time.now));
  assert.equal(app.view().covered,0);
  const renewed=new Map();
  while(time.now<boundary+M5) {
    await app.repair();
    for (const row of app.view().results) if(row.state!=='UNKNOWN'&&!renewed.has(row.symbol))
      renewed.set(row.symbol,time.now-boundary);
    if(renewed.size===42)break;
    time.now+=10000;
  }
  const delta=requests.slice(initialRequests);
  assert.equal(delta.length,42);
  assert.ok(delta.every(r=>r.interval==='30m' && r.limit==='1'));
  report.m30Boundary={requests:delta.length,virtualCloseToRenewal:stats([...renewed.values()])};
  // Contrast a later rollover where a decoded, time-stamped M30 handoff is supplied.
  for (let n=1;n<=6;n++) {
    time.now=boundary+n*M5+250;
    await Promise.all(pairs.map(s=>socket.send(frame(s,boundary+n*M5))));
  }
  const next=boundary+6*M5;
  assert.equal(app.view().covered,0);
  time.now=next+10000;
  const at=performance.now();
  await app.update(universe(time.now),m30Handoff(next));
  const elapsed=performance.now()-at;
  await app.repair();
  assert.equal(app.view().covered,42);
  assert.equal(requests.length,initialRequests+delta.length);
  report.m30SyntheticHandoff={requests:0,covered:app.view().covered,afterSnapshotMs:Math.ceil(elapsed)};
  console.log(JSON.stringify(report,null,2));
} finally {
  abort.abort();
  await client?.close();await server?.close();await session.close();
}
