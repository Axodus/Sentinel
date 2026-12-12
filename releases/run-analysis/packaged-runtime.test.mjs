import assert from 'node:assert/strict';
import { mkdtemp, stat, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const [, , root, stage, predecessor] = process.argv;
const service = join(stage, 'trading-core/services/trading-core');
const load = (path) => import(pathToFileURL(join(service, path)).href);
const { SERVICE_PATHS, createDevServiceController, verifyEffectiveSystemdRoute } = await load('dev/sentinel-profile-watch/dev-service-successor-v1.mjs');
const { createAuthorizationLedger } = await load('scripts/asset-selection-authorization-ledger.mjs');
const { ProfileWatchStore } = await load('dev/sentinel-profile-watch/profile-watch.mjs');
const { verifyCompassScope, COMPASS_SCOPE_PATH } = await load('compass/scope.mjs');
const { M30CloseWatchdog, M30_WATCHDOG_POLICY } = await load('dev/sentinel-profile-watch/m30-close-watchdog.mjs');
const close = Date.parse('2026-12-10T12:00:00Z');
const clock = { now: close + 31_000 };
assert.equal(join(root, SERVICE_PATHS.stage), stage);
const policy = JSON.parse(await readFile(join(root, SERVICE_PATHS.policy)));
const binding = JSON.parse(await readFile(join(stage, 'STAGE-BINDING.json')));
const scope = JSON.parse(await readFile(join(root, COMPASS_SCOPE_PATH)));
assert.equal(verifyCompassScope(scope, policy, binding.packageSha256), scope);
const systemctl = join(root, 'systemctl-fixture');
await writeFile(systemctl, `#!/bin/sh
test "$1" = show && test "$2" = sentinel-profile-watch-dev-v1.service || exit 2
cat <<'OUTPUT'
User=ax-sentinel
Group=ax-sentinel
PrivateNetwork=no
IPAddressDeny=::/0 0.0.0.0/0
IPAddressAllow=127.0.0.0/8 ::1/128 8.8.8.8/32
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
OUTPUT
`, {mode: 0o700});

const ledger = createAuthorizationLedger(join(root, SERVICE_PATHS.c06), () => clock.now);
const authorization = `svc-${predecessor.slice(0, 12)}-${close.toString(36)}`;
await ledger.consume(authorization);
const identity = { username: 'ax-sentinel', uid: 994, gid: 972, euid: 994, egid: 972 };
const neverTrade = () => assert.fail('Transport must never be constructed');
const controller = createDevServiceController({
  offlineMock: true, testRoot: root, identity, now: () => clock.now,
  stateDirectory: join(root, SERVICE_PATHS.store), ledgerFactory: () => ledger,
  lookupHost: async () => ['8.8.8.8'], verifyRuntime: (p) => verifyEffectiveSystemdRoute(p, {systemctl}), transportFactory: neverTrade,
});
assert.deepEqual(await controller.preflight(), { status: 'PASS' });
assert.equal((await controller.run()).status, 'C06_CLOSE_ALREADY_CONSUMED');

const scratch = await mkdtemp(join(tmpdir(), 'sentinel-v3-watchdog-'));
const store = new ProfileWatchStore(join(scratch, 'store'));
let rounds = 0;
let writes = 0;
const update = store.updateWatchdog.bind(store);
store.updateWatchdog = (...args) => { writes += 1; return update(...args); };
const watchdog = new M30CloseWatchdog({
  store, clock: () => clock.now, preflight: async () => {},
  runRound: async () => { rounds += 1; return { status: 'COMPLETED' }; },
});
async function waitFor(predicate) {
  const deadline = Date.now() + 4000;
  while (!await predicate()) {
    assert.ok(Date.now() < deadline, 'timer did not reach expected state');
    await delay(20);
  }
}

try {
  await watchdog.setEnabled(true);
  await writeFile(store.lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
  const lockBefore = await stat(store.lockPath);
  const stateBefore = await readFile(store.statePath);
  await watchdog.start();
  await waitFor(async () => (await watchdog.snapshot()).phase === 'CYCLE_CONTENTION');
  assert.equal(writes, 2, 'one claim attempt with no second diagnostic write');
  await waitFor(() => writes >= 3);
  assert.equal(rounds, 0);
  assert.deepEqual(await readFile(store.statePath), stateBefore);
  assert.equal((await stat(store.lockPath)).ino, lockBefore.ino);
  assert.equal(await readFile(store.lockPath, 'utf8'), `${process.pid}\n`);
  // Only the fixture owner releases its own lock here.
  await unlink(store.lockPath);
  await waitFor(async () => (await watchdog.snapshot()).lastOutcome === 'COMPLETED');
  await Promise.all([watchdog.tick(), watchdog.tick()]);
  assert.equal(rounds, 1);
  assert.equal((await watchdog.snapshot()).policy, M30_WATCHDOG_POLICY);
  watchdog.stop();

  clock.now = close + 1_800_000 + 31_000;
  await store.updateWatchdog((value) => ({ ...value, status: 'RUNNING',
    lastHandledCloseAt: new Date(close + 1_800_000).toISOString() }));
  await writeFile(store.lockPath, 'fixture owner\n', { flag: 'wx', mode: 0o600 });
  await watchdog.start();
  assert.equal((await watchdog.snapshot()).phase, 'CYCLE_CONTENTION');
  assert.equal((await watchdog.snapshot()).enabled, true);
  await unlink(store.lockPath);
  await waitFor(async () => (await watchdog.snapshot()).lastOutcome === 'INTERRUPTED');
  assert.equal((await watchdog.snapshot()).status, 'ARMED');
  assert.equal(rounds, 1);

  await watchdog.setEnabled(false);
  clock.now += 1_800_000;
  await watchdog.tick();
  assert.equal(rounds, 1);
  await watchdog.setEnabled(true);
  clock.now += 100_000;
  await watchdog.tick();
  assert.equal((await watchdog.snapshot()).status, 'SKIPPED_AVAILABILITY_GRACE');
  assert.equal(rounds, 1);

  clock.now = close + 4 * 1_800_000 + 31_000;
  store.updateWatchdog = async () => { throw new Error('fixture write failure'); };
  await watchdog.tick();
  assert.equal((await watchdog.snapshot()).lastError, 'DEV_SERVICE_ANALYSIS_FAILED');
  assert.equal(rounds, 1);
} finally {
  watchdog.stop();
  await rm(scratch, { recursive: true, force: true });
}
console.log('Sealed controller PASS, predecessor C06 blocks replay, watchdog lock/timer PASS');
