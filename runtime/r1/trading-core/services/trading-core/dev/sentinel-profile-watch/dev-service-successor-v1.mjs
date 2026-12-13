import { createShadowMarketCapture } from './shadow-market-capture.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { tickerBridge } from './ticker-bridge.mjs';
import { captureTicker } from './ticker-capture.mjs';
import { createTickerBroker } from './ticker-local-broker.mjs';
import { verifyShadowScope } from './m30-shadow-scope.mjs';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { execFileSync } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';
import { createAuthorizationLedger } from '../../scripts/asset-selection-authorization-ledger.mjs';
import { nativeTransport, runManualCore } from './manual-public-r1m3.mjs';
import { createSharedPublicMeter, publicRequestWeight } from '../../compass/shared-public-meter.mjs';
import { ProfileWatchStore, M30_DEV_SOFT_POLICY } from './profile-watch.mjs';

export const SERVICE_ID = 'sentinel-profile-watch-dev-v1';
export const SERVICE_UNIT = `${SERVICE_ID}.service`;
export const WATCHDOG_POLICY_VERSION = 'SENTINEL_DEV_INSTALL_CONTINUOUS_V3';
// C06 identifiers from the installed, sealed V1 remain authoritative after a
// manifest-bound repair changes the package digest.
const LEGACY_PACKAGE_SHA256S = Object.freeze([
  '420515a29f9a8a2fcc87851d67e14476107bcae27bad9a83a1721f1607f4eef7',
  '4d6bbed69482b66972189755d051dc181fab00f47383b1626e135f47ec3cb802',
  'bdf332811dabffd3f21e8b79c5e83cfde3c329bc4e40533f49f4f4bfe38fe454',
  'a85d146fe431613ee01957e1b241796db3ab37366c62bfa2ba46b7e764565edc',
  '2f817473a75a1a7091cb599ca848ec6a5114943c24d8a3d69ab58ec990a48c4b',
  '5de621ee403f8c464036ba40a787e8bf567c81ddf71063c36a1690c4be643d70',
  '0b9ff2e19af45c2d88c1af0bad7ac3b95e012959d3a7e318522622508527098f',
  '3c00ef7989e864d39a439827b9c9385c82905c93356fa335763eec841211a1b7',
  'fe90253b4991d681046739e08ddf0d137ee56d567914d4cc27d3a3598ef78b38',
  'a4a4ad742059aac54eae5955369a99082464d40f0c1ea4eb337769ed9898c96d',
  '8a2ac9155a09fe552ac769d052fd0e409920486ebc82d3a54e965c618ea8bfe2',
  '031ec10870395ab4d4a0873f79780579af5fe31b7a83e4cfd10497c580f79fea',
  '3a0b619d5589eb11213988897923e6b4a6552690d3f9a6bd395f097e8d9d836d',
  'c404b1f5afda0a822d5e66d57e1ac8499a43ecda348a752a6637b0f39be7bf50',
  '1cb4254fd4bafe22aee0474d7ea83acc64d54dcbe4a3695d81829024ca765849',
]);
export const SERVICE_PATHS = Object.freeze({
  stage: '/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1',
  legacyPolicy: '/etc/axodus/sentinel/sentinel-profile-watch-dev-v1.json',
  policy: '/etc/axodus/sentinel/sentinel-profile-watch-dev-v2.json',
  root: '/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1',
  store: '/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1/store',
  receipts: '/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1/receipts',
  c06: '/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1/c06',
  attempts: '/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1/attempts',
  publicRoot: '/var/lib/axodus-public/sentinel-profile-watch-dev-v1',
  publicModel: '/var/lib/axodus-public/sentinel-profile-watch-dev-v1/read-model.json',
});

const ENDPOINTS = ['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr', '/fapi/v1/ticker/bookTicker',
  '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/premiumIndex'];
const LIMITS = Object.freeze({requests:2002,durationMs:600000,shortlist:1000,closedM30Candles:50,retries:0});
const POLICY_KEYS = ['schemaVersion', 'policyVersion', 'issuer', 'policyId', 'serviceId', 'packageSha256',
  'environment', 'source', 'purpose', 'host', 'route', 'routeAddresses', 'resolverAddresses', 'endpoints',
  'limits', 'roundBudget', 'notBefore', 'expiresAt', 'enabled', 'watchdogAllowed'];
const BINDING_KEYS = ['schemaVersion', 'packageSha256', 'manifestSha256'];
const SHA256 = /^[a-f0-9]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const M30_MS = 1_800_000;
const NETWORK_HOST = 'fapi.binance.com';
const fail = (code) => { throw new Error(code); };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const sameSet = (left, right) => Array.isArray(left) && Array.isArray(right)
  && left.length === right.length && new Set(left).size === left.length
  && [...left].sort().every((item, index) => item === [...right].sort()[index]);

function parseSystemdShow(text) {
  const output = {};
  for (const line of text.split('\n')) {
    const index = line.indexOf('=');
    if (index > 0) output[line.slice(0, index)] = line.slice(index + 1).trim();
  }
  return output;
}

function cidrFor(address) {
  if (typeof address !== 'string') return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) {
    const values = address.split('.').map(Number);
    return values.every((part) => part >= 0 && part <= 255) ? `${address}/32` : null;
  }
  if (/^[0-9a-f:]+$/i.test(address) && address.includes(':')) return `${address}/128`;
  return null;
}

function isPublicRouteAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    return a !== 0 && a !== 10 && a !== 127 && a < 224
      && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254)
      && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 0 || b === 168))
      && !(a === 192 && b === 0) && !(a === 192 && b === 0 && Number(address.split('.')[2]) === 2)
      && !(a === 198 && (b === 18 || b === 19 || b === 51))
      && !(a === 203 && b === 0 && Number(address.split('.')[2]) === 113);
  }
  return version === 6 && /^[23]/i.test(address) && !/^2001:db8:/i.test(address)
    && !/^::ffff:/i.test(address);
}

export function verifyDevServicePolicy(policy, binding, manifestBytes, now, expectedHost = hostname()) {
  const addresses = [...(policy?.resolverAddresses ?? []), ...(policy?.routeAddresses ?? [])];
  if (!exact(policy, POLICY_KEYS) || !exact(binding, BINDING_KEYS) || !Buffer.isBuffer(manifestBytes)
    || policy.schemaVersion !== 2 || policy.policyVersion !== WATCHDOG_POLICY_VERSION
    || policy.issuer !== 'AXODUS_SYSTEM_INSTALLER'
    || !IDENTIFIER.test(policy.policyId) || policy.serviceId !== SERVICE_ID
    || !SHA256.test(policy.packageSha256) || policy.packageSha256 !== binding.packageSha256
    || binding.schemaVersion !== 1 || !SHA256.test(binding.manifestSha256)
    || createHash('sha256').update(manifestBytes).digest('hex') !== binding.manifestSha256
    || policy.environment !== 'SENTINEL_DEV' || policy.source !== 'BINANCE_USDM_PUBLIC_REST'
    || policy.purpose !== 'SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY'
    || policy.host !== expectedHost || policy.route !== 'SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS'
    || policy.enabled !== true || policy.watchdogAllowed !== true
    || policy.roundBudget !== 'UNBOUNDED'
    || !Array.isArray(policy.endpoints) || !sameSet(policy.endpoints, ENDPOINTS)
    || !exact(policy.limits, Object.keys(LIMITS))
    || !Object.entries(LIMITS).every(([key, value]) => policy.limits[key] === value)
    || !Number.isSafeInteger(policy.notBefore)
    || policy.expiresAt !== null || !Number.isSafeInteger(policy.notBefore)
    || !Number.isSafeInteger(now) || now < policy.notBefore
    || !Array.isArray(policy.routeAddresses) || policy.routeAddresses.length < 1
    || policy.routeAddresses.length > 32 || !Array.isArray(policy.resolverAddresses)
    || policy.resolverAddresses.length > 8 || addresses.some((item) => !cidrFor(item))
    || new Set(addresses).size !== addresses.length
    || policy.routeAddresses.some((address) => !isPublicRouteAddress(address))) {
    fail('DEV_SERVICE_POLICY_INVALID_OR_EXPIRED');
  }
  return policy;
}

export async function readTrustedFile(path, { owner = 0, group, mode, maxBytes, directoryOwner = 0, trustedAnchor = null } = {}) {
  let parts;
  let ancestor;
  if (trustedAnchor !== null) {
    const anchor = resolve(trustedAnchor);
    const target = resolve(path);
    const rel = relative(anchor, target);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || resolve(anchor, rel) !== target) {
      fail('DEV_SERVICE_TRUST_PATH_UNAVAILABLE');
    }
    const anchorStat = await lstat(anchor).catch(() => fail('DEV_SERVICE_TRUST_PATH_UNAVAILABLE'));
    if (!anchorStat.isDirectory() || anchorStat.isSymbolicLink() || anchorStat.uid !== directoryOwner
      || (anchorStat.mode & 0o022) !== 0) fail('DEV_SERVICE_TRUST_PATH_UNAVAILABLE');
    parts = rel.split(sep);
    ancestor = anchor;
  } else {
    parts = path.split('/').slice(1);
    ancestor = '';
  }
  for (const part of parts.slice(0, -1)) {
    ancestor = trustedAnchor === null ? `${ancestor}/${part}` : join(ancestor, part);
    const stat = await lstat(ancestor).catch(() => fail('DEV_SERVICE_TRUST_PATH_UNAVAILABLE'));
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== directoryOwner
      || (stat.mode & 0o022) !== 0) fail('DEV_SERVICE_TRUST_PATH_UNAVAILABLE');
  }
  const before = await lstat(path).catch(() => fail('DEV_SERVICE_TRUST_FILE_UNAVAILABLE'));
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== owner
    || group !== undefined && before.gid !== group || (before.mode & 0o777) !== mode
    || before.nlink !== 1 || before.size < 2 || before.size > maxBytes) fail('DEV_SERVICE_TRUST_FILE_UNTRUSTED');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => fail('DEV_SERVICE_TRUST_FILE_UNTRUSTED'));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino
      || opened.uid !== owner || group !== undefined && opened.gid !== group
      || (opened.mode & 0o777) !== mode || opened.nlink !== 1 || opened.size !== before.size) {
      fail('DEV_SERVICE_TRUST_FILE_CHANGED');
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length !== before.size || after.size !== before.size
      || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) fail('DEV_SERVICE_TRUST_FILE_CHANGED');
    return bytes;
  } finally { await handle.close(); }
}

async function readServiceBinding(stage = SERVICE_PATHS.stage, owner = 0, group = owner, trustedAnchor = null) {
  const bytes = await readTrustedFile(join(stage, 'STAGE-BINDING.json'), { owner, group, mode: 0o444,
    maxBytes: 4096, directoryOwner: owner, trustedAnchor });
  let binding;
  try { binding = JSON.parse(bytes.toString('utf8')); } catch { fail('DEV_SERVICE_STAGE_BINDING_INVALID'); }
  if (!exact(binding, BINDING_KEYS) || binding.schemaVersion !== 1
    || !SHA256.test(binding.packageSha256) || !SHA256.test(binding.manifestSha256)) fail('DEV_SERVICE_STAGE_BINDING_INVALID');
  return binding;
}

async function readAndVerifyManifest(stage, binding, owner = 0, group = owner, trustedAnchor = null) {
  const bytes = await readTrustedFile(join(stage, 'MANIFEST.json'), { owner, group, mode: 0o444,
    maxBytes: 1_000_000, directoryOwner: owner, trustedAnchor });
  if (createHash('sha256').update(bytes).digest('hex') !== binding.manifestSha256) fail('DEV_SERVICE_MANIFEST_MISMATCH');
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch { fail('DEV_SERVICE_MANIFEST_INVALID'); }
  if (!exact(manifest, ['schemaVersion', 'files']) || manifest.schemaVersion !== 1
    || !Array.isArray(manifest.files) || manifest.files.length < 1 || manifest.files.length > 300) {
    fail('DEV_SERVICE_MANIFEST_INVALID');
  }
  for (const entry of manifest.files) {
    if (!exact(entry, ['path', 'sha256', 'size', 'mode']) || typeof entry.path !== 'string'
      || entry.path.startsWith('/') || entry.path.split('/').some((part) => !part || part === '.' || part === '..')
      || !SHA256.test(entry.sha256) || !Number.isSafeInteger(entry.size) || entry.size < 0
      || entry.mode !== 0o444) fail('DEV_SERVICE_MANIFEST_INVALID');
    const target = join(stage, entry.path);
    const content = await readTrustedFile(target, { owner, group, mode: 0o444,
      maxBytes: Math.max(entry.size, 1), directoryOwner: owner, trustedAnchor });
    if (content.length !== entry.size || createHash('sha256').update(content).digest('hex') !== entry.sha256) {
      fail('DEV_SERVICE_PAYLOAD_MISMATCH');
    }
  }
  return bytes;
}

function readPolicyFile(path = SERVICE_PATHS.policy, group = process.getgid(), owner = 0, trustedAnchor = null) {
  return readTrustedFile(path, { owner, group, mode: 0o440, maxBytes: 16_384, directoryOwner: owner, trustedAnchor }).then((bytes) => {
    let policy;
    const text = bytes.toString('utf8');
    try { policy = JSON.parse(text); } catch { fail('DEV_SERVICE_POLICY_INVALID_OR_EXPIRED'); }
    if (JSON.stringify(policy) !== text.trim()) fail('DEV_SERVICE_POLICY_INVALID_OR_EXPIRED');
    return policy;
  });
}

export async function verifyEffectiveSystemdRoute(policy, { systemctl = '/usr/bin/systemctl' } = {}) {
  let result;
  try {
    result = execFileSync(systemctl, ['show', SERVICE_UNIT, '--property=User', '--property=Group',
      '--property=PrivateNetwork', '--property=IPAddressDeny', '--property=IPAddressAllow',
      '--property=RestrictAddressFamilies'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { fail('DEV_SERVICE_EFFECTIVE_ROUTE_UNVERIFIED'); }
  const properties = parseSystemdShow(result);
  const deny = (properties.IPAddressDeny ?? '').split(/\s+/).filter(Boolean).sort();
  const allow = (properties.IPAddressAllow ?? '').split(/\s+/).filter(Boolean).sort();
  // systemd reports the effective union of IPAddressAllow entries. The unit
  // explicitly allows 127/8 for loopback, so a resolver at 127.0.0.53 is
  // covered by that existing rule and is normalized out of the displayed set.
  // Ignore only this known redundant host entry; never accept another broader
  // prefix or an additional address.
  const expectedAllowConfigured = [...new Set(['127.0.0.0/8', '::1/128',
    ...policy.resolverAddresses.map(cidrFor), ...policy.routeAddresses.map(cidrFor)])].sort();
  const expectedAllowNormalized = [...new Set(['127.0.0.0/8', '::1/128',
    ...policy.resolverAddresses.filter((address) => !address.startsWith('127.')).map(cidrFor),
    ...policy.routeAddresses.map(cidrFor)])].sort();
  if (properties.User !== 'ax-sentinel' || properties.Group !== 'ax-sentinel'
    || properties.PrivateNetwork !== 'no' || !(deny.length === 1 && deny[0] === 'any'
      || deny.length === 2 && deny[0] === '0.0.0.0/0' && deny[1] === '::/0')
    || !(sameSet(allow, expectedAllowConfigured) || sameSet(allow, expectedAllowNormalized))
    || !sameSet((properties.RestrictAddressFamilies ?? '').split(/\s+/).filter(Boolean), ['AF_UNIX', 'AF_INET', 'AF_INET6'])) {
    fail('DEV_SERVICE_EFFECTIVE_ROUTE_UNVERIFIED');
  }
}

async function lookupPublicHost() {
  let values;
  try { values = await lookup(NETWORK_HOST, { all: true, verbatim: true }); }
  catch (error) {
    const code = error?.code;
    fail(code === 'EAI_AGAIN' || code === 'ETIMEDOUT' ? 'DEV_SERVICE_DNS_TEMPORARY_FAILURE'
      : code === 'ENOTFOUND' || code === 'EAI_NONAME' ? 'DEV_SERVICE_DNS_HOST_NOT_FOUND'
        : code === 'ENODATA' || code === 'EAI_NODATA' ? 'DEV_SERVICE_DNS_NO_ADDRESS_RECORD'
          : 'DEV_SERVICE_DNS_LOOKUP_FAILED');
  }
  const addresses = [...new Set(values.map((value) => value.address))].sort();
  if (!addresses.length || addresses.some((address) => !cidrFor(address))) fail('DEV_SERVICE_DNS_UNAVAILABLE');
  return addresses;
}

export function createDevServiceController({ readPolicy = null,
  readBinding = null, readManifestBytes = null, verifyRuntime = verifyEffectiveSystemdRoute, lookupHost = lookupPublicHost,
  identity = { ...userInfo(), uid: process.getuid(), gid: process.getgid(),
    euid: process.geteuid(), egid: process.getegid() },
  expectedHost = hostname(), now = Date.now, ids = randomUUID,
  stateDirectory = SERVICE_PATHS.store, receiptDirectory = SERVICE_PATHS.receipts,
  c06Directory = SERVICE_PATHS.c06, attemptsDirectory = SERVICE_PATHS.attempts,
  ledgerFactory = () => createAuthorizationLedger(c06Directory, now),
  transportFactory = nativeTransport, runCore = runManualCore, offlineMock = false, testRoot = null,
  verifyUnit = verifyRuntime, sharedMeterFactory = null, tickerCaptureFactory = null, readShadowScope = null } = {}) {
  if (testRoot !== null && (!offlineMock || typeof testRoot !== 'string' || !testRoot.startsWith('/') || testRoot === '/')) {
    fail('DEV_SERVICE_TEST_ROOT_FORBIDDEN');
  }
  const runtimePath = (path) => testRoot === null ? path : join(testRoot, path.slice(1));
  const runtimePaths = Object.fromEntries(Object.entries(SERVICE_PATHS).map(([key, path]) => [key, runtimePath(path)]));
  const sharedMeter = sharedMeterFactory?.() ?? createSharedPublicMeter({ directory: runtimePaths.root, clock: now });
  const trustOwner = testRoot === null ? 0 : process.getuid();
  const trustGroup = testRoot === null ? 0 : process.getgid();
  readPolicy ??= () => readPolicyFile(runtimePaths.policy, process.getgid(), trustOwner, testRoot);
  readShadowScope ??= async () => {
    const bytes=await readTrustedFile(runtimePath('/etc/axodus/sentinel/m30-shadow-read-v1.json'),
      {owner:trustOwner,group:process.getgid(),mode:0o440,maxBytes:4096,directoryOwner:trustOwner,trustedAnchor:testRoot});
    const text=bytes.toString('utf8'), value=JSON.parse(text);
    if (JSON.stringify(value)!==text.trim()) fail('SHADOW_SCOPE_CLOSED');
    return value;
  };
  readBinding ??= () => readServiceBinding(runtimePaths.stage, trustOwner, trustGroup, testRoot);
  readManifestBytes ??= async () => {
    const binding = await readBinding(); return readAndVerifyManifest(runtimePaths.stage, binding, trustOwner, trustGroup, testRoot);
  };
  stateDirectory = stateDirectory ?? runtimePaths.store;
  receiptDirectory = receiptDirectory ?? runtimePaths.receipts;
  c06Directory = c06Directory ?? runtimePaths.c06;
  attemptsDirectory = attemptsDirectory ?? runtimePaths.attempts;
  const earlyTicker = tickerBridge({clock: now});
  const shadowMarket = createShadowMarketCapture(now);
  const capture = tickerCaptureFactory ?? ((transport,closeAt,clock) =>
    captureTicker(transport,earlyTicker,{closeAt,clock}));
  tickerCaptureFactory = (transport,closeAt,clock) =>
    capture(shadowMarket.wrap(transport,closeAt),closeAt,clock);
  let running = false;
  let compassPause = null;
  let dnsCache = null;
  const admitted = async () => {
    const [policy, binding, manifestBytes] = await Promise.all([readPolicy(), readBinding(), readManifestBytes()]);
    verifyDevServicePolicy(policy, binding, manifestBytes, now(), expectedHost);
    if (identity.username !== 'ax-sentinel' || identity.uid !== identity.euid || identity.gid !== identity.egid) {
      fail('DEV_SERVICE_IDENTITY_INVALID');
    }
    if (!dnsCache || dnsCache.policyId !== policy.policyId || now() >= dnsCache.expiresAt) {
      let dnsAddresses;
      try { dnsAddresses = await lookupHost(); }
      catch (error) {
        const code = error?.code;
        fail(code === 'EAI_AGAIN' || code === 'ETIMEDOUT' ? 'DEV_SERVICE_DNS_TEMPORARY_FAILURE'
          : code === 'ENOTFOUND' || code === 'EAI_NONAME' ? 'DEV_SERVICE_DNS_HOST_NOT_FOUND'
            : code === 'ENODATA' || code === 'EAI_NODATA' ? 'DEV_SERVICE_DNS_NO_ADDRESS_RECORD'
              : 'DEV_SERVICE_DNS_LOOKUP_FAILED');
      }
      if (!dnsAddresses.length || !dnsAddresses.every((address) => policy.routeAddresses.includes(address))) {
        fail('DEV_SERVICE_DNS_ROUTE_CHANGED');
      }
      dnsCache = { policyId: policy.policyId, expiresAt: now() + 60_000 };
    }
    await verifyUnit(policy);
    return { policy, binding, manifestBytes };
  };
  const authorizeShadow = async () => {
    const {binding} = await admitted();
    verifyShadowScope(await readShadowScope(), {packageSha256:binding.packageSha256,now:now()});
  };
  return {
    isActive: () => running,
    sharedMeter,
    compassAuthority: admitted,
    shadowTickerBroker: createTickerBroker({bridge:earlyTicker, authorize:authorizeShadow}),
    async readShadowMarket(request) {
      await authorizeShadow();
      shadowMarket.read(request);
      await authorizeShadow();
      return shadowMarket.read(request);
    },
    setCompassPause: callback => { compassPause = callback; },
    async preflight() {
      await admitted();
      return { status: 'PASS' };
    },
    async run() {
      if (running) fail('ANALYSIS_ALREADY_RUNNING');
      running = true;
      try {
        await compassPause?.();
        const { policy, binding, manifestBytes } = await admitted();
        const at = now();
        const targetCloseAt = new Date(Math.floor(at / M30_MS) * M30_MS).toISOString();
        const prior = await new ProfileWatchStore(stateDirectory).read();
        if (prior.profiles.M30.history.some((round) => round.closeAt === targetCloseAt)) {
          return { status: 'DUPLICATE_CLOSED_CANDLE', requests: 0, terminalState: 'COMPLETED' };
        }
        const packagePrefixes = [...new Set([policy.packageSha256.slice(0, 12),
          ...LEGACY_PACKAGE_SHA256S.map((digest) => digest.slice(0, 12))])].map((prefix) => `svc-${prefix}-`);
        const ledger = ledgerFactory();
        const closeAuthorizationIds = packagePrefixes.map((prefix) =>
          `${prefix}${Date.parse(targetCloseAt).toString(36)}`);
        const consumed = await ledger.audit(closeAuthorizationIds);
        if (consumed.some((record) => record.state === 'LEDGER_RECORD_INVALID')) fail('DEV_SERVICE_C06_INVALID');
        if (consumed.some((record) => closeAuthorizationIds.includes(record.authorizationId))) {
          return { status: 'C06_CLOSE_ALREADY_CONSUMED', requests: 0, terminalState: 'INCONCLUSIVE',
            cursor: prior.cursor };
        }
        const roundIndex = prior.cursor;
        const runId = ids();
        if (!IDENTIFIER.test(runId)) fail('DEV_SERVICE_RUN_ID_INVALID');
        const authorizationId = `svc-${policy.packageSha256.slice(0, 12)}-${Date.parse(targetCloseAt).toString(36)}`;
        const runExpiresAt = Math.min(Number.isSafeInteger(policy.expiresAt) ? policy.expiresAt : Number.MAX_SAFE_INTEGER,
          at + LIMITS.durationMs);
        const grant = { schemaVersion: 1, policyId: policy.policyId, authorizationId, runId,
          packageSha256: policy.packageSha256, targetCloseAt, roundIndex,
          endpoints: policy.endpoints, limits: policy.limits, notBefore: at, expiresAt: runExpiresAt };
        const enable = { schemaVersion: 1, policyId: policy.policyId, authorizationId, runId,
          enabled: policy.enabled, notBefore: at, expiresAt: runExpiresAt };
        const policyIdentity = createHash('sha256').update(JSON.stringify(policy)).digest('hex');
        const verifyRoundBinding = async ({ grant: candidate, enable: enabled, stageBinding,
          manifestBytes: bytes, targetCloseAt: close, roundIndex: index, runId: candidateRun, now: current }) => {
          const fresh = await admitted();
          if (fresh.policy.policyId !== policy.policyId
            || createHash('sha256').update(JSON.stringify(fresh.policy)).digest('hex') !== policyIdentity
            || !exact(candidate, Object.keys(grant))
            || !exact(enabled, Object.keys(enable)) || candidate.policyId !== fresh.policy.policyId
            || candidate.authorizationId !== authorizationId || candidate.runId !== candidateRun
            || candidateRun !== runId || candidate.packageSha256 !== fresh.policy.packageSha256
            || candidate.targetCloseAt !== close || close !== targetCloseAt || candidate.roundIndex !== index
            || index !== roundIndex || Number.isSafeInteger(fresh.policy.maxRounds) && index >= fresh.policy.maxRounds
            || candidate.notBefore > current || current >= candidate.expiresAt
            || Number.isSafeInteger(fresh.policy.expiresAt) && candidate.expiresAt > fresh.policy.expiresAt
            || candidate.expiresAt - candidate.notBefore > LIMITS.durationMs
            || !sameSet(candidate.endpoints, fresh.policy.endpoints)
            || !exact(candidate.limits, Object.keys(LIMITS))
            || !Object.entries(LIMITS).every(([key, value]) => candidate.limits[key] === value)
            || enabled.policyId !== fresh.policy.policyId
            || enabled.authorizationId !== authorizationId || enabled.runId !== runId || enabled.enabled !== true
            || enabled.notBefore > current || current >= enabled.expiresAt
            || enabled.expiresAt > candidate.expiresAt || stageBinding.packageSha256 !== fresh.binding.packageSha256
            || createHash('sha256').update(bytes).digest('hex') !== fresh.binding.manifestSha256
            || close !== new Date(Math.floor(current / M30_MS) * M30_MS).toISOString()) {
            fail('DEV_SERVICE_ROUND_AUTHORITY_INVALID');
          }
        };
        const verifyActivePolicy = async () => {
          const fresh = await admitted();
          if (fresh.policy.policyId !== policy.policyId) fail('DEV_SERVICE_POLICY_CHANGED');
        };
        return await runCore({ targetCloseAt, runId, stateDirectory, receiptDirectory, now,
          readGrant: async () => { await verifyActivePolicy(); return grant; },
          readEnable: async () => { await verifyActivePolicy(); return enable; },
          readStageBinding: async () => (await admitted()).binding,
          readManifestBytes: async () => (await admitted()).manifestBytes,
          ledgerFactory, transportFactory: async () => {
            const upstream = await transportFactory();
            return { get: async (path, query, timeout, signal) => {
              await sharedMeter.reserve('SENTINEL', publicRequestWeight(path, query));
              const response = await upstream.get(path, query, timeout, signal);
              await sharedMeter.observe(response);
              return response;
            } };
          }, offlineMock, tickerCaptureFactory, softPolicyRevision: M30_DEV_SOFT_POLICY,
          verifyRoundBinding, verifyTerminal: verifyActivePolicy, verifyTransport: verifyActivePolicy,
          maxRounds: Number.isSafeInteger(policy.maxRounds) ? policy.maxRounds : null, publishReadModel: false });
      } finally { running = false; }
    },
  };
}

export const servicePolicyContract = Object.freeze({ serviceId: SERVICE_ID, unit: SERVICE_UNIT,
  host: NETWORK_HOST, endpoints: ENDPOINTS, limits: LIMITS });
