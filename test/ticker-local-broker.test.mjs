import test from 'node:test';import assert from 'node:assert/strict';
import {tickerBridge} from '../shadow/ticker-bridge.mjs';import {createTickerBroker} from '../shadow/ticker-local-broker.mjs';
test('read-only broker rechecks authority and rejects revoked, stale or absent data',async()=>{
 const close=1800000000000;let now=close+1000,allowed=true;const bridge=tickerBridge({clock:()=>now});
 const broker=createTickerBroker({bridge,authorize:async()=>{if(!allowed)throw Error('REVOKED');}});
 await assert.rejects(broker.read(new Date(close).toISOString()),/UNAVAILABLE/);
 bridge.publish({closeAt:new Date(close).toISOString(),receivedAt:new Date(now).toISOString(),rows:[{symbol:'TESTUSDT',quoteVolume:'123'}]});
 assert.equal((await broker.read(new Date(close).toISOString())).rows.length,1);
 allowed=false;await assert.rejects(broker.read(new Date(close).toISOString()),/REVOKED/);
 allowed=true;now+=1800001;await assert.rejects(broker.read(new Date(close).toISOString()),/UNAVAILABLE/);
});
