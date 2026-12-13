// This module accepts a transport. It never starts the installed collector.
import {M5,M30,iso,cutoff,symbolOK,finalFrame,check} from './bars.mjs';

export function cohortOf(state,now) {
  const {lastRound:r}=state;
  check(state.health==='VALID_DATA' && state.mode==='LIVE_DEV_PUBLIC' && state.source==='BINANCE_USDM_PUBLIC_REST' &&
    state.preflight?.status==='PASS' && state.profileId==='M30' && r?.terminalState==='COMPLETED' &&
    r.closeAt===iso(cutoff(now,M30)) && Date.parse(r.collectedAt)>=Date.parse(r.closeAt) &&
    Date.parse(r.finishedAt)>=Date.parse(r.collectedAt) && Date.parse(r.finishedAt)<=now &&
    Array.isArray(state.rows) && state.rows.length<=1000);
  const eligible=state.rows.filter(r=>r.state==='ELIGIBLE');
  const symbols=eligible.filter(row=>!row.skipped && row.lastObservedAt===r.closeAt && symbolOK(row.symbol)).map(row=>row.symbol);
  check(symbols.length>0 && symbols.length<=42 && new Set(symbols).size===symbols.length);
  return {snapshot:r.closeAt, eligible:eligible.length, symbols};
}

export function receiveFinals({snapshot,symbols},send,openSocket,clock=Date.now) {
  const first=cutoff(clock(),M5)+M5;
  const last=Math.min(first+2*M5,Date.parse(snapshot)+M30);
  check(first<=last && symbols.length>0 && symbols.length<=42 && symbols.every(symbolOK));
  const seen=new Set();
  let invalid=0,duplicate=0,nonfinal=0;
  const ws=openSocket('wss://fstream.binance.com/market/stream?streams='+symbols.map(s=>s.toLowerCase()+'@kline_5m').join('/'));
  return new Promise(resolve=>{
    let finished=false;
    const connect=setTimeout(()=>done('OPEN_TIMEOUT'),12000);
    const end=setTimeout(()=>done('DEADLINE'),last+12000-clock());
    function done(status){
      if(finished)return;
      finished=true;
      clearTimeout(connect);clearTimeout(end);
      ws.close();
      resolve({first,last,status,nonfinal,invalid,duplicate});
    }
    ws.onopen=()=>clearTimeout(connect);
    ws.onclose=()=>done('CLOSED');
    ws.onerror=()=>done('TRANSPORT_ERROR');
    ws.onmessage=e=>{
      const received=clock();
      if(finished)return;
      try{
        if(typeof e.data!=='string'||e.data.length>16384)throw Error('INVALID_FRAME');
        if(JSON.parse(e.data).data.k.x===false){nonfinal++;return;}
        const {symbol,bar}=finalFrame(e.data,received);
        const close=Date.parse(bar.closeAt);
        if(!symbols.includes(symbol)||close<first||close>last)return;
        if(seen.has(symbol+close)){duplicate++;return;}
        seen.add(symbol+close);
        send({type:'bar',symbol,close,received});
        if(seen.size===symbols.length*(1+(last-first)/M5))done('COMPLETE');
      }catch{invalid++;}
    };
  });
}
