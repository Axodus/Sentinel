import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startProfileWatchServer} from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs';

test('the dashboard stream signals publication for manual and scheduled rounds', {timeout:8000}, async()=>{
  const root=await mkdtemp(join(tmpdir(),'sentinel-event-test-'));
  const model=join(root,'public.json'), now=1800000000000;
  const clock=()=>now;
  let ran=0, publicationStarted, release;
  const pendingPublication=new Promise(resolve=>{publicationStarted=resolve;});
  const barrier=new Promise(resolve=>{release=resolve;});
  let scheduled;
  const watchdog={setExecutor:executor=>{scheduled=executor.runRound;},start:async()=>{},stop(){},
    snapshot:async()=>({enabled:true}),setEnabled:async()=>{},noteManual:async()=>{}};
  const app=await startProfileWatchServer({port:0,clock,readModelPath:model,watchdog,stateDirectory:join(root,'store'),
    liveController:{preflight:async()=>({status:'PASS'}),run:async()=>{
      ran++;
      return {status:'SUCCESS_WITH_CANDIDATES',receiptPath:'fixture',requests:0};
    }},
    publishLiveReceipt:async()=>{
      publicationStarted();
      await barrier;
      await writeFile(model,JSON.stringify({readModelVersion:1, mode:'RECORDED_R1M3',
        profileId:'M30',operationallyActionable:false,rows:[],lastRound:{closeAt:new Date(now).toISOString()}}));
    }});
  let reader, post;
  try {
    const html=await (await fetch(app.address+'/app')).text();
    assert.match(html,/new EventSource\('\/api\/round-events\?profile=M30'\)/);
    const csrf=/[a-f0-9]{64}/.exec(html)?.[0];
    const events=app.address+'/api/round-events?profile=M30';
    assert.equal((await fetch(events,{headers:{origin:'https://outside.invalid'}})).status,403);
    const response=await fetch(events,{signal:AbortSignal.timeout(4000)});
    assert.match(response.headers.get('content-type'),/text\/event-stream/);
    reader=response.body.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value),/: connected/);
    assert.equal(ran,0);
    post=fetch(app.address+'/api/refresh?profile=M30',{method:'POST',headers:{origin:app.address,
      'x-sentinel-csrf':csrf,'sec-fetch-site':'same-origin','content-type':'application/json'}});
    await pendingPublication;
    let emitted=false;
    const next=reader.read().then(({value})=>{emitted=true;return new TextDecoder().decode(value);});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(emitted,false);
    release();
    assert.match(await next,/event: round-published/);
    assert.equal((await post).status,200);
    const current=await (await fetch(app.address+'/api/state?profile=M30')).json();
    assert.equal(current.lastRound.closeAt,new Date(now).toISOString());
    assert.equal(ran,1);
    const nextScheduled=reader.read();
    await scheduled();
    assert.match(new TextDecoder().decode((await nextScheduled).value),/event: round-published/);
    assert.equal(ran,2);
  }finally{
    release();
    await post?.catch(()=>{});
    await reader?.cancel().catch(()=>{});
    await app.close();
    await rm(root,{recursive:true,force:true});
  }
});
