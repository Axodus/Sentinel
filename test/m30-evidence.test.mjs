import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { M30,M5,cutoff,iso } from '../shadow/bars.mjs';
import { captureM30,acceptM30 } from '../shadow/m30-evidence.mjs';
import { row, m30Handoff, pairs, target, frame } from '../shadow/playback.mjs';
import { replay } from '../shadow/session.mjs';

test('wide adapter, volume screen entry, kline collector and receipt projection match the audited release',async()=>{
  const base=new URL('../runtime/r1/trading-core/services/trading-core/',import.meta.url);
  for (const [file,sha] of Object.entries({
    'scripts/asset-selection-public-adapter-r1m3.mjs':'36c7f5b3bf5be249f5692ea974f9990ce0efd29d511368e3195f9cc85eaf8073',
    'dev/sentinel-profile-watch/m30-wide-round.mjs':'68bcf17e840ddfabe2cea5367262fdd313428ea3c1f9514a15e2e64bb125215f',
    'dev/sentinel-profile-watch/m30-closed-candle-collector.mjs':'3c6460af816054598a1d0100cf7b4675e54cee0fcce23829ea1bfe32cf861f54',
    'dev/sentinel-profile-watch/receipt-read-model.mjs':'1933401bd0a299411279303af4545f0ab814bf7a8ccc1340d8cd52a92c0e9f6f',
  }))assert.equal(createHash('sha256').update(await readFile(new URL(file,base))).digest('hex'),sha);
});

const close=target+3*M5, [first,second]=pairs;
const candles=(s,at)=>Array.from({length:12},(_,i)=>row(s,M30,at-(11-i)*M30));

test('wide-screen handoff timestamps the complete HTTP body once, not headers or snapshot',async t=>{
  let sent, reads=0;
  const server=createServer(async(req,res)=>{
    reads++;
    res.writeHead(200,{'Content-Type':'application/json'});
    res.write('[');
    await sleep(35);
    sent=Date.now();
    res.end(JSON.stringify(candles(first,close)).slice(1));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  // Map the wall clock into one reproducible synthetic window, retaining
  // elapsed milliseconds. It remains a real delayed, loopback-only body.
  const origin=Date.now(), clock=()=>close+100+Date.now()-origin;
  const {state,handoff,queries}=await m30Handoff(close,[first],{clock,
    klines:()=>fetch('http://127.0.0.1:'+server.address().port+'/',{redirect:'error'})});
  const captured=handoff.get(first);
  assert.equal(reads,1);
  assert.equal(queries.filter(q=>q.interval==='30m').length,1);
  assert.ok(captured.receivedAt>=close+100+(sent-origin));
  assert.ok(captured.receivedAt<=Date.parse(state.lastRound.collectedAt));
  assert.equal(captured.closeAt,iso(close));
  assert.equal(captured.snapshotId,state.m30SnapshotId);
  assert.equal(acceptM30(captured,first,state,clock()).availableAt,iso(captured.receivedAt));
  assert.throws(()=>acceptM30(captured,first,state,close+M30));
});

test('one capture cannot be resealed and a repeated response is ambiguous',async()=>{
  const at=cutoff(Date.now(),M30);
  const original=candles(first,at);
  const transport={async get(){return {status:200,json:async()=>original};}};
  const tap=captureM30(transport,at);
  const q={symbol:first,interval:'30m',endTime:at-1,limit:12};
  const response=await tap.transport.get('/fapi/v1/klines',q,1000);
  assert.equal(await response.json(),original);
  assert.equal(await response.json(),original);
  // An ambiguous sample must not replace the first time or manufacture availability.
  const snapshotId='market:sha256:'+'1'.repeat(64), acquisitionPolicyRevision='M30_VOLUME_UNIVERSE_DEV_V2';
  const collected=iso(Date.now()),status='SUCCESS_WITH_CANDIDATES';
  const result={marketSnapshot:{snapshotId,acquisitionPolicyRevision,collectionCompletedAt:collected},
    history:[{snapshotId,evaluatedAt:iso(at),status}],cancellation:'NOT_REQUIRED',authorizationId:'fixture'};
  const receipt={schemaVersion:1,acquisitionPolicyRevision,marketSnapshotId:snapshotId,scannerSnapshotId:snapshotId,
    marketCollectedAt:collected,recordedAt:collected,closeAt:iso(at),status,terminalState:'COMPLETED',
    universeCount:1,evaluatedCount:1,authorizationId:'fixture',
    profileState:[{symbol:first,state:'ELIGIBLE',direction:'LONG',confirmations:3,reasons:[]}]};
  assert.equal(tap.finish(result,receipt).handoff.size,0);
  assert.throws(()=>tap.finish(result,receipt));
});

test('no new evidence from canceled, incomplete or mismatched round identities',async()=>{
  for(const alter of [
    r=>{r.cancellation='CONFIRMED';},r=>{r.history[0].status='COLLECTION_FAILURE';},
    (_,r)=>{r.scannerSnapshotId='unrelated';},(_,r)=>{r.authorizationId='different';},
    (_,r)=>{r.marketSnapshotId=null;},(_,r)=>{r.terminalState='INCONCLUSIVE';},
    (_,r)=>{r.recordedAt=iso(close+M30);},(_,r)=>{r.closeAt=iso(close-M30);}
  ])await assert.rejects(m30Handoff(close,[first],{alter}));
});

test('only current eligible observations cross the handoff, one bad bar stays isolated',async()=>{
  for(const change of [a=>a.pop(),a=>{a[1]=a[0];},a=>{a[11][6]++;},a=>{a[11][2]='0';}]){
    const {handoff,queries}=await m30Handoff(close,[first,second],{klines:async q=>({
      status:200,json:async()=>{
        const rows=candles(q.symbol,close);
        if(q.symbol===first)change(rows);
        return rows;
      }})});
    assert.deepEqual([...handoff.keys()],[second]);
    assert.equal(queries.filter(q=>q.interval==='30m').length,2);
  }
  const {handoff}=await m30Handoff(close,[first,second],{alter:(_,r)=>{r.profileState[1].state='WATCH';}});
  assert.deepEqual([...handoff.keys()],[first]);
});

test('a late snapshot cannot promote the boundary final once M5 expires',async t=>{
  const sim=await replay({symbols:[first]});
  t.after(()=>sim.close());
  await sim.app.repair();
  for(let end=target;end<=close;end+=M5){
    sim.time.now=end+250;
    await sim.socket.send(frame(first,end));
  }
  const {state,handoff}=await m30Handoff(close,[first]);
  sim.time.now=close+M5+100;
  await sim.app.update(state,handoff);
  assert.equal(sim.app.view().covered,0);
  await sim.socket.send(frame(first,close+M5));
  assert.equal(sim.app.view().covered,1);
  assert.equal(sim.requests.length,2);
  sim.time.now=close+M30;
  assert.equal(sim.app.view().status,'EXPIRED');
  assert.equal(sim.app.view().covered,0);
});
