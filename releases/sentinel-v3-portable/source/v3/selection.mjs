export const M30 = 1_800_000;
export const WINDOW = 96;
const mean = rows => rows.reduce((sum, n) => sum + n, 0) / rows.length;
const time = Date.parse;

export function verifyCalibration(p) {
  if (p?.mode !== 'PROVISIONAL_DEV' || p.minimumSlopeFraction !== 0.0001 ||
      p.maximumSlopeDifferenceFraction !== null || p.contraryClosesInFive !== null)
    throw Error('V3_EXPLICIT_DEV_CALIBRATION_REQUIRED');
}

export function evaluateM30({symbol, supported, bars, close, observedAt, calibration}) {
  verifyCalibration(calibration);
  const row = {symbol, state:'STALE', direction:null, change24hPct:null, quoteVolume24h:null};
  const result = (state, reason, fields={}) => ({...row,state,reasons:[reason],...fields});
  if (!supported) return result('EXCLUDED','UNSUPPORTED_INSTRUMENT');
  if (!Array.isArray(bars) || bars.length !== WINDOW || close > observedAt ||
      time(bars.at(-1)?.closeAt) !== close ||
      bars.some((bar,i)=>bar.closed!==true || time(bar.closeAt)!==close-(WINDOW-1-i)*M30 ||
        !(time(bar.availableAt)>=time(bar.closeAt) && time(bar.availableAt)<=observedAt) ||
        ![bar.open,bar.high,bar.low,bar.close].every(n=>Number.isFinite(n)&&n>0) ||
        bar.high<Math.max(bar.open,bar.close) || bar.low>Math.min(bar.open,bar.close) || !Number.isFinite(bar.quoteVolume) || bar.quoteVolume<0))
    return result('STALE','CLOSED_WINDOW_UNAVAILABLE');
  const closes = bars.map(bar=>bar.close);
  const quoteVolume24h = bars.slice(-48).reduce((sum,bar)=>sum+bar.quoteVolume,0);
  const change24hPct = 100*(closes.at(-1)/closes.at(-49)-1);
  const lastM30QuoteVolume = bars.at(-1).quoteVolume;
  const previous20MeanQuoteVolume = mean(bars.slice(-21,-1).map(bar=>bar.quoteVolume));
  if (![quoteVolume24h,change24hPct,previous20MeanQuoteVolume].every(Number.isFinite))
    return result('STALE','INVALID_DERIVED_EVIDENCE');
  const fields={quoteVolume24h,change24hPct,lastM30QuoteVolume,previous20MeanQuoteVolume};
  if (quoteVolume24h<10_000_000) return result('EXCLUDED','VOLUME_24H_BELOW_FLOOR',fields);

  let ema = mean(closes.slice(0,9));
  const averages = [];
  for (let i=9;i<closes.length;i++) {
    ema = ema*0.8+closes[i]*0.2;
    if (i>=20) averages.push({ema,sma:mean(closes.slice(i-20,i+1)),close:closes[i]});
  }
  const last=averages.slice(-3);
  const matches = sign => last.every((current,i)=>{
    if (sign*(current.ema-current.sma)<=0 || sign*(current.close-current.ema)<0) return false;
    if (!i) return true;
    const prev=last[i-1];
    return ['ema','sma'].every(key=>sign*(current[key]-prev[key])/prev[key]+
      Number.EPSILON>=calibration.minimumSlopeFraction);
  });
  const sign=matches(1)?1:matches(-1)?-1:0;
  if (!sign) return result('WATCHING','AVERAGES_OR_RECENT_CLOSES_NOT_ALIGNED',fields);
  fields.direction=sign===1?'LONG':'SHORT';
  const bodies=bars.slice(-3).map(bar=>bar.high===bar.low?0:
    Math.abs(bar.close-bar.open)/(bar.high-bar.low)).sort((a,b)=>a-b);
  if (bodies[1]<0.5) return result('WATCHING','MEDIAN_BODY_RATIO_BELOW_HALF',fields);
  const moves=closes.slice(-3).map((value,i)=>sign*(value-closes.at(i-4)));
  const remaining=moves.reduce((sum,move)=>sum+move,0)-Math.max(0,...moves);
  if (remaining<=0) return result('WATCHING','PERSISTENCE_DEPENDS_ON_LARGEST_MOVE',fields);
  return result('ELIGIBLE','M30_REV03_TREND_CONFIRMED',fields);
}
