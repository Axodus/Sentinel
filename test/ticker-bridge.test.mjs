import test from 'node:test';import assert from 'node:assert/strict';
import {tickerBridge} from '../shadow/ticker-bridge.mjs';
test('ticker handoff binds close, received time and strips unknown fields',()=>{
 const close=1800000000000;let now=close+1000;const bridge=tickerBridge({clock:()=>now});
 const base={closeAt:new Date(close).toISOString(),receivedAt:new Date(now).toISOString(),rows:[{symbol:'FIX01USDT',quoteVolume:'123',secret:'omit'}]};
 bridge.publish(base);assert.equal(bridge.read(base.closeAt).rows[0].secret,undefined);
 assert.throws(()=>bridge.read(new Date(close-1800000).toISOString()),/UNAVAILABLE/);
 now+=1800001;assert.throws(()=>bridge.read(base.closeAt),/UNAVAILABLE/);
 bridge.revoke();assert.throws(()=>bridge.read(base.closeAt),/UNAVAILABLE/);
});
