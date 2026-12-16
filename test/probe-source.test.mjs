import test from 'node:test';
import assert from 'node:assert/strict';
import { M5,M30,iso } from '../shadow/bars.mjs';
import { cohortOf,receiveFinals } from '../shadow/probe-source.mjs';
import { frame,pairs,target } from '../shadow/playback.mjs';

const close=target-3*M5;
const liveShape=()=>({
  mode:'LIVE_DEV_PUBLIC',source:'BINANCE_USDM_PUBLIC_REST',profileId:'M30',
  preflight:{status:'PASS'},health:'VALID_DATA',
  lastRound:{terminalState:'COMPLETED',closeAt:iso(close),collectedAt:iso(close+100),finishedAt:iso(close+200)},
  rows:pairs.map(symbol=>({state:'ELIGIBLE',symbol,lastObservedAt:iso(close),skipped:false}))
});

test('timing cohort rejects non-current or incomplete state and reports unsupported IDs',()=>{
  const sample=liveShape();
  sample.rows.push({...sample.rows[0],symbol:'XUSDT'});
  sample.rows.push({...sample.rows[1],symbol:'OTHERUSDT',state:'WATCH'});
  const {symbols,eligible}=cohortOf(sample,target);
  assert.deepEqual(symbols,pairs);
  assert.equal(eligible,43);
  assert.throws(()=>cohortOf(sample,close+M30));
  assert.throws(()=>cohortOf({...sample,preflight:{status:'BLOCKED'}},target));
  assert.throws(()=>cohortOf({...sample,lastRound:{...sample.lastRound,finishedAt:iso(target+1)}},target));
  assert.throws(()=>cohortOf({...sample,mode:'RECORDED_R1M3'},target));
  sample.rows.at(-1).state='ELIGIBLE';
  assert.throws(()=>cohortOf(sample,target));
});

test('one combined M5 connection, only final arrival metadata, stops at M30 without retry',async()=>{
  const cohort=cohortOf(liveShape(),target);
  let opens=0,closes=0,now=target;
  const samples=[],ws={close(){closes++;}};
  const pending=receiveFinals(cohort,row=>samples.push(row),url=>{
    opens++;
    assert.equal(url,'wss://fstream.binance.com/market/stream?streams='+pairs.map(s=>s.toLowerCase()+'@kline_5m').join('/'));
    return ws;
  },()=>now);
  ws.onopen();
  ws.onmessage({data:'{'});
  const tick=JSON.parse(frame(pairs[0]));
  tick.data.k.x=false;
  ws.onmessage({data:JSON.stringify(tick)});
  for(let i=1;i<=3;i++){
    now=target+i*M5+300;
    ws.onmessage({data:frame(pairs[0],now-300)});
    for(const s of pairs)ws.onmessage({data:frame(s,now-300)});
  }
  assert.deepEqual(await pending,{first:target+M5,last:close+M30,status:'COMPLETE',nonfinal:1,invalid:1,duplicate:3});
  assert.equal(opens,1);assert.equal(closes,1);
  assert.equal(samples.length,126);
  assert.deepEqual(samples.at(-1),{type:'bar',symbol:pairs.at(-1),close:close+M30,received:now});
});

test('transport failure exits without changing host or starting another socket',async()=>{
  const ws={close(){}};
  const pending=receiveFinals(cohortOf(liveShape(),target),assert.fail,()=>ws,()=>target);
  ws.onerror();
  assert.equal((await pending).status,'TRANSPORT_ERROR');
});
