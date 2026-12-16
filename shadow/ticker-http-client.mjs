// Loopback-only reader. The server validates its protected scope for every read.
import {createHash} from 'node:crypto';
export function tickerReader({port,clock=Date.now,fetchImpl=fetch}){
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('TICKER_READER_CONFIG_INVALID');
 return async closeAt=>{
  const response=await fetchImpl(`http://127.0.0.1:${port}/api/shadow-ticker?closeAt=${encodeURIComponent(closeAt)}`,
    {headers:{'x-sentinel-shadow':'1'},redirect:'error',signal:AbortSignal.timeout(4000)});
  if(response.status!==200)throw Error('TICKER_HANDOFF_UNAVAILABLE');
  const data=await response.json(),close=Date.parse(closeAt),received=Date.parse(data.receivedAt),now=clock();
  if(data.closeAt!==closeAt||!Number.isSafeInteger(close)||close%1800000||!Number.isSafeInteger(received)||
     received<close||received>now||now-received>1800000||!Array.isArray(data.rows)||!data.rows.length||data.rows.length>1200||
     data.digest!==createHash('sha256').update(JSON.stringify(data.rows)).digest('hex'))throw Error('TICKER_HANDOFF_INVALID');
  return data;
 };
}
