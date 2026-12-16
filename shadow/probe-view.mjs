// This child runs on a separate loopback-only network. Only timing metadata crosses stdin.
import { createInterface } from 'node:readline';
import { browser } from './browser.mjs';
import { dashboard } from './server.mjs';
import { M5, iso, cutoff } from './bars.mjs';

const samples = new Map();
const client=await browser();
let server,view;
const lines=createInterface({input:process.stdin});
try {
  for await(const line of lines) {
    const data=JSON.parse(line);
    if(data.type==='start'){
      view=()=>{
        const close=cutoff(Date.now(),M5);
        const results=[...samples.values()].filter(row=>row.m5CloseAt===iso(close));
        return {source:'M5_RECEIPT_PROBE',status:'UNCLASSIFIED',connected:true,
          sentinelCloseAt:data.snapshot,closeAt:iso(close),asOf:iso(Date.now()),eligible:data.count,
          covered:results.length,results,restStatus:'OFF'};
      };
      server=await dashboard(view,0,true);
      await client.load(server.url+'/app',true);
      console.log('READY');
    } else if(data.type==='bar'){
      const {symbol,close,received}=data;
      samples.set(symbol+'|'+iso(close),{symbol,side:'—',state:'RECEIVED',m5CloseAt:iso(close),
        receivedAt:iso(received),closeToReceiveMs:received-close,receiveToPublishMs:Date.now()-received,
        expiresAt:iso(close+M5)});
      server.publish(view(),symbol);
    } else if(data.type==='end'){
      const dom=await client.run('window.seen');
      const out=[];
      for(const [key,row] of samples) {
        const received=Date.parse(row.receivedAt);
        out.push({at:row.m5CloseAt,receive:row.closeToReceiveMs,api:dom[key]?dom[key].api-received:null,
          ui:dom[key]?dom[key].ui-received:null,apiToUi:dom[key]?dom[key].ui-dom[key].api:null});
      }
      console.log(JSON.stringify(out));
      break;
    }
  }
} finally {
  try { await client.close(); } finally { await server?.close(); }
}
