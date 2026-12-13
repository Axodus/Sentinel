import { createHash } from 'node:crypto';
import { BinanceUsdMFuturesPublicClient } from '../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js';
import { runOfflineSelection } from './asset-selection-offline.mjs';

import {WIDE_M30,WIDE_M30_LIMITS,wideM30Rows} from '../dev/sentinel-profile-watch/m30-wide-round.mjs';
import {setTimeout as delay} from 'node:timers/promises';
const MAX_REQUESTS = 30;
const MAX_DURATION_MS = 600_000;
const MAX_SHORTLIST = 5;
const MAX_M30_CANDLES = 50;
const PROFILE_SYMBOL = /^[A-Z0-9]{1,20}USDT$/;
const evidenceSymbol = (value) => typeof value === 'string' && /^[\x21-\x7e]{1,64}$/.test(value)
  ? value : null;

function partitionExchangeInfo(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.symbols)) {
    throw new Error('EXCHANGE_INFO_RESPONSE_MALFORMED');
  }
  const nativeRows = [];
  const nativeIndexes = [];
  const excluded = [];
  for (const [rowIndex, row] of body.symbols.entries()) {
    const symbol = evidenceSymbol(row?.symbol);
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || typeof row.symbol !== 'string' || typeof row.status !== 'string'
      || typeof row.contractType !== 'string' || typeof row.quoteAsset !== 'string'
      || typeof row.baseAsset !== 'string') {
      excluded.push({ rowIndex, symbol, reason: 'MALFORMED_NATIVE_ROW' });
      continue;
    }
    nativeIndexes.push(rowIndex);
    nativeRows.push({ symbol: row.symbol, status: row.status, contractType: row.contractType,
      quoteAsset: row.quoteAsset, baseAsset: row.baseAsset,
      filters: Array.isArray(row.filters) ? row.filters.filter((item) => item && typeof item === 'object'
        && !Array.isArray(item)).map((item) => Object.fromEntries(
        ['filterType', 'tickSize', 'stepSize', 'minQty', 'minNotional', 'notional']
          .filter((key) => typeof item[key] === 'string').map((key) => [key, item[key]]))) : undefined });
  }
  const counts = new Map();
  for (const row of nativeRows) counts.set(row.symbol, (counts.get(row.symbol) ?? 0) + 1);
  const supported = [];
  for (const [nativeIndex, row] of nativeRows.entries()) {
    if (row.status !== 'TRADING' || row.contractType !== 'PERPETUAL' || row.quoteAsset !== 'USDT') continue;
    const reason = counts.get(row.symbol) > 1 ? 'DUPLICATE_NATIVE_SYMBOL'
      : !PROFILE_SYMBOL.test(row.symbol) ? 'PROFILE_SYMBOL_UNSUPPORTED' : null;
    if (reason) excluded.push({ rowIndex: nativeIndexes[nativeIndex],
      symbol: evidenceSymbol(row.symbol), reason });
    else supported.push(row);
  }
  return { nativeRows, supported, excluded, rawExchangeInfoRows: body.symbols.length };
}

function neutralMarketSnapshot(exchangeInfo, tickers, shortlist, collectedAt, sourceLabel,
  acquisitionPolicyRevision = 'binance-usdm-public-top-volume-five-v1', profileExclusions = [], rawExchangeInfoRows = 0) {
  const bySymbol = new Map(tickers.map((ticker) => [ticker.symbol, ticker]));
  const selected = new Set(shortlist.map((item) => item.symbol));
  const excludedSymbols = new Set(profileExclusions.map((item) => item.symbol).filter((symbol) => symbol !== null));
  const instruments = [...exchangeInfo.symbols].sort((left, right) => left.symbol.localeCompare(right.symbol)).map((instrument) => {
    const ticker = bySymbol.get(instrument.symbol);
    const quoteVolume = ticker ? Number(ticker.quoteVolume) : null;
    const tickerStatus = !ticker ? 'UNAVAILABLE'
      : !Number.isFinite(quoteVolume) || quoteVolume < 0 ? 'INVALID' : 'VALID';
    const baseEligible = instrument.status === 'TRADING' && instrument.contractType === 'PERPETUAL' && instrument.quoteAsset === 'USDT';
    return { instrument, ticker24h: { status: tickerStatus, sourceTime: null, batchCollectionCompletedAt: collectedAt,
      data: ticker ? { quoteVolumeUSDT: ticker.quoteVolume, tradeCount: ticker.count,
        lastPrice: ticker.lastPrice, highPrice: ticker.highPrice, lowPrice: ticker.lowPrice } : null },
      shortlisted: selected.has(instrument.symbol),
      ...(!selected.has(instrument.symbol) ? { detail: { status: 'NOT_COLLECTED',
        reason: excludedSymbols.has(instrument.symbol) ? 'NOT_COLLECTED_FOR_DETAIL' : baseEligible
          ? (acquisitionPolicyRevision === 'binance-usdm-public-top-volume-five-v1'
            ? 'OUTSIDE_TOP_FIVE_VOLUME_SHORTLIST' : 'BUDGET_NOT_REEVALUATED')
          : 'BASE_MARKET_FILTER' } } : {}) };
  });
  const identity = { sourceLabel, collectedAt, acquisitionPolicyRevision, instruments };
  const snapshotId = `market:sha256:${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}`;
  return { schemaVersion: '1', snapshotId, source: sourceLabel ?? 'INJECTED_PUBLIC_REST', acquisitionPolicyRevision,
    collectionCompletedAt: collectedAt, collectionClock: sourceLabel === 'SYNTHETIC_PUBLIC_REST' ? 'CONTROLLED_FIXTURE' : 'ROUND_CLOCK',
    sourceTime: null, instruments,
    coverage: { rawExchangeInfoRows, malformedRowCount: rawExchangeInfoRows - instruments.length,
      baseUniverseCount: instruments.length, tickerValidCount: instruments.filter((item) => item.ticker24h.status === 'VALID').length,
      tickerInvalidCount: instruments.filter((item) => item.ticker24h.status === 'INVALID').length,
      tickerUnavailableCount: instruments.filter((item) => item.ticker24h.status === 'UNAVAILABLE').length,
      shortlistedCount: selected.size, detailNotCollectedCount: instruments.length - selected.size } };
}

export function createBoundedPublicRound({ transport, consumeAuthorization, now = Date.now,
  scheduleTimeout = setTimeout, cancelTimeout = clearTimeout, preemptionSignal, recordStage, sourceLabel, wide = false, pace = (ms,signal)=>delay(ms,undefined,{signal}) } = {}) {
  if (!transport || typeof transport.get !== 'function') throw new Error('EXPLICIT_TRANSPORT_REQUIRED');
  if (typeof consumeAuthorization !== 'function') throw new Error('AUTHORIZATION_LEDGER_REQUIRED');
  let used = false;
  let requests = 0;
  let terminalError;
  let tail = Promise.resolve();
  let deadline;
  const abortController = new AbortController();

  const serialTransport = {
    get(path, query, requestedTimeoutMs) {
      const operation = tail.then(async () => {
        if (terminalError) throw terminalError;
        const remaining = deadline - now();
        if (remaining <= 0) throw new Error('ROUND_DEADLINE_EXPIRED');
        if (requests >= MAX_REQUESTS) throw new Error('REQUEST_BUDGET_EXHAUSTED');
        requests += 1;
        try {
          const response = await transport.get(path, query, Math.min(requestedTimeoutMs, remaining), abortController.signal);
          if (terminalError) throw terminalError;
          if (now() >= deadline) throw new Error('ROUND_DEADLINE_EXPIRED');
          if (response.status === 418 || response.status === 429) throw new Error(`RATE_LIMIT_STOP:${response.status}`);
          if (response.status < 200 || response.status >= 300) throw new Error(`HTTP_STOP:${response.status}`);
          return response;
        } catch (error) {
          terminalError ??= error;
          throw terminalError;
        }
      });
      tail = operation.then(() => undefined, () => undefined);
      return operation;
    },
  };
  let pacing = Promise.resolve();
  const wideGet = async (path,query,weight) => {
    const slot=pacing.then(()=>{
      if(terminalError||abortController.signal.aborted) throw terminalError??new Error('ROUND_CANCELED');
      if(deadline-now()<5000) throw new Error('ROUND_DEADLINE_EXPIRED');
      if(requests>=WIDE_M30_LIMITS.requests) throw new Error('REQUEST_BUDGET_EXHAUSTED');
      requests++;
      return {response:transport.get(path,query,Math.min(5000,deadline-now()),abortController.signal)};
    });
    pacing=slot.then(()=>pace(weight*125,abortController.signal)).catch(()=>{});
    try {
      const {response}=await slot;
      const r=await response;
      if(terminalError||now()>=deadline) throw terminalError??new Error('ROUND_DEADLINE_EXPIRED');
      if(r.status===418||r.status===429) throw new Error('RATE_LIMIT_STOP:'+r.status);
      const body=await r.json();
      if(path==='/fapi/v1/klines'&&r.status===400&&body?.code===-1121) return null;
      if(r.status<200||r.status>=300) throw new Error('HTTP_STOP:'+r.status);
      return body;
    } catch(error){terminalError??=error; throw terminalError;}
  };
  const client = new BinanceUsdMFuturesPublicClient({ transport: serialTransport });

  async function run({ authorizationId, evaluatedAt, m30RequestLimit, absoluteDeadlineAt,
    selectShortlist } = {}) {
    if (used) throw new Error('ROUND_ALREADY_CONSUMED');
    if (preemptionSignal?.aborted) throw new Error('M30_PREEMPTED_BEFORE_START');
    if (typeof authorizationId !== 'string' || !authorizationId.trim()) throw new Error('AUTHORIZATION_ID_REQUIRED');
    if (!Number.isFinite(evaluatedAt)) throw new Error('EVALUATION_TIME_REQUIRED');
    used = true;
    const admissionStarted = process.hrtime.bigint();
    let receipt;
    try { receipt = await consumeAuthorization(authorizationId); }
    finally { recordStage?.('admission', Number(process.hrtime.bigint() - admissionStarted) / 1e6); }
    const startedAt = now();
    deadline = Math.min(startedAt + MAX_DURATION_MS,
      Number.isFinite(absoluteDeadlineAt) ? absoluteDeadlineAt : Number.POSITIVE_INFINITY);
    let marketSnapshot = null;
    let ticker24hObservations = [];
    let allocation = null;
    let discoveredSymbols = [];
    let profileExclusions = [];
    let profileCoverage = null;
    let timeoutHandle;
    let removePreemption = () => {};
    const timedOut = new Promise((resolve) => {
      timeoutHandle = scheduleTimeout(() => {
        terminalError ??= new Error('ROUND_DEADLINE_EXPIRED');
        abortController.abort(terminalError);
        resolve({ fixture: 'INJECTED_PUBLIC_REST', parameterRevision: 'pilot-m30-offline-fixture-v2',
          history: [{ evaluatedAt: new Date(evaluatedAt).toISOString(), status: 'COLLECTION_FAILURE',
            stage: 'deadline', error: String(terminalError), rows: [] }] });
      }, Math.max(0, deadline - now()));
    });
    const preempted = new Promise((resolve) => {
      if (!preemptionSignal) return;
      const stop = () => {
        terminalError ??= new Error('M30_PREEMPTED_BY_P0_OR_OBSERVER_LOSS');
        abortController.abort(terminalError);
        resolve({ fixture: 'INJECTED_PUBLIC_REST', parameterRevision: 'pilot-m30-offline-fixture-v2',
          history: [{ evaluatedAt: new Date(evaluatedAt).toISOString(), status: 'COLLECTION_FAILURE',
            stage: 'preemption', error: String(terminalError), rows: [] }] });
      };
      preemptionSignal.addEventListener('abort', stop, { once: true });
      removePreemption = () => preemptionSignal.removeEventListener('abort', stop);
      if (preemptionSignal.aborted) stop();
    });
    let workSettled = false;
    const wideWork=async()=>{
      const partition=partitionExchangeInfo(await wideGet('/fapi/v1/exchangeInfo',{},1));
      profileExclusions=partition.excluded;
      const symbols=partition.supported.map(r=>r.symbol).sort();
      if(!symbols.length||symbols.length>WIDE_M30_LIMITS.shortlist) throw new Error('M30_UNIVERSE_SIZE_INVALID');
      discoveredSymbols=symbols;
      const tickers=await wideGet('/fapi/v1/ticker/24hr',{},40);
      if(!Array.isArray(tickers)) throw new Error('M30_TICKER_RESPONSE_INVALID');
      ticker24hObservations=tickers.filter(item=>typeof item?.symbol==='string'&&item.priceChangePercent!==undefined
        &&Number.isSafeInteger(item.closeTime)&&item.closeTime<=8640000000000000&&item.closeTime>=0)
        .map(item=>({symbol:item.symbol,priceChangePercent:item.priceChangePercent,observedAt:new Date(item.closeTime).toISOString()}));
      const rows=await wideM30Rows({symbols,closeAt:evaluatedAt,now,signal:abortController.signal,
        readKlines:async query=>{
          const data=await wideGet('/fapi/v1/klines',query,1);
          return data===null?{kind:'UNAVAILABLE'}:{kind:'OK',rows:data};
        },
        readBook:symbol=>wideGet('/fapi/v1/depth',{symbol,limit:20},2)});
      marketSnapshot=neutralMarketSnapshot({symbols:partition.nativeRows},tickers,partition.supported,
        new Date(now()).toISOString(),sourceLabel,WIDE_M30,profileExclusions,partition.rawExchangeInfoRows);
      allocation={selected:symbols,skipped:[],policyRevision:WIDE_M30};
      const evaluated=rows.filter(r=>r.closedCandleCloseTime!==null).length;
      const status=!evaluated?'INSUFFICIENT_OR_STALE_DATA':
        rows.some(r=>r.hardFilters==='PASS'&&r.passed===3)?'SUCCESS_WITH_CANDIDATES':'SUCCESS_NO_ELIGIBLE_CANDIDATES';
      const close=new Date(evaluatedAt).toISOString();
      return {parameterRevision:WIDE_M30,history:[{evaluatedAt:close,candleCutoffAt:close,status,rows,
        coverage:{evaluatedCount:evaluated},snapshotId:marketSnapshot.snapshotId}]};
    };
    const work = (wide ? wideWork().catch(error=>({parameterRevision:WIDE_M30,
      history:[{status:'COLLECTION_FAILURE',stage:'source',rows:[],error:String(error)}]})) : runOfflineSelection({
      closeTimes: [evaluatedAt],
      evaluationNow: now,
      m30RequestLimit,
      recordStage,
      sourceLabel,
      sourceFactory: async (closeTime) => {
        const exchangeResponse = await serialTransport.get('/fapi/v1/exchangeInfo', {}, 5_000);
        const partition = partitionExchangeInfo(await exchangeResponse.json());
        const exchangeInfo = { symbols: partition.nativeRows };
        profileExclusions = partition.excluded;
        const tickers = await client.get24hTickers();
        ticker24hObservations = tickers.flatMap((item) => item.priceChangePercent !== undefined
          && Number.isFinite(item.closeTime) ? [{ symbol: item.symbol,
            priceChangePercent: item.priceChangePercent, observedAt: new Date(item.closeTime).toISOString() }] : []);
        const eligible = partition.supported;
        const bySymbol = new Map(tickers.map((item) => [item.symbol, item]));
        const orderedEligible = eligible.sort((left, right) => {
          const volumeDifference = Number(bySymbol.get(right.symbol)?.quoteVolume ?? 0)
            - Number(bySymbol.get(left.symbol)?.quoteVolume ?? 0);
          return volumeDifference || left.symbol.localeCompare(right.symbol);
        });
        discoveredSymbols = orderedEligible.map((item) => item.symbol);
        const defaultShortlist = orderedEligible.slice(0, MAX_SHORTLIST);
        let shortlist = defaultShortlist;
        if (selectShortlist) {
          allocation = await selectShortlist({ eligible: orderedEligible, tickers, evaluatedAt: closeTime });
          const selected = allocation?.selected;
          const skipped = allocation?.skipped;
          const byEligible = new Map(orderedEligible.map((item) => [item.symbol, item]));
          if (!Array.isArray(selected) || !Array.isArray(skipped) || selected.length > MAX_SHORTLIST
            || new Set(selected).size !== selected.length
            || selected.some((symbol) => typeof symbol !== 'string' || !byEligible.has(symbol))
            || new Set(skipped.map((item) => item?.symbol)).size !== skipped.length
            || skipped.some((item) => !item || !byEligible.has(item.symbol) || selected.includes(item.symbol)
              || item.reason !== 'BUDGET_NOT_REEVALUATED')
            || selected.length + skipped.length !== orderedEligible.length
            || typeof allocation.policyRevision !== 'string' || !allocation.policyRevision) {
            throw new Error('PUBLIC_ALLOCATION_INVALID');
          }
          shortlist = selected.map((symbol) => byEligible.get(symbol));
        }
        const selected = new Set(shortlist.map((item) => item.symbol));
        marketSnapshot = neutralMarketSnapshot(exchangeInfo, tickers, shortlist, new Date(now()).toISOString(),
          sourceLabel, allocation?.policyRevision, profileExclusions, partition.rawExchangeInfoRows);
        profileCoverage = { rawExchangeInfoRows: partition.rawExchangeInfoRows,
          nativeRowCount: partition.nativeRows.length,
          malformedRowCount: partition.excluded.filter((item) => item.reason === 'MALFORMED_NATIVE_ROW').length,
          baseEligibleRowCount: partition.nativeRows.filter((item) => item.status === 'TRADING'
            && item.contractType === 'PERPETUAL' && item.quoteAsset === 'USDT').length,
          supportedEligibleCount: orderedEligible.length,
          excludedEligibleCount: partition.excluded.filter((item) => item.reason !== 'MALFORMED_NATIVE_ROW').length,
          selectedCount: shortlist.length, skippedCount: allocation?.skipped?.length ?? orderedEligible.length - shortlist.length };
        const source = {
          observationTime(depth) { return depth.timestampIssue ? undefined : depth.E ?? depth.T; },
          observationOrigin(depth) { return depth.timestampOrigin; },
          observationIssue(depth) { return depth.timestampIssue ?? null; },
          getExchangeInfo: async () => ({ symbols: shortlist }),
          get24hTickers: async () => tickers.filter((item) => selected.has(item.symbol)),
          getBookTickers: () => client.getBookTickers(),
          getDepth: (symbol, limit) => client.getDepth(symbol, limit),
          getFundingInfo: (symbol) => client.getFundingInfo(symbol),
          async getKlines(symbol, interval, limit) {
            const requested = interval === '30m' ? Math.min(limit, MAX_M30_CANDLES) : limit;
            const candles = await client.getKlines(symbol, interval, requested);
            return interval === '30m' ? candles.filter((candle) => candle.closeTime < closeTime).slice(-MAX_M30_CANDLES) : candles;
          },
        };
        return { source, symbols: shortlist.map((item) => item.symbol) };
      },
    })).finally(() => { workSettled = true; });
    let result;
    try { result = await Promise.race([work, timedOut, preempted]); }
    finally { cancelTimeout(timeoutHandle); removePreemption(); }
    let cancellation = 'NOT_REQUIRED';
    if (abortController.signal.aborted) {
      // Give an abort-aware transport one event-loop turn to settle. Never wait without a bound.
      if (!workSettled) await Promise.race([work.then(() => undefined, () => undefined),
        new Promise((resolve) => setImmediate(resolve))]);
      cancellation = workSettled ? 'CONFIRMED' : 'INCONCLUSIVE';
      if (cancellation === 'INCONCLUSIVE') result = { ...result, history: [{ ...result.history[0],
        status: 'CANCELLATION_INCONCLUSIVE', error: 'TRANSPORT_ABORT_NOT_CONFIRMED', rows: [] }] };
    }
    await receipt?.finish?.(result.history[0]?.status ?? 'INCONCLUSIVE');
    return { ...result, marketSnapshot, ticker24hObservations, allocation, discoveredSymbols, profileExclusions, profileCoverage, authorizationId,
      startedAt, endedAt: now(), deadlineAt: deadline, requests, maximumRequests: wide ? WIDE_M30_LIMITS.requests : MAX_REQUESTS,
      durationLimitMs: MAX_DURATION_MS, shortlistLimit: MAX_SHORTLIST, m30CandleLimit: MAX_M30_CANDLES, cancellation };
  }

  async function verify31stBlocked() {
    if (requests !== MAX_REQUESTS || !used) throw new Error('REQUEST_BUDGET_NOT_EXHAUSTED');
    return serialTransport.get('/fapi/v1/exchangeInfo', {}, 1);
  }

  return { run, verify31stBlocked, get requests() { return requests; } };
}
