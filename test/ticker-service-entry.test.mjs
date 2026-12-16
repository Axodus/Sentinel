import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash} from 'node:crypto';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {createDevServiceController} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/dev-service-successor-v1.mjs';
import {startProfileWatchServer} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs';
import {ProfileWatchStore} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs';

test('service delivers ticker during admitted round through local scoped broker',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ticker-service-'));const store=join(dir,'store');await new ProfileWatchStore(store).initialize();
 const now=1800000001000,close=1800000000000,sha='a'.repeat(64),manifest=Buffer.from('{}');
 const binding={schemaVersion:1,packageSha256:sha,manifestSha256:createHash('sha256').update(manifest).digest('hex')};
 const policy={schemaVersion:2,policyVersion:'SENTINEL_DEV_INSTALL_CONTINUOUS_V3',issuer:'AXODUS_SYSTEM_INSTALLER',policyId:'fixture',serviceId:'sentinel-profile-watch-dev-v1',packageSha256:sha,environment:'SENTINEL_DEV',source:'BINANCE_USDM_PUBLIC_REST',purpose:'SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY',host:'fixture',route:'SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS',routeAddresses:['8.8.8.8'],resolverAddresses:['127.0.0.53'],endpoints:['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/ticker/bookTicker','/fapi/v1/depth','/fapi/v1/klines','/fapi/v1/premiumIndex'],limits:{requests:2002,durationMs:600000,shortlist:1000,closedM30Candles:50,retries:0},roundBudget:'UNBOUNDED',notBefore:1,expiresAt:null,enabled:true,watchdogAllowed:true};
 let allowed=true,release;const barrier=new Promise(r=>release=r);let captured;const ready=new Promise(r=>captured=r);
 const scope=()=>({version:'M30_SHADOW_PUBLIC_V1',enabled:allowed,packageSha256:sha,notBefore:close-1,expiresAt:close+60000,host:'fapi.binance.com',maxRequests:2002,endpoints:['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']});
 const controller=createDevServiceController({readPolicy:async()=>policy,readBinding:async()=>binding,readManifestBytes:async()=>manifest,expectedHost:'fixture',identity:{username:'ax-sentinel',uid:1,euid:1,gid:1,egid:1},now:()=>now,lookupHost:async()=>['8.8.8.8'],verifyUnit:async()=>{},stateDirectory:store,receiptDirectory:dir,ledgerFactory:()=>({audit:async()=>[]}),sharedMeterFactory:()=>({}),readShadowScope:async()=>scope(),runCore:async({tickerCaptureFactory})=>{
 const tap=tickerCaptureFactory({get:async path=>({status:200,json:async()=>{
  if(path.endsWith('/24hr'))return [{symbol:'FIX01USDT',quoteVolume:'100000000'}];
  if(path.endsWith('/exchangeInfo'))return {symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',
    quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]};
  return {E:now,bids:[['100','1000']],asks:[['100.01','1000']],privateFixture:'OMIT'};
 }})},close,()=>now);
 for(const [path,query] of [['exchangeInfo',{}],['ticker/24hr',{}],['depth',{symbol:'FIX01USDT',limit:20}]])
  await (await tap.get('/fapi/v1/'+path,query)).json();
 captured();await barrier;return {status:'COMPLETED'};
 }});
 const model=join(dir,'model.json');await writeFile(model,JSON.stringify({readModelVersion:1,mode:'RECORDED_R1M3',source:'RECORDED_BINANCE_USDM_PUBLIC',operationallyActionable:false,profileId:'M30',rows:[],lastRound:{closeAt:new Date(close).toISOString(),collectedAt:new Date(now).toISOString()}}));
 const app=await startProfileWatchServer({port:0,readModelPath:model,liveController:controller,initialPreflight:{status:'PASS'},publishLiveReceipt:async()=>{}});
 const pending=controller.run();try{await ready;assert.equal(controller.isActive(),true);const url=app.address+'/api/shadow-ticker?closeAt='+encodeURIComponent(new Date(close).toISOString());
 assert.equal((await fetch(url)).status,403);const headers={'x-sentinel-shadow':'1'};assert.equal((await fetch(url,{headers:{...headers,origin:'https://outside.invalid'}})).status,403);assert.equal((await fetch(app.address+'/api/shadow-ticker?closeAt='+encodeURIComponent(new Date(close-1800000).toISOString()),{headers})).status,503);const response=await fetch(url,{headers});assert.equal(response.status,200);assert.equal((await response.json()).rows[0].symbol,'FIX01USDT');
 const child="import {tickerReader} from './shadow/ticker-http-client.mjs';const read=tickerReader({port:Number(process.argv[1]),clock:()=>1800000001000});const x=await read('2027-01-15T08:00:00.000Z');console.log(x.rows[0].symbol);";
 const output=await promisify(execFile)(process.execPath,['--input-type=module','-e',child,String(new URL(app.address).port)]);assert.equal(output.stdout.trim(),'FIX01USDT');
 const runChild=()=>promisify(execFile)(process.execPath,['test/fixtures/shadow-subprocess.mjs',String(new URL(app.address).port)]);
 const replay=JSON.parse((await runChild()).stdout);assert.equal(replay.result.comparison.parity,'MATCH');assert.equal(replay.result.comparison.rows[0].state,'ELIGIBLE');assert.equal(replay.tickerGets,0);
 const market=app.address+'/api/shadow-market?kind=depth&symbol=FIX01USDT&closeAt='+encodeURIComponent(new Date(close).toISOString());
 assert.equal((await fetch(market)).status,403);
 assert.equal((await fetch(market+'&symbol=FIX02USDT',{headers})).status,403);
 const book=await fetch(market,{headers});
 assert.equal(book.status,200);
 assert.equal(book.headers.get('cache-control'),'no-store');
 assert.deepEqual(await book.json(),{kind:'depth',symbol:'FIX01USDT',closeAt:new Date(close).toISOString(),
   receivedAt:new Date(now).toISOString(),data:{E:now,bids:[['100','1000']],asks:[['100.01','1000']]}});
 allowed=false;assert.equal((await fetch(url,{headers})).status,503);assert.equal((await fetch(market,{headers})).status,503);await assert.rejects(runChild());
 }finally{release();await pending;await app.close();await rm(dir,{recursive:true,force:true});}
});
