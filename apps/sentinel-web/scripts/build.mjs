import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const input = join(root, 'public');
const output = join(root, 'dist');
const manifest = JSON.parse(await readFile(join(root, 'asset-manifest.json'), 'utf-8'));
const assets = new Set(['favicon.png', 'Inter-OFL.txt', 'inter-roman-latin.woff2', 'sentinel-optical-unit.webp']);
for (const { name, sha256 } of manifest.assets) {
  if (!assets.delete(name) || createHash('sha256').update(await readFile(join(input, 'assets', name))).digest('hex') !== sha256) {
    throw new Error('VERIFIED_ASSET_MISMATCH');
  }
}
if (assets.size !== 0) throw new Error('VERIFIED_ASSET_MISSING');
await mkdir(join(output, 'assets'), { recursive: true });
for (const relative of ['index.html', 'sentinel.css', 'sentinel.mjs', ...manifest.assets.map(({ name }) => `assets/${name}`)]) {
  await copyFile(join(input, relative), join(output, relative));
}
console.log('SENTINEL_STATIC_BUILD_READY');
