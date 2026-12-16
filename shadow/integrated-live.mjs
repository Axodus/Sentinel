// Disposable, bounded shadow session. The caller owns the scoped REST broker;
// this module never opens an unmetered HTTP route or reads a private journal.
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {M5,M30,cutoff,iso,barCache,windowOK,finalFrame,m30SymbolOK} from './bars.mjs';
import {createM30ShadowProducer} from './m30-shadow-producer.mjs';
import {shadow} from './engine.mjs';
import {dashboard} from './server.mjs';
import {webSocketTransport} from './websocket.mjs';
import {createPartialDepth} from './ws-depth.mjs';
import {seedDisposableStore} from './prior-state.mjs';
import {snapshotKey} from './m30-evidence.mjs';
import {ProfileWatchStore} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs';

const MARKET_STREAM='wss://fstream.binance.com/market/stream?streams=';
const PUBLIC_STREAM='wss://fstream.binance.com/public/stream?streams=';
const SHARD_SIZE=400;
const ENDPOINTS=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr',
  '/fapi/v1/depth','/fapi/v1/klines']);
export function fixedPublicSocket(streams) {
  if(!Array.isArray(streams)||!streams.length||streams.length>SHARD_SIZE||
    streams.some(s=>!/^[a-z0-9]{1,20}usdt@kline_(?:5m|30m)$/.test(s)))
    throw Error('SHADOW_STREAM_SCOPE_INVALID');
  if(typeof globalThis.WebSocket!=='function')throw Error('SHADOW_WEBSOCKET_UNAVAILABLE');
  return new WebSocket(MARKET_STREAM+streams.join('/'));
}
export function fixedDepthSocket(streams) {
  if(!Array.isArray(streams)||!streams.length||streams.length>SHARD_SIZE||
    streams.some(s=>!/^[a-z0-9]{1,20}usdt@depth20@500ms$/.test(s)))
    throw Error('SHADOW_DEPTH_SCOPE_INVALID');
  if(typeof globalThis.WebSocket!=='function')throw Error('SHADOW_WEBSOCKET_UNAVAILABLE');
  return new WebSocket(PUBLIC_STREAM+streams.join('/'));
}

export function shardedSocketTransport(openSocket) {
  return {connect(streams,handlers){
    if(!Array.isArray(streams)||!streams.length||streams.length>2000||
       new Set(streams).size!==streams.length)throw Error('SHADOW_STREAM_SCOPE_INVALID');
    const links=[],count=Math.ceil(streams.length/SHARD_SIZE);
    let opened=0,closed=false;
    for(let i=0;i<streams.length;i+=SHARD_SIZE){
      const link=webSocketTransport(openSocket).connect(streams.slice(i,i+SHARD_SIZE),{
        open(){if(!closed&&++opened===count)handlers.open();},
        close(){if(!closed){opened=Math.max(0,opened-1);handlers.close();}},
        message(raw){if(!closed&&opened===count)return handlers.message(raw);}
      });
      links.push(link);
    }
    return {close(){closed=true;links.forEach(link=>link.close());}};
  }};
}

export async function createIntegratedLive({directory,clock=Date.now,authority,transport,
  openSocket=fixedPublicSocket,openDepthSocket=fixedDepthSocket,
  loadWindow,priority=()=>false,evaluate,pace=async()=>{},
  durationMs=3_600_000,port=0}={}) {
  if(!directory?.startsWith('/')||typeof authority!=='function'||typeof transport?.get!=='function'||
    typeof loadWindow!=='function'||typeof evaluate!=='function'||typeof priority!=='function'||
    !Number.isSafeInteger(durationMs)||durationMs<1||durationMs>3_600_000)
    throw Error('SHADOW_SESSION_CONFIG_INVALID');
  const started=clock(),expires=started+durationMs;
  const admitted=async()=>{
    if(clock()>=expires||priority()||await authority()!==true)throw Error('SHADOW_AUTHORITY_UNAVAILABLE');
  };
  const brokerGet=async(path,query,timeout,signal)=>{
    await admitted();
    if(!ENDPOINTS.has(path)||signal?.aborted)throw Error('SHADOW_ENDPOINT_DENIED');
    const response=await transport.get(path,query,timeout,signal);
    await admitted();
    if(signal?.aborted)throw Error('SHADOW_AUTHORITY_UNAVAILABLE');
    return response;
  };
  await admitted();
  await mkdir(directory,{recursive:true,mode:0o700});
  const cachePath=join(directory,'bars');
  await mkdir(cachePath,{mode:0o700});
  const cache=await barCache(cachePath,clock,'LIVE_PUBLIC_SHADOW');
  const producer=createM30ShadowProducer({directory:join(directory,'sentinel'),transport:{
    async get(path,query,timeout,signal){await admitted();
      if(path==='/fapi/v1/depth')return {status:200,json:async()=>depth.read(query.symbol,cutoff(clock(),M30))};
      return brokerGet(path,query,timeout,signal);}
  },admit:admitted,clock,pace,requireWebSocketFinal:true,sourceLabel:'BINANCE_USDM_PUBLIC_REST'});
  let app,server,session,depth,depthToken,closed=false,runJob=null,lastClose=0,revision=0,expiryTimer;
  const m5Windows=new Map(),m5Jobs=new Map(),m30Windows=new Map(),m30Jobs=new Map(),
    receivedM30=new Map(),cacheErrors=new Set();
  const state=()=>({...(app?.view()??{status:'UNKNOWN',results:[]}),
    sentinel:session?.sentinel??null,depth:session?.depthStatus??'UNAVAILABLE',revision});
  const publish=()=>{revision++;server?.publish(state());};
  const socket=shardedSocketTransport(openSocket);
  app=shadow({clock,socket,cache,priority,mode:'LIVE_DEV_PUBLIC',evaluate,
    // Every REST repair goes through the same scoped broker and authority.
    brokeredGet:brokerGet,
    publish});
  server=await dashboard(state,port);
  const stop=async()=>{
    if(closed)return;closed=true;clearTimeout(expiryTimer);
    session?.link?.close();session?.depthLinks?.forEach(link=>link.close());depth?.close(depthToken);
    await runJob?.catch(()=>{});await app.close();await server.close();
  };
  expiryTimer=setTimeout(()=>void stop().catch(()=>{}),durationMs);
  expiryTimer.unref?.();
  async function start({symbols,closeAt,priorState=null}={}) {
    await admitted();
    if(session)throw Error('SHADOW_SESSION_ALREADY_STARTED');
    const close=Date.parse(closeAt);
    if(!Array.isArray(symbols)||!symbols.length||symbols.length>1000||
      new Set(symbols).size!==symbols.length||!symbols.every(m30SymbolOK)||
      !Number.isSafeInteger(close)||close%M30||close!==cutoff(clock(),M30))
      throw Error('SHADOW_UNIVERSE_INVALID');
    // A complete historical window is mandatory. Its arrival time is supplied
    // by the authorized provider, never inferred from the exchange close.
    for(const symbol of symbols)for(const step of [M30,M5]) {
      await admitted();
      const rows=await loadWindow(symbol,step,close);
      windowOK(rows,step,clock());
      if(Date.parse(rows.at(-1).closeAt)!==cutoff(clock(),step))
        throw Error('SHADOW_HISTORY_NOT_CURRENT');
      await cache.save(symbol,step,rows);
      if(step===M5)m5Windows.set(symbol,rows);
      if(step===M30)m30Windows.set(symbol,rows);
      if(step===M30 && !producer.seed({symbol,closeAt,receivedAt:rows.at(-1).availableAt,
        data:rows.slice(-12).map(bar=>[Date.parse(bar.closeAt)-M30,String(bar.open),String(bar.high),
          String(bar.low),String(bar.close),String(bar.baseVolume),Date.parse(bar.closeAt)-1,
          String(bar.quoteVolume),0,'0','0'])}))throw Error('SHADOW_M30_HISTORY_INVALID');
    }
    // Only the minimal validated pre-close projection enters this store.
    if(priorState)await seedDisposableStore(new ProfileWatchStore(join(directory,'sentinel')),
      priorState,close+M30,'BINANCE_USDM_PUBLIC_REST');
    depth=createPartialDepth({symbols,clock,intervalMs:500});depthToken=depth.open();
    session={symbols:new Set(symbols),sentinel:null,depthStatus:'WARMING',depthLinks:[]};
    for(let i=0;i<depth.streams.length;i+=SHARD_SIZE){
      const link=openDepthSocket(depth.streams.slice(i,i+SHARD_SIZE));
      link.onmessage=event=>{if(!closed){
        const ok=depth.receive(depthToken,event.data);
        session.depthStatus=ok?'RECEIVED':'INCOMPLETE';publish();}};
      link.onclose=()=>{session.depthStatus='DISCONNECTED';publish();};
      session.depthLinks.push(link);
    }
    const streams=[...symbols.flatMap(s=>[s.toLowerCase()+'@kline_30m',s.toLowerCase()+'@kline_5m'])];
    session.link=socket.connect(streams,{open(){publish();},close(){publish();},message(raw){
      if(closed)return;
      let frame;
      let step=M30;
      try{if((JSON.parse(raw).data??JSON.parse(raw)).k?.i==='5m')step=M5;
        frame=finalFrame(raw,clock(),step);}catch{return;}
      const end=Date.parse(frame.bar.closeAt);
      if(!session.symbols.has(frame.symbol))return;
      if(step===M5){
        const previous=m5Windows.get(frame.symbol);
        if(previous?.length===96 && end===Date.parse(previous.at(-1).closeAt)+M5){
          const updated=[...previous.slice(1),frame.bar];
          m5Windows.set(frame.symbol,updated);
          const job=(m5Jobs.get(frame.symbol)??Promise.resolve()).then(()=>cache.save(frame.symbol,M5,updated));
          m5Jobs.set(frame.symbol,job.catch(()=>{cacheErrors.add(frame.symbol);
            session.depthStatus='EVIDENCE_ERROR';publish();}));
        }
        return;
      }
      if(end<=lastClose||end!==cutoff(clock(),M30))return;
      if(producer.receive(raw)){
        const previous=m30Windows.get(frame.symbol);
        if(previous?.length===96 && end===Date.parse(previous.at(-1).closeAt)+M30){
          const updated=[...previous.slice(1),frame.bar];
          m30Windows.set(frame.symbol,updated);
          const job=(m30Jobs.get(frame.symbol)??Promise.resolve()).then(()=>cache.save(frame.symbol,M30,updated));
          m30Jobs.set(frame.symbol,job.catch(()=>{cacheErrors.add(frame.symbol);
            session.depthStatus='EVIDENCE_ERROR';publish();}));
        }
        if(!receivedM30.has(end))receivedM30.set(end,new Set());
        receivedM30.get(end).add(frame.symbol);
        if(receivedM30.get(end).size===session.symbols.size)
          void run(end).catch(()=>{session.depthStatus='M30_UNAVAILABLE';publish();});
      }
    }});
    publish();
    return {url:server.url+'/app',closeAt};
  }
  async function run(close) {
    if(runJob)return runJob;
    runJob=(async()=>{
      await admitted();
      if(closed||close<=lastClose||close!==cutoff(clock(),M30))return null;
      for(const symbol of session.symbols)depth.read(symbol,close);
      await Promise.all([...m5Jobs.values(),...m30Jobs.values()]);
      if(cacheErrors.size)throw Error('SHADOW_CACHE_UNAVAILABLE');
      if([...session.symbols].some(symbol=>Date.parse(m5Windows.get(symbol)?.at(-1)?.closeAt)!==close))
        throw Error('SHADOW_M5_WARMUP_INCOMPLETE');
      if([...session.symbols].some(symbol=>Date.parse(m30Windows.get(symbol)?.at(-1)?.closeAt)!==close))
        throw Error('SHADOW_M30_WINDOW_INCOMPLETE');
      // No current ticker, exchange metadata or depth means no publication.
      // The transport must enforce typed endpoints and the shared meter.
      const snapshot=await producer.run(close);
      await admitted();
      if(snapshot.state.health!=='VALID_DATA'||!snapshot.roundProof)
        throw Error('SHADOW_M30_INCONCLUSIVE');
      const r=snapshot.state.lastRound;
      const current={...snapshot.state,synthetic:false,mode:'LIVE_DEV_PUBLIC',
        source:'BINANCE_USDM_PUBLIC_REST',preflight:{status:'PASS'},
        lastRound:{...r,terminalState:'COMPLETED',collectedAt:snapshot.finishedAt,
          finishedAt:snapshot.finishedAt}};
      lastClose=close;
      for(const at of receivedM30.keys())if(at<=close)receivedM30.delete(at);
      session.sentinel={closeAt:iso(close),snapshotAt:snapshot.finishedAt,
        fingerprint:snapshotKey(current),roundDigest:snapshot.roundProof.digest,
        evaluated:r.evaluatedCount};
      await app.update(current);
      publish();
      return session.sentinel;
    })();
    try{return await runJob;}finally{runJob=null;}
  }
  return {start,run,view:state,url:server.url+'/app',stop,
    receiveDepth(raw){if(!depth||closed)return false;const ok=depth.receive(depthToken,raw);
      session.depthStatus=ok?'RECEIVED':'INCOMPLETE';publish();return ok;},
    async reconcile(){await admitted();return app.repair();}};
}
