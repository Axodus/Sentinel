import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { readProtectedJsonForTest, ADMINISTRATIVE_GRANT_PATH } from '../../scripts/asset-selection-administrative-grant.mjs';

const STAGE = '/opt/axodus/sentinel-profile-watch-manual-r1m3';

export const readR1Grant = () => readProtectedJsonForTest(ADMINISTRATIVE_GRANT_PATH, 0);
export const readR1StageBinding = () => readProtectedJsonForTest(`${STAGE}/STAGE-BINDING.json`, 0);

export async function readR1ManifestBytes() {
  const path = `${STAGE}/MANIFEST.json`;
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== 0
    || (before.mode & 0o777) !== 0o444 || before.nlink !== 1
    || before.size < 2 || before.size > 100_000) throw new Error('R1_MANIFEST_UNTRUSTED');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await file.stat();
    if (!actual.isFile() || actual.uid !== 0 || (actual.mode & 0o777) !== 0o444
      || actual.nlink !== 1 || actual.dev !== before.dev || actual.ino !== before.ino
      || actual.size !== before.size) throw new Error('R1_MANIFEST_CHANGED');
    const bytes = await file.readFile();
    const after = await file.stat();
    if (bytes.length !== before.size || after.size !== before.size
      || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new Error('R1_MANIFEST_CHANGED');
    }
    return bytes;
  } finally { await file.close(); }
}
