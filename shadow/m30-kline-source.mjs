// Optional in-memory closed-candle source for the isolated wide collector.
import {M30,finalFrame,iso,check,symbolOK} from './bars.mjs';
export function m30KlineSource({transport,clock}) {
 const cache=new Map();
 const put=(symbol,end,row,at)=>{if(!cache.has(symbol))cache.set(symbol,new Map());const series=cache.get(symbol);series.set(end,{row,at});while(series.size>96)series.delete(Math.min(...series.keys()));while(cache.size>1000)cache.delete(cache.keys().next().value);};
 return {
  setTransport(next){transport=next;},
  receive(raw){try {const event=JSON.parse(raw), k=(event.data??event).k,{symbol,bar}=finalFrame(raw,clock(),M30),end=Date.parse(bar.closeAt);if(cache.get(symbol)?.has(end))return false;put(symbol,end,[k.t,k.o,k.h,k.l,k.c,k.v,k.T,k.q,k.n,k.V,k.Q],clock());return true;}catch{return false;}},
  async get(path,query,timeout,signal){
   if(path!=='/fapi/v1/klines'||query.interval!=='30m'||Number(query.limit)!==12)return transport.get(path,query,timeout,signal);
   const end=Number(query.endTime)+1;check(symbolOK(query.symbol)&&Number.isSafeInteger(end)&&end%M30===0&&end<=clock());
   if(signal?.aborted)throw Error('ABORTED');
   const series=cache.get(query.symbol),entries=Array.from({length:12},(_,i)=>series?.get(end-(11-i)*M30));
   if(entries.every(x=>x && x.at<=clock()))return {status:200,json:async()=>structuredClone(entries.map(x=>x.row))};
   const response=await transport.get(path,query,timeout,signal);
   return {status:response.status,async json(){const rows=await response.json(),at=clock();
    if(response.status===200&&Array.isArray(rows)&&rows.length===12&&rows.every((r,i)=>Array.isArray(r)&&r[0]===end-(12-i)*M30&&r[6]===end-(11-i)*M30-1))for(const r of rows)put(query.symbol,r[6]+1,structuredClone(r),at);
    return rows;
   }};
  },
  evidence(symbol,end){return cache.get(symbol)?.get(end)??null;}
 };
}
