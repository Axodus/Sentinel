import { createHash } from 'node:crypto';

const M30_MS = 1_800_000;
const SHA256 = /^[a-f0-9]{64}$/;
const ENDPOINTS = ['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr', '/fapi/v1/ticker/bookTicker',
  '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/premiumIndex'];
const LIMITS = { requests: 30, durationMs: 600000, shortlist: 5, closedM30Candles: 50, retries: 0 };
const GRANT_KEYS = ['schemaVersion', 'issuer', 'authorizationId', 'runId', 'purpose', 'environment',
  'source', 'endpoints', 'limits', 'notBefore', 'expiresAt', 'packageSha256', 'targetCloseAt', 'roundIndex'];
const BINDING_KEYS = ['schemaVersion', 'packageSha256', 'manifestSha256'];
const ENABLE_KEYS = ['schema_version', 'authorization_id', 'run_id', 'enabled', 'not_before', 'expires_at'];

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

// Fixed-path protected reads precede this pure scope check.
export function verifyManualBinding({ grant, enable, stageBinding, manifestBytes,
  targetCloseAt, roundIndex, runId, now }) {
  const close = Date.parse(targetCloseAt);
  if (!exactKeys(grant, GRANT_KEYS) || !exactKeys(stageBinding, BINDING_KEYS)
    || !Buffer.isBuffer(manifestBytes) || !SHA256.test(grant.packageSha256)
    || !SHA256.test(stageBinding.packageSha256) || !SHA256.test(stageBinding.manifestSha256)
    || grant.schemaVersion !== 2 || stageBinding.schemaVersion !== 1
    || !Number.isSafeInteger(close) || close % M30_MS !== 0 || new Date(close).toISOString() !== targetCloseAt
    || !Number.isInteger(roundIndex) || roundIndex < 0 || roundIndex > 2
    || grant.roundIndex !== roundIndex || grant.targetCloseAt !== targetCloseAt
    || grant.packageSha256 !== stageBinding.packageSha256
    || createHash('sha256').update(manifestBytes).digest('hex') !== stageBinding.manifestSha256
    || grant.runId !== runId || grant.authorizationId === runId
    || grant.issuer !== 'Mauricio' || grant.purpose !== 'SENTINEL_M30_SINGLE_PUBLIC_ROUND'
    || grant.environment !== 'IDEAPAD_SENTINEL_EXCLUSIVE' || grant.source !== 'BINANCE_USDM_PUBLIC_REST'
    || JSON.stringify(grant.endpoints) !== JSON.stringify(ENDPOINTS)
    || JSON.stringify(grant.limits) !== JSON.stringify(LIMITS)
    || !exactKeys(enable, ENABLE_KEYS) || enable.schema_version !== 1
    || enable.authorization_id !== grant.authorizationId || enable.run_id !== runId
    || enable.enabled !== true || !Number.isSafeInteger(enable.not_before)
    || !Number.isSafeInteger(enable.expires_at)
    || enable.not_before < grant.notBefore || enable.expires_at > grant.expiresAt
    || now < enable.not_before || now >= enable.expires_at
    || !Number.isSafeInteger(grant.notBefore)
    || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt - grant.notBefore > 600_000
    || !Number.isSafeInteger(now) || now < grant.notBefore || now >= grant.expiresAt
    || now < close || now >= close + M30_MS) {
    throw new Error('MANUAL_BINDING_INVALID');
  }
  return { authorizationId: grant.authorizationId, runId,
    targetCloseAt: grant.targetCloseAt, packageSha256: grant.packageSha256, roundIndex };
}
