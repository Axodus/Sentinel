// Optional in-memory closed-candle source for the isolated wide collector.
import {M30,finalFrame,check,m30SymbolOK,fromKline} from './bars.mjs';
export function m30KlineSource({transport,clock,requireWebSocketFinal=false}) {
 const cache=new Map();
 const put=(symbol,end,row,at,fromWebSocket=false)=>{if(!cache.has(symbol))cache.set(symbol,new Map());const series=cache.get(symbol);series.set(end,{row,at,fromWebSocket});while(series.size>96)series.delete(Math.min(...series.keys()));while(cache.size>1000)cache.delete(cache.keys().next().value);};
 return {
  setTransport(next){transport=next;},
  seed({closeAt,symbol,receivedAt,data}){
   const end=Date.parse(closeAt),at=Date.parse(receivedAt);
   if(!m30SymbolOK(symbol)||!Number.isSafeInteger(end)||end%M30||!Number.isSafeInteger(at)||
      at<end||at>clock()||!Array.isArray(data)||data.length!==12||
      !data.every((row,i)=>Array.isArray(row)&&row[0]===end-(12-i)*M30&&row[6]===end-(11-i)*M30-1))
    return false;
   try{for(const row of data)fromKline([...row,null,null,null],M30,at);}catch{return false;}
   for(const row of data)if(!cache.get(symbol)?.has(row[6]+1))put(symbol,row[6]+1,structuredClone(row),at);
   return true;
  },
  receive(raw){try {const event=JSON.parse(raw), k=(event.data??event).k,{symbol,bar}=finalFrame(raw,clock(),M30),end=Date.parse(bar.closeAt);const existing=cache.get(symbol)?.get(end);if(existing&&(!requireWebSocketFinal||existing.fromWebSocket))return false;put(symbol,end,[k.t,k.o,k.h,k.l,k.c,k.v,k.T,k.q,k.n,k.V,k.Q],clock(),true);return true;}catch{return false;}},
  async get(path,query,timeout,signal){
   if(path!=='/fapi/v1/klines'||query.interval!=='30m'||Number(query.limit)!==12)return transport.get(path,query,timeout,signal);
   const end=Number(query.endTime)+1;check(m30SymbolOK(query.symbol)&&Number.isSafeInteger(end)&&end%M30===0&&end<=clock());
   if(signal?.aborted)throw Error('ABORTED');
   const series=cache.get(query.symbol),entries=Array.from({length:12},(_,i)=>series?.get(end-(11-i)*M30));
   if(requireWebSocketFinal && (!entries.at(-1)?.fromWebSocket || !entries.every(x=>x && x.at<=clock())))
    throw Error('M30_WS_WINDOW_INCOMPLETE');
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
