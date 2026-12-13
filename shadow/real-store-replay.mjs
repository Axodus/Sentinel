// Offline-only real wide adapter and ProfileWatchStore replay.
import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createBoundedPublicRound} from '../runtime/r1/trading-core/services/trading-core/scripts/asset-selection-public-adapter-r1m3.mjs';
import {ProfileWatchStore,createProfileWatch} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs';
import {m30KlineSource} from './m30-kline-source.mjs';import {M30} from './bars.mjs';
export async function replayReal({cached=false}={}) {
 const dir=await mkdtemp(join(tmpdir(),'sentinel-real-store-'));let now=1800000000000, source, requests=[]; const firstClose=now+M30;
 const fixture={schemaVersion:1,profileId:'M30',cycles:[],identity:'synthetic-real-store-v1'};
 const store=new ProfileWatchStore(dir);
 const collectCycle=async({evaluatedAt})=>{
  const transport={async get(path,q){requests.push(path);let data;
   if(path.endsWith('exchangeInfo'))data={symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]};
   else if(path.endsWith('24hr'))data=[{symbol:'FIX01USDT',quoteVolume:'100000000'}];
   else if(path.endsWith('depth'))data={E:now,bids:[['100','1000']],asks:[['100.01','1000']]};
   else if(path.endsWith('klines'))data=Array.from({length:12},(_,i)=>{const c=100+i*.5;return [evaluatedAt-(12-i)*M30,String(c-.4),String(c+(evaluatedAt===firstClose?3:.02)),String(c-.42),String(c),'1000',evaluatedAt-(11-i)*M30-1,String(i>=8?200000:100000),10,'500','50000']});
   else throw Error('PATH');return {status:200,json:async()=>data};}};
  if(!source)source=m30KlineSource({transport,clock:()=>now});else source.setTransport(transport);
  if(cached && evaluatedAt!==firstClose) for(let i=0;i<12;i++) {const end=evaluatedAt-(11-i)*M30,c=100+i*.5;
   source.receive(JSON.stringify({stream:'fix01usdt@kline_30m',data:{e:'kline',s:'FIX01USDT',E:end,k:{s:'FIX01USDT',i:'30m',x:true,t:end-M30,T:end-1,o:String(c-.4),h:String(c+.02),l:String(c-.42),c:String(c),v:'1000',q:String(i>=8?200000:100000),n:10,V:'500',Q:'50000'}}}));}
  const adapter=createBoundedPublicRound({wide:true,transport:cached?source:transport,now:()=>now,consumeAuthorization:async()=>{},sourceLabel:'SYNTHETIC_PUBLIC_REST',pace:async()=>{}});
  return adapter.run({authorizationId:'fixture',evaluatedAt});
 };
 const watch=createProfileWatch({store,fixture,clock:()=>now,collectCycle});
 try {const states=[];for(let i=0;i<2;i++){now+=M30;await watch.runCycle('MANUAL',now);states.push(await watch.getState(now));}return {states,requests};}finally{await rm(dir,{recursive:true});}
}
if(process.argv[1]?.endsWith('/real-store-replay.mjs'))console.log(JSON.stringify(await replayReal()));
