import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PATHNAME, privateBlobStore } from '../lib/blob-store.mjs';
import { createHandlers } from '../lib/handlers.mjs';
import { projectLocalState, validateSnapshot } from '../lib/snapshot.mjs';
import { LOCAL_STATE, PUBLISH_ENDPOINT, publishOnce } from '../scripts/publish-once.mjs';
import stateDefault from '../api/state.mjs';
import publishDefault from '../api/publish.mjs';

const NOW = Date.parse('2026-01-02T10:03:00.000Z');
const TOKEN = 'fixture-' + 'a'.repeat(43);
const BLOB_TOKEN = 'synthetic-blob-fixture';
const config = { SENTINEL_PUBLIC_FEED_ENABLED: '1', SENTINEL_PUBLISH_TOKEN: TOKEN };
const CLOSE = '2026-01-02T10:00:00.000Z';

function localState() {
  return {
    mode: 'LIVE_DEV_PUBLIC', profileId: 'M30', readModelVersion: 1, source: 'BINANCE_USDM_PUBLIC_REST',
    operationallyActionable: false, preflight: { status: 'PASS' }, health: 'PARTIAL_OR_STALE',
    lastRound: { closeAt: CLOSE, finishedAt: '2026-01-02T10:02:00.000Z',
      collectedAt: '2026-01-02T10:01:50.000Z', terminalState: 'COMPLETED', evaluatedCount: 2, universeCount: 4,
      status: 'SUCCESS_WITH_CANDIDATES', runId: 'fixture-run-not-for-output' },
    rows: [
      {symbol: 'FICTION1USDT', state: 'WATCH', skipped: false, lastObservedAt: CLOSE, reason: 'fixture-private'},
      {symbol: 'FICTION2USDT', state: 'ELIGIBLE', skipped: false, lastObservedAt: CLOSE, direction: 'LONG'},
      {symbol: 'FICTION3USDT', state: 'STALE', skipped: true, lastObservedAt: null},
      {symbol: 'FICTION4USDT', state: 'ELIGIBLE', skipped: true, lastObservedAt: CLOSE},
    ],
    lastSuccessfulRound: { rows: [{ symbol: 'DO_NOT_EXPORT' }] },
    watchdog: { enabled: true }, receiptPath: 'fixture-private-path',
  };
}

function blobFixture() {
  let data = null;
  let etag = null;
  let writes = 0;
  const sdk = {
    async get(path, opts) {
      assert.equal(path, PATHNAME);
      assert.equal(opts.access, 'private');
      assert.equal(opts.token, BLOB_TOKEN);
      assert.equal(opts.useCache, false);
      if (data === null) return null;
      return { statusCode: 200, blob: { pathname: path, etag },
        stream: new Response(data).body };
    },
    async put(path, input, opts) {
      assert.equal(path, PATHNAME);
      assert.equal(opts.access, 'private');
      assert.equal(opts.token, BLOB_TOKEN);
      assert.equal(opts.addRandomSuffix, false);
      if (etag === null) assert.equal(opts.allowOverwrite, false);
      else assert.equal(opts.ifMatch, etag, 'provider compare-and-swap protects the latest object');
      writes++;
      etag = `"fixture-${writes}"`;
      data = input;
    },
  };
  return { store: privateBlobStore({ sdk, token: BLOB_TOKEN }), writes: () => writes };
}

function publishRequest(body, extras = {}) {
  return new Request(PUBLISH_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...extras },
    body,
  });
}

test('project only the allowlist from a completed local round', () => {
  const result = projectLocalState(localState(), NOW);
  assert.deepEqual(result.rows, [{symbol: 'FICTION1USDT', state: 'WATCH'}, {symbol: 'FICTION2USDT', state: 'ELIGIBLE'}]);
  assert.deepEqual(result.coverage, {evaluated: 2, universe: 4});
  assert.doesNotMatch(JSON.stringify(result), /fixture-private|fixture-run|DO_NOT_EXPORT|direction|watchdog|FICTION3|FICTION4/);
  assert.throws(() => projectLocalState({...localState(), preflight: {status: 'BLOCKED'}}, NOW), /SNAPSHOT_INVALID/);
  assert.throws(() => projectLocalState({...localState(), mode: 'RECORDED_R1M3'}, NOW), /SNAPSHOT_INVALID/);
  assert.throws(() => validateSnapshot({...result, observedAt: '2026-01-02T10:10:00.000Z'}, NOW), /SNAPSHOT_INVALID/);
  assert.throws(() => validateSnapshot({...result, rows: [result.rows[0], result.rows[0]]}, NOW), /SNAPSHOT_INVALID/);
});

test('publisher authenticates, bounds input, refuses extra fields and blocks writes on missing credentials', async () => {
  let calls = 0;
  const handlers = createHandlers({env: config, clock: () => NOW, openStore: async () => { calls++; throw new Error('blocked'); }});
  const data = projectLocalState(localState(), NOW);
  const body = JSON.stringify(data);
  assert.equal((await handlers.publish(publishRequest(body, {authorization: 'Bearer bad'}))).status, 401);
  assert.equal((await handlers.publish(publishRequest(body, {origin: 'https://sentinel.axod.us'}))).status, 401);
  assert.equal((await handlers.publish(publishRequest(body, {'content-type': 'text/plain'}))).status, 415);
  assert.equal((await handlers.publish(publishRequest('{oops'))).status, 400);
  assert.equal((await handlers.publish(publishRequest(JSON.stringify({...data, metadata: 'extra'})))).status, 400);
  assert.equal((await handlers.publish(publishRequest(' '.repeat(70_000)))).status, 413);
  assert.equal((await handlers.publish(publishRequest(body, {'content-length': '70000'}))).status, 413);
  assert.equal((await handlers.state(new Request('https://sentinel.axod.us/api/state', {method: 'POST'}))).status, 405);
  assert.equal(calls, 0);
  const closed = createHandlers({ env: { SENTINEL_PUBLIC_FEED_ENABLED: '1' }, clock: () => NOW });
  const noStore = await closed.state(new Request('https://sentinel.axod.us/api/state'));
  assert.equal(noStore.status, 503);
  assert.equal((await noStore.json()).snapshot, null);
  assert.match(noStore.headers.get('cache-control'), /no-store/);
  assert.equal((await closed.publish(publishRequest(body))).status, 503);
  assert.equal(typeof stateDefault.fetch, 'function');
  assert.equal(typeof publishDefault.fetch, 'function');
});

test('same-origin HTTP service shows completed, stale and inconclusive states through the Blob contract', async t => {
  let now = NOW;
  const blob = blobFixture();
  const handlers = createHandlers({ env: config, clock: () => now, openStore: async () => blob.store });
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const route = new URL(request.url, 'http://127.0.0.1').pathname;
    const req = new Request(`http://127.0.0.1${request.url}`, {
      method: request.method, headers: request.headers,
      ...(request.method === 'GET' ? {} : { body: Buffer.concat(chunks) }),
    });
    let output;
    if (route === '/api/state') output = await handlers.state(req);
    else if (route === '/api/publish') output = await handlers.publish(req);
    else if (route === '/') output = new Response(await readFile(new URL('../public/index.html', import.meta.url)));
    else output = new Response('Not found', {status: 404});
    response.writeHead(output.status, Object.fromEntries(output.headers));
    response.end(Buffer.from(await output.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(root)).text();
  assert.match(html, /Read-only observations/);
  assert.doesNotMatch(html, /Run Analysis|Auto M30|name=.sentinel-csrf/);
  assert.equal((await fetch(root + '/api/refresh', {method:'POST'})).status, 404);
  assert.equal((await fetch(root + '/api/watchdog', {method:'POST'})).status, 404);
  const read = () => fetch(root + '/api/state');
  assert.equal((await read()).status, 503);
  const local = localState();
  const transport = async (url, init) => {
    if (url === LOCAL_STATE) {
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers, undefined);
      return Response.json(local);
    }
    assert.equal(url, PUBLISH_ENDPOINT);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.doesNotMatch(init.body, /fixture-private|fixture-run|DO_NOT_EXPORT|watchdog|direction/);
    return fetch(root + '/api/publish', init);
  };
  assert.equal(await publishOnce({token:TOKEN, transport, clock: () => now}), 'PUBLISHED');
  assert.equal(await publishOnce({token:TOKEN, transport, clock: () => now}), 'UNCHANGED');
  let result = await read();
  assert.equal(result.status, 200);
  assert.match(result.headers.get('cache-control'), /no-store/);
  assert.equal(result.headers.get('vercel-cdn-cache-control'), 'no-store');
  assert.equal(result.headers.get('access-control-allow-origin'), null);
  const current = await result.json();
  assert.equal(current.status, 'CURRENT');
  assert.equal(current.snapshot.rows.length, 2);
  assert.equal(blob.writes(), 1);
  now = Date.parse('2026-01-02T10:32:00.000Z');
  result = await (await read()).json();
  assert.equal(result.status, 'STALE');
  assert.deepEqual(result.snapshot.rows, []);
  await assert.rejects(publishOnce({token:TOKEN, transport, clock: () => now}), /LOCAL_STATE_STALE/);
  Object.assign(local.lastRound, { terminalState: 'INCONCLUSIVE', status: 'COLLECTION_FAILURE',
    closeAt: '2026-01-02T10:30:00.000Z', finishedAt: '2026-01-02T10:31:55.000Z', collectedAt: null, evaluatedCount: 0 });
  assert.equal(await publishOnce({token:TOKEN, transport, clock: () => now}), 'PUBLISHED');
  result = await (await read()).json();
  assert.equal(result.status, 'UNAVAILABLE');
  assert.deepEqual(result.snapshot.rows, []);
  assert.equal((await handlers.publish(publishRequest(JSON.stringify(current.snapshot)))).status, 409);
  assert.equal(blob.writes(), 2);
});

test('bad store result stays unavailable and conditional write failure has no blind retry', async () => {
  let writes = 0;
  const incoming = projectLocalState(localState(), NOW);
  const old = {...incoming, finishedAt: '2026-01-02T10:01:55.000Z'};
  const conflict = createHandlers({env: config, clock: () => NOW, openStore: async () => ({
    async read() { return { snapshot: old, etag: '"old"' }; },
    async write(snapshot, etag) { writes++; assert.equal(etag, '"old"'); throw new Error('fixture 412'); },
  })});
  assert.equal((await conflict.publish(publishRequest(JSON.stringify(incoming)))).status, 503);
  assert.equal(writes, 1);
  const malformed = createHandlers({env: config, clock: () => NOW,
    openStore: async () => ({read: async () => ({snapshot: {...old, extra: 1}})})});
  const view = await malformed.state(new Request('https://sentinel.axod.us/api/state'));
  assert.equal(view.status, 503);
  assert.equal((await view.json()).snapshot, null);
  await assert.rejects(publishOnce({token:'short', transport: () => assert.fail('must not call transport')}), /TOKEN_UNAVAILABLE/);
});

test('browser entry renders stale and unavailable without retaining data or sending a POST', async () => {
  const source = await readFile(new URL('../public/sentinel.mjs', import.meta.url), 'utf-8');
  function element() {
    return { dataset: {}, children: [], append(...nodes) { this.children.push(...nodes); },
      replaceChildren() { this.children.length = 0; }, get childElementCount() { return this.children.length; } };
  }
  const elements = new Map();
  const get = id => elements.get(id) ?? elements.set(id, element()).get(id);
  const snapshot = projectLocalState(localState(), NOW);
  let view = {status: 'CURRENT', snapshot, expiresAt: '2026-01-02T10:30:00.000Z'};
  let refresh;
  let expired;
  runInNewContext(source, { document: {getElementById: get, createElement: element, addEventListener() {} },
    fetch: async (url, options) => {
      assert.equal(url, '/api/state');
      assert.equal(options.method, 'GET');
      assert.equal(options.credentials, 'omit');
      return Response.json(view);
    },
    Date: class extends Date { static now() { return NOW; } },
    AbortSignal, clearTimeout() {}, setTimeout(fn) { expired = fn; }, setInterval(fn) { refresh = fn; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('status').dataset.status, 'CURRENT');
  assert.equal(get('rows').childElementCount, 2);
  expired();
  assert.equal(get('status').dataset.status, 'STALE');
  assert.equal(get('rows').childElementCount, 0);
  view = {status: 'UNAVAILABLE', snapshot: null};
  await refresh();
  assert.equal(get('status').dataset.status, 'UNAVAILABLE');
  assert.equal(get('safe-table').hidden, true);
});
