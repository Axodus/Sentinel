// The caller supplies the installed controller's WSS authority. This adapter
// has no credentials, arbitrary URL, REST access or unchecked reconnect.
export function marketConnector({authorize, open=url=>new WebSocket(url),
  schedule=setTimeout, cancel=clearTimeout}) {
  if(typeof authorize!=='function')throw Error('V3_WSS_AUTHORITY_REQUIRED');
  return (streams,receive)=>{
    if(!streams.length||streams.length>400||new Set(streams).size!==streams.length||
       streams.some(name=>!/^[a-z0-9]{1,20}usdt@kline_30m$/.test(name)))
      throw Error('V3_WSS_STREAM_SCOPE_INVALID');
    let closed=false,socket,timer,failures=0;
    function retry(){
      if(closed||timer)return;
      timer=schedule(()=>{timer=null;void dial();},Math.min(30000,1000*2**Math.min(5,failures++)));
      timer.unref?.();
    }
    async function dial(){
      try{
        if(await authorize()!==true)throw Error('V3_WSS_DENIED');
        if(closed)return;
        const current=open('wss://fstream.binance.com/market/stream?streams='+streams.join('/'));
        socket=current;
        current.onmessage=event=>{if(!closed&&socket===current){failures=0;receive(event.data);}};
        current.onerror=()=>current.close();
        current.onclose=()=>{if(socket===current){socket=null;retry();}};
      }catch{retry();}
    }
    void dial();
    return {close(){closed=true;cancel(timer);socket?.close();}};
  };
}

// One authorized page per request; reserve the actual endpoint weight before dispatch.
export function meteredM30History({admit, meter, get, fromKline, requestWeight,
  maxCandles, clock=Date.now, beforePage=()=>{}}) {
  if (!Number.isInteger(maxCandles)||maxCandles<1||maxCandles>100||
      typeof requestWeight!=='function')throw Error('V3_REPAIR_CONFIGURATION_INVALID');
  let attempted=0, received=0, wireInFlight=0, maxConcurrency=0;
  const path='/fapi/v1/klines', step=1800000;
  const history=async (symbol, cutoff, count)=>{
    if (!/^[A-Z0-9]{1,20}USDT$/.test(symbol)||!Number.isSafeInteger(cutoff)||cutoff%step||
        !Number.isInteger(count)||count<1||count>maxCandles||count>100||cutoff>clock())
      throw Error('V3_REPAIR_SCOPE_INVALID');
    const query={symbol,interval:'30m',limit:String(count),endTime:String(cutoff-1)};
    if (await admit()!==true)throw Error('V3_REPAIR_NOT_ADMITTED');
    beforePage();
    await meter.reserve('SENTINEL',requestWeight(path,query));
    if (await admit()!==true)throw Error('V3_REPAIR_NOT_ADMITTED');
    beforePage();
    attempted++;
    wireInFlight++;
    maxConcurrency=Math.max(maxConcurrency,wireInFlight);
    try {
      const response=await get(path,query,5000);
      await meter.observe(response);
      if (response.status===418||response.status===429) {
        const retry=Number(response.headers?.get?.('retry-after'));
        const error=new Error('V3_REPAIR_EXCHANGE_BACKOFF');
        error.retryAt=clock()+(Number.isFinite(retry)&&retry>0?retry*1000:120000);
        throw error;
      }
      if (response.status!==200)throw Error('V3_REPAIR_RESPONSE_UNAVAILABLE');
      const body=await response.json();
      const receivedAt=clock();
      if (await admit()!==true)throw Error('V3_REPAIR_NOT_ADMITTED');
      if (!Array.isArray(body)||body.length>count)throw Error('V3_REPAIR_WINDOW_INCOMPLETE');
      if (body.length<count)throw Error('V3_REPAIR_SYMBOL_HISTORY_SHORT');
      const rows=body.map(row=>fromKline(row,step,receivedAt));
      if(rows.some((bar,i)=>Date.parse(bar.closeAt)!==cutoff-(count-1-i)*step))
        throw Error('V3_REPAIR_WINDOW_INCOMPLETE');
      received++;
      return rows;
    } finally {wireInFlight--;}
  };
  history.stats=()=>({attempted,received,inFlight:wireInFlight,maxConcurrency});
  return history;
}
