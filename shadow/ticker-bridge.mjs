// In-process, read-only handoff of the Sentinel ticker batch. No private journal.
import {createHash} from 'node:crypto';
const symbol=/^[A-Z0-9]{2,20}USDT$/;
export function tickerBridge({clock=Date.now}={}){
 let current=null;
 return {
  publish({closeAt,receivedAt,rows,source='SENTINEL_PUBLIC_TICKER'}){
   const close=Date.parse(closeAt),received=Date.parse(receivedAt);
   if(source!=='SENTINEL_PUBLIC_TICKER'||!Number.isFinite(close)||close%1800000||!Number.isFinite(received)||received<close||received>clock()||clock()-received>1800000||
     !Array.isArray(rows)||rows.length<1||rows.length>1200)throw Error('TICKER_HANDOFF_INVALID');
   const seen=new Set();const safe=rows.map(row=>{
    if(!symbol.test(row?.symbol)||seen.has(row.symbol)||typeof row.quoteVolume!=='string'||!/^\d+(?:\.\d+)?$/.test(row.quoteVolume)||
       !Number.isFinite(Number(row.quoteVolume)))throw Error('TICKER_HANDOFF_INVALID');
    seen.add(row.symbol);
    return {symbol:row.symbol,quoteVolume:row.quoteVolume,
      ...(Number.isSafeInteger(row.count)?{count:row.count}:{}),
      ...(typeof row.priceChangePercent==='string'&&/^[+-]?\d+(?:\.\d+)?$/.test(row.priceChangePercent)?{priceChangePercent:row.priceChangePercent}:{})};
   });
   current={closeAt,receivedAt,rows:safe,digest:createHash('sha256').update(JSON.stringify(safe)).digest('hex')};
  },
  read(closeAt){
   if(!current||current.closeAt!==closeAt||clock()<Date.parse(current.receivedAt)||clock()-Date.parse(current.receivedAt)>1800000)
     throw Error('TICKER_HANDOFF_UNAVAILABLE');
   return structuredClone(current);
  },
  revoke(){current=null;}
 };
}
