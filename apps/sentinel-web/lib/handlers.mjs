import { createHash, timingSafeEqual } from 'node:crypto';
import { productionStore } from './blob-store.mjs';
import { readJson } from './json-body.mjs';
import { MAX_SNAPSHOT_BYTES, publicView, validateSnapshot } from './snapshot.mjs';

const hash = value => createHash('sha256').update(value).digest();
export const tokenValid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(value);

function respond(status, value, headers = {}) {
  return Response.json(value, { status, headers: { 'cache-control': 'private, no-store, max-age=0',
    'vercel-cdn-cache-control': 'no-store', 'cdn-cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...headers } });
}

const unavailable = reason => respond(503, { version: 1, status: 'UNAVAILABLE', snapshot: null, reason });

export function createHandlers({ env = process.env, openStore = productionStore, clock = Date.now } = {}) {
  const enabled = () => env.SENTINEL_PUBLIC_FEED_ENABLED === '1';
  return {
    async state(request) {
      if (request.method !== 'GET') return respond(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'GET' });
      if (!enabled()) return unavailable('FEED_DISABLED');
      try {
        const stored = await (await openStore(env)).read();
        if (stored === null) return unavailable('NO_SNAPSHOT');
        const now = clock();
        return respond(200, publicView(validateSnapshot(stored.snapshot, now), now));
      } catch {
        return unavailable('STORAGE_UNAVAILABLE');
      }
    },
    async publish(request) {
      if (request.method !== 'POST') return respond(405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'POST' });
      const token = env.SENTINEL_PUBLISH_TOKEN;
      if (!enabled() || !tokenValid(token)) return unavailable('PUBLISHING_DISABLED');
      const authorization = request.headers.get('authorization') ?? '';
      if (request.headers.has('origin') || !/^Bearer [A-Za-z0-9_-]{43,128}$/.test(authorization)
        || !timingSafeEqual(hash(authorization.slice(7)), hash(token))) return respond(401, { error: 'UNAUTHORIZED' });
      const type = request.headers.get('content-type') ?? '';
      if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(type)) return respond(415, { error: 'JSON_REQUIRED' });
      const length = request.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_SNAPSHOT_BYTES)) {
        return respond(413, { error: 'BODY_TOO_LARGE' });
      }
      const now = clock();
      let snapshot;
      try {
        snapshot = validateSnapshot(await readJson(request.body, MAX_SNAPSHOT_BYTES), now);
      } catch (error) {
        const oversized = error?.message === 'BODY_TOO_LARGE';
        return respond(oversized ? 413 : 400, { error: oversized ? 'BODY_TOO_LARGE' : 'SNAPSHOT_INVALID' });
      }
      const view = publicView(snapshot, now);
      if (view.status === 'STALE' || now - Date.parse(snapshot.finishedAt) > 32 * 60_000) {
        return respond(409, { error: 'SNAPSHOT_STALE' });
      }
      try {
        const store = await openStore(env);
        const existing = await store.read();
        if (existing !== null) {
          const previous = validateSnapshot(existing.snapshot, now);
          if (JSON.stringify(previous) === JSON.stringify(snapshot)) return respond(200, { status: 'UNCHANGED' });
          if (snapshot.closeAt < previous.closeAt || snapshot.finishedAt <= previous.finishedAt) {
            return respond(409, { error: 'SNAPSHOT_OUT_OF_ORDER' });
          }
          if (typeof existing.etag !== 'string' || !existing.etag) throw new Error('STORAGE_UNAVAILABLE');
        }
        await store.write(snapshot, existing?.etag ?? null);
        return respond(201, { status: 'PUBLISHED' });
      } catch {
        // A failed compare-and-swap or provider error must never lead to a blind retry.
        return unavailable('STORAGE_UNAVAILABLE');
      }
    },
  };
}
