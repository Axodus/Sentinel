// Offline entry point for the production wide collector with an injected source.
import {m30Handoff,pairs} from './playback.mjs';
import {m30KlineSource} from './m30-kline-source.mjs';
import {M30,cutoff} from './bars.mjs';
const cutoffAt=cutoff(Date.parse('2026-12-08T13:30:00Z'),M30);
let source;
const factory=(transport,clock)=>{if(!source)source=m30KlineSource({transport,clock});else source.setTransport(transport);return source;};
const warm=await m30Handoff(cutoffAt,pairs.slice(0,2),{source:factory});
const next=await m30Handoff(cutoffAt,pairs.slice(0,2),{source:factory});
console.log(JSON.stringify({mode:'SYNTHETIC_SHADOW',cutoff:new Date(cutoffAt).toISOString(),
  baselineKlineRequests:warm.queries.filter(x=>x.path.endsWith('/klines')).length,
  cachedKlineRequests:next.queries.filter(x=>x.path.endsWith('/klines')).length,
  auxiliaryRequests:next.queries.filter(x=>!x.path.endsWith('/klines')).length,
  eligible:next.state.rows.length}));
