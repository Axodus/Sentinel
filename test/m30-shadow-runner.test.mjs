import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createShadowRunner} from '../shadow/m30-shadow-runner.mjs';
import {M30} from '../shadow/bars.mjs';
test('isolated producer publishes real store cycle and accepts closed WS bar without a second kline GET',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'m30-producer-'));let now=1800000000000,gets=[],admissions=0,reservations=[],observations=0;
 const candle=end=>{const i=(end-1800000000000)/M30,c=100+i*.5,q=100000*Math.pow(1.12,i);return [end-M30,String(c-.4),String(c+.02),String(c-.42),String(c),'1000',end-1,String(q),10,'500',String(q/2)];};
 const transport={async get(path,q){gets.push(path);let data;if(path.endsWith('exchangeInfo'))data={symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]};else if(path.endsWith('24hr'))data=[{symbol:'FIX01USDT',quoteVolume:'100000000'}];else if(path.endsWith('depth'))data={E:now,bids:[['100','1000']],asks:[['100.01','1000']]};else if(path.endsWith('klines'))data=Array.from({length:12},(_,i)=>candle(+q.endTime+1-(11-i)*M30));else throw Error('UNEXPECTED');return {status:200,json:async()=>data};}};
 try{const p=createShadowRunner({directory:dir,transport,clock:()=>now,pace:async()=>{},isSentinelActive:()=>false,authorize:async phase=>{if(phase==='admit')admissions++;},meter:{reserve:async(...a)=>reservations.push(a),observe:async()=>observations++}});now+=M30;await p.run(now);const first=gets.filter(x=>x.endsWith('klines')).length;now+=M30;const [t,o,h,l,c,v,T,q,n,V,Q]=candle(now);assert.equal(p.receive(JSON.stringify({stream:'fix01usdt@kline_30m',data:{e:'kline',s:'FIX01USDT',E:now,k:{s:'FIX01USDT',i:'30m',x:true,t,T,o,h,l,c,v,q,n,V,Q}}})),true);const out=await p.run(now);assert.equal(gets.filter(x=>x.endsWith('klines')).length,first);assert.equal(admissions,2);assert.equal(reservations.length,gets.length);assert.equal(observations,gets.length);assert.ok(reservations.every(x=>x[0]==='COMPASS')); assert.equal(JSON.parse(await readFile(join(dir,'snapshot.json'))).closeAt,out.closeAt);assert.equal(out.schema,'SENTINEL_M30_SHADOW_V1');}finally{await rm(dir,{recursive:true,force:true});}
});
test('admission and Sentinel preemption fail closed before dispatch',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'m30-gate-'));let count=0,active=true,allow=false;
 try {const runner=createShadowRunner({directory:dir,transport:{get:async()=>{count++;throw Error('unexpected');}},
 meter:{reserve:async()=>{},observe:async()=>{}},authorize:async()=>{if(!allow)throw Error('REVOKED');},
 isSentinelActive:()=>active,clock:()=>1800000000000,pace:async()=>{}});
 await assert.rejects(runner.run(1800000000000),/SHADOW_PREEMPTED/);active=false;
 await assert.rejects(runner.run(1800000000000),/REVOKED/);assert.equal(count,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
