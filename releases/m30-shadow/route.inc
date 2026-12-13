      } else if (request.method === 'GET' && request.url === '/api/compass-shadow?profile=M30') {
        if (!liveController || !compassWorker || request.headers.host !== '127.0.0.1:'+server.address().port ||
            request.headers.origin || request.headers['x-sentinel-shadow']!=='1') return send(403,{error:'LOCAL_ONLY'});
        if (liveRunActive || liveController.isActive() || initialPreflight?.status!=='PASS') {
          return send(200,{schema:shadowSchema,status:'BUSY'});
        }
        const current=await readModel();
        const data=await compassWorker.getEvidence(current);
        if (liveRunActive || liveController.isActive() || compassWorker.status().scopeStatus!=='READY') {
          return send(200,{schema:shadowSchema,status:'UNAVAILABLE'});
        }
        return send(200,projectSeed(current,data,clock(),liveSource));
