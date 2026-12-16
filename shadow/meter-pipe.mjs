// Private inherited channel: the service owner retains authority and meter state.
import {createInterface} from 'node:readline';
const own=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join()===keys.sort().join();

export function createMeterPipeClient({input,output,timeoutMs=5000}){
 if(!input||!output||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('PIPE_CONFIG_INVALID');
 const lines=createInterface({input,crlfDelay:Infinity}),pending=new Map();let next=0,closed=false;
 lines.on('line',line=>{let value;try{if(line.length>1_000_000)throw Error();value=JSON.parse(line);}catch{close();return;}
  if(!Number.isSafeInteger(value?.id)||typeof value.ok!=='boolean'){close();return;}
  const waiter=pending.get(value.id);if(!waiter)return;pending.delete(value.id);clearTimeout(waiter.timer);
  if(!value.ok){waiter.reject(Error('METER_DENIED'));return;}
  waiter.resolve({status:value.status,headers:new Map(Object.entries(value.headers??{})),json:async()=>value.body});
 });
 function close(){if(closed)return;closed=true;lines.close();for(const w of pending.values()){clearTimeout(w.timer);w.reject(Error('METER_CHANNEL_CLOSED'));}pending.clear();}
 function get(path,query={},timeoutMs=5000){if(closed)return Promise.reject(Error('METER_CHANNEL_CLOSED'));const id=++next,body=JSON.stringify({id,op:'get',path,query,timeoutMs});
  if(body.length>8192)return Promise.reject(Error('METER_REQUEST_INVALID'));
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('METER_CHANNEL_TIMEOUT'));},timeoutMs+5000);
   pending.set(id,{resolve,reject,timer});output.write(body+'\n',error=>{if(error){clearTimeout(timer);pending.delete(id);reject(Error('METER_CHANNEL_CLOSED'));}});});}
 return {get,close};
}

export function serveMeterPipe({input,output,broker,authorize}){
 if(!input||!output||!broker?.get||typeof authorize!=='function')throw Error('PIPE_CONFIG_INVALID');
 const lines=createInterface({input,crlfDelay:Infinity});let tail=Promise.resolve(),closed=false;
 lines.on('line',line=>{tail=tail.then(async()=>{if(closed)return;let id;
  try{if(line.length>8192)throw Error();const req=JSON.parse(line);id=req.id;
   if(!Number.isSafeInteger(id)||id<1||req.op!=='get'||!own(req,['id','op','path','query','timeoutMs']))throw Error();
   if(!req.query||!own(req.query,req.path==='/fapi/v1/exchangeInfo'||req.path==='/fapi/v1/ticker/24hr'?[]:req.path==='/fapi/v1/depth'?['symbol','limit']:['symbol','interval','limit','endTime'])||
      !Number.isSafeInteger(req.timeoutMs)||req.timeoutMs<1||req.timeoutMs>5000)throw Error();
   if(!['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr'].includes(req.path)&&! /^[A-Z0-9]{2,20}USDT$/.test(req.query.symbol))throw Error();
   if(req.path==='/fapi/v1/depth'&&Number(req.query.limit)!==20)throw Error();
   if(req.path==='/fapi/v1/klines'&&(!/^\d{13}$/.test(String(req.query.endTime))||
      !['30m','5m'].includes(req.query.interval)||!Number.isSafeInteger(Number(req.query.limit))||
      Number(req.query.limit)<1||Number(req.query.limit)>50))throw Error();
   await authorize();const response=await broker.get(req.path,req.query,req.timeoutMs);
   const body=await response.json();if(Buffer.byteLength(JSON.stringify(body))>1_000_000)throw Error();
   const headers={};for(const key of ['x-mbx-used-weight-1m','retry-after']){const value=response.headers?.get?.(key);if(value!==undefined&&value!==null)headers[key]=String(value).slice(0,32);}
   output.write(JSON.stringify({id,ok:true,status:response.status,headers,body})+'\n');
  }catch{broker.cancel?.();output.write(JSON.stringify({id:Number.isSafeInteger(id)?id:null,ok:false,code:'METER_DENIED'})+'\n');}
 }).catch(()=>{closed=true;lines.close();broker.cancel?.();});});
 lines.on('close',()=>{closed=true;broker.cancel?.();});
 return {close(){closed=true;lines.close();broker.cancel?.();},done:()=>tail};
}
