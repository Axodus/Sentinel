// Isolated shadow gateway; caller provides a separate scoped authority and the shared meter.
import {createM30ShadowProducer} from './m30-shadow-producer.mjs';
import {publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
const endpoints=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']);
export function createShadowRunner({directory,transport,meter,authorize,isSentinelActive,clock=Date.now,pace}){
 if(typeof authorize!=='function'||typeof isSentinelActive!=='function'||!meter?.reserve||!meter?.observe||!transport?.get)throw Error('SHADOW_GATEWAY_CONFIG_INVALID');
 let admitted=false;
 const guarded={async get(path,query,timeout,signal){
  if(!admitted||isSentinelActive()||!endpoints.has(path))throw Error('SHADOW_SCOPE_CLOSED');
  if(path==='/fapi/v1/klines'&&(query.interval!=='30m'||query.limit!=='12'))throw Error('SHADOW_SCOPE_CLOSED');
  await authorize('dispatch');
  await meter.reserve('COMPASS',publicRequestWeight(path,query));
  if(signal?.aborted||isSentinelActive())throw Error('SHADOW_PREEMPTED');
  await authorize('dispatch');
  const response=await transport.get(path,query,timeout,signal);
  await meter.observe(response);
  return response;
 }};
 const producer=createM30ShadowProducer({directory,transport:guarded,clock,pace,admit:async()=>{
  if(isSentinelActive())throw Error('SHADOW_PREEMPTED');await authorize('admit');admitted=true;
 }});
 return {receive:producer.receive,async run(close){admitted=false;try{return await producer.run(close);}finally{admitted=false;}}};
}
