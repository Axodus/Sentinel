// Runs inside the Sentinel owner process; the journal never crosses the pipe.
import {publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
const allowed=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/depth','/fapi/v1/klines']);
export function createMeterBroker({meter,transport,authorize,isSentinelActive,isAllowedSymbol=()=>false}){
 if(!meter?.reserve||!meter?.observe||!transport?.get||typeof authorize!=='function'||typeof isSentinelActive!=='function')throw Error('METER_BROKER_CONFIG_INVALID');
 let pending=false;
 return {async get(path,query={},timeout=5000,signal){
  if(!allowed.has(path)||isSentinelActive()||pending||!query||typeof query!=='object'||Array.isArray(query))throw Error('METER_BROKER_DENIED');
  if(path==='/fapi/v1/exchangeInfo'){
   if(Object.keys(query).length)throw Error('METER_BROKER_DENIED');
  }else if(!/^[A-Z0-9]{2,20}USDT$/.test(query.symbol))throw Error('METER_BROKER_DENIED');
  if(path==='/fapi/v1/klines'&&(!['30m','5m'].includes(query.interval)||
     !Number.isSafeInteger(Number(query.limit))||
     (Number(query.limit)<1||Number(query.limit)>50)||
     !/^\d{13}$/.test(String(query.endTime))))throw Error('METER_BROKER_DENIED');
  if(path==='/fapi/v1/klines'&&query.interval==='5m'&&
     !(await isAllowedSymbol(query.symbol)))throw Error('METER_BROKER_DENIED');
  if(path==='/fapi/v1/depth'&&Number(query.limit)!==20)throw Error('METER_BROKER_DENIED');
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>5000||signal?.aborted)throw Error('METER_BROKER_DENIED');
  pending=true;
  try{
   await authorize();if(isSentinelActive()||signal?.aborted)throw Error('METER_BROKER_DENIED');
   await meter.reserve('COMPASS',publicRequestWeight(path,query));
   try{await authorize();}catch{throw Error('METER_BROKER_DENIED');}
   if(isSentinelActive()||signal?.aborted||path==='/fapi/v1/klines'&&query.interval==='5m'&&
      !(await isAllowedSymbol(query.symbol)))throw Error('METER_BROKER_DENIED');
   const response=await transport.get(path,query,timeout,signal);
   await meter.observe(response);
   await authorize();if(isSentinelActive()||signal?.aborted)throw Error('METER_BROKER_DENIED');
   return response;
  }finally{pending=false;}
 }};
}
