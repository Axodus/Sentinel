// Project public collector inputs into a cutoff-bound, read-only in-memory handoff.
const M30 = 1_800_000;
const symbolPattern = /^[A-Z0-9]{1,20}USDT$/;
const level = item => Array.isArray(item) && item.length >= 2 &&
  item.slice(0, 2).every(value => typeof value === 'string' && /^\d{1,28}(\.\d{1,24})?$/.test(value));

function project(kind, body, closeAt) {
  if (kind === 'm30History') {
    if (!Array.isArray(body) || body.length !== 12) return null;
    const rows = [];
    for (const [i, row] of body.entries()) {
      const open = closeAt - (12-i)*M30;
      if (!Array.isArray(row) || row[0] !== open || row[6] !== open+M30-1 ||
          ![1,2,3,4,5,7].every(index => typeof row[index] === 'string' &&
            /^\d{1,28}(\.\d{1,24})?$/.test(row[index]))) return null;
      rows.push(row.slice(0,8));
    }
    return rows;
  }
  if (kind === 'exchangeInfo') {
    if (!Array.isArray(body?.symbols) || body.symbols.length > 1200) return null;
    const fields = ['symbol', 'baseAsset', 'quoteAsset', 'status', 'contractType'];
    if (body.symbols.some(row => fields.some(key =>
      typeof row?.[key] === 'string' && row[key].length > 64))) return null;
    // Keep row order and multiplicity so both collectors apply the same universe rules.
    return {symbols: body.symbols.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
      return Object.fromEntries(fields.filter(key => typeof row[key] === 'string')
        .map(key => [key, row[key]]));
    })};
  }
  if (!body || !['bids','asks'].every(side => Array.isArray(body[side]) &&
      body[side].length <= 20 && body[side].every(level))) return null;
  const depth = Object.fromEntries(['bids','asks'].map(side => [side, body[side].map(row => row.slice(0, 2))]));
  for (const key of ['E', 'T', 'lastUpdateId']) {
    if (Object.hasOwn(body, key)) {
      if (!Number.isSafeInteger(body[key])) return null;
      depth[key] = body[key];
    }
  }
  return depth;
}

export function createShadowMarketCapture(clock = Date.now) {
  let current;
  const published = new Map();
  return {
    wrap(transport, closeAt) {
      const round = {closeAt};
      current = round;
      published.clear();
      return {async get(path, query = {}, timeout, signal) {
        const response = await transport.get(path, query, timeout, signal);
        const keys = Object.keys(query);
        const validSymbol = typeof query.symbol === 'string' && symbolPattern.test(query.symbol);
        const kind = path === '/fapi/v1/exchangeInfo' && keys.length === 0 ? 'exchangeInfo'
          : path === '/fapi/v1/depth' && keys.length === 2 && Object.hasOwn(query, 'limit') &&
            Object.hasOwn(query, 'symbol') && query.limit === 20 &&
            validSymbol ? 'depth'
          : path === '/fapi/v1/klines' && keys.length === 4 && validSymbol &&
            query.interval === '30m' && query.limit === 12 && query.endTime === closeAt-1 ? 'm30History' : null;
        if (!kind || response.status !== 200) return response;
        const symbol = kind === 'exchangeInfo' ? null : query.symbol;
        const key = `${kind}:${symbol ?? ''}`;
        return {...response, async json() {
          const body = await response.json();
          if (current === round && !signal?.aborted && !published.has(key)) {
            const receivedAt = clock();
            const value = project(kind, body, closeAt);
            if (value && closeAt <= receivedAt && receivedAt < closeAt + M30 &&
                published.size < 2401) {
              published.set(key, {value, receivedAt, signal});
            }
          }
          return body;
        }};
      }};
    },
    read({closeAt, kind, symbol}) {
      const close = Date.parse(closeAt), at = clock();
      if (!Number.isSafeInteger(close) || close % M30 || new Date(close).toISOString() !== closeAt ||
          current?.closeAt !== close || at < close || at >= close + M30 ||
          !(kind === 'exchangeInfo' && symbol === null ||
            ['depth','m30History'].includes(kind) && typeof symbol === 'string' && symbolPattern.test(symbol))) {
        throw Error('SHADOW_MARKET_UNAVAILABLE');
      }
      const item = published.get(`${kind}:${symbol ?? ''}`);
      if (!item || item.signal?.aborted || item.receivedAt > at) throw Error('SHADOW_MARKET_UNAVAILABLE');
      return {kind, symbol, closeAt, receivedAt:new Date(item.receivedAt).toISOString(),
        data:structuredClone(item.value)};
    },
  };
}
