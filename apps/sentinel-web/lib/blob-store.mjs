import { readJson } from './json-body.mjs';
import { MAX_SNAPSHOT_BYTES } from './snapshot.mjs';

export const PATHNAME = 'sentinel-web/v1/m30/latest.json';

export function privateBlobStore({ sdk, token }) {
  if (typeof token !== 'string' || !token.trim()) throw new Error('STORAGE_UNAVAILABLE');
  return {
    async read() {
      const result = await sdk.get(PATHNAME, {
        access: 'private', token, useCache: false, abortSignal: AbortSignal.timeout(3500),
      });
      if (result === null) return null;
      if (result?.statusCode !== 200 || result.blob?.pathname !== PATHNAME
        || typeof result.blob.etag !== 'string' || !result.blob.etag) throw new Error('STORAGE_UNAVAILABLE');
      return { snapshot: await readJson(result.stream, MAX_SNAPSHOT_BYTES), etag: result.blob.etag };
    },
    async write(snapshot, etag) {
      await sdk.put(PATHNAME, JSON.stringify(snapshot), {
        access: 'private', token, addRandomSuffix: false, allowOverwrite: etag !== null,
        ...(etag === null ? {} : { ifMatch: etag }),
        contentType: 'application/json', cacheControlMaxAge: 60, abortSignal: AbortSignal.timeout(3500),
      });
    },
  };
}

export async function productionStore(env) {
  if (!env.BLOB_READ_WRITE_TOKEN) throw new Error('STORAGE_UNAVAILABLE');
  return privateBlobStore({ sdk: await import('@vercel/blob'), token: env.BLOB_READ_WRITE_TOKEN });
}
