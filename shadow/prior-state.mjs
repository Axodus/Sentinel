import {createHash} from 'node:crypto';
import {M30, iso, m30SymbolOK} from './bars.mjs';

const checkIds=['PERSISTENT_MOVEMENT','CANDLE_QUALITY','TREND_ALIGNMENT'];
const states=['ELIGIBLE','WATCH','STALE','EXCLUDED','SUSPENDED'];
const flags=['PENDING','VALIDATED','FAILED','REGRESSED'];
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function priorTime(value,limit) {
  const time=Date.parse(value);
  if(!Number.isSafeInteger(time)||time%M30||time>limit||iso(time)!==value)
    throw Error('PRIOR_STATE_TIME_INVALID');
  return value;
}

// Caller must read the trusted store through an authorized boundary. Only
// transition inputs travel to the trial; IDs and journals are reconstructed
// locally or discarded.
export function projectPriorState(state,target) {
  if(!Number.isSafeInteger(target)||target%M30)throw Error('PRIOR_STATE_CUTOFF_INVALID');
  const previous=target-M30, profile=state?.profiles?.M30;
  if(profile?.lastRound?.closeAt!==iso(previous)||!Number.isSafeInteger(state.cursor)||state.cursor<1||
     !profile.pairs||typeof profile.pairs!=='object'||Array.isArray(profile.pairs))
    throw Error('PRIOR_STATE_CUTOFF_MISMATCH');
  const symbols=Object.keys(profile.pairs).sort();
  if(symbols.length>1000)throw Error('PRIOR_STATE_PAIR_LIMIT');
  const pairs=symbols.map(symbol=>{
    const pair=profile.pairs[symbol];
    if(!pair||!m30SymbolOK(symbol)||pair.symbol!==symbol||!states.includes(pair.state)||
      !Array.isArray(pair.votes)||pair.votes.length>3||typeof pair.everEligible!=='boolean')
      throw Error('PRIOR_STATE_PAIR_INVALID');
    const votes=pair.votes.map(({closeAt,pass})=>{
      if(typeof pass!=='boolean')throw Error('PRIOR_STATE_VOTE_INVALID');
      return {closeAt:priorTime(closeAt,previous),pass};
    });
    if(new Set(votes.map(v=>v.closeAt)).size!==votes.length)throw Error('PRIOR_STATE_VOTE_INVALID');
    const softChecks=pair.softChecks ? Object.fromEntries(checkIds.map(id=>{
      const entry=pair.softChecks[id];
      if(!flags.includes(entry?.status)||typeof entry.everValidated!=='boolean')
        throw Error('PRIOR_STATE_CHECK_INVALID');
      return [id,{status:entry.status,everValidated:entry.everValidated,
        lastEvaluatedCloseAt:entry.lastEvaluatedCloseAt===null?null:priorTime(entry.lastEvaluatedCloseAt,previous)}];
    })) : null;
    return {symbol,state:pair.state,everEligible:pair.everEligible,
      lastCycleAt:priorTime(pair.lastCycleAt,previous),
      lastObservedAt:pair.lastObservedAt==null?null:priorTime(pair.lastObservedAt,previous),
      discoveredAt:priorTime(pair.discoveredAt,previous),votes,softChecks};
  });
  const base={schema:'SENTINEL_PRE_CLOSE_V1',priorCloseAt:iso(previous),cursor:state.cursor,pairs};
  return {base,sha256:digest(base)};
}

export async function seedDisposableStore(store, input, target,
  source = 'SIMULATED_PUBLIC_REST') {
  if(!['SIMULATED_PUBLIC_REST','BINANCE_USDM_PUBLIC_REST'].includes(source))
    throw Error('PRIOR_STATE_SOURCE_INVALID');
  const {base,sha256}=input;
  if(base?.schema!=='SENTINEL_PRE_CLOSE_V1'||base.priorCloseAt!==iso(target-M30)||digest(base)!==sha256)
    throw Error('PRIOR_STATE_DIGEST_MISMATCH');
  const pairs=Object.fromEntries(base.pairs.map(pair=>[pair.symbol,{...pair,profileId:'M30',
    ...(pair.softChecks===null?{softChecks:undefined}:{}),
    votes:pair.votes.map(vote=>({...vote,symbol:pair.symbol,profileId:'M30',
      id:`M30:${pair.symbol}:${vote.closeAt}`,closedCandleCloseTime:Date.parse(vote.closeAt)-1}))}]));
  const profile={pairs,history:[],lastRound:{closeAt:base.priorCloseAt},health:'VALID_DATA'};
  const roundtrip=projectPriorState({cursor:base.cursor,profiles:{M30:profile}},target);
  if(roundtrip.sha256!==sha256)throw Error('PRIOR_STATE_SCHEMA_MISMATCH');
  await store.cycle(async state=>{
    if(state.cursor!==0||state.profiles.M30.lastRound)throw Error('PRIOR_STATE_STORE_NOT_EMPTY');
    return {changed:true,state:{...state,source,
      cursor:base.cursor,profiles:{M30:profile}}};
  });
}
