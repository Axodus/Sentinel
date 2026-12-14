import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSharedPublicMeter, publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
import assert from 'node:assert/strict';
import {createDepthBook,createPartialDepth} from '../shadow/ws-depth.mjs';
import {wideM30Rows} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/m30-wide-round.mjs';

const target=1_800_000_000_000, step=1_800_000, symbol='FIXUSDT';
const seed=()=>({lastUpdateId:10,bids:Array.from({length:30},(_,i)=>[String(100-i),'100']),
  asks:Array.from({length:30},(_,i)=>[String(100.01+i),'100'])});
const update=(id,overrides={})=>JSON.stringify({stream:'fixusdt@depth',data:{e:'depthUpdate',s:symbol,
  E:target+10,T:target+9,U:id,u:id,pu:id-1,b:[],a:[],...overrides}});
const candles=Array.from({length:12},(_,i)=>{
 const close=100+i*.5, end=target-(11-i)*step;
 return [end-step,String(close-.4),String(close+.02),String(close-.42),String(close),'1000',end-1,
  String(100000*1.12**i),10,'500','50000'];
});
test('sequenced WS depth feeds exactly the scanner top twenty and gives identical gate decisions',async()=>{
 let now=target+15;
 const book=createDepthBook({symbol,clock:()=>now});
 const token=book.open();
 assert.equal(book.receive(token,update(10)),true);
 assert.equal(book.bootstrap(token,seed()),true);
 const input={symbols:[symbol],closeAt:target,now:()=>now,readKlines:async()=>({kind:'OK',rows:candles})};
 let reads=0;
 const ws=await wideM30Rows({...input,readBook:()=>{reads++;return book.read(target);}});
 const rest=await wideM30Rows({...input,readBook:()=>({...seed(),bids:seed().bids.slice(0,20),
   asks:seed().asks.slice(0,20),E:target+10,T:target+9})});
 assert.equal(reads,1);
 assert.equal(ws[0].hardFilters,'PASS');
 assert.deepEqual(ws,rest);
 now+=60_001;
 assert.throws(()=>book.read(target),/DEPTH_NOT_CURRENT/);
});
test('duplicates, sequence gap, reconnect, crossed depth and bootstrap overflow fail closed',()=>{
 const book=createDepthBook({symbol,clock:()=>target+50,maxBuffered:2});
 let token=book.open();
 book.bootstrap(token,seed());
 assert.throws(()=>book.read(target),/DEPTH_NOT_CURRENT/);
 assert.equal(book.receive(token,update(10)),true);
 assert.equal(book.receive(token,update(10)),false);
 assert.equal(book.receive(token,update(12)),false);
 assert.equal(book.status(),'SEQUENCE_GAP');
 assert.throws(()=>book.read(target),/DEPTH_NOT_CURRENT/);
 const old=token;token=book.open();
 assert.equal(book.receive(old,update(10)),false);
 assert.equal(book.bootstrap(token,seed()),true);
 assert.equal(book.receive(token,update(10,{b:[['101','3']]})),false);
 assert.equal(book.status(),'BOOK_INCONSISTENT');
 token=book.open();
 for(const i of [10,11])assert.equal(book.receive(token,update(i)),true);
 assert.equal(book.receive(token,update(12)),false);
 assert.equal(book.status(),'BOOTSTRAP_OVERFLOW');
 book.close(token);
 assert.throws(()=>book.read(target),/DEPTH_NOT_CURRENT/);
});
test('a top twenty crossing the known seed frontier cannot be inferred',()=>{
 const book=createDepthBook({symbol,clock:()=>target+50});
 const token=book.open();
 book.bootstrap(token,seed());
 const deletions=seed().bids.slice(0,11).map(([price])=>[price,'0']);
 assert.equal(book.receive(token,update(10,{b:[...deletions,['50','1']]})),false);
 assert.equal(book.status(),'SEED_FRONTIER');
});

test('the existing Compass budget refuses a 1000 level bootstrap before dispatch',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'sentinel-depth-budget-'));
  try {
    const meter=createSharedPublicMeter({directory});
    const cost=publicRequestWeight('/fapi/v1/depth',{limit:1000});
    assert.equal(cost,20);
    await assert.rejects(meter.reserve('COMPASS',cost),/SHARED_METER_BUDGET_EXHAUSTED/);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('partial depth accepts each cadence as a full replacement and rejects sparse frames',()=>{
  let now=target+100;
  const snapshot=seed();
  for(const intervalMs of [100,500]){
    const partial=createPartialDepth({symbols:[symbol],...(intervalMs===100?{intervalMs}:{}),clock:()=>now});
    assert.deepEqual(partial.streams,[`fixusdt@depth20@${intervalMs}ms`]);
    const token=partial.open();
    const frame=(u,patch={})=>JSON.stringify({stream:`fixusdt@depth20@${intervalMs}ms`,
      data:{s:symbol,e:'depthUpdate',E:now,T:now,U:u,u,pu:u-1,
        b:snapshot.bids.slice(0,20),a:snapshot.asks.slice(0,20),...patch}});
    assert.equal(partial.receive(token,frame(20)),true);
    assert.equal(partial.receive(token,frame(20,{b:[]})),false);
    assert.equal(partial.read(symbol,target).lastUpdateId,20);
    assert.equal(partial.receive(token,frame(21,{b:snapshot.bids.slice(0,19)})),false);
    assert.equal(partial.receive(token,frame(20)),false);
    assert.throws(()=>partial.read(symbol,target),/NOT_CURRENT/);
    assert.equal(partial.receive(token,frame(23)),true);
    partial.close(token);
    assert.throws(()=>partial.read(symbol,target),/NOT_CURRENT/);
  }
});
