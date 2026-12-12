import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrialSession, observe, MODEL, isCurrent } from './overlay/m5-hot-trial.mjs';

const close = Date.parse('2026-12-12T15:00:00.000Z');
const step = 300_000;
const day = 86_400_000;
const iso = t => new Date(t).toISOString();
const snapshot = (time, state = 'HOT') => ({
  schemaVersion: 1, modelVersion: MODEL, source: 'BINANCE_USDM_PUBLIC_REST',
  sentinelMode: 'LIVE_DEV_PUBLIC', status: 'CURRENT', acquisitionStatus: 'READY',
  sentinelAvailableAt: iso(time), validUntilAt: iso(time + step), eligibleCount: 1,
  results: [{ symbol: 'SYNTHUSDT', side: 'LONG', state, baselineState: 'OBSERVING',
    reasons: [], m5CloseAt: iso(time), evidenceTime: iso(time + 2000), expiresAt: iso(time + step) }],
});

test('counts distinct fresh closes, excludes stale outcomes and separates eligibility removal', () => {
  const trial = createTrialSession();
  const start = trial.record(snapshot(close), close, close + 5000);
  assert.equal(start.hotEpisodesObserved, 1);
  assert.equal(start.classificationCoverage, 1);
  assert.equal(trial.record(snapshot(close), close, close + 7000), null);
  const stale = trial.record(snapshot(close), close + step, close + step + 5000);
  assert.equal(stale.classifiedCount, 0);
  assert.equal(stale.downgrades, 0);
  const next = close + step * 2;
  const drop = trial.record(snapshot(next, 'OBSERVING'), next, next + 5000);
  assert.equal(drop.downgrades, 1);
  const removedAt = next + step;
  const removed = trial.record({ ...snapshot(removedAt), eligibleCount: 0, results: [] }, removedAt, removedAt + 5000);
  assert.equal(removed.eligibilityRemoved, 1);
  assert.equal(removed.downgrades, 0);
});

test('rejects non-production API mode, stale snapshot, wrong classifier and duplicates as trial evidence', () => {
  const input = snapshot(close);
  for (const bad of [{ source: 'RECORDED_BINANCE_USDM_PUBLIC' }, { acquisitionStatus: 'BLOCKED' },
    { modelVersion: 'COMPASS_M5_TREND_V0_2' }, { validUntilAt: iso(close + 10) },
    { eligibleCount: 2, results: [input.results[0], input.results[0]] }]) {
    assert.equal(isCurrent({ ...input, ...bad }, close + 5000), false);
  }
});

test('24 hours starts only at first valid v0.3 classification and uses elapsed time', async () => {
  let ticks = 0;
  const output = [];
  const result = snapshot(close);
  await observe(row => output.push(row), {
    elapsed: () => ticks < 4 ? ticks * 1000 : day + 2000,
    wall: () => ticks < 4 ? close + 1000 + ticks * 1000 : close + 3000 + day,
    getSnapshot: async () => ticks === 0 ? { ...result, modelVersion: 'COMPASS_M5_TREND_V0_2' }
      : ticks === 1 ? snapshot(close, 'UNKNOWN') : result,
    wait: async () => { ticks += 1; },
  });
  const start = output.find(row => row.type === 'TRIAL_START');
  assert.equal(start.startedAt, iso(close + 3000));
  assert.equal(output.filter(row => row.type === 'M5_CLOSE').length, 1);
  assert.equal(output.at(-1).type, 'TRIAL_END');
  assert.equal(Date.parse(output.at(-1).endedAt) - Date.parse(start.startedAt), day);
});
