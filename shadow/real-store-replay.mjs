// Offline-only real wide adapter and ProfileWatchStore replay.
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createBoundedPublicRound} from '../runtime/r1/trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs';
import {ProfileWatchStore,createProfileWatch} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs';
import {m30KlineSource} from './m30-kline-source.mjs';import {M30} from './bars.mjs';
export async function replayReal({cached=false,readDepth=null,bookFixture=null,beforeCycle=async()=>{},afterCycle=async()=>{}}={}) {
 const dir=await mkdtemp(join(tmpdir(),'sentinel-real-store-'));let now=1800000000000, source, requests=[]; const firstClose=now+M30;
 const candle=end=>{const i=(end-(firstClose-11*M30))/M30,c=100+i*.5,q=100000*Math.pow(1.12,i);return [end-M30,String(c-.4),String(c+.02),String(c-.42),String(c),'1000',end-1,String(q),10,'500',String(q/2)];};
 const fixture={schemaVersion:1,profileId:'M30',cycles:[],identity:'synthetic-real-store-v1'};
 const store=new ProfileWatchStore(dir);
 const collectCycle=async({evaluatedAt})=>{
  const transport={async get(path,q){if(path.endsWith('/depth')&&readDepth){
    const data=await readDepth(q.symbol,evaluatedAt);
    return {status:200,json:async()=>data};
   }
   requests.push(path);let data;
   if(path.endsWith('exchangeInfo'))data={symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]};
   else if(path.endsWith('24hr'))data=[{symbol:'FIX01USDT',quoteVolume:'100000000'}];
   else if(path.endsWith('depth'))data=bookFixture?.(evaluatedAt,firstClose,now)??{...(evaluatedAt===firstClose?{}:{E:now}),bids:[['100','1000']],asks:[['100.01','1000']]};
   else if(path.endsWith('klines'))data=Array.from({length:12},(_,i)=>candle(evaluatedAt-(11-i)*M30));
   else throw Error('PATH');return {status:200,json:async()=>data};}};
  if(!source)source=m30KlineSource({transport,clock:()=>now});else source.setTransport(transport);
  if(cached && evaluatedAt!==firstClose) {const [t,o,h,l,c,v,T,q,n,V,Q]=candle(evaluatedAt);
   source.receive(JSON.stringify({stream:'fix01usdt@kline_30m',data:{e:'kline',s:'FIX01USDT',E:evaluatedAt,k:{s:'FIX01USDT',i:'30m',x:true,t,T,o,h,l,c,v,q,n,V,Q}}}));}
  const adapter=createBoundedPublicRound({wide:true,transport:cached?source:transport,now:()=>now,consumeAuthorization:async()=>{},sourceLabel:'SYNTHETIC_PUBLIC_REST',pace:async()=>{}});
  return adapter.run({authorizationId:'fixture',evaluatedAt});
 };
 const watch=createProfileWatch({store,fixture,clock:()=>now,collectCycle});
 try {const states=[];for(let i=0;i<2;i++){now+=M30;await beforeCycle({close:now,candle});await watch.runCycle('MANUAL',now);
 const state=await watch.getState(now);states.push(state);await afterCycle({close:now,state,candle});}return {states,requests};}finally{await rm(dir,{recursive:true});}
}
if(process.argv[1]?.endsWith('/real-store-replay.mjs'))console.log(JSON.stringify(await replayReal()));
