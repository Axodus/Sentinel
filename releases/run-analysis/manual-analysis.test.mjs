import assert from 'node:assert/strict';
import { chmod, cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const base = pathToFileURL(join(process.env.SENTINEL_TEST_STAGE, 'trading-core/services/trading-core')).href;
const watchPath = base + '/dev/sentinel-profile-watch/';
const { createDevServiceController, servicePolicyContract, SERVICE_PATHS, verifyEffectiveSystemdRoute } = await import(watchPath + 'dev-service-successor-v1.mjs');
const { publishSanitizedReceipt } = await import(watchPath + 'dev-session-r1-ui-successor.mjs');
const { readReceiptFile, projectR1M3Receipt } = await import(watchPath + 'receipt-read-model.mjs');
const { startProfileWatchServer } = await import(watchPath + 'server.mjs');
const { ProfileWatchStore } = await import(watchPath + 'profile-watch.mjs');
const { M30CloseWatchdog } = await import(watchPath + 'm30-close-watchdog.mjs');
const { runManualCore } = await import(watchPath + 'manual-public-r1m3.mjs');
const { createAuthorizationLedger } = await import(base + '/scripts/asset-selection-authorization-ledger.mjs');
const M30 = 1_800_000;
const CLOSE = Date.parse('2026-12-10T12:00:00Z');
const symbol = 'BTCUSDT';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-manual-attempt-'));
  let app;
  t.after(async () => {
    await app?.close();
    for (const entry of await readdir(root, {recursive: true, withFileTypes: true})) {
      if (entry.isDirectory()) await chmod(join(entry.parentPath, entry.name), 0o700);
    }
    await rm(root, {recursive: true, force: true});
  });
  const stateDirectory = join(root, 'store');
  const receiptDirectory = join(root, 'receipts');
  const c06 = join(root, 'c06');
  const output = join(root, 'public');
  await Promise.all([mkdir(stateDirectory, {mode: 0o700}), mkdir(receiptDirectory, {mode: 0o700}),
    mkdir(c06, {mode: 0o700}), mkdir(output, {mode: 0o750})]);
  const readModelPath = join(output, 'read-model.json');
  const store = new ProfileWatchStore(stateDirectory);
  const clock = { at: CLOSE + 14 * 60_000 };
  const stage = join(root, SERVICE_PATHS.stage);
  await mkdir(dirname(stage), {recursive: true, mode: 0o755});
  await cp(process.env.SENTINEL_TEST_STAGE, stage, {recursive: true});
  const binding = JSON.parse(await readFile(join(stage, 'STAGE-BINDING.json')));
  const policyPath = join(root, SERVICE_PATHS.policy);
  await mkdir(dirname(policyPath), {recursive: true, mode: 0o755});
  const policy = {schemaVersion: 2, policyVersion: 'SENTINEL_DEV_INSTALL_CONTINUOUS_V3',
    issuer: 'AXODUS_SYSTEM_INSTALLER', policyId: 'fixture-policy', serviceId: servicePolicyContract.serviceId,
    packageSha256: binding.packageSha256, environment: 'SENTINEL_DEV', source: 'BINANCE_USDM_PUBLIC_REST',
    purpose: 'SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY', host: hostname(),
    route: 'SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS', routeAddresses: ['8.8.8.8'], resolverAddresses: ['127.0.0.53'],
    endpoints: servicePolicyContract.endpoints, limits: servicePolicyContract.limits,
    roundBudget: 'UNBOUNDED', notBefore: 1, expiresAt: null, enabled: true, watchdogAllowed: true};
  await writeFile(policyPath, JSON.stringify(policy) + '\n', {mode: 0o440});
  await mkdir(join(root, SERVICE_PATHS.root), {recursive: true, mode: 0o700});
  const systemctl = join(root, 'systemctl-fixture');
  await writeFile(systemctl, `#!/bin/sh
test "$1" = show && test "$2" = sentinel-profile-watch-dev-v1.service || exit 2
cat <<'OUTPUT'
User=ax-sentinel
Group=ax-sentinel
PrivateNetwork=no
IPAddressDeny=::/0 0.0.0.0/0
IPAddressAllow=127.0.0.0/8 ::1/128 8.8.8.8/32
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
OUTPUT
`, {mode: 0o700});
  const ledgerFactory = () => createAuthorizationLedger(c06, () => clock.at);
  const modes = [];
  const acquired = [];
  let active = 0;
  let peak = 0;
  let id = 0;
  const options = {
    testRoot: root, verifyRuntime: (p) => verifyEffectiveSystemdRoute(p, {systemctl}),
    lookupHost: async () => ['8.8.8.8'],
    identity: {username: 'ax-sentinel', uid: 994, euid: 994, gid: 972, egid: 972},
    now: () => clock.at, ids: () => `fixture-run-${++id}`, stateDirectory, receiptDirectory,
    ledgerFactory, offlineMock: true,
    transportFactory: async () => {
      const mode = modes.shift();
      assert.ok(mode, 'unexpected market round');
      acquired.push({ mode, paths: [] });
      const log = acquired.at(-1).paths;
      return {offlineMock: true, async get(path, query) {
        active++; peak = Math.max(peak, active);
        log.push({ path, query });
        try {
          if (path === '/fapi/v1/exchangeInfo') {
            await mode.enter?.();
            if (mode.fail) return {status: 503, json: async () => ({})};
            return {status: 200, json: async () => ({symbols: [{
              symbol, status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'BTC',
            }]})};
          }
          if (path === '/fapi/v1/ticker/24hr') return {status: 200, json: async () => [{
            symbol, quoteVolume: '10000000', priceChangePercent: String(mode.change), closeTime: clock.at,
          }]};
          if (path === '/fapi/v1/klines') {
            const close = mode.expectedClose ?? Math.floor(clock.at / M30) * M30;
            assert.equal(query.endTime, close - 1);
            return {status: 200, json: async () => Array.from({length: 12}, (_, i) => {
              const open = 100 + i;
              const start = close - (12 - i) * M30;
              return [start, String(open), String(open + 1.03), String(open - 0.03),
                String(open + 1), '30000', start + M30 - 1, i >= 8 ? '9000000' : '3000000'];
            })};
          }
          if (path === '/fapi/v1/depth') return {status: 200, json: async () => ({
            E: clock.at, T: clock.at,
            bids: [['110.99', mode.thin ? '1' : '1000']], asks: [['111.01', mode.thin ? '1' : '1000']],
          })};
          assert.fail(`unexpected endpoint ${path}`);
        } finally { active--; }
      }};
    },
  };
  const controller = createDevServiceController(options);
  const watchdog = new M30CloseWatchdog({store, clock: () => clock.at,
    runRound: async () => assert.fail('watchdog must use server executor'), preflight: () => controller.preflight()});
  app = await startProfileWatchServer({stateDirectory, readModelPath, port: 0, clock: () => clock.at,
    liveController: controller, watchdog, initialPreflight: {status: 'PASS'}, liveSource: 'SIMULATED_PUBLIC_REST',
    publishLiveReceipt: (receiptPath) => publishSanitizedReceipt({receiptPath, readReceipt: readReceiptFile,
      project: projectR1M3Receipt, privateDirectory: receiptDirectory, publicModel: readModelPath,
      publicGroup: process.getgid(), trustedPublicParent: true})});
  const page = await (await fetch(app.address)).text();
  const csrf = page.match(/name="sentinel-csrf-token" content="([a-f0-9]{64})"/)?.[1];
  assert.ok(csrf);
  const headers = {origin: app.address, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
    'x-sentinel-csrf': csrf};
  const post = (url, custom = headers) => fetch(app.address + url, {method: 'POST', headers: custom});
  const get = async () => {
    const response = await fetch(app.address + '/api/state?profile=M30');
    const state = await response.json();
    assert.equal(response.status, 200, JSON.stringify(state));
    return state;
  };
  const receipts = async () => Promise.all((await readdir(receiptDirectory))
    .map(async path => JSON.parse(await readFile(join(receiptDirectory, path), 'utf8'))));
  const revoke = async () => {
    await rm(policyPath);
    await writeFile(policyPath, JSON.stringify({...policy, enabled: false}) + '\n', {mode: 0o440});
  };
  return { options, revoke, clock, controller, watchdog, modes, acquired, get, post, headers, store, receipts,
    ledgerFactory, page, maxConcurrency: () => peak };
}

async function until(fn, label) {
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(20);
  }
  assert.fail(`Timed out: ${label}`);
}

const manual = '/api/refresh?profile=M30';
const countReceipts = async (f, count) => {
  const state = await f.get();
  return !state.manualAnalysis.running && state.manualAnalysis.queued === 0
    && (await f.receipts()).length === count ? state : null;
};
const queue = async (f) => {
  const result = await f.post(manual);
  assert.equal(result.status, 202);
  const body = await result.json();
  assert.equal(body.cycle, 'QUEUED');
  return body.manualAnalysis;
};

test('a manual admitted just before a close keeps its actual candle when collection crosses the boundary', async (t) => {
  const f = await fixture(t);
  f.clock.at = CLOSE + M30 - 1;
  f.modes.push({change: 7, expectedClose: CLOSE});
  const controller = createDevServiceController({...f.options, runCore: (options) => {
    f.clock.at += 1000;
    return runManualCore(options);
  }});
  const result = await controller.run({trigger: 'MANUAL'});
  assert.equal(result.terminalState, 'COMPLETED');
  assert.equal(result.receipt.closeAt, new Date(CLOSE).toISOString());
  assert.equal((await f.store.read()).profiles.M30.history.length, 1);
  assert.equal(f.acquired.length, 1);
});

test('HTTP manual repeats one closed M30 outside scheduler grace, queues and preserves last success', async (t) => {
  const f = await fixture(t);
  assert.match(f.page, /Manual requests queued:/);
  const denied = await f.post(manual, {...f.headers, origin: 'http://127.0.0.1:1'});
  assert.equal(denied.status, 403);
  assert.equal((await f.ledgerFactory().audit()).length, 0);
  f.modes.push({fail: true});
  await queue(f);
  let state = await until(() => countReceipts(f, 1), 'first manual failure');
  assert.equal(state.lastRound.terminalState, 'INCONCLUSIVE');
  assert.equal(state.lastRound.trigger, 'MANUAL');
  assert.equal((await f.store.read()).profiles.M30.history.length, 0);

  f.clock.at += 1000;
  f.modes.push({change: -1.25});
  await queue(f);
  state = await until(() => countReceipts(f, 2), 'manual after failure');
  assert.equal(state.lastRound.terminalState, 'COMPLETED');
  assert.equal(state.rows[0].ticker24hChangePct, -1.25);

  f.clock.at += 1000;
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  f.modes.push({change: 2.75, enter: () => hold}, {fail: true});
  try {
    await queue(f);
    await until(() => f.acquired.length === 3, 'third attempt in transport');
    const enqueued = await queue(f);
    assert.equal(enqueued.running, true);
    assert.equal(enqueued.queued, 1);
    assert.equal(f.acquired.length, 3);
  } finally { release(); }

  f.clock.at += 1000;
  state = await until(() => countReceipts(f, 4), 'queued manual failure');
  assert.equal(state.lastRound.terminalState, 'INCONCLUSIVE');
  assert.equal(state.lastSuccessfulRound.lastRound.closeAt, new Date(CLOSE).toISOString());
  assert.equal(state.lastSuccessfulRound.rows[0].ticker24hChangePct, 2.75);
  assert.equal(state.rows[0].state, 'STALE');
  assert.equal(state.history.length, 1);
  assert.equal(state.manualAnalysis.lastAttempt.terminalState, 'INCONCLUSIVE');
  const privateState = await f.store.read();
  assert.equal(privateState.cursor, 1);
  assert.equal(privateState.profiles.M30.history.length, 1);
  assert.equal(privateState.profiles.M30.pairs[symbol].votes.length, 0);
  assert.equal(f.maxConcurrency(), 1);
  const receipts = await f.receipts();
  assert.equal(new Set(receipts.map(r => r.closeAt)).size, 1);
  assert.equal(new Set(receipts.map(r => r.authorizationId)).size, 4);
  assert.ok(receipts.every(r => r.attemptVersion === 1 && r.trigger === 'MANUAL' && /^svc-manual-v1-/.test(r.authorizationId)));
  const ledger = await f.ledgerFactory().audit();
  assert.equal(ledger.length, 4);
  assert.ok(receipts.every(r => ledger.some(entry => entry.authorizationId === r.authorizationId && entry.runId === r.runId)));
  assert.ok(!JSON.stringify(state).includes('svc-manual-v1-'));
  assert.ok(!JSON.stringify(state).includes('fixture-run-'));
});

test('watchdog owns its schedule and C06 still rejects both duplicate auto and reused manual identity', async (t) => {
  const f = await fixture(t);
  f.modes.push({change: 0});
  await queue(f);
  await until(() => countReceipts(f, 1), 'first manual');
  await f.watchdog.setEnabled(true);
  f.clock.at = CLOSE + M30 + 31_000;
  f.modes.push({change: 1});
  await f.watchdog.tick();
  let state = await f.get();
  assert.equal(state.lastRound.trigger, 'SCHEDULE');
  assert.equal(state.watchdog.lastHandledCloseAt, new Date(CLOSE + M30).toISOString());
  await f.watchdog.tick();
  assert.equal(f.acquired.length, 2);

  f.clock.at += 1000;
  f.modes.push({change: -3, thin: true});
  await queue(f);
  state = await until(() => countReceipts(f, 3), 'new manual on already published scheduled close');
  assert.equal(state.lastRound.trigger, 'MANUAL');
  assert.equal(state.rows[0].ticker24hChangePct, -3);
  assert.equal(state.rows[0].state, 'EXCLUDED');
  assert.equal(state.history.length, 2);
  assert.equal(state.watchdog.lastTrigger, 'SCHEDULE');
  assert.equal((await f.controller.run({trigger: 'SCHEDULE'})).status, 'C06_CLOSE_ALREADY_CONSUMED');

  const restarted = createDevServiceController({...f.options, ids: () => 'fixture-run-3'});
  await assert.rejects(restarted.run({trigger: 'MANUAL'}), /AUTHORIZATION_ALREADY_CONSUMED/);
  assert.equal(f.acquired.length, 3);
  await f.revoke();
  await assert.rejects(f.controller.run({trigger: 'MANUAL'}), /DEV_SERVICE_POLICY_INVALID_OR_EXPIRED/);
  assert.equal((await f.ledgerFactory().audit()).length, 3);
});

test('legacy scheduled C06 and receipts remain valid alongside a fresh manual attempt', async (t) => {
  const f = await fixture(t);
  const historicalAuthorization = `svc-${process.env.SENTINEL_R1_SHA.slice(0, 12)}-${CLOSE.toString(36)}`;
  const ledger = f.ledgerFactory();
  const legacy = await ledger.consume(historicalAuthorization, 'legacy-round');
  await legacy.finish('SUCCESS_WITH_CANDIDATES');
  const before = await ledger.audit([historicalAuthorization]);
  assert.equal((await f.controller.run()).status, 'C06_CLOSE_ALREADY_CONSUMED');
  f.modes.push({change: 1});
  await queue(f);
  await until(() => countReceipts(f, 1), 'manual beside predecessor C06');
  assert.deepEqual(await ledger.audit([historicalAuthorization]), before);
  assert.equal(f.acquired.length, 1);
  const [receipt] = await f.receipts();
  const { attemptVersion, trigger, ...legacyShape } = receipt;
  assert.equal(projectR1M3Receipt(legacyShape).lastRound.trigger, 'RECORDED');
  assert.throws(() => projectR1M3Receipt({...legacyShape, attemptVersion, trigger: 'OTHER'}),
    /R1M3_ATTEMPT_CONTRACT_INVALID/);
});

test('manual first does not consume the scheduled close and altered manual grants fail before C06', async (t) => {
  const f = await fixture(t);
  f.clock.at = CLOSE + 31_000;
  const mismatched = createDevServiceController({ ...f.options, runCore: (options) => runManualCore({
    ...options, readGrant: async () => ({ ...await options.readGrant(), schemaVersion: 1 }),
  }) });
  await assert.rejects(mismatched.run({ trigger: 'MANUAL' }), /DEV_SERVICE_ROUND_AUTHORITY_INVALID/);
  assert.equal((await f.ledgerFactory().audit()).length, 0);
  assert.equal(f.acquired.length, 0);

  f.modes.push({change: 3});
  await queue(f);
  await until(() => countReceipts(f, 1), 'manual within the close grace');
  await f.watchdog.setEnabled(true);
  f.modes.push({change: 4});
  await f.watchdog.tick();
  await f.watchdog.tick();
  const state = await f.get();
  assert.equal(state.lastRound.trigger, 'SCHEDULE');
  assert.equal(state.rows[0].ticker24hChangePct, 4);
  assert.equal(state.history.length, 1);
  assert.equal((await f.store.read()).cursor, 1);
  assert.equal(f.acquired.length, 2);
  const entries = await f.ledgerFactory().audit();
  assert.equal(entries.length, 2);
  assert.ok(entries.some(entry => /^svc-[0-9a-f]{12}-/.test(entry.authorizationId)));
});
