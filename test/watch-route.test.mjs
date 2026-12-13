import test from 'node:test';import assert from 'node:assert/strict';
import {replay} from '../shadow/session.mjs';import {dashboard} from '../shadow/server.mjs';import {pairs,universe} from '../shadow/playback.mjs';
test('local watch evidence is bounded, read only and makes no requests',async()=>{
 const s=await replay({symbols:[pairs[0]]});let server;
 try{const watch=universe(s.clock(),[pairs[0]]);watch.rows[0].state='WATCH';await s.app.update(watch);
 server=await dashboard(s.app.view,0,false,s.app.watchEvidence);const url=server.url+'/api/watch-evidence';
 assert.equal((await fetch(url)).status,403);let r=await fetch(url,{headers:{'x-sentinel-shadow':'1'}});assert.equal(r.status,200);assert.equal((await r.json()).rows[0].status,'INCOMPLETE');
 await s.app.repair();const count=s.requests.length;r=await fetch(url,{headers:{'x-sentinel-shadow':'1'}});const body=await r.json();assert.equal(body.rows[0].status,'READY');assert.equal(body.rows[0].m5.length,96);assert.equal(s.requests.length,count);assert.equal(s.app.view().eligible,0);
 assert.equal((await fetch(url,{headers:{'x-sentinel-shadow':'1',origin:'https://invalid.example'}})).status,403);
 }finally{await server?.close();await s.close();}
});
