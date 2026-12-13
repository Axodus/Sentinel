import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createSharedPublicMeter} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';import {createMeterBroker} from '../shadow/meter-broker.mjs';import {serveMeterPipe} from '../shadow/meter-pipe.mjs';
test('inherited channel reserves actual shared meter and denies after revocation',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meter-pipe-'));let checks=0;
 try{const meter=createSharedPublicMeter({directory:dir});const broker=createMeterBroker({meter,isSentinelActive:()=>false,authorize:async()=>{}});
 const child=spawn(process.execPath,['test/fixtures/meter-pipe-child.mjs'],{stdio:['pipe','pipe','pipe']});
 const service=serveMeterPipe({input:child.stdout,output:child.stdin,broker,authorize:async()=>{if(++checks>1)throw Error('REVOKED');}});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});service.close();assert.equal(code,0);assert.equal(checks,2);
 }finally{await rm(dir,{recursive:true,force:true});}
});
