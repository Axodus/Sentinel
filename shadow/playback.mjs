import { decodeM30Klines } from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/m30-closed-candle-collector.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { webSocketTransport } from './websocket.mjs';
import { M5, M30, cutoff, iso } from './bars.mjs';

export const target = Date.parse('2026-12-08T13:15:00Z');
export const pairs = Array.from({length:42},(_,i)=>'FIX'+String(i+1).padStart(2,'0')+'USDT');
const fixture = JSON.parse(execFileSync('/usr/bin/python3',['-B','test/sample.py'],{
  cwd:fileURLToPath(new URL('../releases/compass-hot-v03/',import.meta.url)),
  env:{PATH:'/usr/bin:/bin',PYTHONPATH:'overlay'},
})).instruments[0];

export function universe(now,symbols=pairs) {
  const at = cutoff(now,M30);
  // The pinned bridge expects these source fields on recorded inputs. The
  // synthetic marker is mandatory and every external view uses its own label.
  return {synthetic:true, source:'RECORDED_BINANCE_USDM_PUBLIC', mode:'RECORDED_R1M3', health:'VALID_DATA',
    lastRound:{terminalState:'COMPLETED',closeAt:iso(at),collectedAt:iso(at+500),finishedAt:iso(at+1000)},
    rows:symbols.map((symbol,i)=>({symbol,state:'ELIGIBLE',direction:i%3===1?'SHORT':'LONG',lastObservedAt:iso(at)}))};
}
function row(symbol,step,end) {
  const m5=step===M5, source=m5?fixture.m5:fixture.m30;
  const index=95+(end-cutoff(target,step))/step;
  const b=source[Math.max(0,Math.min(95,index))];
  const mult=1+pairs.indexOf(symbol)/100;
  const quote=!m5 && pairs.indexOf(symbol)%3===2?100:b.quoteVolume;
  return [end-step,...[b.open,b.high,b.low,b.close].map(x=>String(x*mult)),
    String(b.baseVolume*quote/b.quoteVolume/mult),end-1,String(quote),10,'0',String(m5 && pairs.indexOf(symbol)%6===3 ? quote/2 : b.takerBuyQuoteVolume??quote/2),'0'];
}
export function m30Handoff(at,symbols=pairs) {
  return new Map(symbols.map(symbol=>[symbol,{symbol,receivedAt:at+850,
    bar:decodeM30Klines([row(symbol,M30,at)],at)[0]}]));
}
export function frame(symbol,end=target) {
  const [t,o,h,l,c,v,T,q,n,V,Q]=row(symbol,M5,end);
  return JSON.stringify({stream:symbol.toLowerCase()+'@kline_5m',
    data:{e:'kline',E:end+30,s:symbol,k:{t,T,s:symbol,i:'5m',o,h,l,c,v,q,n,V,Q,x:true}}});
}
export function playback(clock) {
  let channel;
  const requests=[];
  const socket={
    ...webSocketTransport(streams=>{
      const link={streams,close:()=>link.onclose()};
      channel=link;
      queueMicrotask(()=>link.onopen());
      return link;
    }),
    send:raw=>channel.onmessage({data:raw}),
    disconnect:()=>channel.close(),
    channel:()=>channel,
  };
  const rest={get:async(path,q,timeout,signal)=>{
    if(path!=='/fapi/v1/klines'||!pairs.includes(q.symbol)||!['5m','30m'].includes(q.interval)||
      +q.limit>96||+q.limit<1||+q.endTime>=clock()||timeout!==5000||signal.aborted)throw Error('INVALID_REPLAY_REQUEST');
    requests.push({...q, at:clock()});
    const step=q.interval==='5m'?M5:M30;
    return {status:200, json:async()=>Array.from({length:+q.limit},(_,i)=>
      row(q.symbol,step,+q.endTime+1-(+q.limit-1-i)*step))};
  }};
  return {requests,socket,rest};
}
