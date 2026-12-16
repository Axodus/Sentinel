import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webSocketTransport } from '../shadow/websocket.mjs';
import { replay } from '../shadow/session.mjs';
import { frame, row, pairs, target, universe, m30Handoff } from '../shadow/playback.mjs';
import { M5,M30,cutoff,iso } from '../shadow/bars.mjs';

const symbol=pairs[0];
const setup=async(t,opts={})=>{
  const sim=await replay({symbols:[symbol],...opts});
  t.after(()=>sim.close());
  return sim;
};
test('release classifier, REST source and bridge retain installed v0.3 SHA-256',async()=>{
  for (const [file,hash] of Object.entries({
    'compass.py':'2605ca375755d64b380517cd055d2590d2dcd3dcf87f5fd37cd6a0eed029cd83',
    'bridge.mjs':'2534dd4cb0bfaccc6232096dcd313ba49d38ce93bcd74e525167500e60514df0',
    'evidence-provider.mjs':'8b628ea85280f9c7bf0408716eeb4a4b5e96ba14cc1e860fe2a3d076bfbf0df1',
  })) {
    const data=await readFile(new URL('../releases/compass-hot-v03/overlay/'+file,import.meta.url));
    assert.equal(createHash('sha256').update(data).digest('hex'),hash);
  }
});

test('final only, strict frame, same-close dedupe and per-symbol incremental publication', async t=>{
  const events=[];
  const {app,time,socket,requests}=await setup(t,{symbols:pairs.slice(0,2),
    publish:(view,key)=>{if(key)events.push([key,view.covered]);}});
  await Promise.all([app.repair(),app.repair()]);
  assert.equal(requests.length,4);
  assert.equal(app.view().covered,2);
  events.length=0;
  time.now=target+300;
  assert.equal(app.view().covered,0);
  const raw=frame(symbol);
  for(const patch of [{x:false},{i:'1m'},{q:'bad'},{Q:null},{Q:'-1'},{Q:'2000'},{s:pairs[1]},{T:target}]) {
    const event=JSON.parse(raw);
    Object.assign(event.data.k,patch);
    await socket.send(JSON.stringify(event));
  }
  for(const data of ['{',frame(pairs[2]),frame(symbol,target+M5),frame(symbol,target-M5)])await socket.send(data);
  assert.equal(app.view().covered,0);
  await Promise.all([socket.send(raw),socket.send(raw),socket.send(raw)]);
  await socket.send(frame(symbol,target-M5));
  assert.deepEqual(events,[[symbol,1]]);
  assert.equal(app.view().results[0].state,'HOT');
  assert.equal(app.view().results[0].receivedAt,iso(time.now));
  assert.equal(app.view().results[1].state,'UNKNOWN');
  await socket.send(JSON.stringify(JSON.parse(frame(pairs[1])).data));
  assert.deepEqual(events,[[symbol,1],[pairs[1],2]]);
  await app.repair();
  assert.equal(requests.length,4);
});

test('out-of-order close waits for missing predecessor; expired M30 cannot promote',async t=>{
  const {app,time,socket,requests}=await setup(t);
  await app.repair();
  time.now=target+M5+400;
  await socket.send(frame(symbol,target+M5));
  assert.equal(app.view().results[0].reasons[0],'GAP');
  await socket.send(frame(symbol,target));
  assert.equal(app.view().covered,1);
  assert.equal(requests.length,2);
  assert.equal(app.view().results[0].m5CloseAt,iso(target+M5));
  time.now=target+3*M5+500;
  // At an M30 boundary the old snapshot cannot authorize a new decision.
  assert.equal(app.view().status,'EXPIRED');
  await socket.send(frame(symbol,target+3*M5));
  assert.equal(app.view().covered,0);
  await app.repair();
  assert.equal(requests.length,2);
});

test('reconnection rotates subscription, rejects late callbacks and reconciles a single missing M5',async t=>{
  const {app,time,socket,requests}=await setup(t);
  await app.repair();
  const previous=socket.channel();
  socket.disconnect();
  time.now=target+M5+250;
  assert.equal(app.view().connected,false);
  app.reconnect();
  await previous.onmessage({data:frame(symbol)});
  await socket.send(frame(symbol,target+M5));
  assert.equal(app.view().covered,0);
  await app.repair();
  assert.equal(app.view().covered,1);
  assert.equal(requests.length,3);
  assert.deepEqual(requests.at(-1),{symbol,interval:'5m',limit:'1',endTime:String(target-1),at:time.now});
  const row=app.view().results[0];
  assert.equal(row.m5CloseAt,iso(target+M5));
  assert.equal(row.basis,'WS_FINAL_RECEIVED_AT');
  await socket.send(frame(symbol));
  assert.deepEqual(app.view().results[0],row);
});

test('re-entry reads durable windows, removes WATCH immediately and rechecks side',async t=>{
  const {app,clock,socket,requests}=await setup(t);
  await app.repair();
  const view=universe(clock(),[symbol]);
  const old=socket.channel();
  view.rows[0].state='WATCH';
  await app.update(view);
  await old.onmessage({data:frame(symbol)});
  assert.equal(app.view().status,'EMPTY');
  assert.deepEqual(app.view().results,[]);
  view.rows[0].state='ELIGIBLE';
  view.rows[0].direction='SHORT';
  await app.update(view);
  assert.equal(app.view().results[0].side,'SHORT');
  assert.equal(app.view().covered,1);
  assert.equal(requests.length,2);
  view.rows[0].skipped=true;
  await app.update(view);
  assert.equal(app.view().eligible,0);
  view.health='PARTIAL_OR_STALE';
  await app.update(view);
  assert.equal(app.view().status,'EXPIRED');
});

test('M30 transition needs new eligibility, fresh M30 and current M5; old HOT never crosses',async t=>{
  const {app,time,socket,requests}=await setup(t);
  await app.repair();
  for(const n of [0,1,2]) {
    time.now=target+n*M5+200;
    await socket.send(frame(symbol,target+n*M5));
  }
  const next=cutoff(target,M30)+M30;
  time.now=next+100;
  assert.equal(app.view().covered,0);
  assert.equal(app.view().status,'EXPIRED');
  await socket.send(frame(symbol,next));
  time.now=next+2000;
  await app.update(universe(time.now,[symbol]));
  assert.equal(app.view().covered,0);
  await app.repair();
  assert.equal(app.view().covered,1);
  assert.equal(requests.length,3);
  assert.equal(requests.at(-1).interval,'30m');
  assert.equal(requests.at(-1).limit,'1');
  time.now=next+5200;
  await app.repair();
  assert.equal(requests.length,3);
  assert.equal(app.view().results[0].m5CloseAt,iso(next));
  assert.equal(app.view().sentinelCloseAt,iso(next));
  assert.equal(app.view().covered,1);
});

test('cache restart and corruption fail closed; a corrupt M5 needs exactly one bootstrap',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shadow-persist-'));
  t.after(()=>rm(dir,{recursive:true}));
  const create=()=>replay({directory:dir,symbols:[symbol]});
  const one=await create();
  try { await one.app.repair(); } finally {await one.close();}
  const two=await create();
  try {
    assert.equal(two.app.view().covered,1);
    await two.app.repair();
    assert.equal(two.requests.length,0);
  } finally {await two.close();}
  await writeFile(join(dir,'series',symbol+'-'+M5+'.json'),'{}');
  const three=await create();
  try {
    assert.equal(three.app.view().covered,0);
    await three.app.repair();
    assert.deepEqual(three.requests.map(x=>[x.interval,x.limit]),[['5m','96']]);
    assert.equal(three.app.view().covered,1);
  } finally {await three.close();}
});

test('Sentinel priority, REST burst and rolling weight, global rate-limit circuit',async t=>{
  let active=true;
  const {app,requests,meter,time}=await setup(t,{symbols:pairs,overrides:{priority:()=>active}});
  await app.repair();
  assert.equal(requests.length,0);
  active=false;
  await app.repair();
  assert.equal(requests.length,6);
  await app.repair();
  await app.repair();
  assert.equal(requests.length,10);
  assert.equal(app.view().restStatus,'BUDGET_OR_BACKOFF');
  await meter.reserve('SENTINEL',40);
  await meter.observe(new Response('',{status:429,headers:{'retry-after':'110'}}));
  time.now+=60000;
  await app.repair();
  assert.equal(requests.length,10);
  await assert.rejects(meter.reserve('SENTINEL',1),/BUDGET_EXHAUSTED/);
  time.now+=50000;
  await app.repair();
  assert.ok(requests.length>10);
});

test('Sentinel preemption aborts a pending repair, ignores reply and conserves reservation',async t=>{
  let started;
  const ready=new Promise(resolve=>{started=resolve;});
  const {app,meter}=await setup(t,{overrides:{rest:{get:async(path,q,timeout,signal)=>{
    started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled'))));
  }}}});
  const task=app.repair();
  await ready;
  app.pauseForSentinel();
  await task;
  assert.equal(app.view().covered,0);
  assert.equal(app.view().restStatus,'SENTINEL_PRIORITY');
  await assert.rejects(meter.reserve('COMPASS',10),/BUDGET_EXHAUSTED/);
});

test('user entry point serves the isolated replay and denies writes', {timeout:20000},async t=>{
  const child=spawn(process.execPath,[new URL('../shadow/demo.mjs',import.meta.url).pathname],{stdio:['ignore','pipe','inherit']});
  const exit=once(child,'exit');
  t.after(async()=>{ child.kill('SIGTERM');await exit; });
  const reader=createInterface({input:child.stdout});
  const [line]=await once(reader,'line');
  const address=line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  assert.match(await (await fetch(address+'/app')).text(),/Synthetic playback/);
  const response=await fetch(address+'/api/compass');
  assert.equal(response.headers.get('cache-control'),'no-store');
  const data=await response.json();
  assert.equal(data.source,'SYNTHETIC_SHADOW');
  assert.equal(data.covered,42);
  assert.equal((await fetch(address+'/api/refresh',{method:'POST'})).status,403);
  assert.equal((await fetch(address+'/api/watchdog',{method:'POST'})).status,403);
});

test('injected WebSocket reconnects with bounded backoff; old connections and other streams are refused',()=>{
  let current, delivered=0;
  const pending=[], delays=[];
  const socket=webSocketTransport(names=>{
    assert.deepEqual(names,['fix01usdt@kline_5m']);
    current={close(){this.onclose();}};
    return current;
  },{schedule:(fn,ms)=>{delays.push(ms);pending.push(fn);return fn;}});
  assert.throws(()=>socket.connect(['fix01usdt@trade'],{}),/INVALID_M5_STREAM/);
  const subscription=socket.connect(['fix01usdt@kline_5m'],{open(){},close(){},message(){delivered++;}});
  for(let i=0;i<6;i++){
    const old=current;
    old.onopen();old.onmessage({data:'frame'});old.onclose();
    pending.shift()?.();
    old.onmessage({data:'stale'});
  }
  assert.equal(delivered,6);
  assert.deepEqual(delays,[1000,2000,4000,8000,16000]);
  subscription.close();
});

test('missing final waits for grace then uses one incremental REST request',async t=>{
  const {time,app,requests}=await setup(t);
  await app.repair();
  time.now=target+4000;
  await app.repair();
  assert.equal(requests.length,2);
  time.now+=1100;
  await app.repair();
  assert.equal(requests.length,3);
  assert.equal(requests.at(-1).limit,'1');
  assert.equal(app.view().results[0].basis,'BACKFILL_RECEIVED_AT');
});

test('M30 handoff needs matching symbol, exact close and recorded arrival before snapshot',async t=>{
  const {app,time,socket,requests}=await setup(t);
  await app.repair();
  for(let n=0;n<=3;n++){
    time.now=target+n*M5+200;
    await socket.send(frame(symbol,target+n*M5));
  }
  const boundary=target+3*M5;
  time.now=boundary+1500;
  const {state,handoff,queries}=await m30Handoff(boundary,[symbol]);
  assert.equal(queries.filter(q=>q.interval==='30m').length,1);
  const original=handoff.get(symbol);
  for(const change of [{receivedAt:undefined},{receivedAt:boundary-1},{receivedAt:time.now+1},
    {receivedAt:Date.parse(state.lastRound.collectedAt)+1},{symbol:pairs[1]},{bar:{closed:false}},
    {version:'UNKNOWN'},{snapshotId:'market:sha256:'+'f'.repeat(64)},{snapshotKey:'wrong'},
    {closeAt:iso(boundary-M30)},{bar:{...original.bar,openTime:boundary-M30+1}}]){
    const sample=structuredClone(handoff);
    Object.assign(sample.get(symbol),change);
    await app.update(state,sample);
    assert.equal(app.view().covered,0);
  }
  await app.update(state,handoff);
  assert.equal(app.view().covered,1);
  assert.equal(app.view().results[0].m30ReceivedAt,iso(original.receivedAt));
  assert.equal(requests.length,2);
  const revised=structuredClone(state);
  revised.lastRound.finishedAt=iso(time.now);
  await app.update(revised,handoff);
  assert.equal(app.view().covered,0);
  await app.repair();
  assert.equal(app.view().covered,1);
  assert.equal(requests.length,3);
  assert.equal(requests.at(-1).interval,'30m');
  assert.equal(requests.at(-1).limit,'1');
});

test('demo --m30 shows 42 bound results and does not serve raw capture data', {timeout:35000}, async t=>{
  const child=spawn(process.execPath,[new URL('../shadow/demo.mjs',import.meta.url).pathname,'--m30'],
    {stdio:['ignore','pipe','inherit']});
  const exit=once(child,'exit');
  t.after(async()=>{ child.kill('SIGTERM');await exit; });
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const address=(await lines.next()).value.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  assert.match(await (await fetch(address+'/app')).text(),/Reused M30 bars/);
  const read=async()=> (await fetch(address+'/api/compass')).json();
  assert.equal((await read()).m30Reused,0);
  await lines.next();
  assert.match((await lines.next()).value,/M30 handoff complete. Covered rows: 42/);
  const view=await read();
  assert.equal(view.m30Reused,42);
  assert.equal(view.status,'CURRENT');
  assert.equal(view.sentinelCloseAt,iso(target+3*M5));
  assert.ok(view.results.every(r=>r.m30CloseAt===view.sentinelCloseAt &&
    r.m30Basis==='SENTINEL_RECEIVED_AT' && Date.parse(r.m30ReceivedAt)>Date.parse(view.sentinelCloseAt)));
  assert.doesNotMatch(JSON.stringify(view),/authorizationId|snapshotKey|market:sha256|takerBuyQuoteVolume/);
});


test('WATCH warms both streams and promotes only after the new M30 snapshot',async t=>{
  const {app,time,clock,socket,requests}=await setup(t);
  const watch=universe(clock(),[symbol]);watch.rows[0].state='WATCH';
  await app.update(watch);await app.repair();
  assert.equal(app.view().eligible,0);
  assert.deepEqual(socket.channel().streams,[symbol.toLowerCase()+'@kline_5m',symbol.toLowerCase()+'@kline_30m']);
  for(const n of [0,1,2]){time.now=target+n*M5+300;await socket.send(frame(symbol,target+n*M5));}
  const boundary=cutoff(target,M30)+M30;time.now=boundary+300;
  const [t0,o,h,l,c,v,T,q,n,V,Q]=row(symbol,M30,boundary);
  const raw=JSON.stringify({stream:symbol.toLowerCase()+'@kline_30m',data:{e:'kline',E:boundary+30,s:symbol,k:{t:t0,T,s:symbol,i:'30m',o,h,l,c,v,q,n,V,Q,x:true}}});
  await socket.send(raw);await socket.send(raw);await socket.send(frame(symbol,boundary));
  assert.equal(app.view().covered,0);
  time.now=boundary+1100;await app.update(universe(clock(),[symbol]));
  assert.equal(app.view().eligible,1);assert.equal(app.view().covered,1);
  assert.equal(app.view().results[0].m30CloseAt,iso(boundary));
  assert.equal(app.view().results[0].m30Basis,'WS_FINAL_RECEIVED_AT');
  assert.equal(requests.length,2);
});


test('M30 WebSocket and REST repair agree on identical closed bars and cutoff',async t=>{
  const a=await setup(t), b=await setup(t);
  await a.app.repair();await b.app.repair();
  for(const n of [0,1,2]){for(const sim of [a,b]){sim.time.now=target+n*M5+200;await sim.socket.send(frame(symbol,target+n*M5));}}
  const boundary=cutoff(target,M30)+M30;
  for(const sim of [a,b]){sim.time.now=boundary+200;await sim.socket.send(frame(symbol,boundary));}
  const [t0,o,h,l,c,v,T,q,n,V,Q]=row(symbol,M30,boundary);
  const raw=JSON.stringify({stream:symbol.toLowerCase()+'@kline_30m',data:{e:'kline',E:boundary+30,s:symbol,k:{t:t0,T,s:symbol,i:'30m',o,h,l,c,v,q,n,V,Q,x:true}}});
  await a.socket.send(raw);
  for(const sim of [a,b]){sim.time.now=boundary+1100;await sim.app.update(universe(sim.clock(),[symbol]));}
  assert.equal(b.app.view().covered,0);await b.app.repair();
  const x=a.app.view().results[0],y=b.app.view().results[0];
  assert.equal(x.state,y.state);assert.deepEqual(x.reasons,y.reasons);
  assert.equal(x.m5CloseAt,y.m5CloseAt);assert.equal(x.m30CloseAt,y.m30CloseAt);
  assert.equal(a.requests.length,2);assert.equal(b.requests.length,3);
});

test('missing closed M30 remains unavailable until one metered repair',async t=>{
  const {app,time,clock,socket,requests}=await setup(t);
  await app.repair();
  for(const n of [0,1,2]) {time.now=target+n*M5+200;await socket.send(frame(symbol,target+n*M5));}
  const boundary=cutoff(target,M30)+M30;
  time.now=boundary+200;await socket.send(frame(symbol,boundary));
  time.now=boundary+1100;await app.update(universe(clock(),[symbol]));
  assert.equal(app.view().covered,0);
  assert.equal(app.view().results[0].reasons[0],'M30_PENDING');
  const before=requests.length;
  await app.repair();
  assert.equal(requests.length,before+1);
  assert.equal(requests.at(-1).interval,'30m');
  assert.equal(requests.at(-1).limit,'1');
  assert.equal(app.view().covered,1);
});

test('isolated producer snapshot carries WATCH to eligible with a warmed M5 and baseline parity',async t=>{
 const {produce}=await import('../shadow/isolated-snapshot.mjs');
 const dir=await mkdtemp(join(tmpdir(),'sentinel-producer-'));t.after(()=>rm(dir,{recursive:true}));
 const sim=await setup(t);await sim.app.repair();
 const previous=cutoff(target,M30);
 const watch=await produce({directory:dir,closeAt:previous,symbols:[symbol],alter:(_result,receipt)=>{receipt.profileState[0].state='WATCH';}});
 await sim.app.update(watch.state,watch.handoff);assert.equal(sim.app.view().eligible,0);
 for(const n of [0,1,2,3]){sim.time.now=target+n*M5+200;await sim.socket.send(frame(symbol,target+n*M5));}
 const end=cutoff(target,M30)+M30;sim.time.now=end+2000;
 const produced=await produce({directory:dir,closeAt:end,symbols:[symbol]});
 const baseline=await m30Handoff(end,[symbol]);
 assert.equal(produced.state.lastRound.closeAt,baseline.state.lastRound.closeAt);
 assert.deepEqual(produced.state.rows,baseline.state.rows);
 await sim.app.update(produced.state,produced.handoff);
 const first=sim.app.view().results[0];assert.notEqual(first.state,'UNKNOWN');
 await sim.app.update(baseline.state,baseline.handoff);
 const second=sim.app.view().results[0];assert.equal(first.state,second.state);assert.deepEqual(first.reasons,second.reasons);
});
