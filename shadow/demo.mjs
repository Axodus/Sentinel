import { dashboard } from './server.mjs';
import { warmed } from './session.mjs';
import { target, pairs, frame } from './playback.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

let server;
const session=await warmed((view,symbol)=>server?.publish(view,symbol));
try {
  server=await dashboard(session.app.view,4182);
  console.log('Compass v0.3 • SYNTHETIC SHADOW • http://127.0.0.1:4182/app');
  console.log('Playback starts in 5 seconds. No exchange connection. Ctrl+C to stop.');
  const stop=new AbortController();
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>stop.abort());
  await sleep(5000,null,{signal:stop.signal});
  session.time.anchor=Date.now(); session.time.live=true;
  server.publish(session.app.view());
  for(const symbol of pairs) {
    await sleep(100,null,{signal:stop.signal});
    await session.socket.send(frame(symbol,target));
  }
  if(!stop.signal.aborted)await new Promise(resolve=>stop.signal.addEventListener('abort',resolve,{once:true}));
} catch(error) { if(error.name!=='AbortError')throw error; }
finally { await server?.close();await session.close(); }
