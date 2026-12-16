import test from 'node:test';import assert from 'node:assert/strict';
import {createBoundedPublicRound} from '../runtime/r1/trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs';
import {tickerBridge} from '../shadow/ticker-bridge.mjs';import {captureTicker} from '../shadow/ticker-capture.mjs';

test('real wide collector makes ticker available before the market snapshot',async()=>{
 const close=1800000000000;let resolveBook;const book=new Promise(r=>resolveBook=r);
 const bridge=tickerBridge({clock:()=>close+1000});let getCount=0;
 const transport={async get(path){getCount++;
  if(path.endsWith('exchangeInfo'))return {status:200,json:async()=>({symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]})};
  if(path.endsWith('24hr'))return {status:200,json:async()=>[{symbol:'FIX01USDT',quoteVolume:'10000000'}]};
  if(path.endsWith('klines')){await book;return {status:200,json:async()=>Array.from({length:12},(_,i)=>{const end=close-(11-i)*1800000;return [end-1800000,'100','101','99','100','10',end-1,'1000',1,'1','500'];})};}
  if(path.endsWith('depth')){await book;return {status:200,json:async()=>({E:close+1000,bids:[['100','1000']],asks:[['100.01','1000']]})};}
  throw Error('FORBIDDEN');}};
 const adapter=createBoundedPublicRound({transport:captureTicker(transport,bridge,{closeAt:close,clock:()=>close+1000}),
  consumeAuthorization:async()=>({}),now:()=>close+1000,wide:true,pace:async()=>{}});
 let finished=false;const result=adapter.run({authorizationId:'fixture',evaluatedAt:close}).finally(()=>{finished=true;});
 try{
  for(let i=0;i<100&&!getCount;i++)await new Promise(r=>setImmediate(r));
  let value;for(let i=0;i<100;i++){try{value=bridge.read(new Date(close).toISOString());break;}catch{await new Promise(r=>setImmediate(r));}}
  assert.equal(value.rows[0].symbol,'FIX01USDT');assert.equal(finished,false);
 }finally{resolveBook();await result;}
});
