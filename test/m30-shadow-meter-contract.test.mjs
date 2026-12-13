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

test('a 517-symbol wide round cannot buy all depth readings in the existing ten-minute window', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'sentinel-shadow-depth-budget-'));
 try {
  let now = 1_800_000_000_000;
  const meter = createSharedPublicMeter({directory, clock: () => now});
  const depthWeight = publicRequestWeight('/fapi/v1/depth', {limit:20});
  assert.equal(depthWeight, 2);
  assert.equal(517 * depthWeight, 1034);
  await meter.reserve('COMPASS', publicRequestWeight('/fapi/v1/exchangeInfo'));
  let depthReads = 0;
  for (let minute = 0; minute < 10; minute++) {
   const available = minute === 0 ? 4 : 5;
   for (let i = 0; i < available; i++) {
    await meter.reserve('COMPASS', depthWeight);
    depthReads++;
   }
   await assert.rejects(meter.reserve('COMPASS', depthWeight), /SHARED_METER_BUDGET_EXHAUSTED/);
   now += 60_000;
  }
  assert.equal(depthReads, 49);
 } finally {
  await rm(directory, {recursive:true, force:true});
 }
});
