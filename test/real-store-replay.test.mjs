import test from 'node:test';import assert from 'node:assert/strict';import {replayReal} from '../shadow/real-store-replay.mjs';
test('real store evaluates two exchange fixtures without injected profile states',async()=>{
 const a=await replayReal();
 assert.deepEqual(a.states.map(s=>s.rows[0].state),['WATCH','ELIGIBLE']);
 assert.equal(a.requests.filter(p=>p.endsWith('klines')).length,2);
});
