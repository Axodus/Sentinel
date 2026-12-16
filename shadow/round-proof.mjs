// Proof of current scanner observations, before ProfileWatch applies stored state.
import {createHash} from 'node:crypto';
const keys = ['PERSISTENT_MOVEMENT', 'CANDLE_QUALITY', 'TREND_ALIGNMENT'];

export function roundProof(result, closeAt) {
  const round = result?.history?.[0];
  const rows = round?.rows;
  if (result?.parameterRevision !== 'M30_VOLUME_UNIVERSE_DEV_V2' ||
      round?.candleCutoffAt !== closeAt ||
      !['SUCCESS_WITH_CANDIDATES','SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(round?.status) ||
      !Array.isArray(rows) || !rows.length || rows.length > 1000 ||
      new Set(rows.map(row=>row.symbol)).size !== rows.length ||
      round.coverage?.evaluatedCount !== rows.length ||
      rows.some(row=>!row.wideChecks || !keys.every(key=>[true,false,null].includes(row.wideChecks[key])) ||
        !Array.isArray(row.reasons))) return null;
  const comparable = rows.map(row=>[row.symbol,row.closedCandleCloseTime,row.state,
    row.direction??null,row.hardFilters,keys.map(key=>row.wideChecks[key]),[...row.reasons].sort()])
    .sort((left,right)=>left[0].localeCompare(right[0]));
  return {schema:'SENTINEL_M30_ROUND_PROOF_V1',closeAt,evaluated:rows.length,
    digest:createHash('sha256').update(JSON.stringify(comparable)).digest('hex')};
}

let latest;
export function commitRoundProof(result, receipt) {
  latest = null;
  if(receipt?.terminalState!=='COMPLETED')return;
  try {latest = roundProof(result, receipt.closeAt);}
  catch { /* A comparison proof cannot change the Sentinel receipt. */ }
}
export function readRoundProof(closeAt, now) {
  const close=Date.parse(closeAt);
  if (latest?.closeAt!==closeAt || !Number.isFinite(close) || now<close || now>=close+1800000)
    throw Error('SHADOW_ROUND_UNAVAILABLE');
  return latest;
}
