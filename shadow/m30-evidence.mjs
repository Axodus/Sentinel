// One tap per admitted wide round. No API, scheduling, I/O or market authority of its own.
import { createHash } from 'node:crypto';
import { projectR1M3Receipt } from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/receipt-read-model.mjs';
import { decodeM30Klines } from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/m30-closed-candle-collector.mjs';
import { M30, cutoff, iso, check, symbolOK, fromKline } from './bars.mjs';

const version = 'SENTINEL_CLOSED_M30_V1';
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const idOK = id => typeof id === 'string' && /^market:sha256:[a-f0-9]{64}$/.test(id);
const eligible = (row, close) => symbolOK(row.symbol) && row.state === 'ELIGIBLE' && !row.skipped &&
  row.lastObservedAt === close && ['LONG','SHORT'].includes(row.direction);

export function snapshotKey(state) {
  const { closeAt, collectedAt, finishedAt } = state.lastRound;
  return hash([version,state.m30SnapshotId,state.mode,state.source,closeAt,collectedAt,finishedAt,
    state.rows.filter(row=>eligible(row,closeAt)).map(row=>[row.symbol,row.direction]).sort()]);
}

export function acceptM30(envelope, symbol, state, now, key = snapshotKey(state)) {
  const { bar, receivedAt, closeAt, snapshotId } = envelope;
  const round = state.lastRound;
  check(envelope.version === version && envelope.symbol === symbol && symbolOK(symbol) &&
    envelope.snapshotKey === key && idOK(snapshotId) && snapshotId === state.m30SnapshotId &&
    state.health === 'VALID_DATA' && round.terminalState === 'COMPLETED' &&
    state.rows.some(row=>row.symbol === symbol && eligible(row,closeAt)) &&
    closeAt === round.closeAt && closeAt === iso(cutoff(now,M30)) &&
    Number.isSafeInteger(receivedAt) && Date.parse(closeAt) <= receivedAt &&
    receivedAt <= Date.parse(round.collectedAt) && Date.parse(round.collectedAt) <= Date.parse(round.finishedAt) &&
    Date.parse(round.finishedAt) <= now && bar.closed === true && bar.closeTime + 1 === Date.parse(closeAt));
  const normalized = fromKline([bar.openTime,bar.open,bar.high,bar.low,bar.close,bar.volume,
    bar.closeTime,bar.quoteVolume,null,null,null],M30,receivedAt,'SENTINEL_RECEIVED_AT');
  return {...normalized, snapshotKey:key};
}

export function captureM30(transport, close, clock = Date.now) {
  check(Number.isSafeInteger(close) && close > 0 && close % M30 === 0);
  const samples = new Map();
  let sealed = false;
  return {
    transport: {
      async get(path, query, timeout, signal) {
        const response = await transport.get(path, query, timeout, signal);
        if (path !== '/fapi/v1/klines' || query.interval !== '30m' || query.endTime !== close-1 ||
            query.limit !== 12 || !symbolOK(query.symbol) || response.status !== 200) return response;
        const {symbol} = query;
        return {status:response.status, async json() {
          const rows = await response.json();
          // Application receipt is the first instant the complete decoded body is available.
          // Do not substitute kline T, E, collection completion or the time of a later read.
          if (!sealed && !signal?.aborted) {
            try {
              const receivedAt = clock();
              check(!samples.has(symbol) && rows.length === 12);
              const bars = decodeM30Klines(rows,close);
              check(bars.length === 12 && bars.every((b,i)=>b.openTime === close-(12-i)*M30 &&
                b.closeTime === b.openTime+M30-1));
              samples.set(symbol,{receivedAt,bar:bars.at(-1)});
            } catch { samples.set(symbol,null); } // Invalid side evidence cannot stop the collector.
          }
          return rows;
        }};
      }
    },
    finish(result, receipt) {
      check(!sealed);
      sealed = true;
      const market = result.marketSnapshot, observation = result.history[0];
      const state = projectR1M3Receipt(receipt);
      const snapshotId = market?.snapshotId, closeAt = iso(close), now = clock();
      check(idOK(snapshotId) && market.acquisitionPolicyRevision === 'M30_VOLUME_UNIVERSE_DEV_V2' &&
        observation.snapshotId === snapshotId && observation.evaluatedAt === closeAt &&
        ['SUCCESS_WITH_CANDIDATES','SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(observation.status) &&
        result.cancellation === 'NOT_REQUIRED' && receipt.terminalState === 'COMPLETED' &&
        receipt.acquisitionPolicyRevision === market.acquisitionPolicyRevision &&
        receipt.authorizationId === result.authorizationId &&
        Date.parse(market.collectionCompletedAt) >= close && Date.parse(market.collectionCompletedAt) <= Date.parse(receipt.recordedAt) &&
        receipt.marketSnapshotId === snapshotId && receipt.scannerSnapshotId === snapshotId &&
        market.collectionCompletedAt === receipt.marketCollectedAt && receipt.marketCollectedAt === state.lastRound.collectedAt &&
        receipt.recordedAt === state.lastRound.finishedAt && receipt.closeAt === closeAt &&
        state.lastRound.closeAt === closeAt && state.lastRound.terminalState === 'COMPLETED' &&
        state.health === 'VALID_DATA' && cutoff(now,M30) === close && Date.parse(receipt.recordedAt) <= now);
      // Only this private projection carries the binding. No receipt or run IDs reach the browser.
      const bound = {...state, synthetic:market.source === 'SYNTHETIC_PUBLIC_REST', m30SnapshotId:snapshotId};
      const key = snapshotKey(bound), handoff = new Map();
      for (const row of bound.rows) {
        const {symbol} = row, sample = samples.get(symbol);
        if (!sample || !eligible(row,closeAt)) continue;
        const envelope = {version,symbol,snapshotId,snapshotKey:key,closeAt,...sample};
        try { acceptM30(envelope,symbol,bound,now,key); }
        catch { continue; }
        handoff.set(symbol,envelope);
      }
      samples.clear();
      return {state:bound,handoff};
    },
  };
}
