import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

export const ADMINISTRATIVE_GRANT_PATH = '/etc/axodus/sentinel/dev-benchmark-grant.json';
export const ADMINISTRATIVE_ENABLE_PATH = '/etc/axodus/sentinel/dev-benchmark-enable.json';
const endpoints = ['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr', '/fapi/v1/ticker/bookTicker',
  '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/premiumIndex'];
const limits = { requests: 30, durationMs: 600000, shortlist: 5, closedM30Candles: 50, retries: 0 };
const keys = ['schemaVersion', 'issuer', 'authorizationId', 'runId', 'purpose', 'environment',
  'source', 'endpoints', 'limits', 'notBefore', 'expiresAt'];

function exactKeys(value, expected) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length
    && expected.every((key) => Object.hasOwn(value, key));
}

function reject(code) { throw new Error(`ADMINISTRATIVE_GRANT_${code}`); }

// The production wrapper below is the sole operational binding. This reader is exported
// for offline fixtures; neither the CLI nor the production wrapper accepts a path or UID.
export async function readProtectedJsonForTest(path, trustedUid, io = { lstat, open }) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('//')
    || path.split('/').some((part) => part === '.' || part === '..')
    || !Number.isSafeInteger(trustedUid) || trustedUid < 0) reject('ANCHOR_INVALID');
  const parts = path.split('/').slice(1);
  let ancestor = '/';
  for (const part of ['', ...parts.slice(0, -1)]) {
    if (part) ancestor += `${ancestor === '/' ? '' : '/'}${part}`;
    let state;
    try { state = await io.lstat(ancestor); } catch { reject('ANCESTOR_UNAVAILABLE'); }
    if (!state.isDirectory() || state.isSymbolicLink() || state.uid !== trustedUid
      || (state.mode & 0o022) !== 0) reject('ANCESTOR_UNTRUSTED');
  }
  let before;
  try { before = await io.lstat(path); } catch { reject('FILE_UNAVAILABLE'); }
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== trustedUid
    || before.gid !== 0 || (before.mode & 0o777) !== 0o644 || before.size < 2 || before.size > 4096) {
    reject('FILE_UNTRUSTED');
  }
  let handle;
  try { handle = await io.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch { reject('OPEN_FAILED'); }
  let raw;
  try {
    const state = await handle.stat();
    if (!state.isFile() || state.uid !== trustedUid || state.gid !== 0
      || (state.mode & 0o777) !== 0o644 || state.dev !== before.dev || state.ino !== before.ino
      || state.size !== before.size || state.size > 4096) reject('DESCRIPTOR_UNTRUSTED');
    const buffer = Buffer.alloc(state.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== state.size) reject('CONTENT_CHANGED');
    raw = buffer.subarray(0, bytesRead).toString('utf8');
    const after = await handle.stat();
    if (after.size !== state.size || after.mtimeMs !== state.mtimeMs || after.ctimeMs !== state.ctimeMs) {
      reject('CONTENT_CHANGED');
    }
  } finally { await handle.close(); }
  let grant;
  try { grant = JSON.parse(raw); } catch { reject('JSON_INVALID'); }
  if (JSON.stringify(grant) !== raw.trim()) reject('JSON_NONCANONICAL');
  return grant;
}

export async function readProtectedGrantForTest(path, trustedUid, runId, now = Date.now,
  io = { lstat, open }) {
  const grant = await readProtectedJsonForTest(path, trustedUid, io);
  // Canonical JSON also rejects duplicate keys and ambiguous trailing data.
  if (!exactKeys(grant, keys)
    || !exactKeys(grant.limits, Object.keys(limits))
    || JSON.stringify(grant.endpoints) !== JSON.stringify(endpoints)
    || JSON.stringify(grant.limits) !== JSON.stringify(limits)
    || grant.schemaVersion !== 1 || grant.issuer !== 'Mauricio'
    || grant.purpose !== 'SENTINEL_M30_SINGLE_PUBLIC_ROUND'
    || grant.environment !== 'IDEAPAD_SENTINEL_EXCLUSIVE'
    || grant.source !== 'BINANCE_USDM_PUBLIC_REST'
    || typeof grant.authorizationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(grant.authorizationId)
    || grant.authorizationId === grant.runId || grant.runId !== runId
    || !Number.isSafeInteger(grant.notBefore) || !Number.isSafeInteger(grant.expiresAt)
    || grant.notBefore >= grant.expiresAt || grant.expiresAt - grant.notBefore > 600000
    || now() < grant.notBefore || now() >= grant.expiresAt) reject('SCOPE_OR_VALIDITY_INVALID');
  return { ...grant, valid: true };
}

export function verifyAdministrativeGrant(runId, now = Date.now) {
  return readProtectedGrantForTest(ADMINISTRATIVE_GRANT_PATH, 0, runId, now);
}

export async function readProtectedEnableForTest(path, trustedUid, grant, now = Date.now,
  io = { lstat, open }) {
  try {
    const enable = await readProtectedJsonForTest(path, trustedUid, io);
    if (!exactKeys(enable, ['schema_version', 'authorization_id', 'run_id', 'enabled', 'not_before', 'expires_at'])
      || enable.schema_version !== 1 || enable.authorization_id !== grant.authorizationId
      || enable.run_id !== grant.runId || enable.enabled !== true
      || !Number.isSafeInteger(enable.not_before) || !Number.isSafeInteger(enable.expires_at)
      || enable.not_before < grant.notBefore || enable.expires_at > grant.expiresAt
      || enable.not_before >= enable.expires_at || now() < enable.not_before || now() >= enable.expires_at) {
      reject('ENABLE_INVALID');
    }
    return enable;
  } catch { throw new Error('PUBLIC_OPERATIONAL_GATE_CLOSED'); }
}

export function verifyAdministrativeEnable(grant, now = Date.now) {
  return readProtectedEnableForTest(ADMINISTRATIVE_ENABLE_PATH, 0, grant, now);
}
