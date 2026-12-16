import { dashboard } from './server.mjs';
import { warmed, boundary, beforeBoundary } from './session.mjs';
import { target, pairs, frame, m30Handoff } from './playback.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

const rollover=process.argv[2]==='--m30';
const end=rollover?boundary:target;
let server;
const session=await warmed((view,symbol)=>server?.publish(view,symbol));
try {
  if(rollover)await beforeBoundary(session);
  server=await dashboard(session.app.view,4182,false,session.app.watchEvidence);
  console.log('Compass v0.3 • SYNTHETIC SHADOW • http://127.0.0.1:4182/app');
  console.log('Playback starts in 5 seconds. No exchange connection. Ctrl+C to stop.');
  const stop=new AbortController();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop.abort());
  await sleep(5000,null,{signal:stop.signal});
  session.time.anchor=Date.now()-(end-target); session.time.live=true;
  server.publish(session.app.view());
  for(const symbol of pairs) {
    await sleep(100,null,{signal:stop.signal});
    await session.socket.send(frame(symbol,end));
  }
  if(rollover && !stop.signal.aborted){
    const {state,handoff}=await m30Handoff(end,pairs,{clock:session.clock});
    await session.app.update(state,handoff);
    console.log('M30 handoff complete. Covered rows:',session.app.view().covered);
  }
  if(!stop.signal.aborted)await new Promise(resolve=>stop.signal.addEventListener('abort',resolve,{once:true}));
} catch(error) { if(error.name!=='AbortError')throw error; }
finally { await server?.close();await session.close(); }
