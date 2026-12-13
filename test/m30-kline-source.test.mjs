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
