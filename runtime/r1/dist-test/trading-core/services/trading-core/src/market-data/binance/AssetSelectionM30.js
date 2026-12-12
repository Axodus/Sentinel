export function evaluateAssetSelection(inputs, parameters) {
    const rows = inputs.map((input) => {
        const reasons = [];
        const evaluatedAt = Date.parse(input.evaluatedAt);
        const candleCutoffAt = Date.parse(input.candleCutoffAt ?? input.evaluatedAt);
        const observedAt = Date.parse(input.observedAt);
        const stale = !Number.isFinite(evaluatedAt) || !Number.isFinite(observedAt)
            || !Number.isFinite(candleCutoffAt) || candleCutoffAt > evaluatedAt
            || evaluatedAt - observedAt > parameters.maximumDataAgeMs || observedAt > evaluatedAt;
        const liquidityOk = Object.entries(parameters.minimumQuoteVolumeByWindow).every(([window, minimum]) => {
            const volume = input.quoteVolumeByWindow[window];
            return Number.isFinite(volume) && volume >= minimum;
        });
        const missingWindow = Object.keys(parameters.minimumQuoteVolumeByWindow).some((window) => !Number.isFinite(input.quoteVolumeByWindow[window]));
        const bookOk = Number.isFinite(input.spreadBps) && input.spreadBps <= parameters.maximumSpreadBps
            && Number.isFinite(input.depthNotional) && input.depthNotional >= Math.max(parameters.minimumDepthNotional, parameters.referenceNotional);
        const base = {
            symbol: input.symbol, quoteVolumeByWindow: input.quoteVolumeByWindow, spreadBps: input.spreadBps,
            depthNotional: input.depthNotional, midPrice: input.midPrice, referenceNotional: parameters.referenceNotional,
        };
        if (stale)
            reasons.push('data:stale-or-invalid');
        if (missingWindow)
            reasons.push('data:insufficient-closed-volume-window');
        else if (!liquidityOk)
            reasons.push('liquidity:window-filter-failed');
        if (!bookOk)
            reasons.push('book:spread-or-depth-filter-failed');
        if (input.suspended || input.previouslySelected && (stale || missingWindow || !liquidityOk || !bookOk)) {
            reasons.push(input.suspended ? 'operator:suspended' : 'eligibility:critical-filter-suspension');
            return { ...base, status: 'SUSPENDED', action: 'SUSPENDED', reasons };
        }
        if (missingWindow)
            return { ...base, status: 'WATCH', action: 'NONE', reasons };
        if (!liquidityOk || !bookOk || stale) {
            if (input.previouslySelected)
                reasons.push('rotation:critical-filter-exit');
            return { ...base, status: 'EXCLUDED', action: input.previouslySelected ? 'EXITED' : 'NONE', reasons };
        }
        const candles = input.candles30m.filter((candle) => candle.closed && candle.closeTime < candleCutoffAt)
            .slice(-parameters.lookbackCandles);
        const metrics = closedCandleMetrics(candles, parameters.lookbackCandles, candleCutoffAt);
        if (!metrics) {
            reasons.push('candles:insufficient-closed-30m-window');
            return { ...base, status: 'WATCH', action: 'NONE', reasons };
        }
        const isolatedPeak = metrics.largestAbsoluteReturn >= parameters.isolatedCandleReturnFraction
            && metrics.largestAbsoluteReturn >= metrics.volatility30m * 2;
        if (isolatedPeak) {
            reasons.push('volatility:single-candle-concentration');
            if (input.previouslySelected && (input.nonCriticalDegradationStreak ?? 0) < parameters.nonCriticalExitAfter) {
                reasons.push('rotation:provisional-conditional-retention');
                return { ...base, status: 'SELECTED', action: 'STAYED', ...metrics, reasons };
            }
            if (input.previouslySelected)
                reasons.push('rotation:provisional-consecutive-degradation-exit');
            return { ...base, status: 'WATCH', action: input.previouslySelected ? 'EXITED' : 'NONE', ...metrics, reasons };
        }
        reasons.push('liquidity:passed-before-volatility-ranking', 'volatility:persistent-closed-30m');
        const confirmed = input.passedPreviousEvaluations >= parameters.includeAfterPassing;
        reasons.push(confirmed ? input.previouslySelected ? 'rotation:retained' : 'rotation:confirmation-met' : 'rotation:awaiting-confirmations');
        return {
            ...base, status: confirmed ? 'SELECTED' : 'WATCH',
            action: confirmed ? input.previouslySelected ? 'STAYED' : 'ENTERED' : 'NONE',
            ...metrics, reasons,
        };
    });
    const ranked = rows.filter((row) => row.status === 'SELECTED')
        .sort((left, right) => (right.volatility30m ?? -1) - (left.volatility30m ?? -1) || left.symbol.localeCompare(right.symbol));
    const positions = new Map(ranked.map((row, index) => [row.symbol, index + 1]));
    return rows.map((row) => positions.has(row.symbol) ? { ...row, rank: positions.get(row.symbol) } : row)
        .sort((left, right) => left.symbol.localeCompare(right.symbol));
}
export function closedCandleMetrics(candles, required, evaluatedAt) {
    if (candles.length !== required || required < 9)
        return undefined;
    if (candles.at(-1).closeTime < evaluatedAt - 1_800_000
        || candles.some((candle, index) => candle.closeTime - candle.openTime < 1_799_000
            || index > 0 && candle.openTime !== candles[index - 1].openTime + 1_800_000))
        return undefined;
    const closes = candles.map((candle) => Number(candle.close));
    if (closes.some((close) => !Number.isFinite(close) || close <= 0))
        return undefined;
    const returns = closes.slice(1).map((close, index) => Math.log(close / closes[index]));
    const volatility30m = Math.sqrt(returns.reduce((sum, value) => sum + value * value, 0) / returns.length);
    const ema = closes.slice(0, 9).reduce((sum, close) => sum + close, 0) / 9;
    const multiplier = 2 / 10;
    const emaValues = closes.slice(9).reduce((values, close) => {
        values.push(close * multiplier + values.at(-1) * (1 - multiplier));
        return values;
    }, [ema]);
    const ema9 = emaValues.at(-1);
    const previousEma9 = emaValues.at(-2);
    const typical = candles.map((candle) => (Number(candle.high) + Number(candle.low) + Number(candle.close)) / 3);
    const volume = candles.map((candle) => Number(candle.volume));
    const totalVolume = volume.reduce((sum, value) => sum + value, 0);
    const vwap = totalVolume > 0 ? typical.reduce((sum, value, index) => sum + value * volume[index], 0) / totalVolume : undefined;
    const wickRatio = candles.reduce((sum, candle) => {
        const high = Number(candle.high);
        const low = Number(candle.low);
        const open = Number(candle.open);
        const close = Number(candle.close);
        const range = high - low;
        return sum + (range > 0 ? Math.max(0, range - Math.abs(close - open)) / range : 0);
    }, 0) / candles.length;
    const largestAbsoluteReturn = Math.max(...returns.map(Math.abs));
    const totalAbsoluteReturn = returns.reduce((sum, value) => sum + Math.abs(value), 0);
    return { volatility30m, ema9Slope: previousEma9 === 0 ? 0 : (ema9 - previousEma9) / previousEma9, vwap, wickRatio,
        largestAbsoluteReturn, concentration: totalAbsoluteReturn > 0 ? largestAbsoluteReturn / totalAbsoluteReturn : 0 };
}
