import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {M30, cutoff, finalFrame, iso, m30SymbolOK} from './bars.mjs';
import {createM30ShadowProducer} from './m30-shadow-producer.mjs';
import {marketHandoffReader} from './market-handoff-client.mjs';
import {tickerReader} from './ticker-http-client.mjs';

function universe(body) {
  const rows = body?.symbols;
  if (!Array.isArray(rows) || rows.length > 1200) throw Error('M30_UNIVERSE_INVALID');
  const counts = new Map();
  for (const row of rows) if (typeof row?.symbol === 'string') counts.set(row.symbol,(counts.get(row.symbol)??0)+1);
  const list = rows.filter(row => m30SymbolOK(row?.symbol) && typeof row.baseAsset === 'string' &&
    counts.get(row.symbol)===1 && row.status==='TRADING' && row.contractType==='PERPETUAL' &&
    row.quoteAsset==='USDT').map(row=>row.symbol).sort();
  if (!list.length || list.length>1000) throw Error('M30_UNIVERSE_INVALID');
  return list;
}

async function closeFrames(symbols, target, producer, {clock, wait, openSocket}) {
  const members = new Set(symbols), arrivals = new Map();
  const ws = openSocket('wss://fstream.binance.com/market/stream');
  let disconnected = false;
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('M30_WS_OPEN_TIMEOUT')),10000);
      ws.onerror=ws.onclose=()=>{disconnected=true;clearTimeout(timer);reject(Error('M30_WS_DISCONNECTED'));};
      ws.onmessage=({data})=>{
        try {
          const at=clock(), {symbol,bar}=finalFrame(data,at,M30);
          if (members.has(symbol)&&bar.closeAt===iso(target)&&at<target+15000&&!arrivals.has(symbol)&&producer.receive(data)) {
            arrivals.set(symbol,at);
          }
        } catch { /* Ignore open, malformed and foreign candles. */ }
      };
      ws.onopen=()=>{
        clearTimeout(timer);
        try {
          for(let i=0;i<symbols.length;i+=100) ws.send(JSON.stringify({method:'SUBSCRIBE',
            params:symbols.slice(i,i+100).map(symbol=>symbol.toLowerCase()+'@kline_30m'),id:i+1}));
          resolve();
        } catch { reject(Error('M30_WS_SUBSCRIBE_FAILED')); }
      };
    });
    await wait(Math.max(0,target+15000-clock()));
    if(disconnected)throw Error('M30_WS_DISCONNECTED');
    if(arrivals.size!==members.size)throw Error('M30_WS_GAP');
    return arrivals;
  } finally {ws.close();}
}

export async function observeWide({clock,wait,openSocket,report,checkRoute,readReference}) {
  const started=clock(), prior=cutoff(started,M30), target=prior+M30;
  if(target-started<60000)throw Error('M30_PREWARM_WINDOW_TOO_SHORT');
  const market=marketHandoffReader({clock}), ticker=tickerReader({port:4177,clock});
  const list=universe((await market({kind:'exchangeInfo',closeAt:iso(prior)})).data);
  const scratch=await mkdtemp(join(tmpdir(),'sentinel-wide-'));
  const received={metadata:null,depth:new Map(),ticker:null};
  const comparable = snapshot => snapshot.rows.map(({symbol,state,direction,reasons})=>
    [symbol,state,direction??null,[...reasons].sort()]).sort((a,b)=>a[0].localeCompare(b[0]));
  const ready = async read => {
    while(clock()<target+260000){
      try{return await read();}
      catch(error){
        if(!['SHADOW_MARKET_UNAVAILABLE','TICKER_HANDOFF_UNAVAILABLE'].includes(error.message))throw error;
      }
      await wait(3000);
    }
    throw Error('M30_HANDOFF_TIMEOUT');
  };
  let freshMetadata;
  const producer=createM30ShadowProducer({directory:scratch,clock,pace:async()=>{},requireWebSocketFinal:true,
    sourceLabel:'SENTINEL_PUBLIC_HANDOFF_WS_M30',
    admit:async()=>{
      if(!freshMetadata||cutoff(clock(),M30)!==target)throw Error('M30_SHADOW_NOT_ADMITTED');
    },
    transport:{async get(path,query){
      const closeAt=iso(target);
      if(path==='/fapi/v1/exchangeInfo')return {status:200,json:async()=>freshMetadata.data};
      if(path==='/fapi/v1/depth'){
        const book=await ready(()=>market({kind:'depth',symbol:query.symbol,closeAt}));
        received.depth.set(query.symbol,Date.parse(book.receivedAt)-target);
        return {status:200,json:async()=>book.data};
      }
      if(path==='/fapi/v1/ticker/24hr'){
        const batch=await ready(()=>ticker(closeAt));
        received.ticker=Date.parse(batch.receivedAt)-target;
        return {status:200,json:async()=>batch.rows};
      }
      throw Error('M30_UNEXPECTED_MARKET_DISPATCH');
    }}});
  try {
    let next=0, missing=0;
    await Promise.all(Array.from({length:8},async()=>{
      while(next<list.length && clock()<target-10000){
        const symbol=list[next++];
        try {
          if(!producer.seed(await market({kind:'m30History',symbol,closeAt:iso(prior)})))missing++;
        } catch {missing++;}
      }
    }));
    if(missing||next!==list.length)throw Error('M30_HISTORY_GAP');
    await checkRoute();
    if(clock()>=target)throw Error('M30_SUBSCRIPTION_LATE');
    const frames=await closeFrames(list,target,producer,{clock,wait,openSocket});
    freshMetadata=await ready(()=>market({kind:'exchangeInfo',closeAt:iso(target)}));
    if(JSON.stringify(universe(freshMetadata.data))!==JSON.stringify(list))throw Error('M30_UNIVERSE_CHANGED');
    received.metadata=Date.parse(freshMetadata.receivedAt)-target;
    const snapshot=await producer.run(target);
    if(!['SUCCESS_WITH_CANDIDATES','SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(snapshot.result.status))
      throw Error('M30_PRODUCER_INCOMPLETE');
    let reference;
    while(clock()<target+280000){
      const state=await readReference();
      if(state.source==='BINANCE_USDM_PUBLIC_REST'&&state.mode==='LIVE_DEV_PUBLIC'&&
          state.preflight?.status==='PASS'&&state.lastRound?.closeAt===iso(target)&&state.health==='VALID_DATA'&&
          state.lastRound.terminalState==='COMPLETED'){reference=state;break;}
      await wait(5000);
    }
    if(!reference)throw Error('M30_REFERENCE_UNAVAILABLE');
    const actual=comparable(snapshot.state), expected=comparable(reference);
    const evaluated=snapshot.state.lastRound?.evaluatedCount;
    const match=evaluated===list.length&&reference.lastRound.evaluatedCount===evaluated&&
      actual.length===list.length&&JSON.stringify(actual)===JSON.stringify(expected);
    report({event:'SHADOW_PRODUCER_FINISHED',closeAt:snapshot.closeAt,evaluated,
      frames:frames.size,comparison:match?'MATCH':'MISMATCH',
      closeToLastWsMs:Math.max(...frames.values())-target,
      closeToMetadataMs:received.metadata,closeToTickerMs:received.ticker,
      closeToLastDepthMs:received.depth.size?Math.max(...received.depth.values()):null,
      ...snapshot.latencyMs});
    return match?'CURRENT':'DEGRADED';
  } finally {await rm(scratch,{recursive:true,force:true});}
}
