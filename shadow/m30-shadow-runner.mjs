// Isolated shadow gateway; caller provides a separate scoped authority and the shared meter.
import {createM30ShadowProducer} from './m30-shadow-producer.mjs';
import {publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
import {verifyShadowScope} from './m30-shadow-scope.mjs';
const endpoints=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']);
export function createShadowRunner({directory,transport,meter=null,meterChannel=null,authorize,readScope,readTicker,readMarket=null,readDepth=null,packageSha256,isSentinelActive,clock=Date.now,pace}){
 const budget=meterChannel??meter;
 if(typeof authorize!=='function'||typeof readScope!=='function'||typeof readTicker!=='function'||typeof isSentinelActive!=='function'||
   (meterChannel?typeof budget?.get!=='function':(!budget?.reserve||!budget?.observe))||!transport?.get)throw Error('SHADOW_GATEWAY_CONFIG_INVALID');
 let admitted=false, targetCloseAt;
 const check=async phase=>{verifyShadowScope(await readScope(),{packageSha256,now:clock()});await authorize(phase);};
 const guarded={async get(path,query={},timeout,signal){
  const handoff=Boolean(readMarket)&&path!=='/fapi/v1/klines';
  if(!admitted||signal?.aborted||(!handoff&&isSentinelActive())||!endpoints.has(path))throw Error('SHADOW_SCOPE_CLOSED');
  if(path==='/fapi/v1/klines'&&(query.interval!=='30m'||Number(query.limit)!==12))throw Error('SHADOW_SCOPE_CLOSED');
  await check('dispatch');
  if(path==='/fapi/v1/ticker/24hr'&&Object.keys(query).length===0){
   const ticker=await readTicker(targetCloseAt,signal);
   if(ticker?.closeAt!==targetCloseAt||!Array.isArray(ticker.rows))throw Error('TICKER_HANDOFF_UNAVAILABLE');
   await check('dispatch');
   return {status:200,json:async()=>structuredClone(ticker.rows)};
  }
  if(readDepth && path==='/fapi/v1/depth'){
   const close=Date.parse(targetCloseAt);
   const data=await readDepth(query.symbol,close,signal);
   if(signal?.aborted||!Number.isSafeInteger(data?.T)||!Number.isSafeInteger(data?.receivedAt)||
      data.T<close||data.receivedAt<close||data.receivedAt>clock()||
      data.bids?.length!==20||data.asks?.length!==20)throw Error('SHADOW_DEPTH_NOT_CURRENT');
   await check('dispatch');
   if(signal?.aborted)throw Error('SHADOW_PREEMPTED');
   return {status:200,json:async()=>structuredClone(data)};
  }
  if(readMarket && (path==='/fapi/v1/exchangeInfo'||path==='/fapi/v1/depth')){
   const kind=path.endsWith('/depth')?'depth':'exchangeInfo';
   const symbol=kind==='depth'?query.symbol:null;
   const input=await readMarket({closeAt:targetCloseAt,kind,symbol,signal});
   if(input?.closeAt!==targetCloseAt||input.kind!==kind||input.symbol!==symbol||signal?.aborted)
    throw Error('SHADOW_MARKET_HANDOFF_INVALID');
   await check('dispatch');
   return {status:200,json:async()=>structuredClone(input.data)};
  }
  let response;
  if(meterChannel) response=await budget.get(path,query,timeout??5000);
  else {await budget.reserve('COMPASS',publicRequestWeight(path,query));
   if(signal?.aborted||isSentinelActive())throw Error('SHADOW_PREEMPTED');
   await check('dispatch');response=await transport.get(path,query,timeout,signal);await budget.observe(response);}
  return response;
 }};
 const producer=createM30ShadowProducer({directory,transport:guarded,clock,pace,requireWebSocketFinal:Boolean(readMarket),admit:async()=>{
  if(!readMarket&&isSentinelActive())throw Error('SHADOW_PREEMPTED');await check('admit');admitted=true;
 }});
 return {seed:producer.seed,receive:producer.receive,async run(close){if(targetCloseAt)throw Error('SHADOW_CYCLE_BUSY');targetCloseAt=new Date(close).toISOString();
  try{return await producer.run(close);}finally{admitted=false;targetCloseAt=null;}}};
}
