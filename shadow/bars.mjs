import { createHash, randomUUID } from 'node:crypto';
import { open, rename, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';

export const M5 = 300000, M30 = 1800000;
export const iso = t => new Date(t).toISOString();
export const cutoff = (time, step) => Math.floor(time / step) * step;
export const symbolOK = s => typeof s === 'string' && /^[A-Z0-9]{2,20}USDT$/.test(s);
export function check(ok) { if (!ok) throw Error('INVALID_CANDLE_EVIDENCE'); }
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

function num(value) {
  check(typeof value === 'number' || typeof value === 'string' && /^\d{1,30}(\.\d{1,24})?$/.test(value));
  const n = Number(value);
  check(Number.isFinite(n) && n >= 0);
  return n;
}

function validated(bar, step, now) {
  const close = Date.parse(bar.closeAt), at = Date.parse(bar.availableAt);
  check(bar.closed === true && close > 0 && close % step === 0 && at >= close && at <= now);
  const {open, high, low, close: price, baseVolume, quoteVolume, takerBuyQuoteVolume: buy} = bar;
  check([open,high,low,price,baseVolume,quoteVolume].every(x => Number.isFinite(x) && x >= 0));
  check(low > 0 && low <= Math.min(open,price) && high >= Math.max(open,price));
  check(step === M30 || Number.isFinite(buy) && buy >= 0 && buy <= quoteVolume);
  return bar;
}

export function fromKline(row, step, received, basis = 'BACKFILL_RECEIVED_AT') {
  check(Array.isArray(row) && row.length >= 11 && Number.isSafeInteger(row[0]) &&
    row[6] === row[0] + step - 1);
  return validated({ closeAt:iso(row[6]+1), availableAt:iso(received), availabilityBasis:basis,
    closed:true, open:num(row[1]), high:num(row[2]), low:num(row[3]), close:num(row[4]),
    baseVolume:num(row[5]), quoteVolume:num(row[7]), takerBuyQuoteVolume:step === M5 ? num(row[10]) : null
  },step,received);
}

// Binance USD-M raw or combined kline frame. E is exchange time, never availability.
export function finalFrame(raw, received) {
  check(typeof raw === 'string' && raw.length <= 16384);
  const body = JSON.parse(raw);
  const event = body.data ?? body, k = event.k;
  check(event.e === 'kline' && symbolOK(event.s) && k.s === event.s && k.i === '5m' && k.x === true);
  check(!body.data || body.stream === event.s.toLowerCase() + '@kline_5m');
  check(Number.isSafeInteger(event.E) && event.E >= k.T && event.E <= received);
  const bar = fromKline([k.t,k.o,k.h,k.l,k.c,k.v,k.T,k.q,k.n,k.V,k.Q], M5, received,'WS_FINAL_RECEIVED_AT');
  return {symbol:event.s, bar:{...bar, exchangeAt:iso(event.E)}};
}

// Optional handoff of an already decoded Sentinel candle. The collector does
// not currently publish this envelope. A missing timestamp cannot be inferred.
export function sentinelBar(envelope, symbol, round) {
  const {bar, receivedAt} = envelope;
  check(envelope.symbol === symbol && bar.closed === true && Number.isSafeInteger(receivedAt) &&
    receivedAt <= Date.parse(round.finishedAt) && bar.closeTime + 1 === Date.parse(round.closeAt));
  return fromKline([bar.openTime,bar.open,bar.high,bar.low,bar.close,bar.volume,
    bar.closeTime,bar.quoteVolume,null,null,null],M30,receivedAt,'SENTINEL_RECEIVED_AT');
}

export function windowOK(rows, step, now) {
  check(Array.isArray(rows) && rows.length === 96);
  for (const [i,b] of rows.entries()) {
    validated(b,step,now);
    if (i) check(Date.parse(b.closeAt) === Date.parse(rows[i-1].closeAt) + step);
  }
  return rows;
}

// Only synthetic shadow data. Never point this directory at an installed store.
export async function barCache(directory, clock) {
  const info = await lstat(directory);
  check(info.isDirectory() && await realpath(directory) === directory &&
    info.uid === process.getuid() && (info.mode & 0o777) === 0o700);
  const path = (symbol,step) => {
    check(symbolOK(symbol) && [M5,M30].includes(step));
    return join(directory, symbol+'-'+step+'.json');
  };
  return {
    async load(symbol,step) {
      try {
        const fd = await open(path(symbol,step), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const s = await fd.stat();
          check(s.isFile() && s.size <= 150000 && s.nlink === 1 && s.uid === process.getuid() && (s.mode & 0o777) === 0o600);
          const {data,sha} = JSON.parse(await fd.readFile('utf8'));
          check(data.version === 1 && data.source === 'SYNTHETIC_SHADOW' && data.symbol === symbol &&
            data.step === step && digest(data) === sha);
          return windowOK(data.rows,step,clock());
        } finally { await fd.close(); }
      } catch { return []; } // Missing or corrupt windows require a metered bootstrap.
    },
    async save(symbol,step,rows) {
      windowOK(rows,step,clock());
      const file = path(symbol,step), temp = file+'.'+randomUUID();
      const data = {version:1, source:'SYNTHETIC_SHADOW', symbol, step, rows};
      const fd = await open(temp,'wx',0o600);
      try { await fd.writeFile(JSON.stringify({data,sha:digest(data)})); await fd.sync(); }
      finally { await fd.close(); }
      await rename(temp,file);
      const dir = await open(directory,'r');
      try { await dir.sync(); } finally { await dir.close(); }
    },
  };
}
