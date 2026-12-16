import test from 'node:test';import assert from 'node:assert/strict';
import {m30KlineSource} from '../shadow/m30-kline-source.mjs';import {m30Handoff,pairs} from '../shadow/playback.mjs';import {M30} from '../shadow/bars.mjs';
test('wide collector uses a contiguous warmed window without another kline GET',async()=>{
 const end=1800000000000,symbol=pairs[0];let source;
 const factory=(transport,clock)=>{if(!source)source=m30KlineSource({transport,clock});else source.setTransport(transport);return source;};
 const first=await m30Handoff(end,[symbol],{source:factory});
 const second=await m30Handoff(end,[symbol],{source:factory});
 assert.equal(first.queries.filter(x=>x.path.endsWith('/klines')).length,1);
 assert.equal(second.queries.filter(x=>x.path.endsWith('/klines')).length,0);
 assert.ok(second.queries.some(x=>x.path.endsWith('/exchangeInfo')));assert.ok(second.queries.some(x=>x.path.endsWith('/ticker/24hr')));
 assert.deepEqual(second.state.rows,first.state.rows);
 assert.equal(first.state.lastRound.closeAt,second.state.lastRound.closeAt);
});
test('twelve distinct closed WS candles avoid the kline transport',async()=>{
 const end=1800000000000;let calls=0;const s=m30KlineSource({clock:()=>end+500,transport:{async get(){calls++;throw Error('unexpected REST')}}});
 for(let i=11;i>=0;i--){const close=end-i*M30;const raw=JSON.stringify({stream:'mockusdt@kline_30m',data:{e:'kline',s:'MOCKUSDT',E:close,k:{s:'MOCKUSDT',i:'30m',x:true,t:close-M30,T:close-1,o:'10',h:'11',l:'9',c:'10',v:'5',q:'50',n:1,V:'0',Q:'20'}}});assert.equal(s.receive(raw),true)}
 const res=await s.get('/fapi/v1/klines',{symbol:'MOCKUSDT',interval:'30m',limit:12,endTime:end-1},1000);assert.equal((await res.json()).length,12);assert.equal(calls,0);
});
