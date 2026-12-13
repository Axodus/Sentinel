import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createMeterBroker} from '../shadow/meter-broker.mjs';import {createSharedPublicMeter} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
test('broker reserves actual shared budget and blocks Sentinel activity, invalid routes and global backoff',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meter-broker-'));let active=false,allowed=true;
 try{const meter=createSharedPublicMeter({directory:dir}),broker=createMeterBroker({meter,isSentinelActive:()=>active,authorize:async()=>{if(!allowed)throw Error('REVOKED');}});
 await assert.rejects(broker.reserve('/fapi/v1/ticker/24hr',{}),/DENIED/);active=true;await assert.rejects(broker.reserve('/fapi/v1/exchangeInfo'),/DENIED/);active=false;
 await broker.reserve('/fapi/v1/exchangeInfo');await assert.rejects(broker.reserve('/fapi/v1/exchangeInfo'),/DENIED/);
 await broker.observe({status:429,usedWeight:null,retryAfter:60});await assert.rejects(broker.reserve('/fapi/v1/exchangeInfo'),/BUDGET_EXHAUSTED/);
 allowed=false;await assert.rejects(broker.reserve('/fapi/v1/exchangeInfo'),/REVOKED/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
