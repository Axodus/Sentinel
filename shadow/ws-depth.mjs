// USD-M diff books. The caller owns the socket and the metered snapshot reader.
import {m30SymbolOK} from './bars.mjs';

const decimal = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,16})?$/;
const id = n => Number.isSafeInteger(n) && n > 0;
const levels = (rows, limit, zeros = false) => Array.isArray(rows) && rows.length <= limit &&
  rows.every(row => Array.isArray(row) && row.length === 2 && row.every(x => typeof x === 'string' && decimal.test(x)) &&
    Number(row[0]) > 0 && (zeros || Number(row[1]) > 0)) &&
  new Set(rows.map(row => Number(row[0]))).size === rows.length;

export function createDepthBook({symbol, clock = Date.now, maxAgeMs = 60_000, maxBuffered = 256} = {}) {
  if (!m30SymbolOK(symbol) || !id(maxAgeMs) || maxAgeMs > 60_000 || !id(maxBuffered) || maxBuffered > 1024)
    throw Error('DEPTH_CONFIG_INVALID');
  let generation = 0, active = false, buffer, book, status = 'DISCONNECTED';
  function reset(next) {
    book = null;
    buffer = [];
    status = next;
  }
  function capture(reason) {
    reset(reason);
    return false;
  }

  function top(side, descending) {
    return [...side.values()].sort((a,b)=>(Number(a[0])-Number(b[0]))*(descending?-1:1)).slice(0,20);
  }
  function apply(update) {
    if (book.linked ? update.u <= book.u : update.u < book.u) return false;
    if(book.view && (update.T<book.view.T || update.E<book.view.E))return capture('TIME_REGRESSION');
    if (book.linked ? update.pu !== book.u : !(update.U <= book.u && book.u <= update.u))
      return capture('SEQUENCE_GAP');
    for (const [side, changes] of [[book.bids,update.b],[book.asks,update.a]]) {
      for (const [price,quantity] of changes) {
        if (Number(quantity)===0) side.delete(Number(price));
        else side.set(Number(price),[price,quantity]);
      }
    }
    if(book.bids.size>4096||book.asks.size>4096)return capture('BOOK_LIMIT');
    const bids=top(book.bids,true), asks=top(book.asks,false);
    if(bids.length!==20||asks.length!==20||Number(bids[0][0])>=Number(asks[0][0]))
      return capture('BOOK_INCONSISTENT');
    if(Number(bids.at(-1)[0])<book.bidFloor||Number(asks.at(-1)[0])>book.askCeiling)
      return capture('SEED_FRONTIER');
    book.u=update.u;
    book.linked=true;
    book.view={bids,asks,E:update.E,T:update.T,receivedAt:update.receivedAt,lastUpdateId:update.u};
    status='READY';
    return true;
  }

  reset('DISCONNECTED');
  return {
    open() {active=true;reset('BOOTSTRAP');return ++generation;},
    close(token) {if(token===generation){active=false;reset('DISCONNECTED');}},
    receive(token, raw) {
      if(!active||token!==generation||!['BOOTSTRAP','READY'].includes(status))return false;
      const now=clock();
      let event;
      try {
        if(typeof raw!=='string'||raw.length>262144)throw Error();
        const envelope=JSON.parse(raw);
        if(envelope.data&&envelope.stream!==symbol.toLowerCase()+'@depth')return false;
        event=envelope.data??envelope;
      } catch {return capture('INVALID_FRAME');}
      if(event?.s!==symbol)return false;
      if(event.e!=='depthUpdate'||![event.E,event.T,event.U,event.u,event.pu].every(id)||
          event.U>event.u||event.pu>=event.u||event.T>event.E||event.E>now||
          now-event.T>maxAgeMs||!levels(event.b,4096,true)||!levels(event.a,4096,true))
        return capture('INVALID_FRAME');
      const update={...event,receivedAt:now};
      if(book)return apply(update);
      if(buffer.length>=maxBuffered)return capture('BOOTSTRAP_OVERFLOW');
      buffer.push(update);
      return true;
    },
    bootstrap(token, snapshot) {
      if(!active||token!==generation||status!=='BOOTSTRAP'||book)return false;
      if(!id(snapshot?.lastUpdateId)||!levels(snapshot.bids,1000)||!levels(snapshot.asks,1000)||
          snapshot.bids.length<20||snapshot.asks.length<20)return capture('INVALID_SNAPSHOT');
      const sorted=(rows, descending)=>rows.every((row,i)=>i===0||
        (Number(rows[i-1][0])-Number(row[0]))*(descending?1:-1)>0);
      if(!sorted(snapshot.bids,true)||!sorted(snapshot.asks,false)||
          Number(snapshot.bids[0][0])>=Number(snapshot.asks[0][0]))return capture('INVALID_SNAPSHOT');
      const map=rows=>new Map(rows.map(row=>[Number(row[0]),[...row]]));
      book={bids:map(snapshot.bids),asks:map(snapshot.asks),u:snapshot.lastUpdateId,linked:false,
        bidFloor:Number(snapshot.bids.at(-1)[0]),askCeiling:Number(snapshot.asks.at(-1)[0])};
      const pending=buffer;
      buffer=[];
      for(const event of pending){apply(event);if(!book)return false;}
      return true;
    },
    read(cutoff, now=clock()) {
      const view=book?.view;
      if(!view||!Number.isSafeInteger(cutoff)||cutoff>now||view.T<cutoff||
          view.receivedAt<cutoff||view.receivedAt>now||now-view.T>maxAgeMs)
        throw Error('DEPTH_NOT_CURRENT');
      return structuredClone(view);
    },
    status:()=>status,
  };
}

// Partial depth is accepted only as a complete replacement of both top-20
// sides. A diff update, sparse side or crossed book cannot hydrate this cache.
export function createPartialDepth({symbols, intervalMs=500, clock=Date.now, maxAgeMs=60_000}) {
  if(![100,500].includes(intervalMs)||!Array.isArray(symbols)||!symbols.length||
     symbols.length>1000||new Set(symbols).size!==symbols.length||!symbols.every(m30SymbolOK)||
     !id(maxAgeMs)||maxAgeMs>60_000)throw Error('PARTIAL_DEPTH_CONFIG_INVALID');
  const streams=new Map(symbols.map(symbol=>[symbol.toLowerCase()+'@depth20@'+intervalMs+'ms',symbol]));
  const books=new Map(), highWater=new Map();
  let generation=0, connected=false;
  return {
    streams:[...streams.keys()],
    open(){books.clear();highWater.clear();connected=true;return ++generation;},
    close(token){if(token===generation){connected=false;books.clear();highWater.clear();}},
    receive(token,raw){
      if(!connected||token!==generation||typeof raw!=='string'||raw.length>32768)return false;
      let message;
      try{message=JSON.parse(raw);}catch{return false;}
      const symbol=streams.get(message?.stream), event=message?.data, receivedAt=clock();
      if(!symbol||event?.s!==symbol)return false;
      const previous=highWater.get(symbol);
      if(previous&&id(event.u)&&event.u<=previous.u)return false;
      if(event.e!=='depthUpdate'||![event.E,event.T,event.U,event.u,event.pu].every(id)||
          event.U>event.u||event.pu>=event.u||event.T>event.E||event.E>receivedAt||
          receivedAt-event.T>maxAgeMs||previous&&event.T<previous.T||
          !levels(event.b,20)||!levels(event.a,20)||event.b.length!==20||event.a.length!==20||
          !event.b.every(([price],i)=>i===0||Number(price)<Number(event.b[i-1][0]))||
          !event.a.every(([price],i)=>i===0||Number(price)>Number(event.a[i-1][0]))||
          Number(event.b[0][0])>=Number(event.a[0][0])){
        books.delete(symbol);
        return false;
      }
      highWater.set(symbol,{u:event.u,T:event.T});
      books.set(symbol,{bids:event.b,asks:event.a,E:event.E,T:event.T,
        receivedAt,lastUpdateId:event.u});
      return true;
    },
    read(symbol,cutoff){
      const book=books.get(symbol), now=clock();
      if(!book||!Number.isSafeInteger(cutoff)||cutoff>now||book.T<cutoff||
          book.receivedAt>now||now-book.T>maxAgeMs)throw Error('PARTIAL_DEPTH_NOT_CURRENT');
      return structuredClone(book);
    },
  };
}
