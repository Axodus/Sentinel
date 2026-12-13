import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, chmod, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const [root, stage, old, start] = process.argv.slice(2);
const load = (name, dir = stage) => import(pathToFileURL(join(dir, 'trading-core/services/trading-core', name)));
const dev = 'dev/sentinel-profile-watch/';
const { createPaperWorker, SCOPE, OUTPUT, publish } = await load(dev + 'paper-m1.mjs');
const { createDevServiceController, readTrustedFile, SERVICE_PATHS } = await load(dev + 'dev-service-successor-v1.mjs');
const { nativeTransport } = await load(dev + 'manual-public-r1m3.mjs');
const { startProfileWatchServer } = await load(dev + 'server.mjs');
const { createSharedPublicMeter } = await load('compass/shared-public-meter.mjs');
const previous = await load('compass/shared-public-meter.mjs', old);
const uid = process.getuid(), gid = process.getgid(), MIN = 60_000, M30 = MIN * 30;
const initial = Number(start) * 1000 + 8100;
let now = initial;
const clock = () => now;
const iso = n => new Date(n).toISOString();
const close = () => Math.floor(now / MIN) * MIN;
const scratch = await mkdtemp(join(root, 'paper-'));
const dir = async mode => {
  const path = await mkdtemp(join(scratch, 'case-'));
  await chmod(path, mode);
  return path;
};
const newMeter = directory => createSharedPublicMeter({directory, clock});
const meterPath = await dir(0o700);
const meter = newMeter(meterPath);
const calls = [];
const local = globalThis.fetch;
let behavior = 'normal';
let release;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.hostname === '127.0.0.1') return local(input, options);
  assert.equal(url.origin, 'https://fapi.binance.com');
  assert.equal(url.pathname, '/fapi/v1/klines');
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers, undefined);
  const q = Object.fromEntries(url.searchParams);
  assert.deepEqual(Object.keys(q).sort(), ['endTime','interval','limit','symbol']);
  assert.equal(q.interval, '1m');
  assert.equal(+q.endTime, close() - 1);
  assert.ok(+q.limit > 0 && +q.limit <= 50);
  calls.push(q);
  if (behavior === 'pending') {
    release();
    return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(Error('aborted'))));
  }
  if (behavior === '429' || behavior === '418')
    return new Response('error', {status:Number(behavior),headers:{'retry-after':'120'}});
  const bars = Array.from({length: +q.limit}, (_, index) => {
    const end = close() - (+q.limit - 1 - index)*MIN;
    return [end-MIN, '10.50','11.0','10.00','10.25','32.00',end-1,'300',3,'10','100','0'];
  });
  if (behavior === 'future') bars.at(-1)[6] += MIN;
  if (behavior === 'gap') bars.shift();
  if (behavior === 'malformed') bars.at(-1)[3] = '12';
  if (behavior === 'revoke') revoked = true;
  return Response.json(bars);
};

const identity = {username:'ax-sentinel',uid,gid,euid:uid,egid:gid};
let lookup = ['8.8.8.8'];
const storeDir=await dir(0o700);
const {ProfileWatchStore} = await load(dev+'profile-watch.mjs');
const store = new ProfileWatchStore(storeDir);
await store.cycle(async draft => {
  draft.profiles.M30.history.push({closeAt:iso(Math.floor(now/M30)*M30)});
  return {changed:true,state:draft};
});
const controller = createDevServiceController({testRoot:root,offlineMock:true,identity,now:clock,
  stateDirectory:storeDir, sharedMeterFactory:()=>meter,
  lookupHost:async()=>lookup, verifyUnit:async()=>{}, transportFactory:()=>assert.fail('No real M30 I/O')});
const scopeText = (await readTrustedFile(join(root,SCOPE),{ owner:uid,group:gid,mode:0o440,maxBytes:4096,
  directoryOwner:uid,trustedAnchor:root })).toString();
let revoked = false, authority = scopeText;
const view = symbols => {
  const t = Math.floor(now / M30)*M30;
  return {readModelVersion:1,mode:'RECORDED_R1M3',source:'RECORDED_BINANCE_USDM_PUBLIC',
    profileId:'M30',operationallyActionable:false,health:'VALID_DATA',lastRound:{closeAt:iso(t),
      collectedAt:iso(t+500),finishedAt:iso(t+2000),terminalState:'COMPLETED'},
    rows:[...symbols.map(symbol=>({symbol,state:'ELIGIBLE',lastObservedAt:iso(t),direction:'LONG'})),
      {symbol:'WAITUSDT',state:'WATCH'},{symbol:'GONEUSDT',state:'STALE'}]};
};
let state = view(['PAIRUSDT']);
const outputDirectory = await dir(0o750);
const filename = join(outputDirectory,OUTPUT);
const read = async () => JSON.parse(await readFile(filename,'utf8'));
const create = (ctrl=controller, output=outputDirectory) => createPaperWorker({
  controller:ctrl, clock, nativeTransportFactory:nativeTransport, publicGroup:gid, outputDirectory:output,
  stateReader:async()=>state, readScope:async path=>{
    assert.equal(path,SCOPE);
    if(revoked) throw Error('revoked');
    return authority;
  }});
const worker = create();
const scoped = JSON.parse(scopeText);
for (const diff of [{host:'other'}, {interval:'5m'}, {enabled:false}, {packageSha256:'x'},
    {sentinelPolicyId:'other'}, {extra:true}, {maxWeightPerMinute:11}]) {
  authority = JSON.stringify({...scoped,...diff});
  await assert.rejects(worker.tick(), /SCOPE_CLOSED/);
}
authority = scopeText;
now = scoped.expiresAt + 5000;
await worker.tick();
now = initial;
assert.equal(calls.length,0);
console.log('PASS explicit gate, binding, policy, route, expiry and closed field set');
await Promise.all([worker.tick(),worker.tick(),worker.tick()]);
const first = await read();
assert.equal(first.rows.length,1);
assert.equal(first.rows[0].bars.length,50);
assert.equal(first.rows[0].kind,'CANDIDATE');
assert.equal(first.rows[0].status,'AVAILABLE');
assert.equal(first.budget.used,1);
assert.equal(first.budget.remaining,9);
assert.equal((await stat(filename)).mode & 0o777,0o640);
assert.deepEqual(first.rows[0].bars.at(-1),{symbol:'PAIRUSDT',openAt:iso(close()-MIN),
  closeAt:iso(close()),receivedAt:iso(now),open:'10.50',high:'11.0',low:'10.00',close:'10.25',volume:'32.00'});
assert.deepEqual(await read(),first);
await worker.tick();
assert.equal(calls.length,1);
const restarted = create({...controller, sharedMeter:newMeter(meterPath)},await dir(0o750));
await restarted.tick();
assert.equal(calls.length,1);
now += MIN;
await worker.tick();
assert.equal(calls[1].limit,'1');
assert.deepEqual((await read()).rows[0].bars[0],first.rows[0].bars[1]);
await previous.createSharedPublicMeter({directory:meterPath,clock}).checkReady();
console.log('PASS actual getKlines/native fetch boundary, two readers, incremental cache, restart dedupe and V1 replay');

const meterDir = await dir(0o700);
const a=newMeter(meterDir), b=newMeter(meterDir);
const reservations = await Promise.allSettled(Array.from({length:12},(_,i)=>
  (i%2?a:b).reserve('PAPER_M1',1,{symbol:'UNIT'+i+'USDT',close:close()})));
assert.equal(reservations.filter(x=>x.status==='fulfilled').length,10);
assert.equal((await a.paperBudget()).remaining,0);
await a.reserve('COMPASS',10);
await b.reserve('SENTINEL',40);
const limited = create({...controller,sharedMeter:a});
await limited.tick();
assert.equal(calls.length,2);
assert.equal((await read()).rows[0].status,'BUDGET');
const header = newMeter(await dir(0o700));
await header.observe(new Response('',{headers:{'x-mbx-used-weight-1m':'990'}}));
await assert.rejects(header.reserve('PAPER_M1',1,{symbol:'UNITUSDT',close:close()}),/EXHAUSTED/);
await header.reserve('COMPASS',10);
await header.reserve('SENTINEL',40);
console.log('PASS concurrent meter, 10/12 allowed, no dispatch without budget, 200+10 reserve');
const ctrl = {...controller, sharedMeter:newMeter(await dir(0o700))};
let active = true;
const pausedWorker = create({...ctrl,isActive:()=>active});
await pausedWorker.tick();
assert.equal(calls.length,2);
active = false;
behavior='pending';
const dispatched = new Promise(resolve=>{release=resolve;});
const task = pausedWorker.tick();
await dispatched;
controller.setCompassPause(() => pausedWorker.pauseForSentinel());
const round=controller.run();
assert.equal(controller.isActive(),true);
assert.equal((await round).status,'DUPLICATE_CLOSED_CANDLE');
await task;
await ctrl.sharedMeter.reserve('SENTINEL',1);
assert.equal(calls.length,3);
assert.equal((await read()).rows[0].status,'BUDGET');
console.log('PASS M30 blocks dispatch and aborts pending M1 before acceptance');
for (const status of ['429','418']) {
  behavior=status;
  now+=MIN;
  const directory=await dir(0o700);
  const w=create({...controller,sharedMeter:newMeter(directory)});
  await w.tick();
  const after=calls.length;
  for(const [name,size] of [['COMPASS',1],['SENTINEL',40]])
    await assert.rejects(newMeter(directory).reserve(name,size), /EXHAUSTED/);
  now+=MIN;
  await w.tick();
  assert.equal(calls.length,after);
  assert.equal((await read()).rows[0].status,'BACKOFF');
  now+=MIN;
  await newMeter(directory).reserve('SENTINEL',1);
}
console.log('PASS HTTP 418/429 shared Retry-After survives meter restart');
for(const bad of ['future','gap','malformed']) {
  now+=MIN;
  behavior=bad;
  await create().tick();
  assert.equal((await read()).rows[0].status,'M1_INVALID');
  assert.deepEqual((await read()).rows[0].bars,[]);
}
now+=MIN;
behavior='revoke';
const before=await read();
await assert.rejects(create().tick(),/revoked/);
assert.deepEqual(await read(),before);
revoked=false;
behavior='normal';
console.log('PASS invalid/future/gapped bars and in-flight permission loss');
now = Math.floor(initial/M30)*M30+M30+MIN+5000;
state=view([]);
await worker.tick();
assert.equal((await read()).rows[0].kind,'CONTINUITY_ONLY');
assert.equal((await read()).rows[0].status,'AVAILABLE');
const priorCount=calls.length;
now+=M30;
state=view([]);
await worker.tick();
assert.deepEqual((await read()).rows,[]);
assert.equal(calls.length,priorCount);
state=view(['ABUSDT']);
state.lastRound.terminalState='INCONCLUSIVE';
await worker.tick();
assert.equal((await read()).sentinelCloseAt,null);
assert.equal(calls.length,priorCount);
const dirBad=await dir(0o755);
await assert.rejects(publish(dirBad,gid,{}),/DIRECTORY_INVALID/);
await chmod(dirBad,0o750);
await symlink(filename,join(dirBad,OUTPUT));
await assert.rejects(publish(dirBad,gid,{}),/TARGET_INVALID/);
console.log('PASS continuity expires, invalid Sentinel snapshot, unsafe publication path refused');
state=view(['SYNTHUSDT']);
const many=create({...controller,sharedMeter:newMeter(await dir(0o700))});
state=view(Array.from({length:12},(_,i)=>'SYM'+i+'USDT'));
const manyBefore=calls.length;
for(let i=0;i<12;i++) await many.tick();
assert.equal(calls.length-manyBefore,10);
const cohort=await read();
assert.equal(cohort.rows.filter(x=>x.status==='AVAILABLE').length,10);
assert.equal(cohort.rows.filter(x=>x.status==='CAPACITY').length,2);
assert.equal(cohort.budget.remaining,0);
now+=MIN;
lookup=['1.1.1.1'];
await assert.rejects(many.tick(), /DNS_ROUTE_CHANGED/);
assert.equal(calls.length-manyBefore,10);
lookup=['8.8.8.8'];
console.log('PASS capacity shortfall explicit, route drift blocks GET');
state=view(['SYNTHUSDT']);
const model=join(scratch,'model.json');
await writeFile(model,JSON.stringify(state));
const app=await startProfileWatchServer({readModelPath:model,port:0,liveController:controller,
  clock,initialPreflight:{status:'PASS'},publishLiveReceipt:()=>assert.fail('No publication of M30'),paperWorker:worker});
try {
  const baseline=calls.length;
  for (const path of ['/app','/api/state?profile=M30','/api/compass?profile=M30']) {
    const response=await fetch(app.address+path);
    assert.equal(response.status,200);
    if(path.includes('compass')) assert.equal((await response.json()).modelVersion,'COMPASS_M5_TREND_V0_3_PULLBACK_HOT');
  }
  assert.equal(calls.length,baseline);
  await sleep(5500);
  assert.equal(calls.length,baseline+1);
  assert.equal((await read()).rows[0].symbol,'SYNTHUSDT');
  assert.equal((await read()).rows[0].status,'AVAILABLE');
} finally { await app.close(); }
console.log('PASS sealed HTTP app, Compass v0.3, UI GETs do not dispatch, independent background tick');
