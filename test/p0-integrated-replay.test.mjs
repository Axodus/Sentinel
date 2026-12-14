import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {M5,M30,barCache,fromKline,iso} from '../shadow/bars.mjs';
import {shadow} from '../shadow/engine.mjs';
import {dashboard} from '../shadow/server.mjs';
import {replayReal} from '../shadow/real-store-replay.mjs';
import {createPartialDepth} from '../shadow/ws-depth.mjs';
import {row as fixtureRow} from '../shadow/playback.mjs';
import {evaluator} from '../shadow/evaluator.mjs';

const symbol='FIX01USDT';
const top20={b:Array.from({length:20},(_,i)=>[String(100-i),'1000']),
  a:Array.from({length:20},(_,i)=>[String(100.01+i),'1000'])};

test('partial depth, real M30 store and warmed WATCH deliver Compass through the same dashboard', {timeout:15000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'sentinel-p0-integrated-'));
 let now=0, sentinel, socket, server, reader;
 const pool=evaluator(1);
 const clock=()=>now, blocked=()=>assert.fail('unexpected market request');
 const cachePath=join(root,'bars');
 await mkdir(cachePath,{mode:0o700});
 const cache=await barCache(cachePath,clock);
 const view=()=>({...app.view(),sentinel});
 const app=shadow({clock,cache,rest:{get:blocked},meter:{reserve:blocked},priority:()=>false,
   evaluate:pool.evaluate,publish:()=>server?.publish(view()),
   socket:{connect(streams,handlers){
    assert.deepEqual(streams,['fix01usdt@kline_5m','fix01usdt@kline_30m']);
    socket=handlers; handlers.open(); return {close(){}};
   }}});
 const depth=createPartialDepth({symbols:[symbol],intervalMs:500,clock});
 const generation=depth.open();
 const frame=(interval,end,values)=>{
   const [t,o,h,l,c,v,T,q,n,V,Q]=values;
   return JSON.stringify({stream:`fix01usdt@kline_${interval}`,data:{e:'kline',s:symbol,E:now,
      k:{s:symbol,i:interval,x:true,t,T,o,h,l,c,v,q,n,V,Q}}});
 };
 const observed=[];
 try{
   server=await dashboard(view);
   const html=await (await fetch(server.url+'/app')).text();
   assert.match(html,/Sentinel M30/);
   const response=await fetch(server.url+'/api/events',{signal:AbortSignal.timeout(12000)});
   reader=response.body.getReader();
   const listen=(async()=>{
     let trailing='';
     while(true){
       const {value,done}=await reader.read();
       if(done)return;
       trailing+=new TextDecoder().decode(value);
       const chunks=trailing.split('\n\n');
       trailing=chunks.pop();
       for(const chunk of chunks)if(chunk.startsWith('data: ')){
        const payload=JSON.parse(chunk.slice(6));
        observed.push(payload);
        if(payload.sentinel?.eligible===1&&payload.covered===1)return;
       }
     }
   })();
   let rounds=0, lastBookTime;
   const result=await replayReal({cached:true,
     beforeCycle:async({close,candle})=>{
       now=close;
       // First close keeps WATCH. At the next close depth is already held
       // before the scanner evaluates the pair.
       if(rounds===1){
        assert.equal(depth.receive(generation,JSON.stringify({stream:depth.streams[0],data:{
          e:'depthUpdate',s:symbol,E:close,T:close,U:2,u:2,pu:1,...top20}})),true);
        for(let end=close-M30+M5;end<=close;end+=M5){
          now=end;
          await socket.message(frame('5m',end,fixtureRow(symbol,M5,end)));
        }
        lastBookTime=depth.read(symbol,close).receivedAt;
        await socket.message(frame('30m',close,candle(close)));
       }
     },
     readDepth:(_symbol,close)=>rounds===0?{bids:top20.b,asks:top20.a}:depth.read(symbol,close),
     afterCycle:async({close,state,candle})=>{
       now=close;
       const context={...state,synthetic:true,mode:'RECORDED_R1M3',source:'RECORDED_BINANCE_USDM_PUBLIC',
          lastRound:{...state.lastRound,terminalState:'COMPLETED',collectedAt:iso(close),finishedAt:iso(close)}};
       if(rounds===0){
         await cache.save(symbol,M5,Array.from({length:96},(_,i)=>{
           const end=close-(95-i)*M5; return fromKline(fixtureRow(symbol,M5,end),M5,close);
         }));
         await cache.save(symbol,M30,Array.from({length:96},(_,i)=>{
           const end=close-(95-i)*M30;return fromKline(candle(end),M30,close);
         }));
       }
       sentinel={closeAt:iso(close),evaluated:state.lastRound.evaluatedCount,
         watching:state.rows.filter(r=>r.state==='WATCH').length,eligible:state.rows.filter(r=>r.state==='ELIGIBLE').length};
       await app.update(context);
       rounds++;
     }});
   await listen;
   assert.deepEqual(result.states.map(state=>state.rows[0].state),['WATCH','ELIGIBLE']);
   assert.equal(lastBookTime,Date.parse(result.states[1].lastRound.closeAt));
   assert.equal(result.requests.filter(path=>path.endsWith('/depth')).length,0);
   const output=observed.at(-1);
   assert.equal(output.sentinel.closeAt,output.closeAt);
   assert.equal(output.results[0].symbol,symbol);
   assert.notEqual(output.results[0].state,'UNKNOWN');
   const reference=await replayReal({bookFixture:(at,first)=>({bids:top20.b,asks:top20.a,
      ...(at===first?{}:{E:at,T:at})})});
   const accumulated = states => states.map(state=>state.rows.map(({symbol,state:status,direction,
      reasons,softChecks,everEligible,confirmations,rollingConfirmations,votes})=>
      ({symbol,status,direction,reasons,softChecks,everEligible,confirmations,rollingConfirmations,votes})));
   assert.deepEqual(accumulated(result.states),accumulated(reference.states));
 }finally{
   await reader?.cancel().catch(()=>{});
   await server?.close();
   await app.close();
   pool.close();
   await rm(root,{recursive:true,force:true});
 }
});
