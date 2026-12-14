// Synthetic diagnostic. Counts JSON payload octets before TLS, not network traffic.
import {performance} from 'node:perf_hooks';
import {createPartialDepth} from './ws-depth.mjs';
const intervalMs=Number(process.argv[2]);
const symbols=Array.from({length:517},(_,i)=>'FIX'+String(i).padStart(3,'0')+'USDT');
const epoch=1_800_000_000_000, durationMs=5000;
const bids=Array.from({length:20},(_,i)=>[String(100-i),'1000']);
const asks=Array.from({length:20},(_,i)=>[String(100.01+i),'1000']);
let now=epoch-1, frames=0, bytes=0, maximumRss=process.memoryUsage.rss();
const reader=createPartialDepth({symbols,intervalMs,clock:()=>now});
const token=reader.open(), cpuStart=process.cpuUsage(), start=performance.now();
for(let i=0;i<durationMs/intervalMs;i++){
 now=epoch+i*intervalMs;
 for(const [index,symbol] of symbols.entries()){
  const u=i+10;
  const raw=JSON.stringify({stream:reader.streams[index],data:{e:'depthUpdate',E:now,T:now,s:symbol,
    U:u,u,pu:u-1,b:bids,a:asks}});
  if(!reader.receive(token,raw))throw Error('REPLAY_FRAME_REJECTED');
  bytes+=Buffer.byteLength(raw);
  frames++;
 }
 maximumRss=Math.max(maximumRss,process.memoryUsage.rss());
}
const covered=symbols.filter(symbol=>reader.read(symbol,epoch).lastUpdateId>0).length;
const elapsedMs=performance.now()-start, cpu=process.cpuUsage(cpuStart);
console.log(JSON.stringify({source:'SYNTHETIC_REPLAY',intervalMs,virtualDurationMs:durationMs,
  symbols:symbols.length,covered,frames,jsonPayloadBytes:bytes,elapsedMs:Math.round(elapsedMs),
  cpuMs:Math.round((cpu.user+cpu.system)/1000),sampledRssMiB:Math.round(maximumRss/1048576),requests:0}));
reader.close(token);
