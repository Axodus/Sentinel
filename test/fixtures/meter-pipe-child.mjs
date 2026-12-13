import {createInterface} from 'node:readline';
const lines=createInterface({input:process.stdin});let n=0;
lines.on('line',line=>{const result=JSON.parse(line);if(++n===1){if(!result.ok)process.exit(2);process.stdout.write(JSON.stringify({id:2,op:'reserve',path:'/fapi/v1/exchangeInfo',query:{}})+'\n');}else{if(result.ok||result.code!=='METER_DENIED')process.exit(3);process.exit(0);}});
process.stdout.write(JSON.stringify({id:1,op:'reserve',path:'/fapi/v1/exchangeInfo',query:{}})+'\n');
