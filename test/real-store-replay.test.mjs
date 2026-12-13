import {execFileSync} from 'node:child_process';import {watchEvidence} from '../shadow/watch-evidence.mjs';import {projectCompass} from '../releases/compass-hot-v03/overlay/bridge.mjs';import test from 'node:test';import assert from 'node:assert/strict';import {replayReal} from '../shadow/real-store-replay.mjs';
test('real store evaluates two exchange fixtures without injected profile states',async()=>{
 const a=await replayReal(), b=await replayReal({cached:true});
 assert.deepEqual(a.states.map(s=>s.rows[0].state),['WATCH','ELIGIBLE']);
 assert.equal(a.requests.filter(p=>p.endsWith('klines')).length,2);assert.equal(b.requests.filter(p=>p.endsWith('klines')).length,1);
 for(let i=0;i<2;i++){assert.equal(a.states[i].lastRound.closeAt,b.states[i].lastRound.closeAt);assert.equal(a.states[i].rows[0].state,b.states[i].rows[0].state);assert.deepEqual(a.states[i].rows[0].reasons,b.states[i].rows[0].reasons);assert.equal(a.states[i].rows[0].direction,b.states[i].rows[0].direction);}
 const close=a.states[1].lastRound.closeAt, at=Date.parse(close)+2000;
 const raw=execFileSync('/usr/bin/python3',['-B','-c',`from sample import series,iso;from datetime import datetime,timezone;import json,sys;d=datetime.fromtimestamp(int(sys.argv[1])/1000,timezone.utc);print(json.dumps({'m5':series(d,5),'m30':series(d,30)}))`,String(Date.parse(close))],{cwd:'releases/compass-hot-v03',env:{PATH:'/usr/bin:/bin',PYTHONPATH:'overlay:test'},encoding:'utf8'});
 const windows=JSON.parse(raw), evidence={FIX01USDT:{...windows,evidenceDeadlineAt:new Date(at+300000).toISOString(),evidenceRef:'fixture:immutable'}};
 for(const pair of [a,b])for(const state of pair.states){const c=state.lastRound.closeAt,now=Date.parse(c)+2000;const input={...state,mode:'RECORDED_R1M3',source:'RECORDED_BINANCE_USDM_PUBLIC',lastRound:{...state.lastRound,terminalState:'COMPLETED',collectedAt:c,finishedAt:c}};const output=await projectCompass(input,{now,evidenceBySymbol:evidence});if(state.rows[0].state==='WATCH')assert.equal(output.results.length,0);else{assert.equal(output.results.length,1);assert.notEqual(output.results[0].state,'UNKNOWN');pair.compass=output.results[0];}}
 assert.equal(a.compass.state,b.compass.state);assert.deepEqual(a.compass.reasons,b.compass.reasons);
 const watch={...a.states[0],rows:a.states[0].rows};assert.equal(watchEvidence(watch,{},Date.parse(watch.lastRound.closeAt)+2000).rows[0].status,'INCOMPLETE');
});
