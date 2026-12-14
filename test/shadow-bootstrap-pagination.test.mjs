import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {shadow} from '../shadow/engine.mjs';
import {barCache,M5,M30,cutoff} from '../shadow/bars.mjs';
import {universe,row,target} from '../shadow/playback.mjs';
import {evaluator} from '../shadow/evaluator.mjs';

test('cold M30 and M5 windows use two bounded metered pages each',async()=>{
  const root=await mkdtemp(join(tmpdir(),'shadow-cold-'));
  const dir=join(root,'bars');await mkdir(dir,{mode:0o700});
  const now=target+2000,symbol='FIX01USDT',requests=[];
  const pool=evaluator(1);
  const app=shadow({clock:()=>now,cache:await barCache(dir,()=>now),
    socket:{connect:(_streams,handlers)=>{handlers.open();return {close(){}};}},
    priority:()=>false,meter:{reserve:async()=>{},observe:async()=>{}},
    rest:{async get(path,q){requests.push(q);const step=q.interval==='5m'?M5:M30;
      const end=Number(q.endTime)+1;
      return {status:200,json:async()=>Array.from({length:Number(q.limit)},(_,i)=>
        row(symbol,step,end-(Number(q.limit)-1-i)*step))};}},
    evaluate:pool.evaluate});
  try {
    await app.update(universe(now,[symbol]));
    await app.repair();await app.repair();
    assert.equal(requests.length,4);
    assert.deepEqual(requests.map(q=>Number(q.limit)),[50,50,46,46]);
    assert.ok(requests.every(q=>Number(q.limit)<=50));
    assert.equal(app.view().covered,1);
  }finally{await app.close();pool.close();await rm(root,{recursive:true,force:true});}
});
