// Local projection of already collected shadow evidence; no network or private store.
import {M5,M30,cutoff,symbolOK,windowOK} from './bars.mjs';
export function watchEvidence(state,cache,now){
 const close=state?.lastRound?.closeAt;
 if(!state||state.health!=='VALID_DATA'||Date.parse(close)!==cutoff(now,M30)||!Array.isArray(state.rows))return {status:'UNAVAILABLE',rows:[]};
 const rows=state.rows.filter(x=>x.state==='WATCH'&&!x.skipped&&x.lastObservedAt===close&&symbolOK(x.symbol));
 if(rows.length>42||new Set(rows.map(x=>x.symbol)).size!==rows.length)return {status:'COHORT_TOO_LARGE',rows:[]};
 return {status:'READY',rows:rows.map(({symbol})=>{
  const value=cache[symbol];try{const m5=windowOK(value?.m5,M5,now),m30=windowOK(value?.m30,M30,now);
   if(Date.parse(m5.at(-1).closeAt)!==cutoff(now,M5)||Date.parse(m30.at(-1).closeAt)!==cutoff(now,M30))throw Error();
   return {symbol,status:'READY',m5,m30};
  }catch{return {symbol,status:'INCOMPLETE'};}
 })};
}
