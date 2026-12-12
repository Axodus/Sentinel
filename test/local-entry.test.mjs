import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';

const entry = new URL('../app/start-local.mjs', import.meta.url);

test('local entry serves the dashboard and advances only synthetic M30 analysis', { timeout: 8_000 }, async t => {
  const child = spawn(process.execPath, [entry.pathname, '--port', '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const done = once(child, 'exit');
  t.after(async () => {
    child.kill('SIGTERM');
    await done;
  });
  const output = createInterface({ input: child.stdout });
  const [line] = await once(output, 'line');
  const [, base] = /^SENTINEL_OFFLINE_READY (http:\/\/127\.0\.0\.1:\d+)\/app source=FIXED_SYNTHETIC$/.exec(line) ?? [];
  assert.ok(base);
  const get = path => fetch(base + path, { redirect: 'error' });
  const view = '/api/state?profile=M30';
  const html = await (await get('/app')).text();
  assert.match(html, /<html lang="en"/);
  assert.match(html, /Run Analysis/);
  assert.match(html, /Compass · M5 Trend Continuation/);
  assert.match(html, /DEV replay with fixed synthetic data/);
  assert.equal((await get('/assets/sentinel-optical-unit.webp')).status, 200);
  const initial = await (await get(view)).json();
  assert.equal(initial.source, 'FIXED_SYNTHETIC');
  assert.equal(initial.cursor, 0);
  const csrf = /[a-f0-9]{64}/.exec(html)?.[0];
  assert.ok(csrf);
  const post = origin => fetch(base + '/api/refresh?profile=M30', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-sentinel-csrf': csrf },
  });
  assert.equal((await post('https://untrusted.invalid')).status, 403);
  assert.equal((await (await get(view)).json()).cursor, 0);
  const first = await (await post(base)).json();
  const second = await (await post(base)).json();
  const third = await (await post(base)).json();
  const exhausted = await (await post(base)).json();
  assert.deepEqual([first, second, third].map(result => result.state.cursor), [1, 2, 3]);
  const pair = result => result.state.rows.find(row => row.symbol === 'PERSISTUSDT');
  assert.equal(pair(first).state, 'WATCH');
  assert.equal(pair(second).state, 'ELIGIBLE');
  assert.equal(pair(third).state, 'ELIGIBLE');
  assert.equal(exhausted.cycle, 'NO_NEW_OBSERVATION');
  assert.equal(exhausted.state.cursor, 3);

  const compass = await (await get('/api/compass?profile=M30')).json();
  assert.equal(compass.modelVersion, 'COMPASS_M5_TREND_V0_2');
  assert.equal(compass.status, 'NO_VALID_SENTINEL_SNAPSHOT');
  assert.deepEqual(compass.results, []);
  assert.equal((await get('/api/order')).status, 404);
});
