import {M30, iso, m30SymbolOK} from './bars.mjs';

export function marketHandoffReader({port = 4177, clock = Date.now, fetchImpl = fetch} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('SHADOW_MARKET_READER_INVALID');
  return async ({closeAt, kind, symbol = null, signal}) => {
    const close = Date.parse(closeAt);
    if (!Number.isSafeInteger(close) || close % M30 || iso(close) !== closeAt ||
        !(kind === 'exchangeInfo' && symbol === null || ['depth','m30History'].includes(kind) && m30SymbolOK(symbol))) {
      throw Error('SHADOW_MARKET_REQUEST_INVALID');
    }
    const params = new URLSearchParams({closeAt,kind});
    if (symbol !== null) params.set('symbol',symbol);
    const deadline = AbortSignal.timeout(4000);
    const response = await fetchImpl(`http://127.0.0.1:${port}/api/shadow-market?${params}`, {
      headers:{'x-sentinel-shadow':'1'}, redirect:'error',
      signal:signal ? AbortSignal.any([deadline,signal]) : deadline,
    });
    if (!response.ok) throw Error('SHADOW_MARKET_UNAVAILABLE');
    const handoff = await response.json(), received = Date.parse(handoff?.receivedAt), at = clock();
    if (handoff?.closeAt !== closeAt || handoff.kind !== kind || handoff.symbol !== symbol ||
        !Number.isSafeInteger(received) || received < close || received > at || at >= close + M30 ||
        !handoff.data || typeof handoff.data !== 'object' ||
        Array.isArray(handoff.data) !== (kind === 'm30History')) {
      throw Error('SHADOW_MARKET_HANDOFF_INVALID');
    }
    return handoff;
  };
}
