// Read-only comparison on one matching close. No market adapter, eligibility or execution policy.
import { M5, M30, cutoff, check, iso, symbolOK, finalFrame, windowOK } from './bars.mjs';
import { schema } from './feed.mjs';
import { projectCompass } from '../../../compass/bridge.mjs';

const quantiles=values=>{
  const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return {count:v.length,p50:v[Math.ceil(.5*v.length)-1]??null,
    p95:v[Math.ceil(.95*v.length)-1]??null,max:v.at(-1)??null};
};
const sameBars=(a,b)=>['m30','m5'].every(k=>a[k].every((row,i)=>
  ['closeAt','open','high','low','close','baseVolume','quoteVolume',...(k==='m5'?['takerBuyQuoteVolume']:[])]
    .every(field=>row[field]===b[k][i][field])));
const valid=(seed,close,now)=>seed?.schema===schema && seed.status==='READY' &&
  seed.lastRound.terminalState==='COMPLETED' && seed.lastRound.closeAt===iso(close) &&
  cutoff(now,M30)===close && Date.parse(seed.lastRound.collectedAt)>=close &&
  Date.parse(seed.lastRound.collectedAt)<=Date.parse(seed.lastRound.finishedAt) &&
  Date.parse(seed.lastRound.finishedAt)<=Date.parse(seed.asOf) && Date.parse(seed.asOf)<=now &&
  now-Date.parse(seed.asOf)<5000 && Number.isSafeInteger(seed.eligible) && seed.eligible<=42 &&
  Array.isArray(seed.rows) && seed.rows.length<=seed.eligible &&
  new Set(seed.rows.map(r=>r.symbol)).size===seed.rows.length &&
  seed.rows.every(r=>symbolOK(r.symbol)&&r.state==='ELIGIBLE'&&!r.skipped&&r.lastObservedAt===iso(close)&&
    ['LONG','SHORT'].includes(r.direction));

function history(data,step,at,now) {
  const rows=windowOK(data,step,now);
  check(Date.parse(rows.at(-1).closeAt)===at);
  return rows.slice(1);
}
export function comparison(target,clock,evaluate){
  const warm=new Map(), finals=new Map();
  let selected, observedId;
  const active=()=>clock()>=target&&clock()<target+M5;
  function prime(seed){
    check(!selected && valid(seed,target-M30,clock()));
    const watch=Array.isArray(seed.watchRows) ? seed.watchRows : [];
    check(watch.length<=42 && new Set(watch.map(r=>r.symbol)).size===watch.length &&
      watch.every(r=>symbolOK(r.symbol)&&r.status==='READY'&&!seed.rows.some(x=>x.symbol===r.symbol)));
    const symbols=[...seed.rows.map(r=>r.symbol),...watch.map(r=>r.symbol)];
    for(const symbol of warm.keys())if(!symbols.includes(symbol))warm.delete(symbol);
    for(const symbol of symbols){
      const data=seed.rest[symbol] ?? watch.find(r=>r.symbol===symbol);
      if(!data)continue;
      try{
        warm.set(symbol,{m30:history(data.m30,M30,target-M30,clock()),
          m5:history(data.m5,M5,target-M5,clock())});
      }catch{ warm.delete(symbol); }
    }
    return {selected:symbols.length,warmed:warm.size};
  }
  function streams(seed){
    prime(seed);
    selected=new Set([...seed.rows.map(r=>r.symbol),...(seed.watchRows??[]).map(r=>r.symbol)]);
    check(selected.size>0);
    return [...selected].map(s=>s.toLowerCase()+'@kline_5m').join('/');
  }
  function receive(raw){
    const at=clock();
    if(at<target||at>target+15000)return;
    try {
      const {symbol,bar}=finalFrame(raw,at);
      if(selected.has(symbol)&&bar.closeAt===iso(target)&&!finals.has(symbol))finals.set(symbol,bar);
    }catch{ /* Ignore open, foreign or invalid frames. No substitute timestamp. */ }
  }
  async function compare(seed){
    check(active() && valid(seed,target,clock()));
    const id=JSON.stringify([seed.lastRound,seed.rows]);
    if(!observedId)observedId=id;
    check(observedId===id);
    const now=clock(), deadline=iso(target+M5);
    const rows=[];
    const decide=async(row,data)=>{
      const state={source:'BINANCE_USDM_PUBLIC_REST',mode:'LIVE_DEV_PUBLIC',preflight:{status:'PASS'},
        health:'VALID_DATA',lastRound:seed.lastRound,rows:[row]};
      const decision=await projectCompass(state,{now,evaluate,evidenceBySymbol:{[row.symbol]:{
        ...data,evidenceDeadlineAt:deadline,evidenceRef:'shadow:'+row.symbol+':'+target}}});
      const result=decision.results[0];
      check(result?.m5CloseAt===iso(target)&&Date.parse(result.expiresAt)>clock());
      return result;
    };
    for(const row of seed.rows){
      const {symbol}=row, m5=finals.get(symbol), m30=seed.m30[symbol], rest=seed.rest[symbol];
      const out={symbol,side:row.direction,state:'UNKNOWN',comparison:'UNAVAILABLE'};
      rows.push(out);
      if(!selected.has(symbol)){out.reason='NEW_ELIGIBLE';continue;}
      if(!m5){out.reason='MISSING_M5_FINAL';continue;}
      if(!m30){out.reason='NO_BOUND_M30';continue;}
      try{
        check(m30.availabilityBasis==='SENTINEL_RECEIVED_AT' && m30.closeAt===iso(target) &&
          Date.parse(m30.availableAt)<=Date.parse(seed.lastRound.collectedAt));
        const prior=warm.get(symbol);
        if(!prior && !rest){out.reason='WARMING';continue;}
        // Cold fallback may use only the 95 earlier bars of an already metered REST window.
        const before=prior??{m5:historyCurrent(rest.m5,M5),m30:historyCurrent(rest.m30,M30)};
        function historyCurrent(data,step){history(data,step,target,now);return data.slice(0,-1);}
        const data={m5:windowOK([...before.m5,m5],M5,now),m30:windowOK([...before.m30,m30],M30,now)};
        const result=await decide(row,data);
        Object.assign(out,{state:result.state,reasons:result.reasons,seed:prior?'WARM':'REST_HISTORY',
          m30Receipt:m30.availableAt,m5Receipt:m5.availableAt,expiresAt:result.expiresAt,
          computationAt:iso(clock())});
        if(rest && result.state!=='UNKNOWN'){
          if(!sameBars(data,rest)){out.comparison='DIFFERENT_INPUT';continue;}
          const ref=await decide(row,rest);
          if(ref.state!=='UNKNOWN')out.comparison=ref.state===result.state &&
            JSON.stringify(ref.reasons)===JSON.stringify(result.reasons)?'MATCH':'MISMATCH';
        }
      }catch{out.reason='INVALID_OR_EXPIRED_EVIDENCE';out.state='UNKNOWN';}
    }
    check(active());
    const classified=rows.filter(r=>r.state!=='UNKNOWN');
    const matched=rows.filter(r=>r.comparison==='MATCH').length;
    const available=Date.parse(seed.lastRound.finishedAt);
    return {mode:'SHADOW_ONLY',closeAt:iso(target),asOf:iso(clock()),validUntil:deadline,
      status:classified.length===seed.eligible&&matched===seed.eligible&&matched>0?'CURRENT':'DEGRADED',
      eligible:seed.eligible,subscribed:selected.size,received:finals.size,classified:classified.length,
      unsupported:seed.eligible-rows.length,matched,additionalRest:0,
      latencyMs:{closeToSnapshot:available-target,
        closeToM5Receipt:quantiles([...finals.values()].map(b=>Date.parse(b.availableAt)-target)),
        closeToM30Receipt:quantiles(classified.map(r=>Date.parse(r.m30Receipt)-target)),
        m5ReceiptToReport:quantiles(classified.map(r=>clock()-Date.parse(r.m5Receipt))),
        snapshotToReport:clock()-available,closeToReport:clock()-target},rows};
  }
  return {prime,streams,receive,compare};
}
