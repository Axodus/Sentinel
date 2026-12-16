import {roundProof} from './round-proof.mjs';
// Isolated store producer. The caller supplies an already authorized, metered transport
// and a one-shot admission function; this module has no network implementation.
import {mkdir,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createBoundedPublicRound} from '../runtime/r1/trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs';
import {ProfileWatchStore,createProfileWatch} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs';
import {m30KlineSource} from './m30-kline-source.mjs';
import {M30} from './bars.mjs';
export function createM30ShadowProducer({directory,transport,admit,clock=Date.now,pace,requireWebSocketFinal=false,sourceLabel='SYNTHETIC_PUBLIC_REST'}){
 if(!directory?.startsWith('/')||!transport?.get||typeof admit!=='function'||typeof pace!=='function')throw Error('SHADOW_PRODUCER_CONFIG_INVALID');
 const source=m30KlineSource({transport,clock,requireWebSocketFinal}),store=new ProfileWatchStore(directory);
 const fixture={schemaVersion:1,profileId:'M30',cycles:[],identity:'shadow-isolated-v1'};
 let active=false,sequence=0, proof;
 const watch=createProfileWatch({store,fixture,clock,
  sourceMode:sourceLabel==='BINANCE_USDM_PUBLIC_REST'?'BINANCE_USDM_PUBLIC_REST':'SIMULATED_PUBLIC_REST',
  collectCycle:async({evaluatedAt})=>{
   const adapter=createBoundedPublicRound({wide:true,transport:source,now:clock,consumeAuthorization:admit,sourceLabel,pace});
   const result=await adapter.run({authorizationId:`shadow-${++sequence}`,evaluatedAt});
   proof=roundProof(result,new Date(evaluatedAt).toISOString());
   return result;
 }});
 return {seed:envelope=>source.seed(envelope),receive:raw=>source.receive(raw),async run(close){
   if(active)throw Error('SHADOW_CYCLE_BUSY');
   if(!Number.isSafeInteger(close)||close%M30||close>clock())throw Error('SHADOW_CUTOFF_INVALID');
   active=true;proof=null;try{
     await mkdir(directory,{recursive:true,mode:0o700});const started=clock();
     const result=await watch.runCycle('MANUAL',close);const state=await watch.getState(close);const finished=clock();
     const snapshot={schema:'SENTINEL_M30_SHADOW_V1',source:sourceLabel,closeAt:new Date(close).toISOString(),
       startedAt:new Date(started).toISOString(),finishedAt:new Date(finished).toISOString(),
       latencyMs:{closeToStart:started-close,collector:finished-started,closeToSnapshot:finished-close},result,state,roundProof:proof};
     const temp=join(directory,'snapshot.tmp'),target=join(directory,'snapshot.json');
     await writeFile(temp,JSON.stringify(snapshot),{mode:0o600,flag:'wx'});await rename(temp,target);return snapshot;
   }finally{active=false;}
 }};
}
