import { pathToFileURL } from 'node:url';
import { BinanceUniverseScanner } from '../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUniverseScanner.js';
import { evaluateAssetSelection } from '../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/AssetSelectionM30.js';

const fixtureSymbols = ['PERSISTUSDT', 'SPIKEUSDT', 'ILLIQUIDUSDT', 'STALEUSDT'];
const firstClose = Date.parse('2026-12-03T12:00:00.000Z');
export const parameters = {
  revision: 'pilot-m30-offline-fixture-v2', lookbackCandles: 12,
  includeAfterPassing: 2, evaluationsRequired: 3, maximumDataAgeMs: 60_000,
  minimumQuoteVolumeByWindow: { '1h': 100, '4h': 400 },
  maximumSpreadBps: 8, referenceNotional: 500, minimumDepthNotional: 1_000,
  isolatedCandleReturnFraction: 0.025,
  nonCriticalExitAfter: 2,
};

function closedCandles(symbol, closeTime, overrides, intervalMs = 1_800_000) {
  const isSpike = symbol === (overrides.spikeSymbol ?? 'SPIKEUSDT')
    && (overrides.spikeAt === undefined || overrides.spikeAt.includes(closeTime));
  const closes = isSpike
    ? Array.from({ length: 12 }, (_, index) => index === 10 ? 110 : 100)
    : Array.from({ length: 12 }, (_, index) => 100 + index * 0.8);
  return closes.map((close, index) => {
    const open = index ? closes[index - 1] : close;
    return {
      openTime: closeTime - (closes.length - index) * intervalMs,
      closeTime: closeTime - (closes.length - index - 1) * intervalMs - 1,
      open: String(open), high: String(Math.max(open, close) + 0.4),
      low: String(Math.min(open, close) - 0.4), close: String(close),
      volume: symbol === (overrides.illiquidSymbol ?? 'ILLIQUIDUSDT') ? '0.1' : '10', closed: true,
    };
  });
}

function fixedSource(symbols, closeTime, overrides) {
  return {
    async getExchangeInfo() {
      if (overrides.collectionFailure) throw new Error('fixture:exchange-info-unavailable');
      return { symbols: symbols.map((symbol) => ({
        symbol, baseAsset: symbol.slice(0, -4), quoteAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING', filters: [],
      })) };
    },
    async get24hTickers() {
      return symbols.map((symbol) => ({ symbol, quoteVolume: '50000', count: 1000, lastPrice: '100', highPrice: '105', lowPrice: '95' }));
    },
    async getBookTickers() {
      return symbols.map((symbol) => ({ symbol, bidPrice: '99.98', askPrice: '100.02', bidQty: '20', askQty: '20', time: closeTime - 1000 }));
    },
    async getKlines(symbol, interval) {
      if (symbol === overrides.missingCandlesSymbol) return [];
      return closedCandles(symbol, closeTime, overrides, interval === '30m' ? 1_800_000 : 60_000);
    },
    async getDepth() { return { bids: [['99.98', '20']], asks: [['100.02', '20']] }; },
    async getFundingInfo() { return { lastFundingRate: '0.0001' }; },
  };
}

function quoteVolume(candles, count, evaluatedAt) {
  const closed = candles.filter((candle) => candle.closed && candle.closeTime < evaluatedAt).slice(-count);
  if (closed.length !== count) return Number.NaN;
  const values = closed.map((candle) => Number(candle.close) * Number(candle.volume));
  return values.every((value) => Number.isFinite(value) && value >= 0) ? values.reduce((sum, value) => sum + value, 0) : Number.NaN;
}

function bookMetrics(depth) {
  const bid = Number(depth.bids[0]?.[0]); const ask = Number(depth.asks[0]?.[0]);
  const mid = (bid + ask) / 2;
  if (!Number.isFinite(mid) || bid <= 0 || ask <= bid) return { spreadBps: Number.NaN, depthNotional: Number.NaN, midPrice: Number.NaN };
  const spreadBps = (ask - bid) / mid * 10_000;
  const bidNotional = depth.bids.reduce((sum, [price, quantity]) => sum + Number(price) * Number(quantity), 0);
  const askNotional = depth.asks.reduce((sum, [price, quantity]) => sum + Number(price) * Number(quantity), 0);
  return { spreadBps, depthNotional: Math.min(bidNotional, askNotional), midPrice: mid };
}

export async function runOfflineSelection(options = {}) {
  const measure = async (stage, operation) => {
    const started = process.hrtime.bigint();
    try { return await operation(); }
    finally { options.recordStage?.(stage, Number(process.hrtime.bigint() - started) / 1e6); }
  };
  let symbols = options.symbols ?? fixtureSymbols;
  const history = [];
  const closedResults = new Map();
  const recent = new Map();
  const degradations = new Map();
  let previous = new Set();
  for (const evaluatedAtMs of options.closeTimes ?? [firstClose, firstClose + 1_800_000, firstClose + 3_600_000]) {
    if (closedResults.has(evaluatedAtMs)) {
      history.push(closedResults.get(evaluatedAtMs));
      continue;
    }
    let source;
    try {
      if (options.sourceFactory) {
        const selected = await measure('collection', () => options.sourceFactory(evaluatedAtMs));
        source = selected.source;
        symbols = selected.symbols;
      } else {
        source = await measure('collection', () => fixedSource(symbols, evaluatedAtMs, options));
      }
    } catch (error) {
      history.push({ evaluatedAt: new Date(evaluatedAtMs).toISOString(), status: 'COLLECTION_FAILURE', stage: 'source', error: String(error), rows: [] });
      break;
    }
    let snapshot;
    try {
      snapshot = await measure('triage', () => new BinanceUniverseScanner(source).scan({
        configurationRevision: parameters.revision, strategyId: 'asset-selection-offline',
        candidateSymbols: symbols, watchlistSymbols: [], now: () => new Date(evaluatedAtMs),
      }));
    } catch (error) {
      history.push({ evaluatedAt: new Date(evaluatedAtMs).toISOString(), status: 'COLLECTION_FAILURE', stage: 'scanner', error: String(error), rows: [] });
      break;
    }
    if (snapshot.instruments.length === 0) {
      const result = { evaluatedAt: snapshot.evaluatedAt, snapshotId: snapshot.snapshotId,
        status: 'SUCCESS_NO_ELIGIBLE_CANDIDATES', universe: [],
        coverage: { universeCount: 0, evaluatedCount: 0, unevaluatedCount: 0, evaluated: [], unevaluated: [] }, rows: [] };
      history.push(result);
      closedResults.set(evaluatedAtMs, result);
      continue;
    }
    let observations;
    try {
      observations = await measure('treatment', () => Promise.all(snapshot.instruments.map(async (instrument) => {
      const symbol = instrument.instrument.symbol;
      const [candles30m, depth] = await Promise.all([
        source.getKlines(symbol, '30m', options.m30RequestLimit ?? parameters.lookbackCandles), source.getDepth(symbol, 20),
      ]);
      const book = bookMetrics(depth);
      const observedAt = options.sourceFactory
        ? source.observationTime(depth) : symbol === (options.staleSymbol ?? 'STALEUSDT')
          && (options.staleAt === undefined || options.staleAt === evaluatedAtMs)
          ? evaluatedAtMs - 120_000 : evaluatedAtMs - 1000;
      return { symbol, candles30m, ...book,
        quoteVolumeByWindow: { '1h': quoteVolume(candles30m, 2, evaluatedAtMs), '4h': quoteVolume(candles30m, 8, evaluatedAtMs) },
        observedAt: Number.isFinite(observedAt) && Number.isFinite(new Date(observedAt).getTime())
          ? new Date(observedAt).toISOString() : '',
        freshnessOrigin: options.sourceFactory ? source.observationOrigin?.(depth) ?? null : null,
        freshnessIssue: options.sourceFactory ? source.observationIssue?.(depth) ?? null : null,
        evaluatedAt: snapshot.evaluatedAt, previouslySelected: previous.has(symbol), suspended: false,
      };
      })));
    } catch (error) {
      history.push({ evaluatedAt: snapshot.evaluatedAt, snapshotId: snapshot.snapshotId,
        status: 'COLLECTION_FAILURE', stage: 'detail', error: String(error), universe: snapshot.instruments.map((item) => item.instrument.symbol), rows: [] });
      break;
    }
    const evaluationAtMs = options.evaluationNow?.() ?? evaluatedAtMs;
    const evaluationAt = Number.isFinite(evaluationAtMs) && evaluationAtMs >= evaluatedAtMs
      && Number.isFinite(new Date(evaluationAtMs).getTime()) ? new Date(evaluationAtMs).toISOString() : '';
    observations = observations.map((observation) => ({ ...observation,
      evaluatedAt: evaluationAt, candleCutoffAt: snapshot.evaluatedAt }));
    const provisional = await measure('m30', () => evaluateAssetSelection(observations.map((item) => ({ ...item, passedPreviousEvaluations: 0 })), parameters));
    const inputs = observations.map((item) => {
      const provisionalRow = provisional.find((row) => row.symbol === item.symbol);
      const validPass = provisionalRow?.reasons.includes('volatility:persistent-closed-30m') ?? false;
      const degradation = provisionalRow?.reasons.includes('volatility:single-candle-concentration') ?? false;
      const streak = degradation ? (degradations.get(item.symbol) ?? 0) + 1 : 0;
      degradations.set(item.symbol, streak);
      const past = recent.get(item.symbol) ?? [];
      const next = [...past, validPass].slice(-parameters.evaluationsRequired);
      recent.set(item.symbol, provisionalRow?.status === 'SUSPENDED' ? [] : next);
      return { ...item, passedPreviousEvaluations: next.filter(Boolean).length,
        nonCriticalDegradationStreak: streak };
    });
    const evaluatedRows = await measure('m30', () => evaluateAssetSelection(inputs, parameters));
    const closedCandleBySymbol = new Map(observations.map((item) => [item.symbol,
      item.candles30m.filter((candle) => candle.closed && candle.closeTime < evaluatedAtMs).at(-1)?.closeTime ?? null]));
    const lastClosedPriceBySymbol = new Map(observations.map((item) => [item.symbol,
      item.candles30m.filter((candle) => candle.closed && candle.closeTime < evaluatedAtMs).at(-1)?.close ?? null]));
    const rows = evaluatedRows.map((row) => ({ ...row,
      closedCandleCloseTime: closedCandleBySymbol.get(row.symbol) ?? null,
      lastClosedPrice: lastClosedPriceBySymbol.get(row.symbol) ?? null }));
    previous = new Set(rows.filter((row) => row.status === 'SELECTED').map((row) => row.symbol));
    const unevaluated = rows.filter((row) => row.reasons.some((reason) => reason.startsWith('data:') || reason.startsWith('candles:')))
      .map((row) => ({ symbol: row.symbol, reasons: row.reasons.filter((reason) => reason.startsWith('data:') || reason.startsWith('candles:')) }));
    const unevaluatedSymbols = new Set(unevaluated.map((item) => item.symbol));
    const evaluated = rows.filter((row) => !unevaluatedSymbols.has(row.symbol)).map((row) => row.symbol);
    const coverage = { universeCount: rows.length, evaluatedCount: evaluated.length,
      unevaluatedCount: unevaluated.length, evaluated, unevaluated };
    const status = rows.some((row) => row.status === 'SELECTED') ? 'SUCCESS_WITH_CANDIDATES'
      : unevaluated.length > 0 ? 'INSUFFICIENT_OR_STALE_DATA' : 'SUCCESS_NO_ELIGIBLE_CANDIDATES';
    const bookFreshness = options.sourceFactory ? observations.map((observation) => {
      const observedAtMs = Date.parse(observation.observedAt);
      const deltaMs = evaluationAt && Number.isFinite(observedAtMs) ? evaluationAtMs - observedAtMs : null;
      const reason = !evaluationAt ? 'EVALUATION_CLOCK_INVALID'
        : observation.freshnessIssue ?? (!Number.isFinite(observedAtMs) ? 'SOURCE_TIMESTAMP_ABSENT_OR_INVALID'
          : deltaMs < 0 ? 'SOURCE_TIMESTAMP_FUTURE'
            : deltaMs > parameters.maximumDataAgeMs ? 'SOURCE_TIMESTAMP_STALE' : 'VALID');
      return { symbol: observation.symbol, origin: observation.freshnessOrigin, reason,
        deltaMs, maximumDataAgeMs: parameters.maximumDataAgeMs };
    }) : [];
    const result = { evaluatedAt: evaluationAt, candleCutoffAt: snapshot.evaluatedAt,
      bookFreshness, snapshotId: snapshot.snapshotId, status,
      universe: snapshot.instruments.map((item) => item.instrument.symbol),
      coverage, source: `${options.sourceLabel ?? (options.sourceFactory ? 'INJECTED_PUBLIC_REST' : 'FIXED_SYNTHETIC')}:exchangeInfo,ticker24h,bookTicker,depth,closed-30m-klines`, rows };
    history.push(result);
    closedResults.set(evaluatedAtMs, result);
  }
  return { fixture: options.sourceLabel ?? 'FIXED_SYNTHETIC', parameterRevision: parameters.revision, parameters, history };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runOfflineSelection();
  process.stdout.write(`fixture=${result.fixture} parameters=${result.parameterRevision}\n`);
  for (const observation of result.history) {
    process.stdout.write(`${observation.evaluatedAt} ${observation.status} universe=${observation.universe?.join(',') ?? ''} snapshot=${observation.snapshotId ?? 'UNAVAILABLE'} source=${observation.source ?? 'UNAVAILABLE'} coverage=${observation.coverage?.evaluatedCount ?? 0}/${observation.coverage?.universeCount ?? 0} unevaluated=${JSON.stringify(observation.coverage?.unevaluated ?? [])} VWAP=12-closed-M30\n`);
    console.table(observation.rows.map((row) => ({ symbol: row.symbol, rank: row.rank ?? '', status: row.status,
      rotation: row.action, volume1hUSDT: row.quoteVolumeByWindow['1h'], volume4hUSDT: row.quoteVolumeByWindow['4h'],
      spreadBps: row.spreadBps, midPriceUSDT: row.midPrice, depthPerSideUSDT: row.depthNotional, referenceUSDT: row.referenceNotional,
      volatility30m: row.volatility30m ?? 'UNAVAILABLE', peakReturn: row.largestAbsoluteReturn ?? 'UNAVAILABLE',
      concentration: row.concentration ?? 'UNAVAILABLE',
      ema9Slope: row.ema9Slope ?? 'UNAVAILABLE', vwap: row.vwap ?? 'UNAVAILABLE',
      wickRatio: row.wickRatio ?? 'UNAVAILABLE', reasons: row.reasons.join(', ') })));
  }
}
