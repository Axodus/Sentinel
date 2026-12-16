import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {exportPreclose} from '../shadow/export-preclose.mjs';
import {M30,iso} from '../shadow/bars.mjs';

test('protected point-in-time projection rejects bad identity, binding and cutoff',async()=>{
  const root=await mkdtemp(join(tmpdir(),'preclose-export-'));
  const stage=join(root,'stage'),store=join(root,'store');
  const target=1800000000000+M30,previous=target-M30;
  const packageSha256='a'.repeat(64),manifest=Buffer.from('{}\n');
  try {
    await mkdir(stage,{mode:0o755});await mkdir(store,{mode:0o700});
    await writeFile(join(stage,'MANIFEST.json'),manifest,{mode:0o444});
    await writeFile(join(stage,'STAGE-BINDING.json'),JSON.stringify({packageSha256,
      manifestSha256:createHash('sha256').update(manifest).digest('hex')}),{mode:0o444});
    await writeFile(join(store,'profile-watch-state.json'),JSON.stringify({schemaVersion:1,
      source:'BINANCE_USDM_PUBLIC_REST',cursor:1,profiles:{M30:{lastRound:{closeAt:iso(previous)},
        pairs:{FIX01USDT:{symbol:'FIX01USDT',state:'WATCH',everEligible:false,
          lastCycleAt:iso(previous),lastObservedAt:iso(previous),discoveredAt:iso(previous),votes:[]}}}}}),
      {mode:0o600});
    const args={stage,store,packageSha256,target,stageUid:process.getuid()};
    const output=await exportPreclose(args);
    assert.equal(output.base.pairs[0].symbol,'FIX01USDT');
    assert.equal(output.sha256.length,64);
    await assert.rejects(exportPreclose({...args,packageSha256:'b'.repeat(64)}),/STAGE_UNTRUSTED/);
    await assert.rejects(exportPreclose({...args,target:target+M30}),/CUTOFF_MISMATCH/);
    await chmod(store,0o755);
    await assert.rejects(exportPreclose(args),/PATH_UNTRUSTED/);
  } finally {await rm(root,{recursive:true,force:true});}
});
