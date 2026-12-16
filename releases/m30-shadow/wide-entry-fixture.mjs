// Offline preloader for the packaged observer. Only clock and I/O are substituted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';

const scenario=process.env.SHADOW_SCENARIO;
const target=1800000000000, step=1800000, iso=t=>new Date(t).toISOString();
let now=target-180000, active;
Date.now=()=>now;
const symbols=Array.from({length:517},(_,i)=>'FIX'+String(i).padStart(3,'0')+'USDT');
const metadata={symbols:symbols.map(symbol=>({symbol,baseAsset:symbol.slice(0,-4),
  quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}))};
const tickers=symbols.map(symbol=>({symbol,quoteVolume:'100000000'}));
const book={E:target+100,bids:[['100','1000']],asks:[['100.01','1000']]};
function candle(end,symbol){
  const i=20+(end-target)/step,c=100+i*.5,q=100000*1.12**i;
  const nearWickLimit=scenario==='history'&&symbol===symbols[0];
  const high=nearWickLimit ? c+(end===target?40:.35) : c+.02;
  const low=nearWickLimit ? c-.76 : c-.42;
  return [end-step,String(c-.4),String(high),String(low),String(c),'1000',end-1,String(q),10,'500',String(q/2)];
}
const history=(end,symbol)=>Array.from({length:12},(_,i)=>candle(end-(11-i)*step,symbol));
const frame=symbol=>{
  const [t,o,h,l,c,v,T,q,n,V,Q]=candle(target,symbol);
  return JSON.stringify({stream:symbol.toLowerCase()+'@kline_30m',
    data:{e:'kline',s:symbol,E:target+100,k:{s:symbol,i:'30m',x:true,t,o,h,l,c,v,T,q,n,V,Q}}});
};
dns.lookup=async()=>[{address:'8.8.8.8'}];
timers.setTimeout=async ms=>{
  now+=ms;
  if(!active||now<target||active.sent)return;
  active.sent=true;
  const end=now;now=target+100;
  assert.deepEqual(active.subscriptions,symbols.map(s=>s.toLowerCase()+'@kline_30m'));
  if(scenario==='disconnect'){active.onclose();now=end;return;}
  for(const symbol of (scenario==='gap'?symbols.slice(1):symbols))active.onmessage({data:frame(symbol)});
  now=end;
};
syncBuiltinESMExports();
globalThis.WebSocket=class {
  constructor(url){
    assert.equal(url,'wss://fstream.binance.com/market/stream');
    this.subscriptions=[];
    active=this;
    queueMicrotask(()=>this.onopen());
  }
  send(raw){const request=JSON.parse(raw);assert.equal(request.method,'SUBSCRIBE');this.subscriptions.push(...request.params);}
  close(){active=null;}
};
let reference;
globalThis.fetch=async raw=>{
  const url=new URL(raw);
  assert.equal(url.origin,'http://127.0.0.1:4177');
  let data;
  const {searchParams:p}=url, closeAt=p.get('closeAt');
  if(url.pathname==='/api/shadow-market'){
    const kind=p.get('kind'), symbol=p.get('symbol'), close=Date.parse(closeAt);
    assert.ok([target-step,target].includes(close));
    if(kind==='exchangeInfo') data={kind,symbol,closeAt,receivedAt:iso(close+25),data:metadata};
    else if(kind==='depth'){
      assert.equal(close,target); assert.ok(symbols.includes(symbol));
      data={kind,symbol,closeAt,receivedAt:iso(target+120),data:book};
    }else{
      assert.equal(kind,'m30History'); assert.equal(close,target-step); assert.ok(symbols.includes(symbol));
      data={kind,symbol,closeAt,receivedAt:iso(close+50),data:history(close,symbol).map(row=>row.slice(0,8))};
    }
  }else if(url.pathname==='/api/shadow-ticker'){
    assert.equal(closeAt,iso(target));
    data={closeAt,receivedAt:iso(target+40),rows:tickers,
      digest:createHash('sha256').update(JSON.stringify(tickers)).digest('hex')};
  }else{
    assert.equal(url.pathname,'/api/shadow-round');
    assert.equal(closeAt,iso(target));
    if(!reference){
      try {
      const roots=(await readdir(tmpdir())).filter(name=>name.startsWith('sentinel-wide-'));
      assert.equal(roots.length,1);
      const first=JSON.parse(await readFile(join(tmpdir(),roots[0],'snapshot.json'),'utf8'));
      assert.equal(first.closeAt,iso(target));
      const {createM30ShadowProducer}=await import(pathToFileURL(join(dirname(process.argv[1]),'m30-shadow-producer.mjs')));
      const scratch=await mkdtemp(join(tmpdir(),'baseline-fixture-'));
      try {
        const historicalSymbol='HISTORYUSDT';
        const baseline=createM30ShadowProducer({directory:scratch,clock:()=>now,pace:async()=>{},admit:async()=>{},
          transport:{async get(path,query){
            const previous=now<target;
            const body=path.endsWith('/exchangeInfo')?{symbols:previous?[...metadata.symbols,
              {symbol:historicalSymbol,baseAsset:'HISTORY',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]:metadata.symbols}
              :path.endsWith('/24hr')?tickers:path.endsWith('/depth')?{...book,E:previous?now:book.E}
              :history(query.endTime+1,query.symbol);
            return {status:200,json:async()=>body};
          }}});
        if(scenario==='history'){
          const end=now;
          now=target-step+15000;
          const prior=await baseline.run(target-step);
          assert.equal(prior.state.rows.find(row=>row.symbol===symbols[0]).state,'ELIGIBLE');
          assert.equal(prior.state.rows.find(row=>row.symbol===historicalSymbol).state,'ELIGIBLE');
          now=end;
        }
        const result=await baseline.run(target);
        if(scenario==='history'){
          const baselinePair=result.state.rows.find(row=>row.symbol===symbols[0]);
          const shadowPair=first.state.rows.find(row=>row.symbol===symbols[0]);
          assert.equal(baselinePair.softChecks.CANDLE_QUALITY.status,'REGRESSED');
          assert.equal(shadowPair.softChecks.CANDLE_QUALITY.status,'FAILED');
          assert.equal(result.state.rows.find(row=>row.symbol===historicalSymbol).state,'STALE');
          assert.equal(first.state.rows.some(row=>row.symbol===historicalSymbol),false);
          const tuple=rows=>rows.map(({symbol,state,direction,reasons})=>[symbol,state,direction,reasons]);
          assert.notDeepEqual(tuple(first.state.rows),tuple(result.state.rows));
          console.log(JSON.stringify({event:'FIXTURE_HISTORY_DIVERGED',previouslyEligible:true,
            regression:true,historicalSymbol:true}));
        }
        reference=result.roundProof;
        if(scenario==='mismatch')reference={...reference,digest:'0'.repeat(64)};
      }finally{await rm(scratch,{recursive:true,force:true});}
      } catch(error) { console.log(JSON.stringify({event:'FIXTURE_ASSERTION', error:error.message})); throw error; }
    }
    data=reference;
  }
  return {ok:true,status:200,json:async()=>structuredClone(data)};
};
