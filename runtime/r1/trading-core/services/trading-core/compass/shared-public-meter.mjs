import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rmdir, stat, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

// V1 DEV scope: 1,200 local request-weight/minute, 200 reserved for Sentinel,
// 10 for Compass. These are local caps, not claims about unrelated users of an IP.
export const SHARED_PUBLIC_BUDGET_V1 = Object.freeze({ windowMs: 60_000,
  aggregateWeight: 1_200, sentinelReserve: 200, compassWeight: 10, lockWaitMs: 2_000 });

// Fixed USD-M public endpoint weights from Binance's market-data catalog.
export function publicRequestWeight(path, query = {}) {
  if (path === '/fapi/v1/exchangeInfo') return 1;
  if (path === '/fapi/v1/ticker/24hr') return query.symbol ? 1 : 40;
  if (path === '/fapi/v1/ticker/bookTicker') return query.symbol ? 2 : 5;
  if (path === '/fapi/v1/premiumIndex') return query.symbol ? 1 : 10;
  if (path === '/fapi/v1/klines') {
    const limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_500) throw new Error('SHARED_METER_WEIGHT_UNKNOWN');
    return limit < 100 ? 1 : limit < 500 ? 2 : limit <= 1_000 ? 5 : 10;
  }
  if (path === '/fapi/v1/depth') {
    const limit = Number(query.limit ?? 500);
    const weights = new Map([[5, 2], [10, 2], [20, 2], [50, 2], [100, 5], [500, 10], [1_000, 20]]);
    if (!weights.has(limit)) throw new Error('SHARED_METER_WEIGHT_UNKNOWN');
    return weights.get(limit);
  }
  throw new Error('SHARED_METER_WEIGHT_UNKNOWN');
}

export function createSharedPublicMeter({ directory, clock = Date.now,
  budget = SHARED_PUBLIC_BUDGET_V1 } = {}) {
  if (typeof directory !== 'string' || !directory.startsWith('/') || directory === '/'
    || !Number.isInteger(budget.aggregateWeight) || budget.aggregateWeight < 1
    || !Number.isInteger(budget.sentinelReserve) || budget.sentinelReserve < 1
    || !Number.isInteger(budget.compassWeight) || budget.compassWeight < 1
    || budget.sentinelReserve + budget.compassWeight > budget.aggregateWeight) {
    throw new Error('SHARED_METER_CONFIG_INVALID');
  }
  const file = join(directory, 'shared-public-meter-v1.json');
  const lock = join(directory, 'shared-public-meter-v1.lock');
  const archive = join(directory, 'shared-public-meter-v1-baseline.archive');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function durableWrite(target, bytes) {
    let handle;
    try { handle = await open(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600); }
    catch { throw new Error('SHARED_METER_WRITE_FAILED'); }
    try {
      try { await handle.writeFile(bytes); } catch { throw new Error('SHARED_METER_WRITE_FAILED'); }
      try { await handle.sync(); } catch { throw new Error('SHARED_METER_SYNC_FAILED'); }
    } finally { await handle.close(); }
  }

  async function syncDirectory() {
    let parent;
    try { parent = await open(directory, 'r'); await parent.sync(); }
    catch { throw new Error('SHARED_METER_SYNC_FAILED'); }
    finally { await parent?.close(); }
  }

  async function compact(events, state, now, original) {
    if (original.length <= 256_000) return;
    try {
      const info = await lstat(archive);
      if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid()
        || (info.mode & 0o777) !== 0o600 || info.nlink !== 1) throw new Error('SHARED_METER_ARCHIVE_UNTRUSTED');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      await durableWrite(archive, original);
      await syncDirectory();
    }
    const active = state.attempts.map(({ at, weight, scope }) => ({ v: 1, at, kind: 'reserve', weight, scope }));
    active.push({ v: 1, at: now, kind: 'observe',
      used: now - state.observedAt < budget.windowMs ? state.observedWeight : 0,
      observedAt: state.observedAt, circuitUntil: state.circuitUntil });
    const replacement = `${active.map(event => JSON.stringify(event)).join('\n')}\n`;
    if (replacement.length > 256_000) throw new Error('SHARED_METER_ACTIVE_STATE_TOO_LARGE');
    const temporary = join(directory, `shared-public-meter-v1.next-${process.pid}`);
    await durableWrite(temporary, replacement);
    try { await rename(temporary, file); await syncDirectory(); }
    catch { throw new Error('SHARED_METER_SYNC_FAILED'); }
  }

  async function locked(update) {
    const start = performance.now();
    while (true) {
      try { await mkdir(lock, { mode: 0o700 }); break; }
      catch (error) {
        if (error?.code !== 'EEXIST') throw new Error('SHARED_METER_LOCK_CREATE_FAILED');
        if (performance.now() - start >= budget.lockWaitMs) throw new Error('SHARED_METER_LOCK_TIMEOUT');
        await pause(10);
      }
    }
    try {
      let info;
      try { info = await stat(directory); } catch { throw new Error('SHARED_METER_DIRECTORY_UNAVAILABLE'); }
      if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
        throw new Error('SHARED_METER_UNTRUSTED');
      }
      let events, original = '';
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid()
          || (info.mode & 0o777) !== 0o600 || info.nlink !== 1 || info.size > 10_000_000) {
          throw new Error('SHARED_METER_UNTRUSTED');
        }
        try { original = await readFile(file, 'utf8'); }
        catch { throw new Error('SHARED_METER_FILE_READ_FAILED'); }
        if (original && !original.endsWith('\n')) throw new Error('SHARED_METER_FILE_DECODE_FAILED');
        try { events = original ? original.trimEnd().split('\n').map(line => JSON.parse(line)) : []; }
        catch { throw new Error('SHARED_METER_FILE_DECODE_FAILED'); }
      }
      catch (error) {
        if (error?.code !== 'ENOENT') {
          if (error?.message?.startsWith('SHARED_METER_')) throw error;
          throw new Error('SHARED_METER_FILE_METADATA_FAILED');
        }
        events = [];
      }
      const state = { attempts: [], observedWeight: 0, observedAt: 0, circuitUntil: 0 };
      for (const event of events) {
        if (event?.v !== 1 || !Number.isFinite(event.at) || !['reserve', 'observe'].includes(event.kind)) {
          throw new Error('SHARED_METER_INVALID');
        }
        if (event.kind === 'reserve') {
          if (!Number.isInteger(event.weight) || event.weight < 1
            || !['SENTINEL', 'COMPASS'].includes(event.scope)) throw new Error('SHARED_METER_INVALID');
          state.attempts.push(event);
        } else {
          if (!Number.isFinite(event.used) || !Number.isFinite(event.circuitUntil)) throw new Error('SHARED_METER_INVALID');
          state.observedWeight = event.used; state.observedAt = event.observedAt ?? event.at;
          if (!Number.isFinite(state.observedAt) || state.observedAt > event.at) throw new Error('SHARED_METER_INVALID');
          state.circuitUntil = Math.max(state.circuitUntil, event.circuitUntil);
        }
      }
      const now = clock();
      state.attempts = state.attempts.filter(x => x.at > now - budget.windowMs);
      const event = update(state, now);
      if (!event) return;
      await compact(events, state, now, original);
      let handle;
      try { handle = await open(file, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600); }
      catch { throw new Error('SHARED_METER_WRITE_FAILED'); }
      try {
        try { await handle.writeFile(`${JSON.stringify({ v: 1, at: now, ...event })}\n`); }
        catch { throw new Error('SHARED_METER_WRITE_FAILED'); }
        try { await handle.sync(); } catch { throw new Error('SHARED_METER_SYNC_FAILED'); }
      } finally { await handle.close(); }
      await syncDirectory();
    } finally {
      try { await rmdir(lock); } catch { throw new Error('SHARED_METER_LOCK_RELEASE_FAILED'); }
    }
  }

  return {
    checkReady: () => locked(() => null),
    reserve(scope, weight = 1) {
      if (!['SENTINEL', 'COMPASS'].includes(scope) || !Number.isInteger(weight) || weight < 1 || weight > 40) {
        throw new Error('SHARED_METER_REQUEST_INVALID');
      }
      return locked((state, now) => {
        const local = state.attempts.reduce((sum, x) => sum + x.weight, 0);
        const compass = state.attempts.filter(x => x.scope === 'COMPASS').reduce((sum, x) => sum + x.weight, 0);
        const observed = now - state.observedAt < budget.windowMs ? state.observedWeight : 0;
        const ceiling = scope === 'COMPASS' ? budget.aggregateWeight - budget.sentinelReserve : budget.aggregateWeight;
        if (now < state.circuitUntil || Math.max(local, observed) + weight > ceiling
          || scope === 'COMPASS' && compass + weight > budget.compassWeight) {
          throw new Error('SHARED_METER_BUDGET_EXHAUSTED');
        }
        return { kind: 'reserve', weight, scope }; // Persist and sync before dispatch.
      });
    },
    observe(response) {
      return locked((state, now) => {
        const used = Number(response?.headers?.get?.('x-mbx-used-weight-1m'));
        if (Number.isInteger(used) && used >= 0) {
          const prior = now - state.observedAt < budget.windowMs ? state.observedWeight : 0;
          if (used > prior || now - state.observedAt >= budget.windowMs) {
            state.observedWeight = used; state.observedAt = now;
          }
        }
        if (response?.status === 418 || response?.status === 429) {
          const retry = Number(response.headers?.get?.('retry-after'));
          state.circuitUntil = Math.max(state.circuitUntil,
            now + (Number.isFinite(retry) && retry > 0 ? retry * 1_000 : 120_000));
        }
        return { kind: 'observe', used: state.observedWeight, observedAt: state.observedAt, circuitUntil: state.circuitUntil };
      });
    },
  };
}
