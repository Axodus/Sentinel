// Isolated, read-only Compass market evidence. It never touches Sentinel's run ledger.
const M30 = 1_800_000;
const M5 = 300_000;
const SYMBOL = /^[A-Z0-9]{2,20}USDT$/;
const validNumber = value => Number.isFinite(Number(value)) && Number(value) >= 0;
const instant = value => new Date(value).toISOString();

function decodeKlines(body, timeframe, expectedClose, receivedAt) {
  if (!Array.isArray(body) || body.length < 1 || body.length > 96) throw new Error('KLINES_INVALID');
  const rows = body.map(row => {
    if (!Array.isArray(row) || row.length < 8 || !Number.isSafeInteger(row[0]) || !Number.isSafeInteger(row[6])
      || row[6] + 1 !== row[0] + timeframe || row[0] % timeframe !== 0
      || ![1, 2, 3, 4, 5, 7].every(index => validNumber(row[index]))) throw new Error('KLINES_INVALID');
    const [open, high, low, close] = [row[1], row[2], row[3], row[4]].map(Number);
    if (low <= 0 || open <= 0 || close <= 0 || low > Math.min(open, close)
      || high < Math.max(open, close)) throw new Error('KLINES_INVALID');
    const taker = row[10];
    const hasTaker = (typeof taker === 'number' || typeof taker === 'string' && taker.trim() !== '')
      && validNumber(taker) && Number(taker) <= Number(row[7]);
    return { closeAt: instant(row[6] + 1), availableAt: instant(receivedAt), availabilityBasis: 'BACKFILL_RECEIVED_AT',
      closed: true, open, high, low, close, baseVolume: Number(row[5]), quoteVolume: Number(row[7]),
      takerBuyQuoteVolume: hasTaker ? Number(taker) : null };
  });
  if (Date.parse(rows.at(-1).closeAt) !== expectedClose || rows.some((row, i) => i > 0
    && Date.parse(row.closeAt) !== Date.parse(rows[i - 1].closeAt) + timeframe)
    || receivedAt < expectedClose) throw new Error('KLINES_INCOMPLETE_OR_FUTURE');
  return rows;
}

export function createCompassEvidenceProvider({ transport, stateReader, clock = Date.now,
  maxPerMinute = 10, maxPerTick = 6, maxWatch = 42, sharedMeter = null, isSentinelActive = () => false } = {}) {
  if (!transport || typeof transport.get !== 'function' || typeof stateReader !== 'function'
    || sharedMeter && (typeof sharedMeter.reserve !== 'function' || typeof sharedMeter.observe !== 'function')
    || !Number.isInteger(maxPerMinute) || maxPerMinute < 1 || maxPerMinute > 30
    || !Number.isInteger(maxPerTick) || maxPerTick < 1 || maxPerTick > 10) throw new Error('EVIDENCE_PROVIDER_CONFIG_INVALID');
  if (!Number.isInteger(maxWatch) || maxWatch < 0 || maxWatch > 42) throw new Error('EVIDENCE_PROVIDER_CONFIG_INVALID');
  const cache = new Map();
  const attempts = [];
  let active = false; let cursor = 0; let circuitUntil = 0; let lastError = null;
  let requestAbort = null; let requestInFlight = null;
  const key = (symbol, interval) => `${symbol}:${interval}`;
  const cutoff = (time, step) => Math.floor(time / step) * step;
  const validState = state => (state?.source === 'RECORDED_BINANCE_USDM_PUBLIC'
    || state?.source === 'BINANCE_USDM_PUBLIC_REST' && state?.preflight?.status === 'PASS')
    && state?.lastRound?.terminalState === 'COMPLETED' && state?.health === 'VALID_DATA'
    && Array.isArray(state.rows) && Number.isFinite(Date.parse(state.lastRound.finishedAt))
    && Number.isFinite(Date.parse(state.lastRound.closeAt))
    && clock() >= Date.parse(state.lastRound.finishedAt)
    && clock() < Date.parse(state.lastRound.closeAt) + M30;

  async function request(symbol, interval, closeAt, limit) {
    const now = clock();
    while (attempts.length && attempts[0] <= now - 60_000) attempts.shift();
    if (now < circuitUntil || attempts.length >= maxPerMinute || isSentinelActive()) return null;
    attempts.push(now); // Reserve before I/O, including failed/uncertain requests.
    if (sharedMeter) await sharedMeter.reserve('COMPASS', 1);
    requestAbort = new AbortController();
    requestInFlight = transport.get('/fapi/v1/klines', { symbol, interval,
      limit: String(limit), endTime: String(closeAt - 1) }, 5_000, requestAbort.signal);
    let response;
    try { response = await requestInFlight; }
    finally { requestInFlight = null; requestAbort = null; }
    if (sharedMeter) await sharedMeter.observe(response);
    const receivedAt = clock();
    const used = Number(response.headers?.get?.('x-mbx-used-weight-1m'));
    if (Number.isFinite(used) && used >= 2_300) circuitUntil = Math.max(circuitUntil, receivedAt + 60_000);
    if (response.status === 429 || response.status === 418) {
      const retry = Number(response.headers?.get?.('retry-after'));
      circuitUntil = Math.max(circuitUntil, receivedAt + (Number.isFinite(retry) && retry > 0 ? retry * 1_000 : 120_000));
      lastError = `HTTP_${response.status}_RATE_LIMIT`;
      return null;
    }
    if (response.status !== 200) { lastError = `HTTP_${response.status}`; return null; }
    return decodeKlines(await response.json(), interval === '30m' ? M30 : M5, closeAt, receivedAt);
  }

  async function tick(state) {
    if (active || !validState(state) || clock() < circuitUntil || isSentinelActive()) return;
    active = true;
    try {
      const eligible = state.rows.filter(row => row.state === 'ELIGIBLE' && !row.skipped
        && row.lastObservedAt === state.lastRound.closeAt && SYMBOL.test(row.symbol))
        .map(row => row.symbol).sort();
      const watch = state.rows.filter(row => row.state === 'WATCH' && !row.skipped
        && row.lastObservedAt === state.lastRound.closeAt && SYMBOL.test(row.symbol))
        .map(row => row.symbol).sort();
      if (new Set(watch).size !== watch.length || watch.length > maxWatch) {
        lastError = 'WATCH_COHORT_INVALID'; return;
      }
      if (!eligible.length && !watch.length) return;
      const rotate = list => list.length ? list.slice(cursor % list.length).concat(list.slice(0, cursor % list.length)) : [];
      // Eligible symbols always consume seats before WATCH. Both share the existing meter.
      const ordered = [...rotate(eligible), ...rotate(watch)];
      let used = 0;
      for (const symbol of ordered) {
        for (const [interval, step] of [['30m', M30], ['5m', M5]]) {
          if (used >= maxPerTick || clock() < circuitUntil || isSentinelActive()) return;
          const expected = interval === '30m' ? Date.parse(state.lastRound.closeAt) : cutoff(clock(), M5);
          const previous = cache.get(key(symbol, interval));
          if (previous?.closeAt === expected) continue;
          const gap = previous ? Math.round((expected - previous.closeAt) / step) : 96;
          const limit = previous?.rows.length === 96 && gap > 0 && gap < 96 ? gap : 96;
          if (gap <= 0) continue;
          let rows;
          used++; // Count every dispatch, including failed and incomplete responses.
          try { rows = await request(symbol, interval, expected, limit); }
          catch { lastError = 'TRANSPORT_OR_KLINES_INVALID'; return; }
          if (!rows) return;
          const fresh = await stateReader(); // Recheck eligibility before accepting the observation.
          if (!validState(fresh) || fresh.lastRound.closeAt !== state.lastRound.closeAt
            || !fresh.rows.some(row => row.symbol === symbol && ['ELIGIBLE', 'WATCH'].includes(row.state) && !row.skipped
              && row.lastObservedAt === fresh.lastRound.closeAt)) return;
          const merged = previous && limit < 96 ? [...previous.rows, ...rows].slice(-96) : rows;
          if (merged.length !== 96 || merged.some((row, i) => i > 0
            && Date.parse(row.closeAt) !== Date.parse(merged[i - 1].closeAt) + step)) {
            lastError = 'KLINES_WARMING_OR_GAPPED';
            cache.set(key(symbol, interval), { closeAt: expected, rows: merged });
            continue;
          }
          cache.set(key(symbol, interval), { closeAt: expected, rows: merged });
          lastError = null;
        }
        cursor++;
      }
    } finally { active = false; }
  }

  function getEvidence(state) {
    if (!validState(state)) return {};
    const output = {};
    for (const row of state.rows) {
      if (row.state !== 'ELIGIBLE' || row.skipped || row.lastObservedAt !== state.lastRound.closeAt) continue;
      const m30 = cache.get(key(row.symbol, '30m'));
      const m5 = cache.get(key(row.symbol, '5m'));
      const expectedM5 = cutoff(clock(), M5);
      if (!m30 || !m5 || m30.closeAt !== Date.parse(state.lastRound.closeAt) || m5.closeAt !== expectedM5
        || m30.rows.length !== 96 || m5.rows.length !== 96) {
        output[row.symbol] = { unavailableReason: lastError?.includes('RATE_LIMIT') ? 'MARKET_RATE_LIMITED'
          : lastError ? 'MARKET_EVIDENCE_UNAVAILABLE' : 'MARKET_EVIDENCE_WARMING' };
        continue;
      }
      output[row.symbol] = { m30: m30.rows, m5: m5.rows,
        evidenceDeadlineAt: instant(Math.min(Date.parse(state.lastRound.closeAt) + M30, expectedM5 + M5)),
        evidenceRef: `binance-usdm-public-klines:${row.symbol}:30m:${m30.closeAt}:5m:${m5.closeAt}` };
    }
    return output;
  }

  function getWatchEvidence(state) {
    if (!validState(state)) return {};
    const watch = state.rows.filter(row => row.state === 'WATCH' && !row.skipped
      && row.lastObservedAt === state.lastRound.closeAt && SYMBOL.test(row.symbol));
    if (watch.length > maxWatch || new Set(watch.map(row => row.symbol)).size !== watch.length) return {};
    const output = {};
    for (const { symbol } of watch) {
      const m30 = cache.get(key(symbol, '30m'));
      const m5 = cache.get(key(symbol, '5m'));
      const close = Date.parse(state.lastRound.closeAt), expectedM5 = cutoff(clock(), M5);
      const complete = m30?.closeAt === close && m5?.closeAt === expectedM5
        && m30.rows.length === 96 && m5.rows.length === 96;
      output[symbol] = complete ? { m30: m30.rows, m5: m5.rows } : { unavailableReason: 'MARKET_EVIDENCE_WARMING' };
    }
    return output;
  }

  async function pauseForSentinel() {
    requestAbort?.abort();
    if (!requestInFlight) return;
    await Promise.race([requestInFlight.then(() => undefined, () => undefined),
      new Promise((_, reject) => setTimeout(() => reject(new Error('COMPASS_ABORT_INCONCLUSIVE')), 5_500))]);
  }

  return { tick, getEvidence, getWatchEvidence, pauseForSentinel, status: () => ({ cachedSeries: cache.size, attemptsLastMinute: attempts.length,
    circuitUntil: circuitUntil ? instant(circuitUntil) : null, lastError }) };
}
