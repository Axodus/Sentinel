import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

export async function dashboard(view, port = 0, probe = false, watch = null) {
  let html = await readFile(new URL('./index.html',import.meta.url),'utf8');
  if (probe) html = html.replace('Synthetic playback · Offline','M5 delivery probe · No classifications')
    .replace('Simulation time is shown in UTC.', 'Reception times in UTC. No M30 evidence.')
    .replace('Current coverage','Final frames').replace('Compass M5 qualifications','M5 arrival times');
  const listeners = new Set();
  const server = createServer((req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    if (req.headers.host !== '127.0.0.1:'+server.address().port || req.method !== 'GET') return res.writeHead(403).end();
    if (req.url === '/app' || req.url === '/') return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html);
    if (req.url === '/api/watch-evidence') {
      if (!watch || req.headers.origin || req.headers['x-sentinel-shadow'] !== '1') return res.writeHead(403).end();
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(watch()));
    }
    if (req.url === '/api/compass') return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(view()));
    if (req.url === '/api/events' && listeners.size < 8) {
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.write('data: '+JSON.stringify({...view(),delivery:'INITIAL'})+'\n\n');
      listeners.add(res);
      res.on('close',()=>listeners.delete(res));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve));
  function publish(state, symbol, delivery = 'SSE') {
    const payload = symbol ? {...state,delivery,changed:symbol,results:state.results.filter(x=>x.symbol===symbol)} : {...state,delivery};
    for (const res of listeners) {
      if (res.writableLength > 1_000_000) res.destroy();
      else res.write('data: '+JSON.stringify(payload)+'\n\n');
    }
  }
  const heartbeat = setInterval(()=>publish(view(),undefined,'RECONCILIATION'),1000);
  return { url:'http://127.0.0.1:'+server.address().port, publish, close() {
    clearInterval(heartbeat);
    for (const res of listeners) res.end();
    server.closeAllConnections();
    return new Promise(resolve=>server.close(resolve));
  } };
}
