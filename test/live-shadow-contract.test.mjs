import test from 'node:test';
import assert from 'node:assert/strict';
import {shadow} from '../shadow/engine.mjs';
import {M30,iso} from '../shadow/bars.mjs';

test('live engine admits only current completed public state with passing preflight',async()=>{
  const now=1800000000000;
  const app=shadow({mode:'LIVE_DEV_PUBLIC',clock:()=>now,
    socket:{connect:()=>{throw Error('NO_ELIGIBLE_SOCKET');}},
    rest:{get:()=>{throw Error('UNEXPECTED_GET');}},
    meter:{reserve:()=>{throw Error('UNEXPECTED_GET');}},priority:()=>false,
    cache:{load:()=>[],save:()=>{}},evaluate:()=>{throw Error('UNEXPECTED_CLASSIFICATION');}});
  const state={synthetic:false,source:'BINANCE_USDM_PUBLIC_REST',mode:'LIVE_DEV_PUBLIC',
    health:'VALID_DATA',preflight:{status:'PASS'},rows:[],lastRound:{closeAt:iso(now),
      collectedAt:iso(now),finishedAt:iso(now),terminalState:'COMPLETED'}};
  try {
    await app.update({...state,preflight:{status:'BLOCKED'}});
    assert.equal(app.view().status,'EXPIRED');
    await app.update({...state,synthetic:true});
    assert.equal(app.view().status,'EXPIRED');
    await app.update(state);
    assert.equal(app.view().status,'EMPTY');
    assert.equal(app.view().source,'LIVE_DEV_PUBLIC');
    await app.update({...state,lastRound:{...state.lastRound,closeAt:iso(now-M30)}});
    assert.equal(app.view().status,'EXPIRED');
  }finally{await app.close();}
});
