import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { createBoundedPublicRound } from '../../scripts/asset-selection-public-adapter-r1m3.mjs';
import { verifyAdministrativeEnable } from '../../scripts/asset-selection-administrative-grant.mjs';
import { createPublicAuthorizationLedger } from '../../scripts/asset-selection-authorization-ledger.mjs';
import { rankDiscoverySymbols, selectFivePairBudget } from '../sentinel-five-pair-budget/five-pair-budget.mjs';
import { createProfileWatch, ProfileWatchStore } from './profile-watch.mjs';
import { verifyManualBinding } from './manual-binding-r1m.mjs';
import { readR1Grant, readR1StageBinding, readR1ManifestBytes } from './manual-protected-r1m3.mjs';
import { projectR1M3Receipt, writeReadModel } from './receipt-read-model.mjs';

const M30_MS = 1_800_000;
const PUBLIC_ENDPOINTS = new Set(['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr',
  '/fapi/v1/ticker/bookTicker', '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/premiumIndex']);
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FIXTURE_IDENTITY = 'SENTINEL_MANUAL_M30_R1M';
const NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET',
  'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET']);
const TLS_CODES = new Set(['CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT']);

export function sanitizedRoundFailure(observation, attempt, transportError) {
  if (!observation || observation.status !== 'COLLECTION_FAILURE') return null;
  const stage = ['source', 'scanner', 'detail', 'deadline', 'preemption'].includes(observation.stage)
    ? observation.stage : 'UNKNOWN';
  const endpoint = PUBLIC_ENDPOINTS.has(attempt?.endpoint) ? attempt.endpoint : null;
  const httpStatus = Number.isInteger(attempt?.httpStatus) && attempt.httpStatus >= 100
    && attempt.httpStatus <= 599 ? attempt.httpStatus : null;
  let code = httpStatus !== null && httpStatus >= 400 ? 'HTTP_STATUS' : 'UNCLASSIFIED';
  for (let cause = transportError, depth = 0; cause && depth < 4; cause = cause.cause, depth++) {
    if (typeof cause.message === 'string' && /^SHARED_METER_(?:BUDGET_EXHAUSTED|UNAVAILABLE|UNTRUSTED|INVALID|WEIGHT_UNKNOWN|LOCK_TIMEOUT|LOCK_CREATE_FAILED|LOCK_RELEASE_FAILED|DIRECTORY_UNAVAILABLE|FILE_METADATA_FAILED|FILE_READ_FAILED|FILE_DECODE_FAILED|WRITE_FAILED|SYNC_FAILED|ARCHIVE_UNTRUSTED|ACTIVE_STATE_TOO_LARGE)$/.test(cause.message)) {
      code = cause.message; break;
    }
    if (cause.name === 'SyntaxError') { code = 'PAYLOAD_DECODE_INVALID'; break; }
    if (cause.code === 'ERR_MODULE_NOT_FOUND') { code = 'RUNTIME_MODULE_NOT_FOUND'; break; }
    if (typeof cause.message === 'string' && /^DEV_SESSION_(?:REVOKED|UNAVAILABLE_EXPIRED_OR_REVOKED|HOST_CONDITION_UNVERIFIED|HOST_RESOURCES_INSUFFICIENT)$/.test(cause.message)) {
      code = cause.message; break;
    }
    if (TLS_CODES.has(cause.code)) { code = 'TLS_' + cause.code; break; }
    if (NETWORK_CODES.has(cause.code)) { code = 'NETWORK_' + cause.code; break; }
    if (cause.name === 'AbortError') { code = 'TRANSPORT_ABORT'; break; }
  }
  if (code === 'UNCLASSIFIED' && typeof observation.error === 'string') {
    if (/SHARED_METER_(?:BUDGET_EXHAUSTED|UNAVAILABLE|UNTRUSTED|INVALID|WEIGHT_UNKNOWN|LOCK_TIMEOUT|LOCK_CREATE_FAILED|LOCK_RELEASE_FAILED|DIRECTORY_UNAVAILABLE|FILE_METADATA_FAILED|FILE_READ_FAILED|FILE_DECODE_FAILED|WRITE_FAILED|SYNC_FAILED|ARCHIVE_UNTRUSTED|ACTIVE_STATE_TOO_LARGE)/.test(observation.error))
      code = observation.error.match(/SHARED_METER_(?:BUDGET_EXHAUSTED|UNAVAILABLE|UNTRUSTED|INVALID|WEIGHT_UNKNOWN|LOCK_TIMEOUT|LOCK_CREATE_FAILED|LOCK_RELEASE_FAILED|DIRECTORY_UNAVAILABLE|FILE_METADATA_FAILED|FILE_READ_FAILED|FILE_DECODE_FAILED|WRITE_FAILED|SYNC_FAILED|ARCHIVE_UNTRUSTED|ACTIVE_STATE_TOO_LARGE)/)[0];
    else if (/M30_(?:TICKER_RESPONSE|UNIVERSE_SIZE)_INVALID|EXCHANGE_INFO_RESPONSE_MALFORMED|SyntaxError|JSON/.test(observation.error)) code = 'PAYLOAD_INVALID';
    else if (observation.error.includes('ROUND_DEADLINE_EXPIRED')) code = 'DEADLINE_EXPIRED';
    else if (transportError) code = 'TRANSPORT_FAILURE';
    else if (observation.error.includes('SyntaxError')) code = 'RESPONSE_DECODE_ERROR';
    else if (observation.error.includes('RATE_LIMIT_STOP:')) code = 'HTTP_STATUS';
  }
  return { stage, endpoint, httpStatus, code };
}

export function manualPlan(history, targetCloseAt, maxRounds = 3) {
  const close = Date.parse(targetCloseAt);
  if (!Number.isSafeInteger(close) || close % M30_MS !== 0 || new Date(close).toISOString() !== targetCloseAt
    || !Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > 100
    || !Array.isArray(history) || history.length >= maxRounds
    || history.some((entry, index) => !entry || typeof entry.closeAt !== 'string'
      || !Number.isSafeInteger(Date.parse(entry.closeAt))
      || Date.parse(entry.closeAt) % M30_MS !== 0
      || (index > 0 && entry.closeAt <= history[index - 1].closeAt))
    || (history.length && targetCloseAt <= history.at(-1).closeAt)) throw new Error('MANUAL_CLOSE_INVALID');
  return { schemaVersion: 1, profileId: 'M30', identity: FIXTURE_IDENTITY,
    cycles: [...history.map((entry) => ({ closeAt: entry.closeAt, discover: [] })),
      { closeAt: targetCloseAt, discover: [] }] };
}

export async function nativeTransport() {
  const { NativeBinancePublicHttpTransport } = await import('../../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js');
  const transport = new NativeBinancePublicHttpTransport();
  return { get: (path, query, timeout, signal) => transport.get(path, query, timeout, signal) };
}

async function privateDirectory(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()
    || (info.mode & 0o777) !== 0o700 || await realpath(path) !== path) throw new Error('ROUND_PRIVATE_DIRECTORY_INVALID');
}

async function receiptExists(directory, runId, historyEntry = null) {
  const path = join(directory, `${createHash('sha256').update(runId).digest('hex')}.round.json`);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid()
    || (info.mode & 0o777) !== 0o600 || info.nlink !== 1) throw new Error('PRIOR_RECEIPT_INVALID');
  const recorded = JSON.parse(await readFile(path, 'utf8'));
  const validInconclusive = historyEntry !== null
    && recorded.schemaVersion === 1 && recorded.terminalState === 'INCONCLUSIVE'
    && ['INSUFFICIENT_OR_STALE_DATA','COLLECTION_FAILURE'].includes(recorded.status) && recorded.status === historyEntry.status
    && recorded.closeAt === historyEntry.closeAt
    && typeof historyEntry.authorizationId === 'string' && historyEntry.authorizationId.length > 0
    && recorded.authorizationId === historyEntry.authorizationId && ['NOT_REQUIRED','CONFIRMED'].includes(recorded.cancellation);
  if (recorded.runId !== runId || (recorded.terminalState !== 'COMPLETED' && !validInconclusive)) {
    throw new Error('PRIOR_RECEIPT_NOT_ACCEPTABLE');
  }
}

async function persistReceipt(directory, receipt) {
  await privateDirectory(directory);
  const name = `${createHash('sha256').update(receipt.runId).digest('hex')}.round.json`;
  const path = join(directory, name);
  const file = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(`${JSON.stringify(receipt)}\n`); await file.sync(); }
  finally { await file.close(); }
  const dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await dir.sync(); } finally { await dir.close(); }
  return path;
}

export async function runManualCore({ targetCloseAt, runId, stateDirectory, receiptDirectory,
  now = Date.now, readGrant = readR1Grant, readEnable = verifyAdministrativeEnable,
  readStageBinding = readR1StageBinding, readManifestBytes = readR1ManifestBytes,
  ledgerFactory = () => createPublicAuthorizationLedger(now), transportFactory = nativeTransport,
  offlineMock = false, softPolicyRevision = null, verifyTerminal = async () => {},
  verifyTransport = async () => {}, publishReadModel = true,
  verifyRoundBinding = verifyManualBinding, maxRounds = 3, tickerCaptureFactory = null } = {}) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('RUN_ID_INVALID');
  if (maxRounds !== null && (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > 100)
    || typeof verifyRoundBinding !== 'function') throw new Error('ROUND_POLICY_INVALID');
  await privateDirectory(stateDirectory);
  await privateDirectory(receiptDirectory);
  const store = new ProfileWatchStore(stateDirectory);
  const prior = await store.read();
  if (prior.fixtureIdentity !== null && prior.fixtureIdentity !== FIXTURE_IDENTITY) {
    throw new Error('THREE_CLOSE_PLAN_IDENTITY_MISMATCH');
  }
  if (prior.source !== 'FIXED_SYNTHETIC' && prior.source !== (offlineMock ? 'SIMULATED_PUBLIC_REST' : 'BINANCE_USDM_PUBLIC_REST')) {
    throw new Error('THREE_CLOSE_SOURCE_MISMATCH');
  }
  if (Number.isSafeInteger(maxRounds) && prior.cursor >= maxRounds) {
    return { status: 'NO_NEW_OBSERVATION', cursor: prior.cursor, requests: 0 };
  }
  const history = prior.profiles.M30.history;
  if (!Array.isArray(history) || history.length > 100
    || Number.isSafeInteger(maxRounds) && history.length !== prior.cursor) {
    throw new Error('MANUAL_HISTORY_CURSOR_MISMATCH');
  }
  if (history.some((entry) => entry.closeAt === targetCloseAt)) {
    return { status: 'DUPLICATE_CLOSED_CANDLE', cursor: prior.cursor, requests: 0 };
  }
  const fixture = maxRounds === null
    ? { schemaVersion: 1, profileId: 'M30', identity: FIXTURE_IDENTITY, cycles: [] }
    : manualPlan(history, targetCloseAt, maxRounds);
  const closeAt = targetCloseAt;
  if (now() < Date.parse(closeAt) || now() >= Date.parse(closeAt) + M30_MS) {
    throw new Error('LATEST_CLOSED_CANDLE_REQUIRED');
  }
  for (const entry of prior.profiles.M30.history) {
    if (!entry.runId) throw new Error('PRIOR_RUN_ID_MISSING');
    await receiptExists(receiptDirectory, entry.runId, maxRounds === null ? entry : null);
  }
  let roundResult = null;
  let lastAttempt = null;
  let transportFailure = null;
  let admittedAuthorizationId = null;
  let activeLedger = null;
  let observedRequests = 0;
  const collectCycle = async ({ evaluatedAt, trackedPairs, roundIndex }) => {
    const grant = await readGrant();
    const enable = await readEnable(grant, now);
    await verifyRoundBinding({ grant, enable, stageBinding: await readStageBinding(),
      manifestBytes: await readManifestBytes(), targetCloseAt, roundIndex, runId, now: now() });
    const ledger = ledgerFactory();
    const consumed = await ledger.consume(grant.authorizationId, runId);
    admittedAuthorizationId = grant.authorizationId;
    activeLedger = ledger;
    let transport;
    const guarded = { async get(path, query, timeout, signal) {
      observedRequests += 1;
      lastAttempt = { endpoint: path, httpStatus: null };
      if (!PUBLIC_ENDPOINTS.has(path) || !Number.isFinite(timeout) || timeout <= 0) {
        throw new Error('PUBLIC_ENDPOINT_OR_TIMEOUT_FORBIDDEN');
      }
      try {
        await verifyTransport();
        if (!transport) {
          transport = await transportFactory();
          if (!transport || typeof transport.get !== 'function' || (offlineMock && transport.offlineMock !== true)) {
            throw new Error('ROUND_TRANSPORT_INVALID');
          }
        }
        const response = await transport.get(path, query, timeout, signal);
        await verifyTransport();
        lastAttempt.httpStatus = response?.status;
        return response;
      } catch (error) {
        transportFailure = error;
        throw error;
      }
    } };
    const collectorTransport = tickerCaptureFactory ? tickerCaptureFactory(guarded, evaluatedAt, now) : guarded;
    if (!collectorTransport || typeof collectorTransport.get !== 'function') throw new Error('TICKER_CAPTURE_INVALID');
    const adapter = createBoundedPublicRound({ transport: collectorTransport, now, consumeAuthorization: async (id) => {
      if (id !== grant.authorizationId) throw new Error('ROUND_AUTHORITY_ID_MISMATCH');
      return consumed;
    }, sourceLabel: offlineMock ? 'SYNTHETIC_PUBLIC_REST' : 'BINANCE_USDM_PUBLIC_REST',wide:grant.limits?.requests===2002, ...(offlineMock?{pace:async()=>{}}:{}) });
    roundResult = await adapter.run({ authorizationId: grant.authorizationId, evaluatedAt,
      absoluteDeadlineAt: Math.min(grant.expiresAt, enable.expires_at), m30RequestLimit: 50,
      selectShortlist({ eligible, tickers }) {
        const eligibleSymbols = new Set(eligible.map((item) => item.symbol));
        return selectFivePairBudget({ tracked: Object.values(trackedPairs).filter((item) => eligibleSymbols.has(item.symbol)),
          discovered: [...eligibleSymbols], at: evaluatedAt, roundIndex,
          discoveryRanking: maxRounds === null ? rankDiscoverySymbols([...eligibleSymbols], tickers, now()) : null });
      } });
    roundResult.runId = runId;
    roundResult.ledgerAudit = await ledger.audit([grant.authorizationId]);
    return roundResult;
  };
  const watch = createProfileWatch({ store, fixture, clock: now, collectCycle,
    sourceMode: offlineMock ? 'SIMULATED_PUBLIC_REST' : 'BINANCE_USDM_PUBLIC_REST', softPolicyRevision });
  let receipt;
  try {
    const cycle = await watch.runCycle('MANUAL', now());
    if (!roundResult) return { status: cycle.status, requests: 0 };
    await verifyTerminal();
    const state = await watch.getState(now());
    const status = state.lastRound.status;
    const sourceStatus = roundResult.history[0]?.status;
    const ledgerComplete = roundResult.ledgerAudit?.some((item) => item.authorizationId === roundResult.authorizationId
      && item.runId === runId && item.state === sourceStatus);
    const terminalState = ['SUCCESS_WITH_CANDIDATES', 'SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(status)
      && sourceStatus !== 'COLLECTION_FAILURE' && roundResult.cancellation !== 'INCONCLUSIVE' && ledgerComplete
      ? 'COMPLETED' : 'INCONCLUSIVE';
    const recordedAt = now();
    receipt = { schemaVersion: 1, runId, authorizationId: roundResult.authorizationId,
      closeAt, roundIndex: prior.cursor, status, terminalState,
      universeCount: state.lastRound.universeCount,
      evaluatedCount: state.lastRound.evaluatedCount,
      candleCloseAt: closeAt, candleAgeMs: recordedAt - Date.parse(closeAt),
      marketCollectedAt: roundResult.marketSnapshot?.collectionCompletedAt ?? null,
      ticker24hObservations: roundResult.ticker24hObservations ?? [],
      marketSnapshotAgeMs: roundResult.marketSnapshot?.collectionCompletedAt
        ? recordedAt - Date.parse(roundResult.marketSnapshot.collectionCompletedAt) : null,
      bookFreshness: roundResult.history[0]?.bookFreshness ?? [],
      requests: roundResult.requests, cancellation: roundResult.cancellation,
      marketSnapshotId: roundResult.marketSnapshot?.snapshotId ?? null,
      scannerSnapshotId: roundResult.history[0]?.snapshotId ?? null,
      profileExclusions: roundResult.profileExclusions ?? [],
      profileCoverage: roundResult.profileCoverage ?? null,
      ...(maxRounds === null && roundResult.discoveredSymbols?.length
        ? { profileSymbols: roundResult.discoveredSymbols } : {}),
      coverage: state.lastRound.coverage, profileState: state.rows.map((row) => ({ symbol: row.symbol,
        state: row.state, confirmations: row.confirmations, reasons: row.reasons, direction: row.direction??null,
        ...(softPolicyRevision ? { softChecks: row.softChecks, rollingConfirmations: row.rollingConfirmations } : {}) })),
      newCandidates: state.newCandidates, acquisitionPolicyRevision: state.lastRound.acquisitionPolicyRevision,
      ...(softPolicyRevision ? { softPolicyRevision } : {}),
      failure: terminalState === 'COMPLETED' ? null
        : sanitizedRoundFailure(roundResult.history[0], lastAttempt, transportFailure),
      ledgerAudit: roundResult.ledgerAudit, recordedAt: new Date(recordedAt).toISOString() };
  } catch (error) {
    if (!admittedAuthorizationId) throw error;
    let ledgerAudit = null;
    try { ledgerAudit = await activeLedger.audit([admittedAuthorizationId]); } catch { /* fail closed with missing audit */ }
    const code = ['SYMBOL_INVALID', 'BUDGET_SYMBOL_INVALID', 'DISCOVERY_EVIDENCE_INVALID',
      'DISCOVERY_ALLOCATION_INVALID', 'EVALUATION_IDENTITY_INVALID', 'STATE_BUDGET_EXCEEDED',
      'STATE_FILE_INVALID', 'STATE_SCHEMA_INVALID', 'TRACKED_PAIR_BUDGET_EXCEEDED'].includes(error?.message)
      ? 'PIPELINE_' + error.message : /^DEV_SESSION_(?:REVOKED|UNAVAILABLE_EXPIRED_OR_REVOKED|HOST_CONDITION_UNVERIFIED|HOST_RESOURCES_INSUFFICIENT)$/.test(error?.message)
        ? error.message : 'PIPELINE_EXCEPTION';
    const recordedAt = now();
    receipt = { schemaVersion: 1, runId, authorizationId: admittedAuthorizationId,
      closeAt, candleCloseAt: closeAt, candleAgeMs: recordedAt - Date.parse(closeAt),
      roundIndex: prior.cursor, status: 'PIPELINE_FAILURE', terminalState: 'INCONCLUSIVE',
      requests: roundResult?.requests ?? observedRequests,
      cancellation: roundResult?.cancellation ?? 'UNVERIFIED',
      marketSnapshotId: roundResult?.marketSnapshot?.snapshotId ?? null,
      marketCollectedAt: roundResult?.marketSnapshot?.collectionCompletedAt ?? null,
      ticker24hObservations: roundResult?.ticker24hObservations ?? [],
      profileExclusions: roundResult?.profileExclusions ?? [],
      profileCoverage: roundResult?.profileCoverage ?? null,
      universeCount: 0, evaluatedCount: 0, profileState: [],
      failure: { stage: 'profile_watch', endpoint: null, httpStatus: null, code },
      ledgerAudit, recordedAt: new Date(recordedAt).toISOString() };
  }
  const receiptPath = await persistReceipt(receiptDirectory, receipt);
  let readModelPath = null;
  if (publishReadModel) {
    const exportDirectory = join(receiptDirectory, 'ui-export');
    try { await mkdir(exportDirectory, { mode: 0o700 }); } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    readModelPath = join(exportDirectory, 'read-model.json');
    await writeReadModel(readModelPath, projectR1M3Receipt(receipt));
  }
  return { status: receipt.status, terminalState: receipt.terminalState,
    receiptPath, readModelPath, receipt, cursor: (await store.read()).cursor, requests: receipt.requests };
}
