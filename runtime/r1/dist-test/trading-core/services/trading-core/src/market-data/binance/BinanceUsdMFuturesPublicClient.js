export class BinancePublicMarketDataError extends Error {
    constructor(message) {
        super(message);
        this.name = 'BinancePublicMarketDataError';
    }
}
export class BinanceUsdMFuturesPublicClient {
    transport;
    timeoutMs;
    constructor(options = {}) {
        this.transport = options.transport ?? new NativeBinancePublicHttpTransport();
        this.timeoutMs = options.timeoutMs ?? 5_000;
    }
    async getExchangeInfo() {
        const body = await this.get('/fapi/v1/exchangeInfo');
        if (!isRecord(body) || !Array.isArray(body.symbols))
            throw new BinancePublicMarketDataError('Binance exchangeInfo response is malformed');
        return { symbols: body.symbols.map(parseExchangeInfoSymbol) };
    }
    async get24hTickers() {
        const body = await this.get('/fapi/v1/ticker/24hr');
        if (!Array.isArray(body))
            throw new BinancePublicMarketDataError('Binance 24h ticker response is malformed');
        return body.map(parseTicker);
    }
    async getBookTickers() {
        const body = await this.get('/fapi/v1/ticker/bookTicker');
        if (!Array.isArray(body))
            throw new BinancePublicMarketDataError('Binance book ticker response is malformed');
        return body.map(parseBookTicker);
    }
    async getDepth(symbol, limit) {
        return (await this.getDepthWithRaw(symbol, limit)).snapshot;
    }
    async getDepthWithRaw(symbol, limit) {
        if (!symbol || !Number.isInteger(limit) || limit < 1 || limit > 1000)
            throw new BinancePublicMarketDataError('Depth requires a symbol and limit 1..1000');
        const response = await this.transport.get('/fapi/v1/depth', { symbol, limit: String(limit) }, this.timeoutMs);
        assertSuccessfulResponse(response);
        const rawPayload = response.text ? await response.text() : JSON.stringify(await response.json());
        let body;
        try {
            body = JSON.parse(rawPayload);
        }
        catch {
            throw new BinancePublicMarketDataError('Binance depth response is not valid JSON');
        }
        if (!isRecord(body) || !isNonNegativeInteger(body.lastUpdateId) || !Array.isArray(body.bids) || !Array.isArray(body.asks)) {
            throw new BinancePublicMarketDataError('Binance depth response is malformed');
        }
        const hasE = Object.hasOwn(body, 'E');
        const hasT = Object.hasOwn(body, 'T');
        const validE = hasE && isEpochMilliseconds(body.E);
        const validT = hasT && isEpochMilliseconds(body.T);
        const timestampOrigin = hasE ? 'BINANCE_E' : hasT ? 'BINANCE_T_FALLBACK' : 'ABSENT';
        const timestampIssue = hasE && !validE ? 'BINANCE_E_INVALID'
            : hasT && !validT ? 'BINANCE_T_INVALID'
                : !hasE && !hasT ? 'BINANCE_E_T_ABSENT'
                    : hasE && hasT && (body.E < body.T
                        || body.E - body.T > 60_000)
                        ? 'BINANCE_E_T_INCONSISTENT' : undefined;
        return {
            rawPayload,
            rateLimitEvidence: rateLimitEvidence(response),
            snapshot: {
                lastUpdateId: body.lastUpdateId,
                ...(validE ? { E: body.E } : {}),
                ...(validT ? { T: body.T } : {}),
                timestampOrigin,
                ...(timestampIssue ? { timestampIssue } : {}),
                bids: parseLevels(body.bids),
                asks: parseLevels(body.asks),
            },
        };
    }
    async getKlines(symbol, interval, limit, startTime, endTime) {
        if (!symbol || !interval || !Number.isInteger(limit) || limit < 1 || limit > 1500)
            throw new BinancePublicMarketDataError('Klines require a symbol, interval and limit 1..1500');
        validateTimeRange(startTime, endTime);
        const body = await this.get('/fapi/v1/klines', { symbol, interval, limit: String(limit), ...timeQuery(startTime, endTime) });
        if (!Array.isArray(body))
            throw new BinancePublicMarketDataError('Binance klines response is malformed');
        return body.map((row) => {
            if (!Array.isArray(row) || row.length < 7 || !isNonNegativeInteger(row[0]) || !isNonNegativeInteger(row[6])) {
                throw new BinancePublicMarketDataError('Binance kline row is malformed');
            }
            return { openTime: row[0], open: decimal(row[1]), high: decimal(row[2]), low: decimal(row[3]), close: decimal(row[4]), volume: decimal(row[5]), closeTime: row[6], closed: true };
        });
    }
    async getHistoricalAggTrades(symbol, limit, startTime, endTime, fromId) {
        if (!symbol || !Number.isInteger(limit) || limit < 1 || limit > 1000)
            throw new BinancePublicMarketDataError('Aggregate trades require a symbol and limit 1..1000');
        validateTimeRange(startTime, endTime);
        if (fromId !== undefined && !isNonNegativeInteger(fromId))
            throw new BinancePublicMarketDataError('fromId must be a non-negative integer');
        const body = await this.get('/fapi/v1/aggTrades', { symbol, limit: String(limit), ...timeQuery(startTime, endTime), ...(fromId === undefined ? {} : { fromId: String(fromId) }) });
        if (!Array.isArray(body))
            throw new BinancePublicMarketDataError('Binance aggregate trade response is malformed');
        return body.map((value) => {
            if (!isRecord(value) || !isNonNegativeInteger(value.a) || typeof value.p !== 'string' || typeof value.q !== 'string' || !isNonNegativeInteger(value.f) || !isNonNegativeInteger(value.l) || !isNonNegativeInteger(value.T) || typeof value.m !== 'boolean') {
                throw new BinancePublicMarketDataError('Binance aggregate trade row is malformed');
            }
            return { aggregateTradeId: value.a, price: decimal(value.p), quantity: decimal(value.q), firstTradeId: value.f, lastTradeId: value.l, transactionTime: value.T, buyerIsMarketMaker: value.m };
        });
    }
    async getFundingRateHistory(symbol, limit, startTime, endTime) {
        if (!symbol || !Number.isInteger(limit) || limit < 1 || limit > 1000)
            throw new BinancePublicMarketDataError('Funding history requires a symbol and limit 1..1000');
        validateTimeRange(startTime, endTime);
        const body = await this.get('/fapi/v1/fundingRate', { symbol, limit: String(limit), ...timeQuery(startTime, endTime) });
        if (!Array.isArray(body))
            throw new BinancePublicMarketDataError('Binance funding history response is malformed');
        return body.map((value) => {
            if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.fundingRate !== 'string' || !isNonNegativeInteger(value.fundingTime)) {
                throw new BinancePublicMarketDataError('Binance funding history row is malformed');
            }
            return { symbol: value.symbol, fundingRate: decimal(value.fundingRate), fundingTime: value.fundingTime, ...(typeof value.markPrice === 'string' ? { markPrice: decimal(value.markPrice) } : {}) };
        });
    }
    async getFundingInfo(symbol) {
        if (!symbol)
            throw new BinancePublicMarketDataError('Funding information requires a symbol');
        const body = await this.get('/fapi/v1/premiumIndex', { symbol });
        if (!isRecord(body) || typeof body.symbol !== 'string')
            throw new BinancePublicMarketDataError('Binance premium index response is malformed');
        return {
            symbol: body.symbol,
            ...(typeof body.markPrice === 'string' ? { markPrice: body.markPrice } : {}),
            ...(typeof body.lastFundingRate === 'string' ? { lastFundingRate: body.lastFundingRate } : {}),
            ...(isNonNegativeInteger(body.nextFundingTime) ? { nextFundingTime: body.nextFundingTime } : {}),
            ...(isNonNegativeInteger(body.time) ? { time: body.time } : {}),
        };
    }
    async get(path, query = {}) {
        if (!PUBLIC_ENDPOINTS.has(path))
            throw new BinancePublicMarketDataError(`Binance public endpoint is not admitted: ${path}`);
        const response = await this.transport.get(path, query, this.timeoutMs);
        assertSuccessfulResponse(response);
        return response.json();
    }
}
const PUBLIC_ENDPOINTS = new Set(['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr', '/fapi/v1/ticker/bookTicker', '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/aggTrades', '/fapi/v1/fundingRate', '/fapi/v1/premiumIndex']);
export class NativeBinancePublicHttpTransport {
    async get(path, query, timeoutMs, signal) {
        const url = new URL(path, 'https://fapi.binance.com');
        for (const [key, value] of Object.entries(query))
            url.searchParams.set(key, value);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, { method: 'GET', signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal, redirect: 'error' });
            return { status: response.status, headers: response.headers, json: () => response.json(), text: () => response.text() };
        }
        finally {
            clearTimeout(timeout);
        }
    }
}
function assertSuccessfulResponse(response) {
    if (response.status >= 200 && response.status < 300)
        return;
    const retryAfter = response.headers?.get('retry-after');
    if (response.status === 418 || response.status === 429) {
        throw new BinancePublicMarketDataError(`Binance public market-data rate limited with HTTP ${response.status}${retryAfter ? ` retry-after=${retryAfter}` : ''}`);
    }
    throw new BinancePublicMarketDataError(`Binance public market-data request failed with HTTP ${response.status}`);
}
function rateLimitEvidence(response) {
    const usedWeight1m = response.headers?.get('x-mbx-used-weight-1m') ?? undefined;
    const retryAfter = response.headers?.get('retry-after') ?? undefined;
    return { responseStatus: response.status, ...(usedWeight1m ? { usedWeight1m } : {}), ...(retryAfter ? { retryAfter } : {}) };
}
function parseExchangeInfoSymbol(value) {
    if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.status !== 'string' || typeof value.contractType !== 'string' || typeof value.quoteAsset !== 'string' || typeof value.baseAsset !== 'string') {
        throw new BinancePublicMarketDataError('Binance exchangeInfo symbol is malformed');
    }
    return { symbol: value.symbol, status: value.status, contractType: value.contractType, quoteAsset: value.quoteAsset, baseAsset: value.baseAsset, filters: Array.isArray(value.filters) ? value.filters.filter(isRecord).map((filter) => ({ filterType: typeof filter.filterType === 'string' ? filter.filterType : '', ...(typeof filter.tickSize === 'string' ? { tickSize: filter.tickSize } : {}), ...(typeof filter.stepSize === 'string' ? { stepSize: filter.stepSize } : {}), ...(typeof filter.minQty === 'string' ? { minQty: filter.minQty } : {}), ...(typeof filter.minNotional === 'string' ? { minNotional: filter.minNotional } : {}), ...(typeof filter.notional === 'string' ? { notional: filter.notional } : {}) })) : undefined };
}
function parseTicker(value) {
    if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.quoteVolume !== 'string' || !isNonNegativeInteger(value.count) || typeof value.lastPrice !== 'string' || typeof value.highPrice !== 'string' || typeof value.lowPrice !== 'string')
        throw new BinancePublicMarketDataError('Binance ticker is malformed');
    const priceChangePercent = typeof value.priceChangePercent === 'string'
        && /^[-+]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value.priceChangePercent)
        ? value.priceChangePercent : undefined;
    return { symbol: value.symbol, quoteVolume: decimal(value.quoteVolume), count: value.count,
        lastPrice: decimal(value.lastPrice), highPrice: decimal(value.highPrice), lowPrice: decimal(value.lowPrice),
        ...(priceChangePercent !== undefined ? { priceChangePercent } : {}),
        ...(isNonNegativeInteger(value.closeTime) ? { closeTime: value.closeTime } : {}) };
}
function parseBookTicker(value) {
    if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.bidPrice !== 'string' || typeof value.bidQty !== 'string' || typeof value.askPrice !== 'string' || typeof value.askQty !== 'string')
        throw new BinancePublicMarketDataError('Binance book ticker is malformed');
    return { symbol: value.symbol, bidPrice: decimal(value.bidPrice), bidQty: decimal(value.bidQty), askPrice: decimal(value.askPrice), askQty: decimal(value.askQty), ...(isNonNegativeInteger(value.time) ? { time: value.time } : {}) };
}
function parseLevels(value) {
    return value.map((level) => {
        if (!Array.isArray(level) || level.length < 2)
            throw new BinancePublicMarketDataError('Binance depth level is malformed');
        return [decimal(level[0]), decimal(level[1])];
    });
}
function decimal(value) {
    const text = typeof value === 'number' ? String(value) : value;
    if (typeof text !== 'string' || !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(text))
        throw new BinancePublicMarketDataError('Binance decimal is malformed');
    return text;
}
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function isNonNegativeInteger(value) { return typeof value === 'number' && Number.isInteger(value) && value >= 0; }
function isEpochMilliseconds(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1_000_000_000_000
        && Number.isFinite(new Date(value).getTime());
}
function validateTimeRange(startTime, endTime) {
    if (startTime !== undefined && !isNonNegativeInteger(startTime))
        throw new BinancePublicMarketDataError('startTime must be a non-negative integer');
    if (endTime !== undefined && !isNonNegativeInteger(endTime))
        throw new BinancePublicMarketDataError('endTime must be a non-negative integer');
    if (startTime !== undefined && endTime !== undefined && startTime >= endTime)
        throw new BinancePublicMarketDataError('Historical time range must satisfy startTime < endTime');
}
function timeQuery(startTime, endTime) {
    return { ...(startTime === undefined ? {} : { startTime: String(startTime) }), ...(endTime === undefined ? {} : { endTime: String(endTime) }) };
}
