import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createShadowRunner} from '../shadow/m30-shadow-runner.mjs';
import {M30} from '../shadow/bars.mjs';
import {createSharedPublicMeter} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
import {tickerBridge} from '../shadow/ticker-bridge.mjs';
import {runTransientSession} from '../shadow/m30-transient-session.mjs';
const scope=now=>({version:'M30_SHADOW_PUBLIC_V1',enabled:true,packageSha256:'a'.repeat(64),notBefore:now-1,expiresAt:now+1000,host:'fapi.binance.com',maxRequests:2002,endpoints:['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']});
test('isolated producer publishes real store cycle and accepts closed WS bar without a second kline GET',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'m30-producer-'));let now=1800000000000,gets=[],admissions=0;
 const candle=end=>{const i=(end-1800000000000)/M30,c=100+i*.5,q=100000*Math.pow(1.12,i);return [end-M30,String(c-.4),String(c+.02),String(c-.42),String(c),'1000',end-1,String(q),10,'500',String(q/2)];};
 const transport={async get(path,q){gets.push(path);let data;if(path.endsWith('exchangeInfo'))data={symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]};else if(path.endsWith('24hr'))data=[{symbol:'FIX01USDT',quoteVolume:'100000000'}];else if(path.endsWith('depth'))data={E:now,bids:[['100','1000']],asks:[['100.01','1000']]};else if(path.endsWith('klines'))data=Array.from({length:12},(_,i)=>candle(+q.endTime+1-(11-i)*M30));else throw Error('UNEXPECTED');return {status:200,json:async()=>data};}};
 const meterDir=join(dir,'meter');await mkdir(meterDir,{mode:0o700});const meter=createSharedPublicMeter({directory:meterDir,clock:()=>now});
 const bridge=tickerBridge({clock:()=>now});const publish=()=>bridge.publish({closeAt:new Date(now).toISOString(),receivedAt:new Date(now).toISOString(),rows:[{symbol:'FIX01USDT',quoteVolume:'100000000'}]});
 try{const p=createShadowRunner({directory:dir,transport,readTicker:()=>bridge.read(new Date(now).toISOString()),clock:()=>now,pace:async()=>{},isSentinelActive:()=>false,packageSha256:'a'.repeat(64),readScope:async()=>scope(now),authorize:async phase=>{if(phase==='admit')admissions++;},meter});now+=M30;publish();await p.run(now);const first=gets.filter(x=>x.endsWith('klines')).length;now+=M30;publish();const [t,o,h,l,c,v,T,q,n,V,Q]=candle(now);const frame=JSON.stringify({stream:'fix01usdt@kline_30m',data:{e:'kline',s:'FIX01USDT',E:now,k:{s:'FIX01USDT',i:'30m',x:true,t,T,o,h,l,c,v,q,n,V,Q}}});const session=await runTransientSession({runner:p,target:now,clock:()=>now,frames:(async function*(){yield frame;})(),compare:async snapshot=>{return snapshot?.state?.rows?.[0]?.state??"NO_STATE";}});const out=JSON.parse(await readFile(join(dir,'snapshot.json')));assert.equal(session.comparison,'ELIGIBLE');assert.equal(session.source,'ISOLATED_M30_SHADOW');assert.equal(gets.filter(x=>x.endsWith('klines')).length,first);assert.equal(admissions,2);assert.equal(gets.filter(x=>x.endsWith('24hr')).length,0);assert.equal(out.state.rows[0].state,'ELIGIBLE');assert.equal(out.result.status,'SUCCESS_WITH_CANDIDATES'); assert.equal(JSON.parse(await readFile(join(dir,'snapshot.json'))).closeAt,out.closeAt);assert.equal(out.schema,'SENTINEL_M30_SHADOW_V1');}finally{await rm(dir,{recursive:true,force:true});}
});
test('admission and Sentinel preemption fail closed before dispatch',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'m30-gate-'));let count=0,active=true,allow=false;
 try {const runner=createShadowRunner({directory:dir,transport:{get:async()=>{count++;throw Error('unexpected');}},
 meter:{reserve:async()=>{},observe:async()=>{}},authorize:async()=>{if(!allow)throw Error('REVOKED');},
 isSentinelActive:()=>active,packageSha256:'a'.repeat(64),readScope:async()=>scope(1800000000000),readTicker:async()=>{throw Error('NO_TICKER');},clock:()=>1800000000000,pace:async()=>{}});
 await assert.rejects(runner.run(1800000000000),/SHADOW_PREEMPTED/);active=false;
 await assert.rejects(runner.run(1800000000000),/REVOKED/);assert.equal(count,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('transient session consumes M30 frames and forwards its own snapshot',async()=>{
 const {runTransientSession}=await import('../shadow/m30-transient-session.mjs');
 const target=1800000000000,bar=[target-M30,'100','101','99','100','1',target-1,'100',1,'0','50'];
 const [t,o,h,l,c,v,T,q,n,V,Q]=bar;
 const frame=JSON.stringify({stream:'fix01usdt@kline_30m',data:{e:'kline',s:'FIX01USDT',E:target,k:{s:'FIX01USDT',i:'30m',x:true,t,T,o,h,l,c,v,q,n,V,Q}}});
 let captured;const runner={receive:()=>true,run:async()=>({closeAt:new Date(target).toISOString(),latencyMs:{closeToSnapshot:1},result:{status:'SUCCESS_WITH_CANDIDATES'},state:{rows:[]}})};
 const output=await runTransientSession({runner,target,clock:()=>target+1,frames:(async function*(){yield frame;})(),compare:async snapshot=>{captured=snapshot;return 'MATCH';}});
 assert.equal(output.comparison,'MATCH');assert.equal(output.accepted,1);assert.equal(captured.closeAt,output.closeAt);
});
