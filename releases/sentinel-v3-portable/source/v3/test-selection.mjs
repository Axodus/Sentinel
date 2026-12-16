import assert from 'node:assert/strict';
import {evaluateM30,M30} from './selection.mjs';
const close=1_800_000_000_000;
const calibration={mode:'PROVISIONAL_DEV',minimumSlopeFraction:0.0001,
  maximumSlopeDifferenceFraction:null,contraryClosesInFive:null};
function series(sign){
  return Array.from({length:96},(_,i)=>{
    const c=100*Math.pow(1+sign*0.002,i),o=c-sign*0.0015;
    return {closed:true,closeAt:new Date(close-(95-i)*M30).toISOString(),
      availableAt:new Date(close).toISOString(),open:o,high:Math.max(o,c)+0.0002,
      low:Math.min(o,c)-0.0002,close:c,quoteVolume:250_000};
  });
}
const evaluate=(symbol,bars,supported=true)=>evaluateM30({symbol,bars,supported,close,observedAt:close,calibration});
assert.equal(evaluate('LONGUSDT',series(1)).state,'ELIGIBLE');
assert.equal(evaluate('LONGUSDT',series(1)).direction,'LONG');
assert.equal(evaluate('SHORTUSDT',series(-1)).state,'ELIGIBLE');
assert.equal(evaluate('SHORTUSDT',series(-1)).direction,'SHORT');
assert.equal(evaluate('TESTUSDT',series(1).slice(1)).state,'STALE');
assert.equal(evaluate('TESTUSDT',series(1),false).state,'EXCLUDED');
console.log('V3_SELECTION_FIXTURE_PASS LONG SHORT STALE unsupported');
