import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSharedPublicMeter,publicRequestWeight} from '../runtime/r1/trading-core/services/trading-core/compass/shared-public-meter.mjs';

test('the installed Compass budget denies the all-symbol ticker required by the wide collector',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'sentinel-shadow-meter-'));
 try {
  const meter=createSharedPublicMeter({directory:dir});
  const weight=publicRequestWeight('/fapi/v1/ticker/24hr',{});
  assert.equal(weight,40);
  await assert.rejects(meter.reserve('COMPASS',weight),/SHARED_METER_BUDGET_EXHAUSTED/);
 } finally {await rm(dir,{recursive:true,force:true});}
});
