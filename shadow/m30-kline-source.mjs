// Synthetic shadow adapter. Admission, metering and non-kline inputs remain with Sentinel.
import {M30,finalFrame,iso,check} from './bars.mjs';
export function m30KlineSource({transport,clock}) {
 const finals=new Map();
 return {
  receive(raw){
   try {const {symbol,bar}=finalFrame(raw,clock(),M30);const key=symbol+':'+bar.closeAt;if(finals.has(key))return false;while(finals.size>=2000)finals.delete(finals.keys().next().value);finals.set(key,bar);return true;}catch{return false;}
  },
  async get(path,query,timeout,signal){
   if(path!=='/fapi/v1/klines'||query.interval!=='30m'||query.limit!==12)return transport.get(path,query,timeout,signal);
   const end=Number(query.endTime)+1;check(Number.isSafeInteger(end)&&end%M30===0&&end<=clock());
   // The current collector requires twelve contiguous closed candles. One WS
   // close alone cannot replace that window; preserve the existing metered GET.
   const response=await transport.get(path,query,timeout,signal);
   return {status:response.status,async json(){
    const rows=await response.json();const receivedAt=clock();
    const last=finals.get(query.symbol+':'+iso(end));
    if(response.status!==200||!Array.isArray(rows)||rows.length!==12||!last)return rows;
    const row=rows.at(-1);
    if(!Array.isArray(row)||row[6]!==end-1)return rows;
    // Compare rather than silently substituting divergent source data.
    const equal=[1,2,3,4,5,7].every((index,i)=>Number(row[index])===[last.open,last.high,last.low,last.close,last.baseVolume,last.quoteVolume][i]);
    if(equal)finals.set(query.symbol+':'+iso(end),{...last,verifiedAt:receivedAt});
    return rows;
   }};
  },
  evidence(symbol,end){return finals.get(symbol+':'+iso(end))??null;}
 };
}
