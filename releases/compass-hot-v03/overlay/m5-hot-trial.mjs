#!/usr/bin/env node
// Local read-only 24-hour observer. It queries the loopback Compass API only;
// it never starts collection and records one compact entry per expected M5 close.
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MODEL = 'COMPASS_M5_TREND_V0_3_PULLBACK_HOT';
export const BASELINE = 'COMPASS_M5_TREND_V0_2';
const STEP_MS = 300_000;
const SAMPLE_MS = 120_000;
const GAP_MS = 240_000;
const DURATION_MS = 24 * 60 * 60_000;
const SOURCE = 'BINANCE_USDM_PUBLIC_REST';
const CLASSIFIED = ['HOT', 'OBSERVING', 'COLD'];
const LOCAL_API = 'http://127.0.0.1:4177/api/compass?profile=M30';

const iso = value => new Date(value).toISOString();
const expectedClose = now => Math.floor(now / STEP_MS) * STEP_MS;

export function isCurrent(snapshot, now) {
  return snapshot?.schemaVersion === 1 && snapshot?.modelVersion === MODEL
    && snapshot.source === SOURCE && snapshot.sentinelMode === 'LIVE_DEV_PUBLIC'
    && snapshot.status === 'CURRENT' && snapshot.acquisitionStatus === 'READY'
    && Date.parse(snapshot.sentinelAvailableAt) <= now && Date.parse(snapshot.validUntilAt) > now
    && Number.isSafeInteger(snapshot.eligibleCount) && snapshot.eligibleCount >= 0
    && Array.isArray(snapshot.results) && snapshot.results.length === snapshot.eligibleCount
    && snapshot.results.length <= 1000 && snapshot.results.every(row =>
      typeof row?.symbol === 'string' && (row.state === 'UNKNOWN'
        || CLASSIFIED.includes(row.state) && ['LONG', 'SHORT'].includes(row.side)))
    && new Set(snapshot.results.map(row => row.symbol)).size === snapshot.eligibleCount;
}

const fresh = (row, close, now) => row.m5CloseAt === iso(close)
  && Date.parse(row.evidenceTime) >= close && Date.parse(row.evidenceTime) <= now
  && Date.parse(row.expiresAt) > now;

export function createTrialRecord(snapshot, closeAt, previous = new Map(), observedAt = Date.now()) {
  const currentSnapshot = isCurrent(snapshot, observedAt);
  const rows = currentSnapshot ? snapshot.results : [];
  const eligibleCount = currentSnapshot ? snapshot.eligibleCount : null;
  const freshRows = rows.filter(row => fresh(row, closeAt, observedAt));
  const classified = freshRows.filter(row => CLASSIFIED.includes(row.state));
  const transitions = [];
  let hotEpisodes = 0;
  let downgrades = 0;
  let eligibilityRemoved = 0;
  const current = new Map(previous);
  for (const row of rows) {
    const key = `${row.symbol}:${row.side ?? 'UNKNOWN'}`;
    const prior = previous.get(key);
    const isFresh = fresh(row, closeAt, observedAt);
    const effectiveState = isFresh ? row.state : 'NOT_REEVALUATED';
    let transition = 'UNCHANGED_OR_FIRST_OBSERVATION';
    if (isFresh && row.state === 'HOT' && prior !== 'HOT') {
      hotEpisodes += 1;
      transition = 'HOT_EPISODE_OBSERVED';
    } else if (isFresh && prior === 'HOT' && row.state !== 'HOT' && row.state !== 'UNKNOWN') {
      downgrades += 1;
      transition = 'HOT_DOWNGRADE';
    } else if (isFresh && row.state === 'UNKNOWN' || !isFresh) {
      transition = 'CONTINUITY_UNKNOWN';
    }
    if (isFresh) current.set(key, row.state);
    transitions.push({ symbol: row.symbol, side: row.side ?? null, state: effectiveState,
      baselineState: row.baselineState ?? 'UNKNOWN', transition,
      reasons: Array.isArray(row.reasons) ? row.reasons : ['Reason unavailable'],
      baselineReasons: Array.isArray(row.baselineReasons) ? row.baselineReasons : [],
      evidenceTime: isFresh ? row.evidenceTime : null, expiresAt: row.expiresAt ?? null,
      freshEvidence: isFresh,
      m5CloseAt: row.m5CloseAt ?? null });
  }
  if (currentSnapshot) {
    const present = new Set(rows.map(row => `${row.symbol}:${row.side ?? 'UNKNOWN'}`));
    for (const [key, prior] of previous) {
      if (present.has(key)) continue;
      const separator = key.lastIndexOf(':');
      const symbol = key.slice(0, separator);
      const side = key.slice(separator + 1);
      eligibilityRemoved += 1;
      transitions.push({ symbol, side, state: 'ELIGIBILITY_REMOVED', baselineState: 'UNKNOWN',
        transition: 'SENTINEL_ELIGIBILITY_REMOVED', reasons: ['No longer in the current Sentinel eligible set.'],
        baselineReasons: [], evidenceTime: null, expiresAt: null, freshEvidence: false, m5CloseAt: null });
      current.delete(key);
    }
  }
  const counts = Object.fromEntries(['HOT', 'OBSERVING', 'COLD', 'UNKNOWN', 'NOT_REEVALUATED', 'ELIGIBILITY_REMOVED'].map(state =>
    [state, transitions.filter(row => row.state === state).length]));
  return { record: { type: 'M5_CLOSE', expectedWindowCloseAt: iso(closeAt),
    observedM5CloseAt: freshRows.length ? iso(closeAt) : null, sampledAt: iso(observedAt),
    serviceStatus: currentSnapshot ? 'CURRENT'
      : snapshot?.status === 'CURRENT' ? 'EVIDENCE_UNAVAILABLE' : snapshot?.status ?? 'UNAVAILABLE', modelVersion: snapshot?.modelVersion ?? null,
    baselineVersion: BASELINE, eligibleCount, resultCount: rows.length, freshEvidenceCount: freshRows.length,
    evaluatedCount: freshRows.length, classifiedCount: classified.length,
    classificationCoverage: eligibleCount === null || eligibleCount === 0 ? null : classified.length / eligibleCount,
    counts, hotEpisodesObserved: hotEpisodes, downgrades, eligibilityRemoved, rows: transitions }, state: current };
}

export function createTrialSession() {
  let lastClose = null;
  let previous = new Map();
  return {
    record(snapshot, closeAt, observedAt = Date.now()) {
      if (!Number.isSafeInteger(closeAt) || closeAt <= (lastClose ?? -Infinity)) return null;
      const missed = lastClose === null ? 0 : Math.max(0, Math.round((closeAt - lastClose) / STEP_MS) - 1);
      const result = createTrialRecord(snapshot, closeAt, previous, observedAt);
      lastClose = closeAt;
      previous = result.state;
      return { ...result.record, missedM5Closes: missed };
    },
  };
}

async function getLocalSnapshot() {
  const response = await fetch(LOCAL_API, { redirect: 'error', signal: AbortSignal.timeout(2_000) });
  if (!response.ok) throw new Error('LOCAL_COMPASS_API_UNAVAILABLE');
  return response.json();
}

function writeRecord(fd, value) {
  writeSync(fd, `${JSON.stringify(value)}\n`);
  fsyncSync(fd);
}

export async function observe(write, {
  getSnapshot = getLocalSnapshot, wall = Date.now, elapsed = () => performance.now(),
  wait = () => new Promise(resolveWait => setTimeout(resolveWait, 10_000)),
} = {}) {
  let startedAt = null;
  let startTick = null;
  let lastServiceStatus = null;
  const trial = createTrialSession();
  while (startTick === null || elapsed() - startTick < DURATION_MS) {
    let snapshot = null;
    try { snapshot = await getSnapshot(); } catch { /* A gap is an observation, not a classification. */ }
    if (startTick !== null && elapsed() - startTick >= DURATION_MS) break;
    const now = wall();
    const close = expectedClose(now);
    const current = isCurrent(snapshot, now);
    const status = current ? 'CURRENT' : 'AWAITING_CURRENT_EVIDENCE';
    if (status !== lastServiceStatus) {
      write({ type: 'SERVICE_STATUS', sampledAt: iso(now), status });
      lastServiceStatus = status;
    }
    const hasClassification = current && snapshot.results.some(row =>
      CLASSIFIED.includes(row.state) && fresh(row, close, now));
    if (startedAt === null && hasClassification) {
      startedAt = now;
      startTick = elapsed();
      write({ type: 'TRIAL_START', startedAt: iso(startedAt), durationHours: 24,
        firstVerifiedM5CloseAt: iso(close), modelVersion: MODEL,
        baselineVersion: BASELINE, api: LOCAL_API, outboundMarketRequests: false });
      write(trial.record(snapshot, close, now));
    } else if (startedAt !== null && close > startedAt
      && (hasClassification && now >= close + SAMPLE_MS || now >= close + GAP_MS)) {
      const entry = trial.record(snapshot, close, now);
      if (entry) write(entry);
    }
    await wait();
  }
  write({ type: 'TRIAL_END', startedAt: iso(startedAt), endedAt: iso(wall()), durationHours: 24 });
}

async function run(output) {
  if (process.getuid() === 0) throw new Error('ORDINARY_USER_REQUIRED');
  const out = resolve(output);
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  const parent = lstatSync(dirname(out));
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid()
    || (parent.mode & 0o077) !== 0) throw new Error('TRIAL_OUTPUT_DIRECTORY_UNTRUSTED');
  const fd = openSync(out, 'wx', 0o600);
  try { await observe(value => writeRecord(fd, value)); }
  finally { closeSync(fd); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const index = process.argv.indexOf('--output');
  if (index < 0 || !process.argv[index + 1]) {
    console.error('Usage: node m5-hot-trial.mjs --output <new-jsonl-path>');
    process.exitCode = 2;
  } else {
    run(process.argv[index + 1]).catch(error => {
      console.error(`COMPASS_TRIAL_FAILED:${error?.message ?? 'UNKNOWN'}`);
      process.exitCode = 1;
    });
  }
}
