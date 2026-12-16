import test from 'node:test';import assert from 'node:assert/strict';
import {tickerBridge} from '../shadow/ticker-bridge.mjs';import {captureTicker} from '../shadow/ticker-capture.mjs';
test('collector ticker body is projected immediately and old cutoff is revoked',async()=>{
 const close=1800000000000;let now=close+2000;const bridge=tickerBridge({clock:()=>now});
 let calls=0;const transport={get:async()=>({status:200,json:async()=>{calls++;return [{symbol:'FIX01USDT',quoteVolume:'123',ignored:'private'}];}})};
 const tap=captureTicker(transport,bridge,{closeAt:close,clock:()=>now});const response=await tap.get('/fapi/v1/ticker/24hr',{},5000);
 assert.throws(()=>bridge.read(new Date(close).toISOString()),/UNAVAILABLE/);
 await response.json();const handoff=bridge.read(new Date(close).toISOString());assert.equal(handoff.receivedAt,new Date(now).toISOString());assert.equal(handoff.rows[0].ignored,undefined);assert.equal(calls,1);
 captureTicker(transport,bridge,{closeAt:close+1800000,clock:()=>now});assert.throws(()=>bridge.read(new Date(close).toISOString()),/UNAVAILABLE/);
});
