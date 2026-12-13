// One private inherited channel between a verified supervisor and its child.
import {createInterface} from 'node:readline';
const own=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join()===keys.sort().join();
export function serveMeterPipe({input,output,broker,authorize}){
 if(!input||!output||!broker||typeof authorize!=='function')throw Error('PIPE_CONFIG_INVALID');
 const lines=createInterface({input,crlfDelay:Infinity});let tail=Promise.resolve(),closed=false;
 lines.on('line',line=>{tail=tail.then(async()=>{
  if(closed)return;let id;
  try{if(line.length>4096)throw Error();const req=JSON.parse(line);id=req.id;
   if(!Number.isSafeInteger(id)||id<1||!['reserve','observe'].includes(req.op))throw Error();
   await authorize();
   if(req.op==='reserve'){
    if(!own(req,['id','op','path','query'])||!own(req.query,req.path==='/fapi/v1/exchangeInfo'?[]:req.path==='/fapi/v1/depth'?['symbol','limit']:['symbol','interval','limit','endTime']))throw Error();
    if(req.path!=='/fapi/v1/exchangeInfo'&&(!/^[A-Z0-9]{2,20}USDT$/.test(req.query.symbol)||!Number.isSafeInteger(Number(req.query.limit))))throw Error();
    if(req.path==='/fapi/v1/depth'&&Number(req.query.limit)!==20)throw Error();
    if(req.path==='/fapi/v1/klines'&&(!/^\d{13}$/.test(String(req.query.endTime))||req.query.interval!=='30m'||Number(req.query.limit)!==12))throw Error();
    await broker.reserve(req.path,req.query);
   }else{
    if(!own(req,['id','op','status','usedWeight','retryAfter']))throw Error();
    await broker.observe(req);
   }
   output.write(JSON.stringify({id,ok:true})+'\n');
  }catch{broker.cancel();output.write(JSON.stringify({id:Number.isSafeInteger(id)?id:null,ok:false,code:'METER_DENIED'})+'\n');}
 }).catch(()=>{closed=true;lines.close();broker.cancel();});});
 lines.on('close',()=>{closed=true;broker.cancel();});
 return {close(){closed=true;lines.close();broker.cancel();},done:()=>tail};
}
