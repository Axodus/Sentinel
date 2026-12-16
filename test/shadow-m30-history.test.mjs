import assert from 'node:assert/strict';
import test from 'node:test';
import {createShadowMarketCapture} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/shadow-market-capture.mjs';
import {m30KlineSource} from '../shadow/m30-kline-source.mjs';
import {M30, iso} from '../shadow/bars.mjs';

test('517 prior windows can warm the full universe, but only new WS finals complete it', async () => {
  const target=1_800_000_000_000, prior=target-M30;
  const symbols=Array.from({length:517},(_,i)=>i===0 ? "AUSDT" : `FIX${i}USDT`);
  const row = end => [end-M30,'100','102','99','101','8',end-1,'805',10,'4','401'];
  let now=prior+42, requests=0, extra=0;
  const clock=()=>now;
  const capture=createShadowMarketCapture(clock);
  const tap=capture.wrap({async get(){
    requests++;
    return {status:200,json:async()=>Array.from({length:12},(_,i)=>row(prior-(11-i)*M30))};
  }},prior);
  const source=m30KlineSource({transport:{async get(){extra++;throw Error('unexpected REST');}},clock,requireWebSocketFinal:true});
  const query=(symbol,close)=>({symbol,interval:'30m',limit:12,endTime:close-1});
  const load=(symbol,closeAt)=>capture.read({kind:'m30History',symbol,closeAt});
  const path='/fapi/v1/klines';
  for(const symbol of symbols){
    await (await tap.get(path,query(symbol,prior))).json();
    const envelope=load(symbol,iso(prior));
    assert.equal(envelope.receivedAt,iso(prior+42));
    assert.equal(source.seed(envelope),true);
  }
  assert.equal(requests,517);
  now=target+100;
  assert.throws(()=>load(symbols[0],iso(prior)),/UNAVAILABLE/);
  const final = symbol => {
    const [t,o,h,l,c,v,T,q,n,V,Q]=row(target);
    return JSON.stringify({e:'kline',s:symbol,E:target,k:{s:symbol,i:'30m',x:true,t,o,h,l,c,v,T,q,n,V,Q}});
  };
  for (const symbol of symbols.slice(0,-1)) assert.equal(source.receive(final(symbol)),true);
  const read=symbol=>source.get(path,query(symbol,target),1000);
  const disconnected=symbols.at(-1);
  await assert.rejects(read(disconnected),/M30_WS_WINDOW_INCOMPLETE/);
  assert.equal(extra,0);
  assert.equal(source.receive(final(disconnected)),true);
  assert.equal(source.receive(final(disconnected)),false);
  for(const symbol of symbols){
    const candles=await (await read(symbol)).json();
    assert.deepEqual(candles.map(r=>r.slice(0,8)),
      Array.from({length:12},(_,i)=>row(target-(11-i)*M30).slice(0,8)));
  }
  assert.equal(extra,0);
});
