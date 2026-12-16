import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [root, stage, invalidTaker] = process.argv.slice(2);
const service = join(stage, 'trading-core/services/trading-core');
const load = (file) => import(pathToFileURL(join(service, file)).href);
const { startProfileWatchServer } = await load('dev/sentinel-profile-watch/server.mjs');
const { createInstalledCompassWorker } = await load('compass/installed-worker.mjs');
const { MODEL, isCurrent } = await load('compass/m5-hot-trial.mjs');
const sample = join(dirname(fileURLToPath(import.meta.url)), '../compass-hot-v03/test/sample.py');
const fixture = JSON.parse(execFileSync('/usr/bin/python3', ['-B', sample], {
  env: { PATH: '/usr/bin:/bin', PYTHONPATH: join(service, 'compass') },
}));
const item = fixture.instruments[0];
let now = Date.parse(fixture.evaluatedAt);
const close = Date.parse(item.eligibilityObservedAt);
const state = { readModelVersion: 1, mode: 'RECORDED_R1M3', source: 'RECORDED_BINANCE_USDM_PUBLIC',
  health: 'VALID_DATA', profileId: 'M30', operationallyActionable: false, newCandidates: [], history: [],
  lastRound: { closeAt: item.eligibilityObservedAt, collectedAt: item.eligibilityAvailableAt,
    finishedAt: item.eligibilityAvailableAt, terminalState: 'COMPLETED', evaluatedCount: 2, universeCount: 2 },
  rows: [{ symbol: item.symbol, direction: 'LONG', state: 'ELIGIBLE', lastObservedAt: item.eligibilityObservedAt },
    { symbol: 'WATCHUSDT', direction: 'SHORT', state: 'WATCH', lastObservedAt: item.eligibilityObservedAt }] };
const publicModel = join(root, 'http-model.json');
await writeFile(publicModel, JSON.stringify(state));
const authDirectory = join(root, 'etc/axodus/sentinel');
const readJson = async file => JSON.parse(await readFile(file));
const binding={packageSha256:'a'.repeat(64)};
const policy={policyId:'fixture-policy',packageSha256:binding.packageSha256};
let scopeEnabled=true;
let active=false, meterBlocked=false;
const attempts = [];
const reservations = [];
const controller = { preflight: async () => ({ status: 'PASS' }), isActive: () => active,
  run: () => assert.fail('Observation must not start a Sentinel round'),
  compassAuthority: async () => ({ policy, binding }),
  sharedMeter: { checkReady: async () => {}, observe: async () => {}, reserve: async (...args) => { if(meterBlocked)throw Error('SHARED_METER_BUDGET_EXHAUSTED');reservations.push(args); } } };
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, opts) => {
  assert.equal(new URL(input).hostname, '127.0.0.1', 'external fetch is forbidden');
  assert.equal(opts?.method ?? 'GET', 'GET');
  return nativeFetch(input, { ...opts, redirect: 'error' });
};
const worker = createInstalledCompassWorker({ controller, clock: () => now, stateReader: async () => state,
  readScope: async () => ({schemaVersion:2,scopeVersion:'COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V2_WATCH',issuer:'AXODUS_SYSTEM_INSTALLER',serviceId:'sentinel-profile-watch-dev-v1',packageSha256:binding.packageSha256,sentinelPolicyId:policy.policyId,enabled:scopeEnabled,host:'fapi.binance.com',maxM30Bars:96,maxM5Bars:96,maxWeightPerMinute:10,sharedBudgetVersion:1,maxWatch:42}),
  nativeTransportFactory: async () => ({ get: async (path, query) => {
    assert.equal(path, '/fapi/v1/klines');
    assert.ok([item.symbol,'WATCHUSDT'].includes(query.symbol));
    assert.equal(query.limit, '96');
    const timeframe = query.interval === '30m' ? 1_800_000 : 300_000;
    const input = query.interval === '30m' ? item.m30 : item.m5;
    assert.equal(Number(query.endTime), (timeframe === 1_800_000 ? close : Math.floor(now / 300_000) * 300_000) - 1);
    attempts.push(query.interval);
    return { status: 200, json: async () => input.map(bar => [Date.parse(bar.closeAt) - timeframe, bar.open,
      bar.high, bar.low, bar.close, bar.baseVolume, Date.parse(bar.closeAt) - 1, bar.quoteVolume, 0, 0,
      invalidTaker && bar === input.at(-1) && query.interval === '5m'
        ? null : (bar.takerBuyQuoteVolume ?? bar.quoteVolume / 2)]) };
  } }) });
const app = await startProfileWatchServer({ port: 0, clock: () => now, liveController: controller,
  readModelPath: publicModel, initialPreflight: { status: 'PASS' }, publishLiveReceipt: () => assert.fail('no publish'),
  compassWorker: { ...worker, tick: async () => {} } });
try {
  const route=app.address+'/api/compass-watch-evidence?profile=M30';
  const headers={'x-sentinel-shadow':'1'};
  const read=async()=>{const before=attempts.length;const response=await fetch(route,{headers});
    assert.equal(response.status,200);const body=await response.json();assert.equal(attempts.length,before);
    return body;};
  assert.equal((await fetch(route)).status,403);
  assert.equal((await fetch(route,{headers:{...headers,origin:'https://invalid.example'}})).status,403);
  assert.deepEqual((await read()).rows.map(row=>row.status),['INCOMPLETE']);
  await worker.tick(state);
  assert.deepEqual(attempts,['30m','5m','30m','5m'],'eligible dispatched before WATCH');
  assert.deepEqual(reservations,[['COMPASS',1],['COMPASS',1],['COMPASS',1],['COMPASS',1]]);
  const warmed=await read();assert.equal(warmed.rows[0].status,'READY');
  assert.equal(warmed.rows[0].m5.length,96);
  assert.doesNotMatch(JSON.stringify(warmed),/ledger|journal|policyId|runId/i);
  const {comparison}=await load('dev/sentinel-profile-watch/shadow/compare.mjs');
  const seed=await (await fetch(app.address+'/api/compass-shadow?profile=M30',{headers})).json();
  seed.watchRows=warmed.rows;
  const trial=comparison(close+1800000,()=>now,async()=>({}));
  const streams=trial.streams(seed);
  assert.ok(streams.includes(item.symbol.toLowerCase()+'@kline_5m'));
  assert.ok(streams.includes('watchusdt@kline_5m'));
  active=true;const beforePriority=attempts.length;await worker.tick(state);assert.equal(attempts.length,beforePriority);
  assert.equal((await read()).status,'BUSY');active=false;
  scopeEnabled=false;
  assert.deepEqual((await read()).rows,[]);
  scopeEnabled=true;
  state.rows[1].state='ELIGIBLE';await writeFile(publicModel,JSON.stringify(state));
  assert.deepEqual((await read()).rows,[],'promoted WATCH leaves the WATCH route');
  assert.equal((await worker.getEvidence(state)).WATCHUSDT.m5.length,96);
  const qualified=await (await fetch(app.address+'/api/compass?profile=M30')).json();
  const promoted=qualified.results.find(row=>row.symbol==='WATCHUSDT');
  assert.ok(promoted);
  assert.notEqual(promoted.state,'UNKNOWN','promoted pair has data-backed classification');
  console.log('PASS actual service HTTP entrypoint: incomplete, warm, promotion, revocation, priority, no GET on read');
} finally {await app.close();await unlink(publicModel);}
const {createCompassEvidenceProvider}=await load('compass/evidence-provider.mjs');
const capState={...state,lastRound:{...state.lastRound,closeAt:item.eligibilityObservedAt,
  finishedAt:item.eligibilityAvailableAt},rows:[
    {...state.rows[0],state:'ELIGIBLE',lastObservedAt:item.eligibilityObservedAt},
    ...Array.from({length:42},(_,i)=>({symbol:`W${String(i).padStart(2,'0')}USDT`,state:'WATCH',
      lastObservedAt:item.eligibilityObservedAt}))]};
const dispatch=[], charged=[];
const bounded=createCompassEvidenceProvider({clock:()=>Date.parse(fixture.evaluatedAt),
  stateReader:async()=>capState,maxPerTick:6,maxPerMinute:10,maxWatch:42,
  sharedMeter:{reserve:async(...a)=>charged.push(a),observe:async()=>{}},
  transport:{get:async(_path,q)=>{dispatch.push(q.symbol);
    const step=q.interval==='30m'?1800000:300000,input=q.interval==='30m'?item.m30:item.m5;
    return {status:200,json:async()=>input.map(b=>[Date.parse(b.closeAt)-step,b.open,b.high,b.low,b.close,
      b.baseVolume,Date.parse(b.closeAt)-1,b.quoteVolume,0,0,b.takerBuyQuoteVolume??b.quoteVolume/2])};}}});
await bounded.tick(capState);
assert.equal(dispatch.length,6);
assert.deepEqual(dispatch.slice(0,2),[item.symbol,item.symbol]);
assert.equal(charged.length,6);
assert.equal(Object.keys(bounded.getWatchEvidence(capState)).length,42);
console.log('PASS 42 WATCH cap: 6 dispatches, 6 metered attempts, ELIGIBLE first');
