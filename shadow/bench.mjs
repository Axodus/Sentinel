// Browser benchmark is allowed only in an isolated Linux loopback namespace.
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { browser, until } from './browser.mjs';
import { dashboard } from './server.mjs';
import { warmed, reference, boundary, beforeBoundary } from './session.mjs';
import { pairs, frame, target, universe, m30Handoff } from './playback.mjs';
import { iso, M5 } from './bars.mjs';

assert.deepEqual(Object.keys(networkInterfaces()),['lo'],'Run bash shadow/bench.sh in an isolated network namespace');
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
  await client.load(server.url+'/app',false,iso(target));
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
    receiptToApiClient:latency(s=>delivered.get(s)),receiptToBrowserApi:latency(s=>dom[s].api),
    browserApiToUi:stats(Object.values(dom).map(v=>v.ui-v.api)),
    receiptToUiFrame:latency(s=>dom[s].ui),
    closeToApiClient:stats([...delivered.values()].map(v=>v-time.anchor)),
    closeToUiFrame:stats(Object.values(dom).map(v=>v.ui-time.anchor)),
    coverage:[api.covered,api.eligible],sameDecisions:42,
    reference:{requests:baseline.requests,virtualCloseToEvidence:stats(baseline.delays)},
    states:Object.fromEntries(['HOT','OBSERVING','COLD','UNKNOWN'].map(k=>[k,api.results.filter(r=>r.state===k).length]))};
  time.live=false;time.now=target+300000;
  server.publish(app.view());
  await until(()=>client.run("document.querySelectorAll('tr[data-state=UNKNOWN]').length===42"));
  console.log('PASS expiry cleared every old decision in the rendered table');
  // Compare the very same M30 rollover, clocks and warm windows in two
  // independent worlds. No second call can reach an exchange in this namespace.
  const {state,handoff,queries}=await m30Handoff(boundary);
  const control=await warmed();
  let restDecisions;
  try {
    await beforeBoundary(control);
    control.time.now=boundary+250;
    await Promise.all(pairs.map(s=>control.socket.send(frame(s,boundary))));
    control.time.now=boundary+10000;
    const before=control.requests.length;
    await control.app.update(state);
    assert.equal(control.app.view().covered,0);
    const renewed=new Map();
    while(control.time.now<boundary+M5) {
      await control.app.repair();
      for (const r of control.app.view().results) if(r.state!=='UNKNOWN'&&!renewed.has(r.symbol))
        renewed.set(r.symbol,control.time.now-boundary);
      if(renewed.size===42)break;
      control.time.now+=10000;
    }
    const delta=control.requests.slice(before);
    assert.equal(delta.length,42);
    assert.ok(delta.every(r=>r.interval==='30m' && r.limit==='1'));
    report.m30Boundary={requests:delta.length,virtualCloseToRenewal:stats([...renewed.values()])};
    restDecisions=shape(control.app.view().results);
  } finally { await control.close(); }
  for (const n of [1,2,3]) {
    time.now=target+n*M5+250;
    await Promise.all(pairs.map(s=>socket.send(frame(s,target+n*M5))));
  }
  assert.equal(app.view().status,'EXPIRED');
  assert.equal(app.view().covered,0);
  time.now=boundary+10000;
  const reads=queries.filter(q=>q.interval==='30m');
  assert.deepEqual(reads.map(q=>q.symbol).sort(),pairs);
  assert.equal(handoff.size,42);
  const at=performance.now();
  await app.update(state,handoff);
  const elapsed=performance.now()-at;
  await app.repair();
  assert.equal(app.view().covered,42);
  assert.equal(requests.length,initialRequests);
  const apiSnapshot=await (await fetch(server.url+'/api/compass')).json();
  assert.equal(apiSnapshot.covered,42);
  for (const r of apiSnapshot.results) {
    assert.equal(r.m30ReceivedAt,iso(handoff.get(r.symbol).receivedAt));
    assert.equal(r.m30Basis,'SENTINEL_RECEIVED_AT');
  }
  await until(()=>client.run("document.querySelectorAll('tbody tr[data-close=\""+iso(boundary)+"\"]:not([data-state=UNKNOWN])').length===42"));
  assert.equal(apiSnapshot.m30Reused,42);
  assert.deepEqual(shape(apiSnapshot.results),restDecisions);
  assert.ok(await client.run("document.getElementById('context').textContent.includes('Reused M30 bars 42 / 42')"));
  report.m30SyntheticHandoff={sameDecisions:42,sentinelKlines:reads.length,extraReads:0,covered:apiSnapshot.covered,
    afterSnapshotMs:Math.ceil(elapsed),afterSnapshotToDomCheckMs:Math.ceil(performance.now()-at)};
  console.log(JSON.stringify(report,null,2));
} finally {
  abort.abort();
  await client?.close();await server?.close();await session.close();
}
