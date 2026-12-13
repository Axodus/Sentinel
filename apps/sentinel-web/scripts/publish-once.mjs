import { pathToFileURL } from 'node:url';
import { readJson } from '../lib/json-body.mjs';
import { tokenValid } from '../lib/handlers.mjs';
import { projectLocalState, publicView } from '../lib/snapshot.mjs';

export const LOCAL_STATE = 'http://127.0.0.1:4177/api/state?profile=M30';
export const PUBLISH_ENDPOINT = 'https://sentinel.axod.us/api/publish';

export async function publishOnce({ token, transport = fetch, clock = Date.now } = {}) {
  if (!tokenValid(token)) throw new Error('PUBLISH_TOKEN_UNAVAILABLE');
  const local = await transport(LOCAL_STATE, {
    method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000),
  });
  if (local.status !== 200) throw new Error('LOCAL_STATE_UNAVAILABLE');
  const state = await readJson(local.body, 1_048_576);
  const now = clock();
  const snapshot = projectLocalState(state, now);
  if (publicView(snapshot, now).status === 'STALE') throw new Error('LOCAL_STATE_STALE');
  const result = await transport(PUBLISH_ENDPOINT, { method: 'POST',
    redirect: 'error', signal: AbortSignal.timeout(9000), headers: {
      'content-type': 'application/json', authorization: `Bearer ${token}`,
    }, body: JSON.stringify(snapshot) });
  if (result.status !== 200 && result.status !== 201) throw new Error('PUBLICATION_REJECTED');
  const body = await readJson(result.body, 512);
  if (body?.status !== (result.status === 201 ? 'PUBLISHED' : 'UNCHANGED')) throw new Error('PUBLICATION_UNCONFIRMED');
  return body.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.getuid?.() === 0) throw new Error('UNPRIVILEGED_IDENTITY_REQUIRED');
    console.log(await publishOnce({ token: process.env.SENTINEL_PUBLISH_TOKEN }));
  } catch {
    // Do not print credentials, private payloads, storage response details or stack traces.
    console.error('SENTINEL_PUBLICATION_BLOCKED');
    process.exitCode = 1;
  }
}
