import test from 'node:test';
import assert from 'node:assert/strict';
import {finalFrame,M5,M30} from '../shadow/bars.mjs';
import {webSocketTransport} from '../shadow/websocket.mjs';
test('closed M30 stream preserves arrival and rejects wrong interval and future arrival',()=>{
 const t=1800000000000, step=M30;
 const msg=JSON.stringify({stream:'mockusdt@kline_30m',data:{e:'kline',s:'MOCKUSDT',E:t,k:{s:'MOCKUSDT',i:'30m',x:true,t:t-step,T:t-1,o:'10',h:'11',l:'9',c:'10',v:'5',q:'50',n:1,V:'2',Q:'20'}}});
 const result=finalFrame(msg,t+123,step);
 assert.equal(result.bar.availableAt,new Date(t+123).toISOString());
 assert.throws(()=>finalFrame(msg,t+123,M5));
 assert.throws(()=>finalFrame(msg,t-1,step));
});
test('transport accepts paired M5 and M30 streams but rejects unsupported intervals',()=>{
 const t=webSocketTransport(()=>({close(){}}));
 const c=t.connect(['mockusdt@kline_5m','mockusdt@kline_30m'],{open(){},close(){},message(){}});c.close();
 assert.throws(()=>t.connect(['mockusdt@kline_1m'],{}));
});
