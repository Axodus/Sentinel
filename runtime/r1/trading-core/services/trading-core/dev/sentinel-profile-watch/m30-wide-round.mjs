import { collectM30Screen } from './m30-closed-candle-collector.mjs';
import { parameters } from '../../scripts/asset-selection-offline.mjs';
export const WIDE_M30 = 'M30_VOLUME_UNIVERSE_DEV_V2';
export const WIDE_M30_LIMITS = Object.freeze({requests:2002,durationMs:600000,shortlist:1000,closedM30Candles:50,retries:0});
const THRESHOLDS = Object.freeze({minAbsLogMove:.01,minDirectionEfficiency:.55,minRecentQuoteVolumeRatio:1.2});
const depthMetrics = (x) => {
  const side = (levels) => Array.isArray(levels) && levels.length && levels.every(level =>
    Array.isArray(level) && level.slice(0,2).length===2 && level.slice(0,2).every(v=>Number.isFinite(Number(v)) && Number(v)>0))
    ? levels.reduce((sum,[price,qty])=>sum+Number(price)*Number(qty),0) : NaN;
  const bid=Number(x?.bids?.[0]?.[0]), ask=Number(x?.asks?.[0]?.[0]);
  return {spreadBps: ask>bid&&bid>0 ? 20000*(ask-bid)/(ask+bid) : NaN,
    depthNotional:Math.min(side(x?.bids),side(x?.asks))};
};
export async function wideM30Rows({symbols,closeAt,readKlines,readBook,now,signal}) {
  const out=await collectM30Screen({symbols,closeAtMs:closeAt,thresholds:THRESHOLDS,readKlines,signal});
  if(out.status!=='SCREENED') throw new Error(out.status);
  const rows=out.rows.map(r=>({...r,wideChecks:r.checks,closedCandleCloseTime:r.passed>0||r.checks.CANDLE_QUALITY!==null ? closeAt-1 : null,
    reasons:r.state==='STALE'?['data:not-collected']:r.movementEvidence?.windowVolumeOk===false ? ['liquidity:window-filter-failed'] :
    r.passed===0?['watch:no-current-checks-validated']:['watch:awaiting-confirmation']}));
  const ready=rows.filter(r=>r.passed===3&&r.movementEvidence?.windowVolumeOk===true);
  let idx=0, failure=null;
  await Promise.all(Array.from({length:Math.min(4,ready.length)},async()=>{
    while (!failure && !signal?.aborted && idx<ready.length) {
      const row=ready[idx++];
      try {
        const b=await readBook(row.symbol);
        const hasE=b!=null&&Object.hasOwn(b,'E'), hasT=b!=null&&Object.hasOwn(b,'T');
        if ((hasE&&!Number.isSafeInteger(b.E))||(hasT&&!Number.isSafeInteger(b.T))||
          (hasE&&hasT&&Math.abs(b.E-b.T)>parameters.maximumDataAgeMs)) continue;
        const t=hasE?b.E:b?.T;
        const m=depthMetrics(b);
        if(!Number.isSafeInteger(t)||t>now()||now()-t>parameters.maximumDataAgeMs
          || !Number.isFinite(m.spreadBps) || !Number.isFinite(m.depthNotional)) continue;
        row.bookTime=t;
        Object.assign(row,m);
        const pass=m.spreadBps<=parameters.maximumSpreadBps && m.depthNotional>=parameters.minimumDepthNotional;
        row.hardFilters=pass?'PASS':'FAIL';
        if(!pass) row.reasons=['book:spread-or-depth-filter-failed'];
      } catch(e) {failure=e;}
    }
  }));
  if(failure||signal?.aborted) throw failure??new Error('M30_COLLECTION_CANCELED');
  for(const row of ready) {
    if(row.hardFilters==='PASS'&&now()-row.bookTime>parameters.maximumDataAgeMs) row.hardFilters='PENDING';
    if(row.hardFilters==='PENDING') row.reasons=['watch:book-confirmation-pending'];
  }
  return rows;
}
