import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { M5, M30, cutoff, barCache } from './bars.mjs';
import { evaluator } from './evaluator.mjs';
import { shadow } from './engine.mjs';
import { playback, universe, pairs, frame, target } from './playback.mjs';
import { createSharedPublicMeter } from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';
import { createCompassEvidenceProvider } from '../releases/compass-hot-v03/overlay/evidence-provider.mjs';
import { projectCompass } from '../releases/compass-hot-v03/overlay/bridge.mjs';

export async function replay({symbols=pairs, publish, directory, at=target-15000, overrides={}}={}) {
  const root=directory??await mkdtemp(join(tmpdir(),'compass-shadow-'));
  const dir=join(root,'series');
  await mkdir(dir,{recursive:true,mode:0o700});
  const time={now:at}, clock=()=>time.live?target+Date.now()-time.anchor:time.now;
  const inputs=playback(clock), pool=evaluator();
  const meter=createSharedPublicMeter({directory:root,clock});
  const app=shadow({...inputs,meter,clock,cache:await barCache(dir,clock),priority:()=>false,
    evaluate:pool.evaluate,publish,...overrides});
  await app.update(universe(clock(),symbols));
  return {...inputs, app, pool, time, meter, clock, root,
    async close() { await app.close();pool.close();if(!directory)await rm(root,{recursive:true}); }};
}

const start=cutoff(target,M30)+10000;
export async function warmed(publish) {
  const session=await replay({at:start,publish});
  const {time,app,socket}=session;
  try {
    for(let t=start;t<target;t+=10000) {
      if(t%M5===10000 && t>start) {
        time.now=t-9800;
        await Promise.all(pairs.map(symbol=>socket.send(frame(symbol,t-10000))));
      }
      time.now=t;
      await app.repair();
    }
    if(app.view().covered!==pairs.length) throw Error('PREWARM_INCOMPLETE');
    return session;
  } catch(error) { await session.close();throw error; }
}

// Advance the synthetic replay to the last M5 preceding the M30 rollover.
export const boundary=target+3*M5;
export async function beforeBoundary({socket,time}) {
  for(let at=target;at<boundary;at+=M5){
    time.now=at+250;
    await Promise.all(pairs.map(symbol=>socket.send(frame(symbol,at))));
  }
}

// A separate counterfactual world with the same caps, market and ten-second
// tick cadence. The provider is imported unchanged. No real request occurs.
export async function reference(evaluate) {
  let now=start;
  const clock=()=>now, state=universe(start);
  const {requests,rest}=playback(clock);
  const root=await mkdtemp(join(tmpdir(),'compass-rest-'));
  const provider=createCompassEvidenceProvider({transport:rest,stateReader:async()=>state,clock,
    sharedMeter:createSharedPublicMeter({directory:root,clock})});
  try {
    const arrivals=new Map();
    for(;now<target+M5;now+=10000) {
      await provider.tick(state);
      if(now<target)continue;
      const evidence=provider.getEvidence(state);
      for(const symbol of pairs) if(evidence[symbol]?.m5&&!arrivals.has(symbol)) arrivals.set(symbol,now-target);
      if(arrivals.size===pairs.length)break;
    }
    const evidenceBySymbol=provider.getEvidence(state);
    const results=await Promise.all(state.rows.map(async row=>
      (await projectCompass({...state,rows:[row]},{now,evidenceBySymbol,evaluate})).results[0]));
    return {results, delays:[...arrivals.values()], requests:requests.filter(r=>r.at>=target).length};
  } finally { await rm(root,{recursive:true}); }
}
