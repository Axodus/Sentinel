// Isolated shadow gateway; caller provides a separate scoped authority and the shared meter.
import {createM30ShadowProducer} from './m30-shadow-producer.mjs';
import {publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
import {verifyShadowScope} from './m30-shadow-scope.mjs';
const endpoints=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']);
export function createShadowRunner({directory,transport,meter=null,meterChannel=null,authorize,readScope,readTicker,packageSha256,isSentinelActive,clock=Date.now,pace}){
 const budget=meterChannel??meter;
 if(typeof authorize!=='function'||typeof readScope!=='function'||typeof readTicker!=='function'||typeof isSentinelActive!=='function'||
   (meterChannel?typeof budget?.get!=='function':(!budget?.reserve||!budget?.observe))||!transport?.get)throw Error('SHADOW_GATEWAY_CONFIG_INVALID');
 let admitted=false;
 const check=async phase=>{verifyShadowScope(await readScope(),{packageSha256,now:clock()});await authorize(phase);};
 const guarded={async get(path,query={},timeout,signal){
  if(!admitted||isSentinelActive()||!endpoints.has(path))throw Error('SHADOW_SCOPE_CLOSED');
  if(path==='/fapi/v1/klines'&&(query.interval!=='30m'||Number(query.limit)!==12))throw Error('SHADOW_SCOPE_CLOSED');
  await check('dispatch');
  if(path==='/fapi/v1/ticker/24hr'&&Object.keys(query).length===0){
   const handoff=await readTicker();
   if(handoff?.closeAt!==new Date(Math.floor(clock()/1800000)*1800000).toISOString()||!Array.isArray(handoff.rows))throw Error('TICKER_HANDOFF_UNAVAILABLE');
   await check('dispatch');
   return {status:200,json:async()=>structuredClone(handoff.rows)};
  }
  let response;
  if(meterChannel) response=await budget.get(path,query,timeout??5000);
  else {await budget.reserve('COMPASS',publicRequestWeight(path,query));
   if(signal?.aborted||isSentinelActive())throw Error('SHADOW_PREEMPTED');
   await check('dispatch');response=await transport.get(path,query,timeout,signal);await budget.observe(response);}
  return response;
 }};
 const producer=createM30ShadowProducer({directory,transport:guarded,clock,pace,admit:async()=>{
  if(isSentinelActive())throw Error('SHADOW_PREEMPTED');await check('admit');admitted=true;
 }});
 return {receive:producer.receive,async run(close){admitted=false;try{return await producer.run(close);}finally{admitted=false;}}};
}
