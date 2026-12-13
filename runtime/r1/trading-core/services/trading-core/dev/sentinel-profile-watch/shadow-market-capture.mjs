// Project public collector inputs into a cutoff-bound, read-only in-memory handoff.
const M30 = 1_800_000;
const symbolPattern = /^[A-Z0-9]{1,20}USDT$/;
const level = item => Array.isArray(item) && item.length >= 2 &&
  item.slice(0, 2).every(value => typeof value === 'string' && /^\d{1,28}(\.\d{1,24})?$/.test(value));

function project(kind, body) {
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
  for (const key of ['E', 'T']) {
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
        const kind = path === '/fapi/v1/exchangeInfo' && keys.length === 0 ? 'exchangeInfo'
          : path === '/fapi/v1/depth' && keys.length === 2 && Object.hasOwn(query, 'limit') &&
            Object.hasOwn(query, 'symbol') && query.limit === 20 &&
            typeof query.symbol === 'string' && symbolPattern.test(query.symbol) ? 'depth' : null;
        if (!kind || response.status !== 200) return response;
        const symbol = kind === 'depth' ? query.symbol : null;
        const key = symbol ?? kind;
        return {...response, async json() {
          const body = await response.json();
          if (current === round && !signal?.aborted && !published.has(key)) {
            const receivedAt = clock();
            const value = project(kind, body);
            if (value && closeAt <= receivedAt && receivedAt < closeAt + M30 &&
                published.size < 1201) {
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
            kind === 'depth' && typeof symbol === 'string' && symbolPattern.test(symbol))) {
        throw Error('SHADOW_MARKET_UNAVAILABLE');
      }
      const item = published.get(symbol ?? kind);
      if (!item || item.signal?.aborted || item.receivedAt > at) throw Error('SHADOW_MARKET_UNAVAILABLE');
      return {kind, symbol, closeAt, receivedAt:new Date(item.receivedAt).toISOString(),
        data:structuredClone(item.value)};
    },
  };
}
