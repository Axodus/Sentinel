import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, lstat, rename, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SYMBOL = /^[A-Z0-9]{1,20}USDT$/;
const STATES = new Set(['ELIGIBLE', 'WATCH', 'EXCLUDED', 'STALE', 'SUSPENDED']);
const SOFT_CHECK_IDS = ['PERSISTENT_MOVEMENT', 'CANDLE_QUALITY', 'TREND_ALIGNMENT'];
const SOFT_CHECK_STATUSES = new Set(['VALIDATED', 'FAILED', 'REGRESSED', 'PENDING']);
const FAILURE_TEXT = new Map([
  ['RUNTIME_MODULE_NOT_FOUND', 'A required analysis component was unavailable.'],
  ['HTTP_STATUS', 'A public market-data request returned an HTTP error.'],
  ['TRANSPORT_ABORT', 'The pending market-data request was canceled.'],
  ['DEADLINE_EXPIRED', 'The bounded analysis deadline expired.'],
  ['RESPONSE_DECODE_ERROR', 'A market-data response could not be decoded.'],
  ['PIPELINE_STATE_BUDGET_EXCEEDED', 'The analysis state exceeds its storage limit.'],
  ['PIPELINE_STATE_FILE_INVALID', 'The existing analysis state could not be verified.'],
  ['PIPELINE_STATE_SCHEMA_INVALID', 'The existing analysis state has an incompatible format.'],
  ['PIPELINE_TRACKED_PAIR_BUDGET_EXCEEDED', 'The tracked universe exceeds its storage limit.'],
  ['PIPELINE_EXCEPTION', 'Analysis stopped after admission; the result is inconclusive.'],
  ['CANCELLATION_INCONCLUSIVE', 'Cancellation could not be confirmed; the result is inconclusive.'],
  ['DEV_SESSION_REVOKED', 'The approved DEV session was revoked during analysis.'],
  ['DEV_SESSION_UNAVAILABLE_EXPIRED_OR_REVOKED', 'The approved DEV session is unavailable, expired, or revoked.'],
  ['DEV_SESSION_HOST_CONDITION_UNVERIFIED', 'The required DEV host condition could not be verified.'],
  ['DEV_SESSION_HOST_RESOURCES_INSUFFICIENT', 'The host did not meet the approved resource condition.'],
  ['DEV_STAGE_BINDING_UNAVAILABLE', 'The installed Sentinel package identity could not be verified.'],
]);
const REASONS = new Set([
  'watch:no-current-checks-validated', 'watch:book-confirmation-pending',
  'watch:two-of-three-confirmed', 'watch:awaiting-confirmation', 'watch:isolated-spike',
  'watch:critical-filter-suspension', 'watch:observation-unavailable', 'watch:evidence-invalid',
  'budget:not-reevaluated', 'book:spread-or-depth-filter-failed', 'liquidity:window-filter-failed',
  'data:stale-or-invalid', 'data:not-collected', 'collection:failure',
  'candles:noncanonical-close', 'collection:cancellation-inconclusive',
  'candles:insufficient-closed-30m-window', 'data:insufficient-closed-volume-window',
  'eligibility:critical-filter-suspension', 'liquidity:passed-before-volatility-ranking',
  'operator:suspended', 'rotation:awaiting-confirmations', 'rotation:confirmation-met',
  'rotation:critical-filter-exit', 'rotation:provisional-conditional-retention',
  'rotation:provisional-consecutive-degradation-exit', 'rotation:retained',
  'volatility:persistent-closed-30m', 'volatility:single-candle-concentration',
  'watch:conditional-retention', 'watch:consecutive-degradation-exit',
  'watch:soft-check-evidence-unavailable', 'watch:one-soft-regression-retained',
  'watch:two-distinct-soft-regressions', 'watch:three-soft-checks-validated',
]);
const TIME = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const invalid = (code) => { throw new Error(code); };
const tickerPercent = (value) => {
  if (typeof value !== 'string' || value.length > 32 || !/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) return null;
  const percent = Number(value);
  return Number.isFinite(percent) ? percent : null;
};

export async function readReceiptFile(path) {
  if (!path?.startsWith('/')) invalid('RECEIPT_PATH_ABSOLUTE_REQUIRED');
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.size > 1_000_000 || before.size < 2) invalid('RECEIPT_FILE_INVALID');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await file.stat();
    if (!actual.isFile() || actual.dev !== before.dev || actual.ino !== before.ino || actual.size !== before.size) invalid('RECEIPT_FILE_CHANGED');
    const bytes = await file.readFile();
    const after = await file.stat();
    if (bytes.length !== before.size || after.size !== before.size
      || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) invalid('RECEIPT_FILE_CHANGED');
    return JSON.parse(bytes.toString('utf8'));
  } finally { await file.close(); }
}

export function projectR1M3Receipt(receipt) {
  if (!receipt || receipt.schemaVersion !== 1 || !TIME(receipt.closeAt)
    || !TIME(receipt.recordedAt) || !Number.isSafeInteger(receipt.evaluatedCount)
    || !Number.isSafeInteger(receipt.universeCount) || receipt.evaluatedCount < 0
    || receipt.universeCount < receipt.evaluatedCount || !Array.isArray(receipt.profileState)
    || receipt.profileState.length > 1000 || !['COMPLETED', 'INCONCLUSIVE'].includes(receipt.terminalState)) {
    invalid('R1M3_RECEIPT_INVALID');
  }
  const collectedAt = TIME(receipt.marketCollectedAt) ? receipt.marketCollectedAt : null;
  const tickers = new Map();
  const observations = Array.isArray(receipt.ticker24hObservations) && receipt.ticker24hObservations.length <= 1000
    ? receipt.ticker24hObservations : [];
  for (const item of observations) {
    if (!item || !SYMBOL.test(item.symbol)) continue;
    const valid = TIME(item.observedAt) && Date.parse(item.observedAt) <= Date.parse(receipt.recordedAt)
      && tickerPercent(item.priceChangePercent) !== null;
    if (tickers.has(item.symbol)) tickers.set(item.symbol, null);
    else tickers.set(item.symbol, valid ? { value: tickerPercent(item.priceChangePercent), observedAt: item.observedAt } : null);
  }
  const symbols = receipt.profileSymbols;
  if (symbols !== undefined && (!Array.isArray(symbols) || symbols.length > 1000
    || !symbols.length || new Set(symbols).size !== symbols.length
    || symbols.some(symbol => typeof symbol !== 'string' || !SYMBOL.test(symbol))
    || receipt.evaluatedCount > symbols.length)) invalid('R1M3_PROFILE_UNIVERSE_INVALID');
  const profileState = symbols === undefined ? receipt.profileState : (() => {
    const observed = new Map(receipt.profileState.map(row => [row?.symbol, row]));
    if (observed.size !== receipt.profileState.length) invalid('R1M3_DUPLICATE_ROW');
    return [...symbols].sort().map(symbol => observed.get(symbol) ?? {symbol, state:'STALE',
      confirmations:0, reasons:['budget:not-reevaluated']});
  })();
  const rows = profileState.map((item) => {
    if (!item || !SYMBOL.test(item.symbol) || !STATES.has(item.state)
      || !Number.isSafeInteger(item.confirmations) || item.confirmations < 0 || item.confirmations > 3
      || !Array.isArray(item.reasons) || item.reasons.length > 20) invalid('R1M3_ROW_INVALID');
    const reasons = item.reasons.map((reason) => REASONS.has(reason) ? reason : 'watch:evidence-invalid');
    const skipped = reasons.includes('budget:not-reevaluated') || reasons.includes('data:not-collected');
    const ticker = tickers.get(item.symbol);
    const ticker24hChangePct = ticker?.value ?? null;
    const ticker24hObservedAt = ticker?.observedAt ?? null;
    const hasVersionedChecks = receipt.softPolicyRevision === 'M30_DEV_SOFT_CHECKS_V1';
    const softChecks = Object.fromEntries(SOFT_CHECK_IDS.map((id) => {
      const input = hasVersionedChecks ? item.softChecks?.[id] : null;
      const status = SOFT_CHECK_STATUSES.has(input?.status) ? input.status : 'PENDING';
      return [id, { status: skipped || item.state === 'STALE' || receipt.terminalState !== 'COMPLETED'
        ? 'PENDING' : status, everValidated: input?.everValidated === true }];
    }));
    const checkConfirmations = Object.values(softChecks).filter((check) => check.status === 'VALIDATED').length;
    return { symbol: item.symbol, profileId: 'M30', state: skipped || receipt.terminalState !== 'COMPLETED' ? 'STALE' : item.state,
      recordedState: item.state, confirmations: checkConfirmations, confirmationWindow: 3,
      rollingConfirmations: hasVersionedChecks && Number.isSafeInteger(item.rollingConfirmations)
        ? item.rollingConfirmations : item.confirmations,
      softChecks, direction: receipt.terminalState==='COMPLETED' && item.state!=='STALE' && ['LONG','SHORT'].includes(item.direction)?item.direction:null,
      ticker24hChangePct, ticker24hObservedAt, reasons, change: null, lastObservedAt: skipped ? null : receipt.closeAt,
      observationAgeMs: null, skipped };
  });
  if (new Set(rows.map((row) => row.symbol)).size !== rows.length) invalid('R1M3_DUPLICATE_ROW');
  const newCandidates = receipt.newCandidates === undefined ? [] : receipt.newCandidates;
  if (!Array.isArray(newCandidates) || newCandidates.length > 1000
    || new Set(newCandidates).size !== newCandidates.length
    || newCandidates.some((symbol) => typeof symbol !== 'string' || !SYMBOL.test(symbol)
      || !rows.some((row) => row.symbol === symbol && row.state === 'WATCH'))) invalid('R1M3_NEW_CANDIDATES_INVALID');
  const outcome = receipt.terminalState === 'COMPLETED' ? receipt.status
    : receipt.status === 'COLLECTION_FAILURE' ? 'COLLECTION_FAILURE'
      : receipt.status === 'PIPELINE_FAILURE' ? 'PIPELINE_FAILURE' : 'INSUFFICIENT_OR_STALE_DATA';
  const failureCode = typeof receipt.failure?.code === 'string' ? receipt.failure.code : null;
  const failureReason = failureCode ? FAILURE_TEXT.get(failureCode)
    ?? (/^NETWORK_/.test(failureCode) ? 'The public market-data connection failed.'
      : /^TLS_/.test(failureCode) ? 'The public market-data TLS check failed.' : null) : null;
  return { schemaVersion: 1, readModelVersion: 1, mode: 'RECORDED_R1M3',
    source: receipt.sampleKind === 'USER_REPORTED_TEST_ROWS_NOT_ORIGINAL_RECEIPT'
      ? 'RECORDED_TEST_ROWS' : 'RECORDED_BINANCE_USDM_PUBLIC', operationallyActionable: false,
    profileId: 'M30', asOfAt: receipt.recordedAt,
    health: receipt.terminalState === 'COMPLETED' ? rows.some(row=>row.state==='STALE') ? 'PARTIAL_OR_STALE' : 'VALID_DATA'
      : outcome === 'COLLECTION_FAILURE' || outcome === 'PIPELINE_FAILURE' ? 'COLLECTION_FAILURE' : 'PARTIAL_OR_STALE',
    parameterRevision: receipt.acquisitionPolicyRevision==='M30_VOLUME_UNIVERSE_DEV_V2'?receipt.acquisitionPolicyRevision:'R1M3_RECORDED', nextRoundAt: null,
    newCandidates, rows,
    lastRound: { closeAt: receipt.closeAt, collectedAt, finishedAt: receipt.recordedAt,
      status: outcome, terminalState: receipt.terminalState,
      evaluatedCount: receipt.evaluatedCount, universeCount: symbols?.length ?? receipt.universeCount,
      trigger: 'RECORDED', sourceEvaluationStatus: receipt.status,
      ...(failureReason ? { failureReason } : {}) },
    history: [{ closeAt: receipt.closeAt, status: outcome, changes: [] }] };
}

export async function writeReadModel(outputPath, model) {
  if (!outputPath?.startsWith('/')) invalid('READ_MODEL_PATH_ABSOLUTE_REQUIRED');
  const directory = dirname(outputPath);
  const parent = await stat(directory);
  if (!parent.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o777) !== 0o700) invalid('READ_MODEL_DIRECTORY_UNTRUSTED');
  const data = `${JSON.stringify(model)}\n`;
  const temporary = join(directory, `.${basename(outputPath)}.${process.pid}.${createHash('sha256').update(data).digest('hex').slice(0, 16)}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally { await file.close(); }
  await rename(temporary, outputPath);
  const folder = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await folder.sync(); } finally { await folder.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--receipt' || args[2] !== '--out') invalid('USAGE:--receipt /existing/receipt.json --out /private/read-model.json');
  const model = projectR1M3Receipt(await readReceiptFile(args[1]));
  await writeReadModel(args[3], model);
  process.stdout.write(`READ_MODEL_WRITTEN version=1 source=${model.source} evaluated=${model.lastRound.evaluatedCount}/${model.lastRound.universeCount}\n`);
}
