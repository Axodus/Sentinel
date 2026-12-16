import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createIntegratedLive,fixedPublicSocket,fixedDepthSocket,shardedSocketTransport} from '../shadow/integrated-live.mjs';
import {M5,M30,fromKline,iso} from '../shadow/bars.mjs';
import {row,target} from '../shadow/playback.mjs';

const symbol='FIX01USDT', first=target-3*M5, next=first+M30;
const frame=(step,end,now)=>{
 const [t,o,h,l,c,v,T,q,n,V,Q]=row(symbol,step,end),i=step===M30?'30m':'5m';
 return JSON.stringify({stream:`fix01usdt@kline_${i}`,data:{e:'kline',s:symbol,E:now,
   k:{s:symbol,i,x:true,t,T,o,h,l,c,v,q,n,V,Q}}});
};

test('module entry serves /app and remains bounded across final frames',async()=>{
 const root=await mkdtemp(join(tmpdir(),'integrated-live-'));
 let now=first+1000,authorized=true,requests=[],links=[],depthLink,session;
 const clock=()=>now;
 const transport={async get(path,q){requests.push(path);
   if(path==='/fapi/v1/exchangeInfo')return {status:200,json:async()=>({symbols:[{symbol,
     baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]})};
   if(path==='/fapi/v1/ticker/24hr')return {status:200,json:async()=>[{symbol,quoteVolume:'100000000'}]};
   if(path==='/fapi/v1/depth')return {status:200,json:async()=>({E:now,bids:[['100','1000']],asks:[['100.01','1000']]})};
   if(path==='/fapi/v1/klines')throw Error('DUPLICATE_M30_REST');
   throw Error('UNEXPECTED_PATH');
 }};
 const openSocket=streams=>{const link={streams,close(){this.onclose?.();}};links.push(link);
   queueMicrotask(()=>link.onopen?.());return link;};
 const loadWindow=async(s,step)=>Array.from({length:96},(_,i)=>{
   const end=first-(95-i)*step;
   return fromKline(row(s,step,end),step,now);
 });
 try{
   session=await createIntegratedLive({directory:root,clock,authority:async()=>authorized,
   transport,openSocket,openDepthSocket:streams=>{assert.deepEqual(streams,['fix01usdt@depth20@500ms']);
     depthLink={close(){}};return depthLink;},loadWindow,
   evaluate:async()=>({state:'OBSERVING',reasons:['fixture']}),
     durationMs:M30+10000});
   await session.start({symbols:[symbol],closeAt:iso(first)});
   assert.match(await (await fetch(session.url)).text(),/Sentinel M30/);
   assert.equal((await (await fetch(session.url.replace('/app','/api/compass'))).json()).status,'EXPIRED');
   const link=links.find(l=>l.streams.includes('fix01usdt@kline_30m'));
   for(let end=first+M5;end<=next;end+=M5){now=end+1000;
     link.onmessage({data:frame(M5,end,now)});}
   now=next+1000;
   depthLink.onmessage({data:JSON.stringify({stream:'fix01usdt@depth20@500ms',data:{
     e:'depthUpdate',s:symbol,E:next,T:next,U:2,u:2,pu:1,
     b:Array.from({length:20},(_,i)=>[String(100-i),'1000']),
     a:Array.from({length:20},(_,i)=>[String(100.01+i),'1000'])}})});
   link.onmessage({data:frame(M30,next,now)});
   await new Promise(resolve=>setTimeout(resolve,100));
   assert.equal(requests.filter(x=>x==='/fapi/v1/klines').length,0);
   assert.equal(requests.filter(x=>x==='/fapi/v1/depth').length,0);
   assert.ok(requests.includes('/fapi/v1/ticker/24hr'));
   const status=await (await fetch(session.url.replace('/app','/api/compass'))).json();
   assert.equal(status.sentinel?.closeAt,iso(next));
   authorized=false;
   await assert.rejects(session.reconcile(),/SHADOW_AUTHORITY_UNAVAILABLE/);
 }finally{await session?.stop();await rm(root,{recursive:true,force:true});}
});

test('missing authority and invalid stream fail closed',async()=>{
 assert.throws(()=>fixedPublicSocket(['evil@kline_5m']),/SHADOW_STREAM_SCOPE_INVALID/);
 const root=await mkdtemp(join(tmpdir(),'integrated-denied-'));
 try{await assert.rejects(createIntegratedLive({directory:root,authority:async()=>false,
   transport:{get(){}},loadWindow(){},evaluate(){}}),/SHADOW_AUTHORITY_UNAVAILABLE/);}
 finally{await rm(root,{recursive:true,force:true});}
});
test('517 symbols retain every M30 and M5 subscription across bounded shards',async()=>{
 const streams=Array.from({length:517},(_,i)=>'fix'+String(i).padStart(3,'0')+'usdt')
   .flatMap(symbol=>[symbol+'@kline_30m',symbol+'@kline_5m']);
 const groups=[];let opens=0;
 const link=shardedSocketTransport(names=>{groups.push(names);const socket={close(){}};
   queueMicrotask(()=>socket.onopen?.());return socket;}).connect(streams,{open(){opens++;},close(){},message(){}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(opens,1);
 assert.ok(groups.every(group=>group.length<=400));
 assert.deepEqual(groups.flat(),streams);
 link.close();
});
test('fixed WebSocket routes separate market candles and public depth',()=>{
 const original=globalThis.WebSocket,urls=[];
 globalThis.WebSocket=class {constructor(url){urls.push(url);}};
 try{
  fixedPublicSocket(['fix01usdt@kline_30m','fix01usdt@kline_5m']);
  fixedDepthSocket(['fix01usdt@depth20@500ms']);
  assert.deepEqual(urls,[
    'wss://fstream.binance.com/market/stream?streams=fix01usdt@kline_30m/fix01usdt@kline_5m',
    'wss://fstream.binance.com/public/stream?streams=fix01usdt@depth20@500ms']);
 }finally{globalThis.WebSocket=original;}
});

test('incomplete closed history refuses start before market dispatch',async()=>{
 const root=await mkdtemp(join(tmpdir(),'integrated-incomplete-'));
 let session,gets=0;
 try{
   session=await createIntegratedLive({directory:root,clock:()=>first+1000,
     authority:async()=>true,transport:{get(){gets++;throw Error('FORBIDDEN');}},
     loadWindow:async()=>[],evaluate:async()=>null,
     openSocket:()=>assert.fail('socket opened'),openDepthSocket:()=>assert.fail('depth opened')});
   await assert.rejects(session.start({symbols:[symbol],closeAt:iso(first)}),
     /INVALID_CANDLE_EVIDENCE/);
   assert.equal(gets,0);
 }finally{await session?.stop();await rm(root,{recursive:true,force:true});}
});
