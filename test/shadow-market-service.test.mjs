import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {createShadowMarketCapture} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/shadow-market-capture.mjs';
import {startProfileWatchServer} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs';
import {createM30ShadowProducer} from '../shadow/m30-shadow-producer.mjs';
import {createShadowRunner} from '../shadow/m30-shadow-runner.mjs';
import {createDepthBook} from '../shadow/ws-depth.mjs';
import {marketHandoffReader} from '../shadow/market-handoff-client.mjs';
import {M30, iso} from '../shadow/bars.mjs';

test('live service read path feeds the wide producer before baseline publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'shadow-market-test-'));
  const target = 1_800_000_000_000;
  const symbols = Array.from({length:517},(_,i)=>`FIX${String(i+1).padStart(3,'0')}USDT`);
  let at = target + 50, authorized = true, baselineDone = false;
  const clock = () => at;
  const capture = createShadowMarketCapture(clock);
  const upstreamCalls = [], depthReads = new Map();
  const depthSnapshot={lastUpdateId:10,bids:Array.from({length:20},(_,i)=>[String(100-i),'1000']),
    asks:Array.from({length:20},(_,i)=>[String(100.01+i),'1000'])};
  const books=new Map(symbols.map(symbol=>[symbol,createDepthBook({symbol,clock})]));
  const sessions=new Map(symbols.map(symbol=>[symbol,books.get(symbol).open()]));
  for(const symbol of symbols)assert.equal(books.get(symbol).bootstrap(sessions.get(symbol),depthSnapshot),true);
  const candle = end => {
    const n = 12 + (end-target)/M30, c = 100+n*.5, q = 100000*1.12**n;
    return [end-M30,String(c-.4),String(c+.02),String(c-.42),String(c),'1000',
      end-1,String(q),10,'500',String(q/2)];
  };
  const tickers = symbols.map(symbol => ({symbol,quoteVolume:'100000000'}));
  let tickerReads = 0;
  let lastDepth;
  const seenDepth = new Promise(resolve => { lastDepth = resolve; });
  let resume;
  const barrier = new Promise(resolve => { resume = resolve; });
  const upstream = {async get(path, query) {
    upstreamCalls.push(path);
    let body;
    if(path.endsWith('/exchangeInfo')) body = {symbols:symbols.map(symbol => ({
      symbol,baseAsset:symbol.slice(0,-4),quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL',
    }))};
    else if (path.endsWith('/24hr')) body = tickers;
    else if (path.endsWith('/depth')) {
      body={...depthSnapshot,E:at,T:at};
      const symbol=query.symbol;
      assert.equal(books.get(symbol).receive(sessions.get(symbol),JSON.stringify({e:'depthUpdate',
        s:symbol,E:at,T:at,U:10,u:10,pu:9,b:[],a:[]})),true);
    }
    else if (path.endsWith('/klines')) body = Array.from({length:12},(_,i)=>candle(target-(11-i)*M30));
    else assert.fail(path);
    return {status:200,json:async()=>{at+=10;return body;}};
  }};
  const prior=target-M30;
  at=prior+20;
  const warm=capture.wrap({async get(){
    return {status:200,json:async()=>Array.from({length:12},(_,i)=>candle(prior-(11-i)*M30))};
  }},prior);
  const historyBySymbol=new Map();
  for(const symbol of symbols){
    await (await warm.get('/fapi/v1/klines',{symbol,interval:'30m',limit:12,endTime:prior-1})).json();
    historyBySymbol.set(symbol,capture.read({kind:'m30History',symbol,closeAt:iso(prior)}));
  }
  at=target+50;
  const tapped = capture.wrap(upstream,target);
  const baseline = createM30ShadowProducer({directory:join(root,'baseline'),clock,admit:async()=>{},
    pace:async()=>{},transport:{async get(path,query,timeout,signal) {
      const response = await tapped.get(path,query,timeout,signal);
      return {...response,async json(){
        const body=await response.json();
        if(path.endsWith('/depth') && query.symbol===symbols.at(-1)){lastDepth();await barrier;}
        return body;
      }};
    }}});
  const app = await startProfileWatchServer({port:0,clock,readModelPath:join(root,'unpublished.json'),
    liveController:{run:async()=>assert.fail('unexpected run'),preflight:async()=>({status:'PASS'}),
      async readShadowMarket(request) {
        if(!authorized)throw Error('SCOPE_REVOKED');
        return capture.read(request);
      }},publishLiveReceipt:async()=>assert.fail('unexpected publication')});
  const market=marketHandoffReader({port:Number(new URL(app.address).port),clock});
  const read = (kind,symbol=null,closeAt=iso(target)) => market({kind,symbol,closeAt});
  const unstarted = () => read('depth',symbols[0]);
  await assert.rejects(unstarted(),/UNAVAILABLE/);
  const ongoing=baseline.run(target).then(value=>{baselineDone=true;return value;});
  try {
    await Promise.race([seenDepth,ongoing.then(()=>assert.fail('depth fixture never reached'))]);
    assert.equal(baselineDone,false);
    const meta=await read('exchangeInfo');
    const depth=await Promise.all([symbols[0],symbols.at(-1)].map(symbol=>read('depth',symbol)));
    const history=await read('m30History',symbols[0]);
    assert.equal(history.data.length,12);
    assert.equal(history.data.at(-1)[6],target-1);
    assert.equal(Date.parse(meta.receivedAt)-target,60);
    assert.deepEqual(depth.map(book=>Date.parse(book.receivedAt)-target),[80+symbols.length*10,70+symbols.length*20]);
    await assert.rejects(read('depth','OTHERUSDT'),/UNAVAILABLE/);
    await assert.rejects(read('exchangeInfo',null,iso(target-M30)),/UNAVAILABLE/);
    const blocked={get:async()=>assert.fail('additional market dispatch')};
    const makeRunner = name => createShadowRunner({directory:join(root,name),transport:blocked,clock,
      pace:async()=>{},isSentinelActive:()=>!baselineDone,meterChannel:blocked,
      packageSha256:'a'.repeat(64),authorize:async()=>{if(!authorized)throw Error('SCOPE_REVOKED');},
      readScope:async()=>({version:'M30_SHADOW_PUBLIC_V1',enabled:authorized,packageSha256:'a'.repeat(64),
        notBefore:target,expiresAt:target+60_000,host:'fapi.binance.com',maxRequests:2002,
        endpoints:['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']}),
      readMarket:async request=>{assert.notEqual(request.kind,'depth');return market(request);},
      readDepth:(symbol,close)=>{depthReads.set(symbol,1+(depthReads.get(symbol)??0));return books.get(symbol).read(close);},
      readTicker:async()=>{tickerReads++;return {closeAt:iso(target),rows:tickers};}});
    const runner = makeRunner('shadow'), gap = makeRunner('gap');
    for(const symbol of symbols){
      assert.equal(runner.seed(historyBySymbol.get(symbol)),true);
      assert.equal(gap.seed(historyBySymbol.get(symbol)),true);
      const end=target;
      const [t,o,h,l,c,v,T,q,n,V,Q]=candle(end);
      const frame = JSON.stringify({stream:symbol.toLowerCase()+'@kline_30m',data:{e:'kline',s:symbol,E:end,
        k:{s:symbol,i:'30m',x:true,t,o,h,l,c,v,T,q,n,V,Q}}});
      assert.equal(runner.receive(frame),true);
      if (symbol!==symbols[0]) assert.equal(gap.receive(frame),true);
    }
    const shadow = await runner.run(target);
    assert.equal(shadow.result.status,'SUCCESS_WITH_CANDIDATES');
    assert.equal(shadow.latencyMs.closeToSnapshot,70+symbols.length*20);
    assert.equal(baselineDone,false);
    assert.equal(tickerReads,1);
    assert.equal(upstreamCalls.length,2+2*symbols.length);
    const incomplete=await gap.run(target);
    assert.equal(incomplete.result.status,'COLLECTION_FAILURE');
    assert.equal(upstreamCalls.length,2+2*symbols.length);
    resume();
    const reference = await ongoing;
    const rows = snapshot => snapshot.state.rows.map(({symbol,state,reasons})=>({symbol,state,reasons}));
    assert.deepEqual(rows(shadow),rows(reference));
    assert.equal(depthReads.size,517);
    assert.ok([...depthReads.values()].every(count=>count===1));
    assert.equal(rows(shadow).length,symbols.length);
    authorized=false;
    await assert.rejects(read('depth',symbols[0]),/UNAVAILABLE/);
    assert.equal(upstreamCalls.length,2+2*symbols.length);
  } finally {
    resume();
    await ongoing.catch(()=>{});
    await app.close();
    await rm(root,{recursive:true,force:true});
  }
});
