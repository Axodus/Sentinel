import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createMeterBroker} from '../shadow/meter-broker.mjs';import {createSharedPublicMeter} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
test('owner broker enforces fixed routes, priority and shared circuit-breaker accounting',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meter-broker-'));let active=false,allowed=true,calls=0,status=200;
 try{const meter=createSharedPublicMeter({directory:dir}),transport={async get(path,query){calls++;return {status,headers:new Map(),json:async()=>({path,query})};}},broker=createMeterBroker({meter,transport,isSentinelActive:()=>active,authorize:async()=>{if(!allowed)throw Error('REVOKED');}});
 active=true;await assert.rejects(broker.get('/fapi/v1/exchangeInfo'),/DENIED/);active=false;
 allowed=false;await assert.rejects(broker.get('/fapi/v1/klines',{symbol:'BAD',interval:'1m',limit:1,endTime:'1'}),/DENIED/);allowed=true;assert.equal(calls,0);
 const good=await broker.get('/fapi/v1/exchangeInfo');assert.equal(good.status,200);assert.equal(calls,1);
 status=429;await broker.get('/fapi/v1/exchangeInfo');
 await assert.rejects(broker.get('/fapi/v1/exchangeInfo'),/BUDGET_EXHAUSTED/);allowed=false;await assert.rejects(broker.get('/fapi/v1/exchangeInfo'),/REVOKED/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
