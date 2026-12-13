import {projectCompass} from '../releases/compass-hot-v03/overlay/bridge.mjs';import test from 'node:test';import assert from 'node:assert/strict';import {replayReal} from '../shadow/real-store-replay.mjs';
test('real store evaluates two exchange fixtures without injected profile states',async()=>{
 const a=await replayReal(), b=await replayReal({cached:true});
 assert.deepEqual(a.states.map(s=>s.rows[0].state),['WATCH','ELIGIBLE']);
 assert.equal(a.requests.filter(p=>p.endsWith('klines')).length,2);assert.equal(b.requests.filter(p=>p.endsWith('klines')).length,1);
 for(let i=0;i<2;i++){assert.equal(a.states[i].lastRound.closeAt,b.states[i].lastRound.closeAt);assert.equal(a.states[i].rows[0].state,b.states[i].rows[0].state);assert.deepEqual(a.states[i].rows[0].reasons,b.states[i].rows[0].reasons);assert.equal(a.states[i].rows[0].direction,b.states[i].rows[0].direction);}
 for(const state of a.states){const close=state.lastRound.closeAt;const input={...state,mode:'RECORDED_R1M3',source:'RECORDED_BINANCE_USDM_PUBLIC',lastRound:{...state.lastRound,terminalState:'COMPLETED',collectedAt:close,finishedAt:close}};const output=await projectCompass(input,{now:Date.parse(close),evidenceBySymbol:{}});if(state.rows[0].state==='WATCH')assert.equal(output.results.length,0);else {assert.equal(output.results.length,1);assert.equal(output.results[0].state,'UNKNOWN');assert.ok(output.results[0].reasons.includes('M30_CLOSED_BARS_NOT_PUBLISHED'));}}
});
