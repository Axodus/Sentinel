import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root,stage]=process.argv.slice(2);
const load=path=>import(pathToFileURL(join(stage,'trading-core/services/trading-core',path)).href);
const watch=path=>load('dev/sentinel-profile-watch/'+path+'.mjs');
const {createDevServiceController,SERVICE_PATHS}=await watch('dev-service-successor-v1');
const {createAuthorizationLedger}=await load('scripts/asset-selection-authorization-ledger.mjs');
const {createSharedPublicMeter}=await load('compass/shared-public-meter.mjs');
const {startProfileWatchServer}=await watch('server');
const {projectR1M3Receipt}=await watch('receipt-read-model');
const {createInstalledCompassWorker}=await load('compass/installed-worker.mjs');
const {comparison}=await watch('shadow/compare');
const {observe,verifyRoute}=await watch('shadow/observe');
const {evaluator}=await watch('shadow/evaluator');
const {M30,M5,iso}=await watch('shadow/bars');
const target=Date.parse('2026-12-13T14:00:00.000Z');
let time=target-M30+45000;
const clock=()=>time;
const dir=await mkdtemp(join(root,'synthetic-'));
const stateDirectory=join(dir,'store'),receiptDirectory=join(dir,'receipts'),model=join(dir,'current.json');
for(const name of ['c06','receipts','store'])await mkdir(join(dir,name),{mode:0o700});
const ledger=createAuthorizationLedger(join(dir,'c06'),clock);
const symbol='MOCKUSDT';
const row=(step,end)=>{
  const n=100+(end-target)/step, c=100+n*.45, q=n>=96?400:120;
  return [end-step,...[c-.4,c+.02,c-.41,c,q/c].map(String),end-1,String(q),33,'0',String(q*.5),'0'];
};
const requests=[];
const transport={offlineMock:true,async get(path,q){
  requests.push([path,q]);
  let data;
  if(path.endsWith('/exchangeInfo'))data={symbols:[{symbol,status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDT',baseAsset:'MOCK'}]};
  else if(path.endsWith('/24hr'))data=[{symbol,quoteVolume:'999999',closeTime:clock(),priceChangePercent:'1.2'},
    {symbol:'未USDT',quoteVolume:'15'}];
  else if(path.endsWith('/depth'))data={E:clock(),bids:[['100','2000']],asks:[['100.01','2000']]};
  else {
    assert.equal(path,'/fapi/v1/klines');
    assert.equal(q.symbol,symbol);
    const step=q.interval==='5m'?M5:M30;
    data=Array.from({length:+q.limit},(_,i)=>row(step,+q.endTime+1-(q.limit-1-i)*step));
  }
  return {status:200,json:async()=>{time+=2;return data;}};
}};
const controller=createDevServiceController({offlineMock:true,testRoot:root,
  identity:{username:'ax-sentinel',uid:994,euid:994,gid:972,egid:972},now:clock,stateDirectory,receiptDirectory,
  lookupHost:async()=>['8.8.8.8'],verifyUnit:async()=>{},ledgerFactory:()=>ledger,
  sharedMeterFactory:()=>createSharedPublicMeter({directory:dir,clock}),transportFactory:async()=>transport});
const read=async path=>JSON.parse(await readFile(path));
const run=async()=>{
  await controller.preflight();
  const result=await controller.run();
  if(result.terminalState!=="COMPLETED")console.log(result.receipt.failure,requests.length);
  assert.equal(result.terminalState,'COMPLETED',result.status);
  assert.equal(result.receipt.profileState[0].state,'ELIGIBLE');
  assert.equal(result.requests,4);
  await writeFile(model,JSON.stringify(projectR1M3Receipt(result.receipt)),{mode:0o600});
  return result.receipt;
};
const worker=createInstalledCompassWorker({controller,clock,readScope:p=>read(join(root,p)),
  nativeTransportFactory:async()=>transport,stateReader:()=>read(model)});
controller.setCompassPause(()=>worker.pauseForSentinel());
await run();
const app=await startProfileWatchServer({port:0,clock,liveController:controller,liveSource:'SIMULATED_PUBLIC_REST',
  initialPreflight:{status:'PASS'},readModelPath:model,publishLiveReceipt:async()=>assert.fail('unexpected POST'),
  compassWorker:{...worker,tick:async()=>{}}});
const pool=evaluator(1);
try{
  const url=app.address+'/api/compass-shadow?profile=M30';
  const headers={'x-sentinel-shadow':'1'};
  const seed=async()=>{
    const before=requests.length;
    const res=await fetch(url,{headers});
    assert.equal(res.status,200);
    assert.equal(res.headers.get('cache-control'),'no-store');
    const data=await res.json();
    assert.equal(requests.length,before);
    assert.equal(data.status,'READY');
    assert.equal(data.liveSource,'SIMULATED_PUBLIC_REST');
    assert.doesNotMatch(JSON.stringify(data),/authorization|market:sha256|snapshotKey|ledger|runId/i);
    return data;
  };
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{headers:{...headers,origin:'https://invalid.example'}})).status,403);
  time=target-65000;
  await worker.tick(await read(model));
  const prior=await seed();
  assert.equal(prior.rest[symbol].m5.length,96);
  const trial=comparison(target,clock,pool.evaluate);
  assert.equal(trial.streams(prior),'mockusdt@kline_5m');
  const [t,o,h,l,c,v,T,q,n,V,Q]=row(M5,target);
  const frame=JSON.stringify({stream:'mockusdt@kline_5m',data:{e:'kline',s:symbol,E:target+45,
    k:{x:true,i:'5m',s:symbol,t,o,h,l,c,v,T,q,n,V,Q}}});
  time=target+1200;
  trial.receive(frame);
  trial.receive(frame);
  assert.equal((await (await fetch(url,{headers})).json()).status,'UNAVAILABLE');
  time=target+50000;
  const receipt=await run();
  const scopePath=join(root,'etc/axodus/sentinel/m30-shadow-read-v1.json');
  const protectedPolicy=await read(join(root,SERVICE_PATHS.policy));
  const headersShadow={'x-sentinel-shadow':'1'};
  const handoff=kind=>app.address+'/api/shadow-market?kind='+kind+'&closeAt='+encodeURIComponent(iso(target))+
    (kind==='exchangeInfo'?'':'&symbol='+symbol);
  assert.equal((await fetch(handoff('depth'),{headers:headersShadow})).status,503);
  await writeFile(scopePath,JSON.stringify({version:'M30_SHADOW_PUBLIC_V1',enabled:true,
    packageSha256:protectedPolicy.packageSha256,notBefore:target,expiresAt:target+300000,
    host:'fapi.binance.com',maxRequests:2002,
    endpoints:['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']}),{mode:0o440});
  const beforeHandoff=requests.length;
  for(const kind of ['exchangeInfo','m30History','depth']){
    const response=await fetch(handoff(kind),{headers:headersShadow});
    assert.equal(response.status,200,kind);
    assert.equal((await response.json()).closeAt,iso(target));
  }
  const tickerUrl=app.address+'/api/shadow-ticker?closeAt='+encodeURIComponent(iso(target));
  const tickerResponse=await fetch(tickerUrl,{headers:headersShadow});
  assert.equal(tickerResponse.status,200);
  assert.deepEqual((await tickerResponse.json()).rows.map(row=>row.symbol),[symbol]);
  assert.equal(requests.length,beforeHandoff);
  const proofUrl=app.address+'/api/shadow-round?closeAt=';
  const proofResponse=await fetch(proofUrl+encodeURIComponent(iso(target)),{headers:headersShadow});
  assert.equal(proofResponse.status,200);
  const proof=await proofResponse.json();
  assert.deepEqual(Object.keys(proof).sort(),['closeAt','digest','evaluated','schema']);
  assert.equal(proof.closeAt,iso(target));
  assert.equal(proof.evaluated,1);
  assert.match(proof.digest,/^[0-9a-f]{64}$/);
  assert.equal((await fetch(proofUrl+encodeURIComponent(iso(target-M30)),{headers:headersShadow})).status,503);
  await unlink(scopePath);
  assert.equal((await fetch(proofUrl+encodeURIComponent(iso(target)),{headers:headersShadow})).status,503);
  assert.equal((await fetch(handoff('depth'),{headers:headersShadow})).status,503);
  const early=await seed();
  assert.equal(early.m30[symbol].availableAt,iso(target+50006));
  assert.equal(early.lastRound.collectedAt,receipt.marketCollectedAt);
  assert.equal(early.rest[symbol],undefined);
  const initial=await trial.compare(early);
  assert.equal(initial.classified,1);
  assert.equal(initial.status,'DEGRADED');
  assert.equal(initial.matched,0);
  assert.equal(initial.rows[0].seed,'WARM');
  assert.equal(initial.latencyMs.closeToM5Receipt.p95,1200);
  assert.equal(requests.length,10);
  await worker.tick(await read(model));
  const final=await seed();
  const answer=await trial.compare(final);
  assert.equal(answer.status,'CURRENT');
  assert.equal(answer.matched,1);
  assert.equal(requests.length,12);
  assert.equal(requests.filter(([,query])=>query.limit===12).length,2);
  assert.equal((await controller.run()).status,'DUPLICATE_CLOSED_CANDLE');
  const bad=structuredClone(final);
  bad.rest[symbol].m5.at(-1).quoteVolume+=1;
  assert.equal((await trial.compare(bad)).rows[0].comparison,'DIFFERENT_INPUT');
  delete bad.m30[symbol];
  assert.equal((await trial.compare(bad)).classified,0);
  const denied=structuredClone(final);
  denied.rows[0].state='WATCH';
  await assert.rejects(trial.compare(denied));
  time+=M5;
  await assert.rejects(trial.compare(final));
  const props={ActiveState:'active',MainPID:String(process.pid),NoNewPrivileges:'yes',DynamicUser:'yes',
    ProtectSystem:'strict',Restart:'no',RestrictAddressFamilies:'AF_INET AF_UNIX',
    IPAddressDeny:'::/0 0.0.0.0/0',IPAddressAllow:'127.0.0.1/32 1.1.1.1/32'};
  verifyRoute(props,['1.1.1.1'],['1.1.1.1']);
  assert.throws(()=>verifyRoute({...props,IPAddressDeny:'0.0.0.0/0'},['1.1.1.1'],['1.1.1.1']));
  assert.throws(()=>verifyRoute(props,['1.1.1.1'],['8.8.8.8']));
  time=target-400000;
  const reports=[];
  let opened=0,closed=0,checks=0;
  const status=await observe({read:async()=>time>=target&&time<target+51000?{status:'BUSY'}:{...(time<target?prior:final),asOf:iso(time)},clock,
    wait:async ms=>{time+=ms;},checkRoute:async()=>{checks++;},openSocket:url=>{
      assert.equal(url,'wss://fstream.binance.com/market/stream?streams=mockusdt@kline_5m');
      opened++;
      const ws={close(){closed++;}};
      queueMicrotask(()=>{ws.onopen();time=target+1200;ws.onmessage({data:frame});});
      return ws;
    },evaluate:pool.evaluate,report:x=>reports.push(x)});
  assert.equal(status,'CURRENT');
  assert.deepEqual([checks,opened,closed],[1,1,1]);
  assert.equal(requests.length,12);
  console.log('Sealed two-round HTTP shadow: 1/1 matched, WARM, degraded before reference, no read fan-out');
} finally {pool.close();await app.close();}
