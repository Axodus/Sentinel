// Versioned authority for an isolated shadow collector; never authorizes private endpoints.
const keys=['version','enabled','packageSha256','notBefore','expiresAt','host','maxRequests','endpoints'];
const paths=['/fapi/v1/exchangeInfo','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines'];
export function verifyShadowScope(scope,{packageSha256,now}){
 if(!scope||Object.keys(scope).sort().join()!==keys.sort().join()||scope.version!=='M30_SHADOW_PUBLIC_V1'||scope.enabled!==true||
 !/^[a-f0-9]{64}$/.test(packageSha256)||scope.packageSha256!==packageSha256||scope.host!=='fapi.binance.com'||
 !Number.isSafeInteger(scope.notBefore)||!Number.isSafeInteger(scope.expiresAt)||now<scope.notBefore||now>=scope.expiresAt||
 scope.expiresAt-scope.notBefore>3600000||scope.maxRequests!==2002||!Array.isArray(scope.endpoints)||
 [...scope.endpoints].sort().join()!==[...paths].sort().join())throw Error('SHADOW_SCOPE_CLOSED');
 return scope;
}
