import {M30,WINDOW} from './selection.mjs';

const iso=time=>new Date(time).toISOString();
export const LOADING_MAX_AGE_MS=15_000;

// Only validated 96-bar windows reach this tracker. The recovered last good
// window remains a bootstrap proof even if a later final candle is missing.
export function createLoadingProgress({supported,windows,clock,arrivalMs,available=()=>true}) {
  const warmed=new Set();
  let sample=null;
  return {
    noteWindow(symbol,rows) {
      if(supported.has(symbol)&&rows.length===WINDOW)warmed.add(symbol);
    },
    update() {
      const now=clock(), cutoff=Math.floor(now/M30)*M30;
      let ready=0, awaiting=0, repairing=0;
      for (const symbol of warmed) {
        const rows=windows.get(symbol);
        const last=Date.parse(rows?.at(-1)?.closeAt);
        if(rows?.length===WINDOW && last===cutoff)ready++;
        else if(rows?.length===WINDOW && last===cutoff-M30 && now<=cutoff+arrivalMs)awaiting++;
        else repairing++;
      }
      sample={schemaVersion:1,status:'CURRENT',sampledAt:iso(now),validUntil:iso(now+LOADING_MAX_AGE_MS),
        initial:{loaded:warmed.size,supported:supported.size},
        incremental:{cutoff:iso(cutoff),nextCloseAt:iso(cutoff+M30),ready,awaiting,repairing,
          initialPending:supported.size-warmed.size}};
    },
    read() {
      const now=clock();
      if(!sample||!available()||now<Date.parse(sample.sampledAt)||now>=Date.parse(sample.validUntil)||
         now>=Date.parse(sample.incremental.nextCloseAt))return {schemaVersion:1,status:'UNAVAILABLE'};
      return sample;
    }
  };
}
