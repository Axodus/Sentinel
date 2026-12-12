import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const evaluator = join(dirname(fileURLToPath(import.meta.url)), 'compass.py');
const STATES = ['HOT', 'OBSERVING', 'COLD', 'UNKNOWN'];
const MODEL_VERSION = 'COMPASS_M5_TREND_V0_3_PULLBACK_HOT';
const M30 = 1_800_000;
const validTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));

async function invokeEvaluator(input) {
  const bytes = JSON.stringify(input);
  if (bytes.length > 2_000_000) throw new Error('COMPASS_INPUT_TOO_LARGE');
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/python3', [evaluator, '-'], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' } });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('COMPASS_EVALUATION_TIMEOUT')); }, 3_000);
    child.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 2_000_000) child.kill('SIGKILL'); });
    child.stderr.on('data', chunk => { stderr += chunk; if (stderr.length > 1_000_000) child.kill('SIGKILL'); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('COMPASS_EVALUATION_FAILED'));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('COMPASS_OUTPUT_INVALID')); }
    });
    child.stdin.end(bytes);
  });
}

export async function projectCompass(state, { now = Date.now(), evidenceBySymbol = {}, evaluate = invokeEvaluator } = {}) {
  const round = state?.lastRound;
  const close = validTime(round?.closeAt) ? Date.parse(round.closeAt) : NaN;
  const collected = validTime(round?.collectedAt) ? Date.parse(round.collectedAt) : NaN;
  const finished = validTime(round?.finishedAt) ? Date.parse(round.finishedAt) : NaN;
  const validUntil = Math.min(close + M30, collected + M30);
  const base = { schemaVersion: 1, modelVersion: MODEL_VERSION,
    source: state?.source ?? 'UNAVAILABLE', sentinelMode: state?.mode ?? 'UNAVAILABLE',
    sentinelCloseAt: round?.closeAt ?? null, sentinelAvailableAt: round?.finishedAt ?? null,
    asOfAt: Number.isFinite(finished) ? new Date(finished).toISOString() : null,
    validUntilAt: Number.isFinite(validUntil) ? new Date(validUntil).toISOString() : null,
    results: [], counts: Object.fromEntries(STATES.map(x => [x, 0])) };
  const approvedSource = state?.mode === 'LIVE_DEV_PUBLIC' && state?.source === 'BINANCE_USDM_PUBLIC_REST'
    && state?.preflight?.status === 'PASS'
    || state?.mode === 'RECORDED_R1M3' && state?.source === 'RECORDED_BINANCE_USDM_PUBLIC';
  if (!Number.isFinite(close) || !Number.isFinite(collected) || !Number.isFinite(finished)
    || finished < close || collected < close || now < finished || round.terminalState !== 'COMPLETED'
    || state.health !== 'VALID_DATA' || !Array.isArray(state.rows) || !approvedSource) {
    return { ...base, status: 'NO_VALID_SENTINEL_SNAPSHOT', reason: 'Sentinel has no complete current observation.' };
  }
  if (now >= validUntil) return { ...base, status: 'EXPIRED', reason: 'Sentinel observation expired; no current Compass result.' };
  const eligible = state.rows.filter(row => row?.state === 'ELIGIBLE' && row.skipped !== true);
  const fingerprint = createHash('sha256').update(JSON.stringify({ close: round.closeAt,
    rows: eligible.map(row => [row.symbol, row.direction, row.lastObservedAt])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))) })).digest('hex');
  const unknown = (row, reason) => ({ symbol: row.symbol, side: ['LONG', 'SHORT'].includes(row.direction) ? row.direction : null,
    state: 'UNKNOWN', reasons: [reason], regime: 'UNKNOWN', m5Response: 'UNKNOWN',
    evidenceTime: null, sourceTime: round.closeAt, expiresAt: new Date(validUntil).toISOString(),
    observationId: `${fingerprint}:${row.symbol}:${row.direction ?? 'UNKNOWN'}` });
  const results = []; const ready = [];
  for (const row of eligible) {
    if (!validTime(row.lastObservedAt) || row.lastObservedAt !== round.closeAt) { results.push(unknown(row, 'SENTINEL_ROW_NOT_CURRENT')); continue; }
    if (!['LONG', 'SHORT'].includes(row.direction)) { results.push(unknown(row, 'SENTINEL_SIDE_NOT_PUBLISHED')); continue; }
    const evidence = evidenceBySymbol[row.symbol];
    if (evidence?.unavailableReason) { results.push(unknown(row, evidence.unavailableReason)); continue; }
    if (!evidence?.m30) { results.push(unknown(row, 'M30_CLOSED_BARS_NOT_PUBLISHED')); continue; }
    if (!evidence?.m5) { results.push(unknown(row, 'M5_CLOSED_BARS_NOT_PUBLISHED')); continue; }
    if (!validTime(evidence.evidenceDeadlineAt) || typeof evidence.evidenceRef !== 'string') {
      results.push(unknown(row, 'COMPASS_EVIDENCE_PROVENANCE_INCOMPLETE')); continue;
    }
    ready.push({ symbol: row.symbol, side: row.direction, eligibility: 'ELIGIBLE',
      eligibilityObservedAt: row.lastObservedAt, eligibilityAvailableAt: round.finishedAt,
      evidenceDeadlineAt: evidence.evidenceDeadlineAt, evidenceRef: evidence.evidenceRef,
      m30: evidence.m30, m5: evidence.m5 });
  }
  if (ready.length) {
    try {
      const evaluated = await evaluate({ schemaVersion: 1, modelVersion: base.modelVersion,
        snapshotId: `SENTINEL_PUBLIC_READ_MODEL_SHA256:${fingerprint}`,
        snapshotAvailableAt: round.finishedAt, snapshotDeadlineAt: new Date(validUntil).toISOString(),
        evaluatedAt: new Date(now).toISOString(), instruments: ready });
      for (const item of ready) {
        const decision = evaluated.results.find(x => x.symbol === item.symbol && x.side === item.side);
        if (!decision || !STATES.includes(decision.status)) {
          results.push(unknown(item, 'COMPASS_EVALUATION_INVALID')); continue;
        }
        results.push({ symbol: item.symbol, side: item.side, state: decision.status, reasons: decision.reasons,
          baselineVersion: decision.baselineVersion, baselineState: decision.baselineState,
          baselineReasons: decision.baselineReasons,
          regime: decision.reasons.includes('M30_RESET_CONFIRMED') ? 'INTACT_RESET'
            : decision.reasons.includes('M30_RESET_PENDING') ? 'RESET_PENDING'
              : decision.reasons.includes('M30_CONTEXT_PENDING') ? 'CONTEXT_PENDING'
                : decision.status === 'COLD' ? 'FAILED' : 'UNKNOWN',
          m5Response: decision.reasons.includes('M5_PULLBACK_CONFIRMED') ? 'CONFIRMED'
            : decision.reasons.some(reason => reason.startsWith('M5_')) ? 'PENDING' : 'NOT_REACHED',
          evidenceTime: item.m5.at(-1)?.availableAt ?? null, m5CloseAt: decision.m5CloseAt,
          sourceTime: round.closeAt,
          expiresAt: decision.expiresAt, observationId: `${fingerprint}:${item.symbol}:${item.side}` });
      }
    } catch {
      for (const item of ready) results.push(unknown(item, 'COMPASS_EVALUATION_FAILED'));
    }
  }
  results.sort((a, b) => a.symbol.localeCompare(b.symbol) || String(a.side).localeCompare(String(b.side)));
  const counts = Object.fromEntries(STATES.map(x => [x, results.filter(row => row.state === x).length]));
  return { ...base, status: 'CURRENT', reason: results.length ? null : 'Valid current Sentinel snapshot has no eligible pairs.',
    eligibleCount: eligible.length, results, counts, snapshotFingerprint: fingerprint };
}
