import {createInterface} from 'node:readline';
const lines=createInterface({input:process.stdin});let n=0;
lines.on('line',line=>{const result=JSON.parse(line);if(++n===1){if(!result.ok||result.status!==200)process.exit(2);process.stdout.write(JSON.stringify({id:2,op:'get',path:'/fapi/v1/exchangeInfo',query:{},timeoutMs:1000})+'\n');}else{if(result.ok||result.code!=='METER_DENIED')process.exit(3);process.exit(0);}});
process.stdout.write(JSON.stringify({id:1,op:'get',path:'/fapi/v1/exchangeInfo',query:{},timeoutMs:1000})+'\n');
