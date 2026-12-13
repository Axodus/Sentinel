import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PAPER_WEIGHT, publicRequestWeight } from '../../compass/shared-public-meter.mjs';
import { BinanceUsdMFuturesPublicClient } from '../../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js';

export const SCOPE = '/etc/axodus/sentinel/paper-m1-v1.json';
export const OUTPUT = 'paper-m1-v1.json';
const MINUTE = 60_000, M30 = 30 * MINUTE, HOURS6 = 12 * M30;
const PATH = '/fapi/v1/klines', SYMBOL = /^[A-Z0-9]{2,20}USDT$/;
const iso = t => new Date(t).toISOString();
const floor = (t, step) => Math.floor(t / step) * step;
function requireThat(ok, code = 'M1_INVALID') { if (!ok) throw new Error(code); }

export function checkScope(scope, { policy, binding }, now) {
  const expected = { schemaVersion: 1, consumer: 'PAPER_M1', enabled: true,
    issuer: 'AXODUS_SYSTEM_INSTALLER', serviceId: 'sentinel-profile-watch-dev-v1',
    sentinelPolicyId: policy.policyId, packageSha256: binding.packageSha256,
    host: 'fapi.binance.com', method: 'GET', path: PATH, interval: '1m',
    maxBars: 50, maxWeightPerMinute: PAPER_WEIGHT, continuationMs: M30 };
  requireThat(policy.enabled && policy.packageSha256 === binding.packageSha256 &&
    policy.endpoints.includes(PATH) && scope && Object.keys(scope).length === Object.keys(expected).length + 2 &&
    Object.entries(expected).every(([k, v]) => scope[k] === v) &&
    Number.isSafeInteger(scope.notBefore) && Number.isSafeInteger(scope.expiresAt) &&
    scope.expiresAt - scope.notBefore === HOURS6 && scope.notBefore <= now && now < scope.expiresAt,
    'PAPER_SCOPE_CLOSED');
  return scope;
}

function projectBars(symbol, data, count, close, received) {
  requireThat(SYMBOL.test(symbol) && Array.isArray(data) && data.length === count && count > 0 && count <= 50 &&
    close === floor(received, MINUTE));
  return data.map((row, i) => {
    const end = close - (count - i - 1) * MINUTE;
    requireThat(row.closed && row.openTime === end - MINUTE && row.closeTime === end - 1);
    const values = [row.open, row.high, row.low, row.close, row.volume];
    requireThat(values.every(v => typeof v === 'string' && /^[0-9]{1,24}(?:\.[0-9]{1,18})?$/.test(v)));
    const [o, h, l, c] = values.map(v => BigInt(v.split('.')[0] + (v.split('.')[1] ?? '').padEnd(18, '0')));
    requireThat(l > 0n && l <= o && l <= c && h >= o && h >= c);
    const [open, high, low, closePrice, volume] = values;
    return { symbol, openAt: iso(row.openTime), closeAt: iso(end), receivedAt: iso(received),
      open, high, low, close: closePrice, volume };
  });
}

function eligible(state, now) {
  const r = state?.lastRound;
  if (state?.mode !== 'RECORDED_R1M3' || state?.source !== 'RECORDED_BINANCE_USDM_PUBLIC' ||
      state.profileId !== 'M30' || state.readModelVersion !== 1 || state.operationallyActionable !== false ||
      state.health !== 'VALID_DATA' || r?.terminalState !== 'COMPLETED' ||
      r.closeAt !== iso(floor(now, M30)) || !(Date.parse(r.collectedAt) >= Date.parse(r.closeAt)) ||
      !(Date.parse(r.finishedAt) >= Date.parse(r.collectedAt) && Date.parse(r.finishedAt) <= now) ||
      !Array.isArray(state.rows) || state.rows.length > 1000 ||
      new Set(state.rows.map(x => x.symbol)).size !== state.rows.length) return null;
  return state.rows.filter(x => x.state === 'ELIGIBLE' && !x.skipped && x.lastObservedAt === r.closeAt &&
    typeof x.symbol === 'string' && SYMBOL.test(x.symbol)).map(x => x.symbol).sort();
}

// POSIX authentication, exactly the existing sanitized local reader boundary.
async function trustedTarget(directory, group) {
  const dir = await lstat(directory), uid = process.getuid();
  requireThat(dir.isDirectory() && dir.uid === uid && dir.gid === group &&
    (dir.mode & 0o7777) === 0o750 && await realpath(directory) === directory, 'PAPER_DIRECTORY_INVALID');
  const target = join(directory, OUTPUT);
  const info = await lstat(target).catch(e => { if (e.code !== 'ENOENT') throw e; });
  requireThat(!info || info.isFile() && info.nlink === 1 && info.uid === uid && info.gid === group &&
    (info.mode & 0o7777) === 0o640, 'PAPER_TARGET_INVALID');
  return target;
}

export async function publish(directory, group, snapshot) {
  const target = await trustedTarget(directory, group);
  const uid = process.getuid();
  const temp = join(directory, '.' + OUTPUT + '.' + randomUUID());
  const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(snapshot) + '\n');
      await file.chown(uid, group);
      await file.chmod(0o640);
      await file.sync();
    } finally { await file.close(); }
    await rename(temp, target);
  } catch (error) { await unlink(temp).catch(() => {}); throw error; }
}

export function createPaperWorker({ controller, stateReader, readScope, nativeTransportFactory,
  outputDirectory, publicGroup, clock = Date.now }) {
  const meter = controller.sharedMeter;
  const cache = new Map(), failed = new Map();
  let busy, pending, abort, generation = 0, lastClose, lastSnapshot, activeSession;
  const paused = () => controller.isActive() || clock() % M30 >= M30 - 10_000 ||
    clock() % M30 < 35_000;
  async function read() {
    const raw = await readScope(SCOPE);
    const scope = JSON.parse(raw);
    requireThat(JSON.stringify(scope) === raw.trim(), 'PAPER_SCOPE_CLOSED');
    return scope;
  }

  async function run() {
    if (paused() || clock() % MINUTE < 3000) return;
    const epoch = generation, close = floor(clock(), MINUTE);
    const scope = await read();
    if (!(scope.notBefore <= clock() && clock() < scope.expiresAt)) return;
    const authority = await controller.compassAuthority();
    checkScope(scope, authority, clock());
    const current = () => !paused() && epoch === generation && floor(clock(), MINUTE) === close &&
      clock() >= scope.notBefore && clock() < scope.expiresAt;
    async function recheck() {
      const fresh = checkScope(await read(), authority, clock());
      requireThat(current() && fresh.notBefore === scope.notBefore, 'PAPER_PAUSED');
    }
    if (!current()) return;
    if (activeSession !== scope.notBefore) {
      cache.clear(); failed.clear(); activeSession = scope.notBefore;
    }
    if (lastClose !== close) { failed.clear(); lastClose = close; }
    await trustedTarget(outputDirectory, publicGroup);
    const state = await stateReader();
    const list = eligible(state, clock());
    const candidates = new Set(list ?? []);
    const unsupported = list ? state.rows.filter(row => row.state === 'ELIGIBLE' && !row.skipped &&
      row.lastObservedAt === state.lastRound.closeAt && /^[A-Z0-9]USDT$/.test(row.symbol)) : [];
    // One extra M30 for previously served instruments. No position data flows upstream.
    for (const [symbol, entry] of cache) {
      if (candidates.has(symbol)) entry.until = floor(close, M30) + 2 * M30;
      else if (entry.until <= clock()) cache.delete(symbol);
    }
    const cohort = new Set(cache.keys());
    for (const symbol of candidates) if (cohort.size < PAPER_WEIGHT) cohort.add(symbol);
    const order = [...cohort].sort((a,b) => Number(candidates.has(a)) - Number(candidates.has(b)) ||
      (cache.get(a)?.close ?? 0) - (cache.get(b)?.close ?? 0));
    const symbol = order.find(s => cache.get(s)?.close !== close && !failed.has(s));
    const before = await meter.paperBudget();
    if (symbol && before.remaining && current()) {
      const previous = cache.get(symbol);
      const count = previous ? Math.min(50, (close - previous.close) / MINUTE) : 50;
      requireThat(Number.isInteger(count) && count > 0 && count <= 50);
      const query = { symbol, interval: '1m', limit: String(count), endTime: String(close - 1) };
      try {
        const native = await nativeTransportFactory();
        await recheck();
        await meter.reserve('PAPER_M1', publicRequestWeight(PATH, query), { symbol, close });
        await recheck();
        abort = new AbortController();
        const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(Math.min(4000, scope.expiresAt - clock()))]);
        pending = (async () => {
          const client = new BinanceUsdMFuturesPublicClient({ timeoutMs: 4000,
            transport: { async get(path, params, timeout) {
              requireThat(path === PATH && Object.keys(params).length === 4 &&
                Object.keys(query).every(k => params[k] === query[k]) && current() && !signal.aborted);
              const response = await native.get(path, params, timeout, signal);
              await meter.observe(response);
              requireThat(response.status === 200, 'PAPER_HTTP_ERROR');
              return response;
            } } });
          const data = await client.getKlines(symbol, '1m', count, undefined, close - 1);
          requireThat(!signal.aborted && current(), 'PAPER_PAUSED');
          return projectBars(symbol, data, count, close, clock());
        })();
        const fresh = await pending;
        const latest = await stateReader();
        await recheck();
        requireThat(latest.lastRound?.finishedAt === state.lastRound?.finishedAt &&
          (!candidates.has(symbol) || eligible(latest, clock())?.includes(symbol)), 'PAPER_INPUT_CHANGED');
        const bars = [...(previous?.bars ?? []), ...fresh].slice(-50);
        cache.set(symbol, { bars, close, until: candidates.has(symbol) ? floor(close, M30) + 2*M30 : previous.until });
      } catch (error) {
        const reason = ['PAPER_ALREADY_RESERVED','PAPER_HTTP_ERROR','M1_INVALID','PAPER_INPUT_CHANGED',
          'SHARED_METER_BUDGET_EXHAUSTED'].includes(error.message) ? error.message : 'PAPER_UNAVAILABLE';
        failed.set(symbol, reason);
        if (reason === 'PAPER_INPUT_CHANGED') return;
      } finally { abort = pending = null; }
    }
    if (!current()) return;
    const budget = symbol && before.remaining ? await meter.paperBudget() : before;
    await recheck();
    const rows = [...new Set([...candidates, ...cohort])].map(symbol => {
      const item = cache.get(symbol);
      const status = item?.close === close ? 'AVAILABLE' : !cohort.has(symbol) ? 'CAPACITY' :
        failed.get(symbol) ?? (budget.circuitUntil > clock() ? 'BACKOFF' : !budget.remaining ? 'BUDGET' : 'PENDING');
      return { symbol, kind: candidates.has(symbol) ? 'CANDIDATE' : 'CONTINUITY_ONLY', status,
        bars: status === 'AVAILABLE' ? item.bars : [] };
    });
    for (const {symbol} of unsupported)
      rows.push({symbol, kind: 'CANDIDATE', status: 'UNSUPPORTED_SYMBOL', bars: []});
    const snapshot = { schemaVersion: 1, source: 'BINANCE_USDM_PUBLIC_REST', interval: '1m',
      sentinelCloseAt: list ? state.lastRound.closeAt : null, closeAt: iso(close),
      validUntil: iso(Math.min(close + MINUTE, scope.expiresAt)), budget, rows };
    const fingerprint = JSON.stringify(snapshot);
    if (fingerprint === lastSnapshot) return;
    await publish(outputDirectory, publicGroup, { ...snapshot, publishedAt: iso(clock()) });
    lastSnapshot = fingerprint;
  }
  return {
    tick() {
      if (!busy) busy = run().finally(() => { busy = null; });
      return busy;
    },
    async pauseForSentinel() {
      generation++;
      abort?.abort();
      // Wait for the bounded native request and meter observation, never for a new job.
      if (pending) {
        let timer;
        try {
          await Promise.race([pending.catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, 500); })]);
        } finally { clearTimeout(timer); }
      }
    },
  };
}
