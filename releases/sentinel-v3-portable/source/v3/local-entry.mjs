import {parseArgs} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,join} from 'node:path';
import {mkdir,realpath,lstat,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {startV3} from './service.mjs';
import {marketConnector,meteredM30History} from './transport.mjs';

const runtime=fileURLToPath(new URL('../',import.meta.url));
const {values}=parseArgs({options:{'state-dir':{type:'string'},port:{type:'string',default:'4182'},
  fixture:{type:'boolean',default:false},adapter:{type:'string'},'adapter-sha256':{type:'string'}}});
const port=Number(values.port);
if(!values['state-dir']||!Number.isInteger(port)||port<0||port>65535)throw Error('INVALID_ARGUMENTS');
const directory=resolve(values['state-dir']);
await mkdir(directory,{mode:0o700,recursive:true});
const info=await lstat(directory);
if(await realpath(directory)!==directory||!info.isDirectory()||(info.mode&0o777)!==0o700||
   info.uid!==process.getuid())throw Error('STATE_DIRECTORY_UNTRUSTED');
await mkdir(join(directory,'bars'),{mode:0o700,recursive:true});
const profile=join(runtime,'trading-core/services/trading-core/dev/sentinel-profile-watch');
const {fromKline}=await import(join(profile,'shadow/bars.mjs'));
const {publicRequestWeight,createSharedPublicMeter}=await import(join(runtime,'trading-core/services/trading-core/compass/shared-public-meter.mjs'));
const M30=1800000;
const calibration={mode:'PROVISIONAL_DEV',minimumSlopeFraction:0.0001,
  maximumSlopeDifferenceFraction:null,contraryClosesInFive:null};
let options,session;
if(values.fixture){
  if(values.adapter||values['adapter-sha256'])throw Error('INVALID_ARGUMENTS');
  const base=Math.floor(Date.now()/M30)*M30+1000, start=performance.now();
  const clock=()=>Math.floor(base+performance.now()-start);
  const instruments=['LONGUSDT','SHORTUSDT','FLATUSDT'].map(symbol=>({symbol,supported:true}));
  function kline(symbol,end){
    const sign=symbol==='LONGUSDT'?1:symbol==='SHORTUSDT'?-1:0;
    const close=1000+sign*(100+(end-Math.floor(base/M30)*M30)/M30);
    const open=close-sign*0.75;
    return [end-M30,open,Math.max(open,close)+0.125,Math.min(open,close)-0.125,close,1000,end-1,250000,1,0,0,0];
  }
  const history=meteredM30History({clock,fromKline,maxCandles:100,requestWeight:publicRequestWeight,
    admit:async()=>true,meter:createSharedPublicMeter({directory,clock}),
    async get(path,q){
      if(path!=='/fapi/v1/klines')throw Error('FIXTURE_PATH_INVALID');
      const n=Number(q.limit),end=Number(q.endTime)+1;
      return {status:200,json:async()=>Array.from({length:n},(_,i)=>kline(q.symbol,end-(n-1-i)*M30))};
    }});
  options={clock,instruments,meteredHistory:history,connectMarket:()=>({close(){}}),arrivalMs:3000,liveSource:'SIMULATED_PUBLIC_REST'};
}else{
  // A separately provisioned authority adapter supplies the existing meter and
  // protected transport. No implicit network or authority fallback is allowed.
  if(!values.adapter||!values.adapter.startsWith('/')||!/^[a-f0-9]{64}$/.test(values['adapter-sha256']??''))throw Error('LIVE_AUTHORITY_REQUIRED');
  const path=values.adapter, st=await lstat(path);
  if(await realpath(path)!==path||!st.isFile()||st.uid!==0||(st.mode&0o022)||
      createHash('sha256').update(await readFile(path)).digest('hex')!==values['adapter-sha256'])
    throw Error('AUTHORITY_ADAPTER_UNTRUSTED');
  const adapter=await import(pathToFileURL(path));
  if(typeof adapter.openAuthorizedSession!=='function')throw Error('AUTHORITY_ADAPTER_INVALID');
  session=await adapter.openAuthorizedSession({runtime,directory,calibration,publicRequestWeight,fromKline});
  if(!session||await session.authorize()!==true||typeof session.authorizeWss!=='function'||!session.sharedMeter||typeof session.get!=='function'||
     !session.compassWorker||!Array.isArray(session.instruments))throw Error('LIVE_AUTHORITY_DENIED');
  const admit=()=>session.authorize();
  options={instruments:session.instruments,arrivalMs:session.arrivalMs,guardRound:admit,
    compassWorker:session.compassWorker,compassM5:session.compassM5,
    connectMarket:marketConnector({authorize:()=>session.authorizeWss()}),
    meteredHistory:meteredM30History({admit,meter:session.sharedMeter,get:session.get,
      fromKline,requestWeight:publicRequestWeight,maxCandles:96})};
}
const app=await startV3({runtime,directory,port,calibration,bootstrapOnStart:true,archiveRounds:true,...options});
console.log(JSON.stringify({status:'READY',mode:values.fixture?'FIXTURE':'AUTHORIZED',url:app.address+'/app'}));
let closing=false;
let authorityTimer;
async function close(){
  if(closing)return;closing=true;
  clearInterval(authorityTimer);
  await app.close();await session?.close?.();
}
if(session){
  if(typeof session.authorizeWss!=='function') { await close();throw Error('WSS_AUTHORITY_REQUIRED'); }
  authorityTimer=setInterval(async()=>{
    try {if(await session.authorize()!==true||await session.authorizeWss()!==true)await close();}
    catch {await close();}
  },1000);
  authorityTimer.unref();
}
process.once('SIGTERM',()=>void close());process.once('SIGINT',()=>void close());
