import { closedCandleMetrics } from '../../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/AssetSelectionM30.js';
import { parameters } from '../../scripts/asset-selection-offline.mjs';
import { evaluateM30SoftChecks } from './profile-watch.mjs';

const M30_MS = 1_800_000;
const SYMBOL = /^[A-Z0-9]{1,20}USDT$/;
const blank = () => evaluateM30SoftChecks({});
const validBar = (c) => {
  if (!c || !Number.isSafeInteger(c.openTime) || !Number.isSafeInteger(c.closeTime)
    || c.closeTime !== c.openTime + M30_MS - 1 || c.openTime % M30_MS !== 0) return false;
  const [open, high, low, close, volume] = [c.open, c.high, c.low, c.close, c.volume].map(v =>
    (typeof v === 'number' || typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);
  return [open, high, low, close, volume].every(Number.isFinite)
    && low > 0 && high >= Math.max(open, close) && low <= Math.min(open, close) && volume >= 0;
};


const ratio = (a,b) => b > 0 ? a / b : null;
const mean = values => values.reduce((acc,x) => acc+x,0) / values.length;
const canonicalDecimal = raw => typeof raw === 'number' || typeof raw === 'string' && raw.trim() !== ''
  ? Number(raw) : NaN;
const thresholdsValid = t => t
  && Number.isFinite(t.minAbsLogMove) && t.minAbsLogMove > 0
  && Number.isFinite(t.minDirectionEfficiency) && t.minDirectionEfficiency > 0 && t.minDirectionEfficiency <= 1
  && Number.isFinite(t.minRecentQuoteVolumeRatio) && t.minRecentQuoteVolumeRatio > 0;

export function screenM30Volume({symbols,barsBySymbol,closeAtMs,thresholds,hardFilterBySymbol=new Map()}) {
  if (!thresholdsValid(thresholds) || !(hardFilterBySymbol instanceof Map)
    || !Array.isArray(symbols) || new Set(symbols).size !== symbols.length
    || symbols.some(s => typeof s !== 'string' || !SYMBOL.test(s)) || !(barsBySymbol instanceof Map)
    || !Number.isSafeInteger(closeAtMs) || closeAtMs <= 0 || closeAtMs % M30_MS !== 0) {
    throw new Error('M30_VOLUME_SCREEN_INPUT_INVALID');
  }
  return symbols.map(symbol => {
    const input=barsBySymbol.get(symbol), max=parameters.lookbackCandles;
    const bars=Array.isArray(input)?input.filter(c=>c?.closed===true && c.closeTime<closeAtMs).slice(-max):[];
    const valid=bars.length===max && bars.at(-1).closeTime===closeAtMs-1
      && bars.every((c,i)=>validBar(c) && (i===0 || c.openTime-bars[i-1].openTime===M30_MS));
    const metrics=valid ? closedCandleMetrics(bars,max,closeAtMs) : null;
    const hard=hardFilterBySymbol.get(symbol);
    const gate=hard==='PASS' || hard==='FAIL' ? hard : 'PENDING';
    if (!metrics || !Object.values(metrics).filter(v=>v!==undefined).every(Number.isFinite)) {
      return {symbol,state:gate==='FAIL'?'EXCLUDED':'STALE',checks:blank(),passed:0,direction:null,hardFilters:gate};
    }
    const returns=bars.slice(1).map((c,i)=>Math.log(Number(c.close)/Number(bars[i].close)));
    const net=returns.reduce((acc,x)=>acc+x,0), path=returns.reduce((acc,x)=>acc+Math.abs(x),0);
    const efficiency=ratio(Math.abs(net),path) ?? 0;
    const priceMove=Math.abs(net);
    const largest=returns.reduce((i,value,j)=>Math.abs(value)>Math.abs(returns[i])?j:i,0);
    const residual=returns.filter((_,i)=>i!==largest);
    const residualNet=residual.reduce((a,b)=>a+b,0);
    const residualPath=residual.reduce((a,b)=>a+Math.abs(b),0);
    const alignedBars=residual.filter(r=>Math.sign(r)===Math.sign(net)).length;
    const persistsWithoutLargestBar=Math.sign(residualNet)===Math.sign(net)
      && Math.abs(residualNet)>=thresholds.minAbsLogMove
      && (ratio(Math.abs(residualNet),residualPath)??0)>=thresholds.minDirectionEfficiency
      && alignedBars>=3;
    const isolated=metrics.largestAbsoluteReturn>=parameters.isolatedCandleReturnFraction
      && metrics.largestAbsoluteReturn>=metrics.volatility30m*2
      && !persistsWithoutLargestBar;
    const directionReady=priceMove>=thresholds.minAbsLogMove && efficiency>=thresholds.minDirectionEfficiency && !isolated;
    const directionalScore=directionReady ? net>0 ? 'LONG' : 'SHORT' : null;
    const quotes=bars.map(c=>canonicalDecimal(c.quoteVolume));
    const validQuotes=quotes.every(v=>Number.isFinite(v)&&v>=0);
    const recent=validQuotes?mean(quotes.slice(-4)):null;
    const baseline=validQuotes?mean(quotes.slice(0,-4)):null;
    const volumeRatio=validQuotes?ratio(recent,baseline):null;
    const windowVolumeOk=validQuotes ? quotes.slice(-2).reduce((a,b)=>a+b,0)>=parameters.minimumQuoteVolumeByWindow['1h']
      && quotes.slice(-8).reduce((a,b)=>a+b,0)>=parameters.minimumQuoteVolumeByWindow['4h'] : null;
    const movementOk= !directionReady || windowVolumeOk===false ? false
      : volumeRatio===null ? null : volumeRatio>=thresholds.minRecentQuoteVolumeRatio;
    const checks=evaluateM30SoftChecks({...metrics,lastClosedPrice:bars.at(-1).close});
    checks.PERSISTENT_MOVEMENT=movementOk;
    const passed=Object.values(checks).filter(v=>v===true).length;
    const state=gate==='FAIL'?'EXCLUDED':passed===3&&gate==='PASS'?'ELIGIBLE'
      :passed>=2?'WATCHING':passed===1?'NEW_CANDIDATE':Object.values(checks).includes(null)?'STALE':'EXCLUDED';
    const aligned=checks.TREND_ALIGNMENT && (directionalScore==='LONG' && metrics.ema9Slope>0
      || directionalScore==='SHORT' && metrics.ema9Slope<0);
    return {symbol,state,checks,passed,direction:aligned?directionalScore:null,hardFilters:gate,
      movementEvidence:{priceMove,efficiency,volumeRatio,windowVolumeOk,isolated,persistsWithoutLargestBar}};
  });
}
