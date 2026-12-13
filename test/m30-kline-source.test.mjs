import test from 'node:test';import assert from 'node:assert/strict';
import {m30KlineSource} from '../shadow/m30-kline-source.mjs';import {M30} from '../shadow/bars.mjs';
test('WS evidence is deduplicated and REST collector retains its full inputs',async()=>{
 const end=1800000000000,rows=Array.from({length:12},(_,i)=>[end-(12-i)*M30,'10','11','9','10','5',end-(11-i)*M30-1,'50',1,'0','20']);let calls=[];
 const s=m30KlineSource({clock:()=>end+500,transport:{async get(path,q){calls.push(path);return {status:200,async json(){return rows}}}}});
 const raw=JSON.stringify({stream:'mockusdt@kline_30m',data:{e:'kline',s:'MOCKUSDT',E:end+30,k:{s:'MOCKUSDT',i:'30m',x:true,t:end-M30,T:end-1,o:'10',h:'11',l:'9',c:'10',v:'5',q:'50',n:1,V:'0',Q:'20'}}});
 assert.equal(s.receive(raw),true);assert.equal(s.receive(raw),false);
 const response=await s.get('/fapi/v1/klines',{symbol:'MOCKUSDT',interval:'30m',limit:12,endTime:end-1},5000);
 assert.deepEqual(await response.json(),rows);assert.equal(s.evidence('MOCKUSDT',end).verifiedAt,end+500);
 await s.get('/fapi/v1/depth',{},5000);assert.deepEqual(calls,['/fapi/v1/klines','/fapi/v1/depth']);
});
