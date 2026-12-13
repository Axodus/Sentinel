import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {mkdtemp,readFile,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createSharedPublicMeter} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';import {createMeterBroker} from '../shadow/meter-broker.mjs';import {serveMeterPipe} from '../shadow/meter-pipe.mjs';
test('inherited channel completes one brokered GET and denies the next after revocation',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meter-pipe-'));let checks=0,allowed=true;
 try{const meter=createSharedPublicMeter({directory:dir});const broker=createMeterBroker({meter,transport:{get:async()=>({status:200,headers:new Map(),json:async()=>({ok:true})})},isSentinelActive:()=>false,authorize:async()=>{if(!allowed)throw Error('REVOKED');}});
 const child=spawn(process.execPath,['test/fixtures/meter-pipe-child.mjs'],{stdio:['pipe','pipe','pipe']});
 const service=serveMeterPipe({input:child.stdout,output:child.stdin,broker,authorize:async()=>{if(++checks>1)allowed=false;if(!allowed)throw Error('REVOKED');}});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});service.close();assert.equal(code,0);assert.equal(checks,2);
 const events=(await readFile(join(dir,'shared-public-meter-v1.json'),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(events.filter(x=>x.kind==='reserve').length,1);assert.equal(events.find(x=>x.kind==='reserve').scope,'COMPASS');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('transient runner subprocess gets one authorized public response then revocation denies subsequent dispatch',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meter-runner-pipe-'));let allowed=true,calls=0;
 try{const meter=createSharedPublicMeter({directory:dir,clock:()=>1800000000000});const base=meter.observe.bind(meter);meter.observe=async response=>{await base(response);};
 const transport={async get(path,q){calls++;const body=path.endsWith('exchangeInfo')?{symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]}:path.endsWith('ticker/24hr')?[{symbol:'FIX01USDT',quoteVolume:'100000000'}]:path.endsWith('klines')?Array.from({length:Number(q.limit)},(_,i)=>{const open=Number(q.endTime)+1-(Number(q.limit)-i)*1800000;return [open,'100','101','99','100.5','1000',open+1799999,'100000',10,'500','50000'];}):{E:1800000000000,bids:[['100','9000']],asks:[['100.01','9000']]};return {status:200,headers:new Map(),json:async()=>body};}};
 const broker=createMeterBroker({meter,transport,isSentinelActive:()=>false,authorize:async()=>{if(!allowed)throw Error('REVOKED');}});
 const child=spawn(process.execPath,['test/fixtures/shadow-meter-runner-child.mjs'],{env:{PATH:process.env.PATH,SHADOW_TEST_DIR:dir},stdio:['pipe','pipe','pipe']});let output='';child.stderr.setEncoding('utf8');child.stderr.on('data',x=>output+=x);
 let pipeChecks=0;const service=serveMeterPipe({input:child.stdout,output:child.stdin,broker,authorize:async()=>{if(++pipeChecks===2)allowed=false;if(!allowed)throw Error('REVOKED');}});
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});await service.done();service.close();
 assert.equal(code,0);assert.match(output,/"status":"COLLECTION_FAILURE"/);assert.equal(calls,1);
 const events=(await readFile(join(dir,'shared-public-meter-v1.json'),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(events.filter(x=>x.kind==='reserve').length,1);assert.equal(events.find(x=>x.kind==='reserve').scope,'COMPASS');
 }finally{await rm(dir,{recursive:true,force:true});}
});
