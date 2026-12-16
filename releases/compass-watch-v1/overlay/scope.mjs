export const COMPASS_SCOPE_V1 = 'COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V2_WATCH';
export const COMPASS_SCOPE_PATH = '/etc/axodus/sentinel/compass-public-read-v2-watch.json';
const fields = ['schemaVersion', 'scopeVersion', 'issuer', 'serviceId', 'packageSha256',
  'sentinelPolicyId', 'enabled', 'host', 'maxM30Bars', 'maxM5Bars', 'maxWeightPerMinute', 'sharedBudgetVersion', 'maxWatch'];

export function verifyCompassScope(value, sentinelPolicy, packageSha) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))
    || value.schemaVersion !== 2 || value.scopeVersion !== COMPASS_SCOPE_V1
    || value.issuer !== 'AXODUS_SYSTEM_INSTALLER'
    || value.serviceId !== 'sentinel-profile-watch-dev-v1'
    || value.packageSha256 !== packageSha || value.packageSha256 !== sentinelPolicy?.packageSha256
    || value.sentinelPolicyId !== sentinelPolicy?.policyId || value.enabled !== true
    || value.host !== 'fapi.binance.com' || value.maxM30Bars !== 96
    || value.maxM5Bars !== 96 || value.maxWeightPerMinute !== 10
    || value.sharedBudgetVersion !== 1 || value.maxWatch !== 42) throw new Error('COMPASS_SCOPE_CLOSED');
  return value;
}
