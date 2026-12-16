import {createMeterPipeClient} from '../../shadow/meter-pipe.mjs';
import {createShadowRunner} from '../../shadow/m30-shadow-runner.mjs';

const target=1_800_000_000_000,scope={version:'M30_SHADOW_PUBLIC_V1',enabled:true,
 packageSha256:'a'.repeat(64),notBefore:target-1,expiresAt:target+60000,host:'fapi.binance.com',
 maxRequests:2002,endpoints:['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']};
let transportCalls=0;
const meterChannel=createMeterPipeClient({input:process.stdin,output:process.stdout});
const transport={async get(path,q){
 transportCalls++;let body;
 if(path.endsWith('exchangeInfo'))body={symbols:[{symbol:'FIX01USDT',baseAsset:'FIX01',quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}]};
 else if(path.endsWith('klines'))body=Array.from({length:Number(q.limit)},(_,i)=>{const open=Number(q.endTime)+1-(Number(q.limit)-i)*1800000;return [open,'100','101','99','100.5','1000',open+1799999,'100000',10,'500','50000'];});
 else if(path.endsWith('ticker/24hr'))body=[{symbol:'FIX01USDT',quoteVolume:'100000000'}];
 else if(path.endsWith('depth'))body={E:target,bids:[['100','9000']],asks:[['100.01','9000']]};
 else throw Error('UNEXPECTED_TEST_ROUTE');
 return {status:200,headers:new Map(),json:async()=>body};}};
const runner=createShadowRunner({directory:process.env.SHADOW_TEST_DIR,transport,meterChannel,
 authorize:async()=>{},isSentinelActive:()=>false,packageSha256:'a'.repeat(64),readScope:async()=>scope,
 readTicker:async()=>({closeAt:new Date(target).toISOString(),rows:[{symbol:'FIX01USDT',quoteVolume:'100000000'}]}),clock:()=>target,pace:async()=>{}});
try{const result=await runner.run(target);process.stderr.write(JSON.stringify({childResult:'SHADOW_RUN_COMPLETED',transportCalls,status:result.result?.status,error:result.result?.history?.[0]?.error,history:result.result?.history,closeAt:result.closeAt})+'\n');}
catch(error){process.stderr.write(JSON.stringify({childResult:error.message,transportCalls})+'\n');}
finally{meterChannel.close();}
