import { createCompassEvidenceProvider } from './evidence-provider.mjs';
import { COMPASS_SCOPE_PATH, verifyCompassScope } from './scope.mjs';

export function createInstalledCompassWorker({ controller, stateReader, readScope, nativeTransportFactory,
  clock = Date.now } = {}) {
  if (!controller?.compassAuthority || !controller?.sharedMeter?.checkReady || !controller?.isActive
    || typeof stateReader !== 'function' || typeof readScope !== 'function'
    || typeof nativeTransportFactory !== 'function') throw new Error('COMPASS_WORKER_CONFIG_INVALID');
  let scopeOpen = false;
  let native = null;
  const authorize = async () => {
    if (controller.isActive()) throw new Error('SENTINEL_PRIORITY_ACTIVE');
    const { policy, binding } = await controller.compassAuthority();
    const scope = await readScope(COMPASS_SCOPE_PATH);
    verifyCompassScope(scope, policy, binding.packageSha256);
    await controller.sharedMeter.checkReady();
    return scope;
  };
  const transport = { get: async (path, query, timeout, signal) => {
    await authorize();
    if (path !== '/fapi/v1/klines' || !/^[A-Z0-9]{2,20}USDT$/.test(query.symbol)
      || !['5m', '30m'].includes(query.interval) || !/^(?:[1-9]|[1-9][0-9])$/.test(query.limit)
      || !/^\d{13}$/.test(query.endTime)) throw new Error('COMPASS_GET_SCOPE_INVALID');
    native ??= await nativeTransportFactory();
    return native.get(path, query, timeout, signal);
  } };
  const provider = createCompassEvidenceProvider({ transport, stateReader, clock,
    sharedMeter: controller.sharedMeter, isSentinelActive: controller.isActive,
    maxPerMinute: 10, maxPerTick: 6, maxWatch: 42 });
  return {
    async pauseForSentinel() { scopeOpen = false; await provider.pauseForSentinel(); },
    async tick(state) {
      try { await authorize(); scopeOpen = true; await provider.tick(state); }
      catch { scopeOpen = false; }
    },
    async getEvidence(state) {
      try { await authorize(); scopeOpen = true; }
      catch { scopeOpen = false; }
      if (scopeOpen) return provider.getEvidence(state);
      const output = {};
      for (const row of state?.rows ?? []) if (row.state === 'ELIGIBLE') {
        output[row.symbol] = { unavailableReason: 'MARKET_EVIDENCE_UNAVAILABLE' };
      }
      return output;
    },
    async getWatchEvidence(state) {
      // A local read has no transport path. Revalidate authority even for cached bars.
      try { await authorize(); scopeOpen = true; }
      catch { scopeOpen = false; return { status: 'BLOCKED', rows: [] }; }
      const current = await stateReader();
      const identity = value => JSON.stringify({ source:value?.source, health:value?.health,
        closeAt:value?.lastRound?.closeAt, terminalState:value?.lastRound?.terminalState,
        rows:value?.rows?.map(row => [row.symbol,row.state,row.skipped,row.lastObservedAt]) });
      if (identity(current) !== identity(state)) return { status: 'STALE', rows: [] };
      const watchRows = current.rows.filter(row => row.state === 'WATCH' && !row.skipped
        && row.lastObservedAt === current.lastRound.closeAt);
      if (watchRows.length > 42 || new Set(watchRows.map(row => row.symbol)).size !== watchRows.length)
        return { status: 'COHORT_INVALID', rows: [] };
      const evidence = provider.getWatchEvidence(current);
      return { status: 'READY', rows: current.rows.filter(row => row.state === 'WATCH' && !row.skipped
        && row.lastObservedAt === current.lastRound.closeAt && Object.hasOwn(evidence, row.symbol))
        .map(row => ({ symbol: row.symbol, status: evidence[row.symbol].m5 ? 'READY' : 'INCOMPLETE',
          ...(evidence[row.symbol].m5 ? evidence[row.symbol] : {}) })) };
    },
    status: () => ({ ...provider.status(), scopeStatus: scopeOpen ? 'READY' : 'BLOCKED' }),
  };
}
