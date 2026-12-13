// In-process tap. One successful receipt and the currently published read model
// must agree. Never return the private binding, the receipt or the raw response.
import { M30, cutoff, iso, symbolOK } from './bars.mjs';
import { acceptM30, snapshotKey } from './m30-evidence.mjs';

export const schema='COMPASS_ROLLOVER_SHADOW_V1';
let latest;
export function commitCapture(capture,result,receipt){
  latest=undefined;
  try { latest=capture.finish(result,receipt); }
  catch { /* The observer cannot fail the Sentinel round. */ }
}

export function projectSeed(state,evidence,now,liveSource,source=latest){
  const r=state.lastRound;
  const idle={schema,status:'UNAVAILABLE'};
  if(state.mode!=='RECORDED_R1M3' || state.source!=='RECORDED_BINANCE_USDM_PUBLIC' ||
     state.health!=='VALID_DATA'||r?.terminalState!=='COMPLETED' || r.closeAt!==iso(cutoff(now,M30)) ||
     !(Date.parse(r.closeAt)<=Date.parse(r.collectedAt)&&Date.parse(r.collectedAt)<=Date.parse(r.finishedAt)&&
       Date.parse(r.finishedAt)<=now))return idle;
  const eligible=state.rows.filter(row=>row.state==='ELIGIBLE'&&!row.skipped&&row.lastObservedAt===r.closeAt);
  if(eligible.length>42)return {...idle,status:'COHORT_TOO_LARGE'};
  const rows=eligible.filter(x=>symbolOK(x.symbol)&&['LONG','SHORT'].includes(x.direction))
    .map(({symbol,direction})=>({symbol,direction,state:'ELIGIBLE',lastObservedAt:r.closeAt,skipped:false}));
  const bound=source && {...state,m30SnapshotId:source.state.m30SnapshotId};
  const matches=bound && snapshotKey(bound)===snapshotKey(source.state) &&
    liveSource===(source.state.synthetic?"SIMULATED_PUBLIC_REST":"BINANCE_USDM_PUBLIC_REST");
  const rest={},m30={};
  for(const {symbol} of rows){
    const item=evidence[symbol];
    if(item?.m5 && item.m30)rest[symbol]={m5:item.m5,m30:item.m30};
    if(matches && source.handoff.has(symbol)){
      try {
        const {snapshotKey:_,...bar}=acceptM30(source.handoff.get(symbol),symbol,bound,now);
        m30[symbol]=bar;
      }catch{ /* Omit unusable evidence. */ }
    }
  }
  const {closeAt,collectedAt,finishedAt,terminalState}=r;
  return {schema,liveSource,status:'READY',eligible:eligible.length,rows,lastRound:{closeAt,collectedAt,finishedAt,terminalState},
    rest,m30,asOf:iso(now)};
}
