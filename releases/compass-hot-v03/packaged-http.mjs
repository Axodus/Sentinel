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
const sample = join(dirname(fileURLToPath(import.meta.url)), 'test/sample.py');
const fixture = JSON.parse(execFileSync('/usr/bin/python3', ['-B', sample], {
  env: { PATH: '/usr/bin:/bin', PYTHONPATH: join(service, 'compass') },
}));
const item = fixture.instruments[0];
const now = Date.parse(fixture.evaluatedAt);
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
const policy = await readJson(join(authDirectory, 'sentinel-profile-watch-dev-v2.json'));
const binding = await readJson(join(stage, 'STAGE-BINDING.json'));
const attempts = [];
const reservations = [];
const controller = { preflight: async () => ({ status: 'PASS' }), isActive: () => false,
  run: () => assert.fail('Observation must not start a Sentinel round'),
  compassAuthority: async () => ({ policy, binding }),
  sharedMeter: { checkReady: async () => {}, observe: async () => {}, reserve: async (...args) => reservations.push(args) } };
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, opts) => {
  assert.equal(new URL(input).hostname, '127.0.0.1', 'external fetch is forbidden');
  assert.equal(opts?.method ?? 'GET', 'GET');
  return nativeFetch(input, { ...opts, redirect: 'error' });
};
const worker = createInstalledCompassWorker({ controller, clock: () => now, stateReader: async () => state,
  readScope: () => readJson(join(authDirectory, 'compass-public-read-v1.json')),
  nativeTransportFactory: async () => ({ get: async (path, query) => {
    assert.equal(path, '/fapi/v1/klines');
    assert.equal(query.symbol, item.symbol);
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
  const route = app.address + '/api/compass?profile=M30';
  const before = await (await fetch(route)).json();
  assert.equal(before.modelVersion, MODEL);
  assert.equal(before.results[0].state, 'UNKNOWN');
  assert.equal(isCurrent(before, now), true);
  assert.deepEqual(attempts, []);
  await worker.tick(state);
  const after = await (await fetch(route)).json();
  const repeat = await (await fetch(route)).json();
  assert.deepEqual(after, repeat);
  assert.equal(after.status, 'CURRENT');
  assert.equal(after.eligibleCount, 1);
  assert.equal(after.results[0].state, invalidTaker ? 'UNKNOWN' : 'HOT');
  assert.equal(after.results[0].baselineState, 'HOT');
  if (invalidTaker) assert.deepEqual(after.results[0].reasons, ['M5_DIRECTIONAL_VOLUME_UNAVAILABLE']);
  assert.equal(after.results[0].baselineVersion, 'COMPASS_M5_TREND_V0_2');
  assert.equal(after.results[0].evidenceTime, fixture.evaluatedAt);
  assert.deepEqual(attempts, ['30m', '5m']);
  assert.deepEqual(reservations, [['COMPASS', 1], ['COMPASS', 1]]);
  assert.equal((await fetch(app.address + '/')).status, 200);
  assert.equal((await (await fetch(app.address + '/api/state?profile=M30')).json()).rows.length, 2);
  console.log(invalidTaker ? 'Sealed HTTP: null taker quote is UNKNOWN; v0.2 baseline retained'
    : 'Sealed HTTP: UNKNOWN → HOT; same-evidence baseline; 2 typed mocked GETs; repeat API reads add zero GETs');
} finally {
  await app.close();
  await unlink(publicModel);
}
