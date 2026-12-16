"""Add the V3 local API contract to the pinned public R1 server."""
def once(text, old, new):
    if text.count(old)!=1: raise ValueError('SERVER_CONTEXT_DRIFT: '+old[:45])
    return text.replace(old,new)

def adapt(text):
    for line in ("import { createInstalledCompassWorker } from '../../compass/installed-worker.mjs';\n",
                 "import { nativeTransport } from './manual-public-r1m3.mjs';\n",
                 "import { readTrustedFile } from './dev-service-successor-v1.mjs';\n"):
        text=once(text,line,'')
    text=text.split('export async function startSystemdDevService(')[0]
    text=once(text,'try { value = await readReceiptFile(readModelPath); }',
        """try {
      try { value = await readReceiptFile(readModelPath,{recognizeReplace:true}); }
      catch(error) {
        if(error.message!=='RECEIPT_ATOMIC_REPLACEMENT')throw error;
        value=await readReceiptFile(readModelPath,{recognizeReplace:true});
      }
    }""")
    text=once(text,'  compassWorker = null } = {}) {','  compassWorker = null, readV3Loading = null, requestV3Cache = null, runV3Manual = null, readV3Manual = null, onV3Publication = null } = {}) {')
    text=once(text,'  let liveRunActive = false;','''  let liveRunActive = false;
  const clients = new Set();
  function announce(closeAt) {
    const packet=`event: sentinel-close\\ndata: ${JSON.stringify({closeAt})}\\n\\n`;
    for (const client of clients) { try { client.write(packet); } catch { clients.delete(client); } }
  }''')
    marker="      } else if (request.method === 'GET' && url.pathname === '/api/state') {"
    text=once(text,marker,'''      } else if (request.method === 'GET' && url.pathname === '/api/events') {
        if (!readV3Loading || request.headers.host !== `127.0.0.1:${server.address().port}` ||
            request.headers.origin || request.headers['sec-fetch-site']==='cross-site') return send(403,{error:'LOCAL_ONLY'});
        response.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store','connection':'keep-alive'});
        response.write(': ready\\n\\n'); clients.add(response);
        request.once('close',()=>clients.delete(response));
      } else if (url.pathname === '/api/v3-loading' && readV3Loading) {
        if (request.headers.host !== `127.0.0.1:${server.address().port}` || request.headers['sec-fetch-site']==='cross-site') return send(403,{error:'LOCAL_ONLY'});
        if (url.search !== '?profile=M30') return send(400,{error:'PROFILE_NOT_AVAILABLE'});
        if (request.method==='GET') return send(200,await readV3Loading());
        if (request.method==='POST' && requestV3Cache) {
          try { verifyLocalPost(request,server,csrfToken); } catch { return send(403,{error:'LOCAL_ONLY'}); }
          if (request.headers['transfer-encoding'] || (request.headers['content-length'] && request.headers['content-length']!=='0')) return send(400,{error:'REQUEST_BODY_NOT_ALLOWED'});
          return send(200,await requestV3Cache());
        }
        return send(405,{error:'METHOD_NOT_ALLOWED'});
      } else if (request.method==='GET' && url.pathname==='/api/v3-manual') {
        if (!readV3Manual || request.headers.host !== `127.0.0.1:${server.address().port}` || request.headers.origin || request.headers['sec-fetch-site']==='cross-site') return send(403,{error:'LOCAL_ONLY'});
        if (url.search !== '?profile=M30') return send(400,{error:'PROFILE_NOT_AVAILABLE'});
        return send(200,{result:readV3Manual()});
      } else if (request.method === 'GET' && ['/api/state','/api/v3-dashboard'].includes(url.pathname)) {''')
    text=once(text,"        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });\n        const current = readModelPath ? await readModel() : { ...await watch.getState(), scheduleFailure };\n        if (watchdog)",'''        const dashboard=url.pathname==='/api/v3-dashboard';
        if (dashboard && (!readV3Loading || request.headers.origin || request.headers.host!==`127.0.0.1:${server.address().port}` || request.headers['sec-fetch-site']==='cross-site')) return send(403,{error:'LOCAL_ONLY'});
        if (url.search !== '?profile=M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        let current = readModelPath ? await readModel() : { ...await watch.getState(), scheduleFailure };
        if (!dashboard && current.snapshotVersion===3) {
          const {lastSuccessfulRound,...value}=current;
          if (value.lastRound?.terminalState!=='COMPLETED' || value.coverage?.missing!==0 || !(Date.parse(value.availableAt)<=clock() && clock()<Date.parse(value.validUntil))) current={...value,rows:[],newCandidates:[]};
          else current=value;
        }
        if (watchdog)''')
    text=once(text,"        if (liveController) {\n          const result = await runLiveRound('MANUAL');",'''        if (runV3Manual) {
          const manual=await runV3Manual(requestAt,async()=>liveRunActive);
          return send(200,{...manual,cycle:'MANUAL',state:manual.result ?
            {...manual.result,mode:'LIVE_DEV_PUBLIC',source:liveSource} : await readModel(),requests:0,source:'MANUAL'});
        }
        if (liveController) {
          const result = await runLiveRound('MANUAL');''')
    text=once(text,"        if (readModelPath && !liveController) return send(405, { error: 'READ_ONLY_MODE' });","        const requestAt=clock();\n        if (readModelPath && !liveController) return send(405, { error: 'READ_ONLY_MODE' });")
    text=once(text,'      if (result.receiptPath) await publishLiveReceipt(result.receiptPath);','''      if (result.receiptPath) {
        await publishLiveReceipt(result.receiptPath);
        announce(latestClose);
        onV3Publication?.({closeAt:new Date(Math.floor(clock()/1800000)*1800000).toISOString(),publishedAt:new Date(clock()).toISOString()});
      }''')
    text=once(text,'      watchdog?.stop(); await new Promise((done) => server.close(done));','      for (const client of clients) client.end();\n      await watchdog?.stop(); await new Promise((done) => server.close(done));')
    return text
