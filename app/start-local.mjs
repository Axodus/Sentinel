import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startProfileWatchServer } from '../runtime/r1/trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs';

const args = process.argv.slice(2);
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--port' || !/^\d{1,5}$/.test(args[1])
  || Number(args[1]) > 65_535)) {
  console.error('Usage: npm start -- [--port PORT]');
  process.exit(2);
}

const port = args.length === 0 ? 4181 : Number(args[1]);
const stateDirectory = await mkdtemp(join(tmpdir(), 'axodus-sentinel-offline-'));
const fixturePath = fileURLToPath(new URL('../fixtures/m30-synthetic.json', import.meta.url));
let app;
try {
  app = await startProfileWatchServer({
    stateDirectory, fixturePath, port, clock: () => Date.parse('2026-01-01T13:00:00.000Z'),
  });
} catch (error) {
  await rm(stateDirectory, { recursive: true });
  throw error;
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try { await app.close(); }
  finally { await rm(stateDirectory, { recursive: true }); }
}

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
console.log(`SENTINEL_OFFLINE_READY ${app.address}/app source=FIXED_SYNTHETIC`);
