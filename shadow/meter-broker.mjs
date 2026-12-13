// Runs inside the Sentinel process; the journal stays in its private directory.
import {publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
const allowed=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/depth','/fapi/v1/klines']);
export function createMeterBroker({meter,authorize,isSentinelActive}){
 if(!meter?.reserve||!meter?.observe||typeof authorize!=='function'||typeof isSentinelActive!=='function')throw Error('METER_BROKER_CONFIG_INVALID');
 let pending=null;
 return {
  async reserve(path,query={}){
   if(!allowed.has(path)||isSentinelActive()||pending)throw Error('METER_BROKER_DENIED');
   if(path==='/fapi/v1/klines'&&(query.interval!=='30m'||Number(query.limit)!==12))throw Error('METER_BROKER_DENIED');
   await authorize();if(isSentinelActive())throw Error('METER_BROKER_DENIED');
   pending={state:'RESERVING'};
   try{await meter.reserve('COMPASS',publicRequestWeight(path,query));await authorize();
     if(isSentinelActive())throw Error('METER_BROKER_DENIED');pending.state='DISPATCHED';return true;
   }catch(e){pending=null;throw e;}
  },
  async observe({status,usedWeight,retryAfter}){
   if(pending?.state!=='DISPATCHED')throw Error('METER_BROKER_DENIED');
   try{
    if(!Number.isInteger(status)||status<100||status>599||usedWeight!==null&&(!Number.isSafeInteger(usedWeight)||usedWeight<0)||retryAfter!==null&&(!Number.isSafeInteger(retryAfter)||retryAfter<0||retryAfter>86400))throw Error('METER_BROKER_INVALID');
    const headers=new Map();if(usedWeight!==null)headers.set('x-mbx-used-weight-1m',String(usedWeight));if(retryAfter!==null)headers.set('retry-after',String(retryAfter));
    await meter.observe({status,headers});
   }finally{pending=null;}
  },
  cancel(){pending=null;},
 };
}
