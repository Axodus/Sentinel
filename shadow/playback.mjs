import { createBoundedPublicRound } from '../runtime/r1/trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs';
import { captureM30 } from './m30-evidence.mjs';
import { m30KlineSource } from './m30-kline-source.mjs';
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
export function row(symbol,step,end) {
  const m5=step===M5, source=m5?fixture.m5:fixture.m30;
  const index=95+(end-cutoff(target,step))/step;
  const b=source[Math.max(0,Math.min(95,index))];
  const mult=1+pairs.indexOf(symbol)/100;
  const quote=!m5 && pairs.indexOf(symbol)%3===2?100:b.quoteVolume;
  return [end-step,...[b.open,b.high,b.low,b.close].map(x=>String(x*mult)),
    String(b.baseVolume*quote/b.quoteVolume/mult),end-1,String(quote),10,'0',String(m5 && pairs.indexOf(symbol)%6===3 ? quote/2 : b.takerBuyQuoteVolume??quote/2),'0'];
}
// Use the real wide collector, synthetic eligibility and a controlled clock.
// No second read to build evidence. The receipt is local to this playback.
export async function m30Handoff(at,symbols=pairs,options={}) {
  let tick=at+500;
  const clock=options.clock ?? (()=>tick++);
  const queries=[];
  const synthetic = {async get(path,q,timeout,signal) {
    queries.push({path,...q});
    if (signal.aborted || timeout<=0) throw Error('CANCELED');
    switch(path) {
      case '/fapi/v1/exchangeInfo': return {status:200,json:async()=>({symbols:symbols.map(symbol=>({
        symbol,status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',baseAsset:symbol.slice(0,-4)}))})};
      case '/fapi/v1/ticker/24hr': return {status:200,json:async()=>symbols.map(symbol=>({symbol,quoteVolume:'10000000'}))};
      case '/fapi/v1/klines': {
        if(q.endTime!==at-1||q.interval!=='30m'||q.limit!==12)throw Error('UNEXPECTED_QUERY');
        if(options.klines)return options.klines(q);
        return {status:200,json:async()=>Array.from({length:q.limit},(_,i)=>row(q.symbol,M30,at-(11-i)*M30))};
      }
      case '/fapi/v1/depth': return {status:200,json:async()=>({E:clock(),bids:[['100','9000']],asks:[['100.01','9000']]})};
      default: throw Error('UNEXPECTED_PATH');
    }
  }};
  const source=options.source?.(synthetic,clock) ?? synthetic;
  const tap=captureM30(source,at,clock);
  const adapter=createBoundedPublicRound({wide:true,transport:tap.transport,now:clock,
    consumeAuthorization:async()=>{},sourceLabel:'SYNTHETIC_PUBLIC_REST',pace:async()=>{}});
  const result=await adapter.run({authorizationId:'fixture-only',evaluatedAt:at});
  const observed=result.history[0];
  const receipt={schemaVersion:1,closeAt:iso(at),recordedAt:iso(clock()),
    authorizationId:result.authorizationId,status:'SUCCESS_WITH_CANDIDATES',
    terminalState:observed.status.startsWith('SUCCESS_')?'COMPLETED':'INCONCLUSIVE',
    marketCollectedAt:result.marketSnapshot?.collectionCompletedAt,
    marketSnapshotId:result.marketSnapshot?.snapshotId,scannerSnapshotId:observed.snapshotId,
    evaluatedCount:observed.coverage?.evaluatedCount??0,universeCount:symbols.length,
    acquisitionPolicyRevision:result.marketSnapshot?.acquisitionPolicyRevision,
    profileState:universe(at,symbols).rows.map(r=>({...r,confirmations:3,reasons:[]}))};
  options.alter?.(result,receipt);
  return {...tap.finish(result,receipt),queries};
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
