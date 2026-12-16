// Wrap the admitted collector transport. Capture only a decoded successful ticker batch.
export function captureTicker(transport,bridge,{closeAt,clock=Date.now}){
 if(!transport?.get||!bridge?.publish||!bridge?.revoke||!Number.isSafeInteger(closeAt)||closeAt%1800000)throw Error('TICKER_CAPTURE_CONFIG_INVALID');
 bridge.revoke();let completed=false;
 return {async get(path,query,timeout,signal){
  const response=await transport.get(path,query,timeout,signal);
  if(path!=='/fapi/v1/ticker/24hr'||response.status!==200||Object.keys(query??{}).length)return response;
  return {...response,async json(){
   const rows=await response.json();
   if(!completed&&!signal?.aborted){completed=true;try{bridge.publish({closeAt:new Date(closeAt).toISOString(),receivedAt:new Date(clock()).toISOString(),rows});}catch{bridge.revoke();}}
   return rows;
  }};
 }};
}
