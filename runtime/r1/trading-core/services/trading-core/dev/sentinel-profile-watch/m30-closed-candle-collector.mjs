import { screenM30Volume } from './m30-volume-selection.mjs';

const HALF_HOUR = 1_800_000;
const SYMBOL = /^[A-Z0-9]{1,20}USDT$/;

export function decodeM30Klines(rows, closeAtMs) {
  if (!Array.isArray(rows)) throw new Error('M30_KLINES_INVALID');
  return rows.filter(row => Array.isArray(row) && row.length >= 8
    && Number.isSafeInteger(row[0]) && Number.isSafeInteger(row[6]) && row[6] < closeAtMs)
    .map(([openTime, open, high, low, close, volume, closeTime, quoteVolume]) =>
      ({ openTime, open, high, low, close, volume, closeTime, quoteVolume, closed: true }));
}

// Use only an admitted, metered transport for readKlines; it must enforce
// route, shared request weight, cancellation and timeout for each request.
export async function collectM30Screen({ symbols, closeAtMs, thresholds, readKlines, signal, concurrency = 4 }) {
  if (!Array.isArray(symbols) || new Set(symbols).size !== symbols.length
    || symbols.some(s => typeof s !== 'string' || !SYMBOL.test(s))
    || !Number.isSafeInteger(closeAtMs) || closeAtMs <= 0 || closeAtMs % HALF_HOUR
    || !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8
    || typeof readKlines !== 'function') throw new Error('M30_COLLECTION_INPUT_INVALID');
  screenM30Volume({symbols: [], barsBySymbol: new Map(), closeAtMs, thresholds});
  const barsBySymbol = new Map();
  let next = 0, attempted = 0, halt = null;
  const worker = async () => {
    while (!halt && !signal?.aborted && next < symbols.length) {
      const symbol = symbols[next++];
      attempted++;
      try {
        const result = await readKlines({ symbol, interval: '30m', limit: 12, endTime: closeAtMs - 1 }, signal);
        if (signal?.aborted || halt) return;
        // Only an explicit per-symbol unavailability is recoverable.
        if (result?.kind === 'UNAVAILABLE') continue;
        if (result?.kind !== 'OK') throw new Error('M30_COLLECTION_STOP');
        try { barsBySymbol.set(symbol, decodeM30Klines(result.rows, closeAtMs)); }
        catch { /* malformed market data is unavailable for this instrument */ }
      } catch {
        halt = 'COLLECTION_STOPPED';
      }
    }
  };
  await Promise.all(Array.from({length: Math.min(concurrency, symbols.length)}, worker));
  if (signal?.aborted || halt) {
    // Admission failure or throttling must not promote even earlier rows.
    return {status: signal?.aborted ? 'CANCELED' : halt, attempted, rows: [], deepCandidates: []};
  }
  const rows = screenM30Volume({symbols, barsBySymbol, closeAtMs, thresholds});
  return { status: 'SCREENED', attempted, rows,
    deepCandidates: rows.filter(row => row.passed > 0 && row.hardFilters !== 'FAIL').map(row => row.symbol) };
}
