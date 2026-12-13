import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { userInfo } from 'node:os';

export const PUBLIC_C06_DIRECTORY = '/var/lib/axodus/sentinel/dev-benchmark-c06';

export async function verifyPublicLedgerBoundaryForTest(directory, identity, stat = lstat) {
  if (typeof directory !== 'string' || !directory.startsWith('/') || directory.includes('//')
    || directory.split('/').some((part) => part === '.' || part === '..')
    || identity?.username !== 'ax-sentinel' || !Number.isSafeInteger(identity.uid)
    || identity.uid <= 0 || identity.uid !== identity.euid || identity.gid !== identity.egid) {
    throw new Error('PUBLIC_LEDGER_IDENTITY_OR_PATH_INVALID');
  }
  const parts = directory.split('/').slice(1);
  let current = '/';
  for (let index = 0; index <= parts.length; index++) {
    if (index) current += `${current === '/' ? '' : '/'}${parts[index - 1]}`;
    let state;
    try { state = await stat(current); } catch { throw new Error('PUBLIC_LEDGER_BOUNDARY_UNAVAILABLE'); }
    const final = index === parts.length;
    if (!state.isDirectory() || state.isSymbolicLink()
      || state.uid !== (final ? identity.uid : 0)
      || (final ? (state.mode & 0o777) !== 0o700 : (state.mode & 0o022) !== 0)) {
      throw new Error('PUBLIC_LEDGER_BOUNDARY_UNTRUSTED');
    }
  }
}

function createVerifiedPublicLedger(directory, identity, stat, now) {
  const ledger = createAuthorizationLedger(directory, now);
  return {
    async consume(authorizationId, runId) {
      await verifyPublicLedgerBoundaryForTest(directory, identity, stat);
      return ledger.consume(authorizationId, runId);
    },
    async audit() {
      await verifyPublicLedgerBoundaryForTest(directory, identity, stat);
      return ledger.audit();
    },
  };
}

export function createPublicAuthorizationLedger(now = Date.now) {
  const identity = { ...userInfo(), euid: process.geteuid(), egid: process.getegid() };
  return createVerifiedPublicLedger(PUBLIC_C06_DIRECTORY, identity, lstat, now);
}

export function createPublicAuthorizationLedgerForTest(directory, identity, stat, now = Date.now) {
  return createVerifiedPublicLedger(directory, identity, stat, now);
}

async function privateDirectory(directory) {
  if (typeof directory !== 'string' || !directory.startsWith('/')) throw new Error('LEDGER_ABSOLUTE_DIRECTORY_REQUIRED');
  const status = await lstat(directory).catch(() => { throw new Error('LEDGER_UNAVAILABLE'); });
  if (!status.isDirectory() || status.isSymbolicLink() || status.uid !== process.getuid() || (status.mode & 0o777) !== 0o700
    || await realpath(directory) !== directory) throw new Error('LEDGER_DIRECTORY_NOT_PRIVATE');
}

async function writeExclusive(path, value) {
  const handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value)}\n`);
    await handle.sync();
    const state = await handle.stat();
    if (!state.isFile() || state.isSymbolicLink() || state.uid !== process.getuid()
      || (state.mode & 0o777) !== 0o600 || state.nlink !== 1) throw new Error('LEDGER_RECORD_UNTRUSTED');
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory) {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function readRecord(path) {
  let status;
  try { status = await lstat(path); }
  catch (error) { return error?.code === 'ENOENT' ? { kind: 'MISSING' } : { kind: 'INVALID' }; }
  if (!status.isFile() || status.isSymbolicLink() || status.uid !== process.getuid() || (status.mode & 0o777) !== 0o600) {
    return { kind: 'INVALID' };
  }
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const actual = await handle.stat();
    if (!actual.isFile() || actual.uid !== process.getuid() || (actual.mode & 0o777) !== 0o600
      || actual.dev !== status.dev || actual.ino !== status.ino || actual.nlink !== 1
      || actual.size < 2 || actual.size > 4096) return { kind: 'INVALID' };
    return { kind: 'VALID', value: JSON.parse(await handle.readFile('utf8')) };
  } catch { return { kind: 'INVALID' }; }
  finally { await handle?.close(); }
}

export function createAuthorizationLedger(directory, now = Date.now,
  { writeExclusiveRecord = writeExclusive, syncDirectoryRecord = syncDirectory } = {}) {
  return {
    async consume(authorizationId, runId = authorizationId) {
      if (typeof authorizationId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(authorizationId)) {
        throw new Error('AUTHORIZATION_ID_INVALID');
      }
      if (typeof runId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId)) throw new Error('RUN_ID_INVALID');
      await privateDirectory(directory);
      const digest = createHash('sha256').update(authorizationId).digest('hex');
      const path = join(directory, `${digest}.consumed.json`);
      try {
        await writeExclusiveRecord(path, { schema: 1, authorizationId, runId, state: 'CONSUMED', consumedAt: now() });
        await syncDirectoryRecord(directory);
      } catch (error) {
        if (error?.code === 'EEXIST') throw new Error('AUTHORIZATION_ALREADY_CONSUMED');
        throw new Error(`LEDGER_CONSUMPTION_FAILED:${error?.code ?? String(error)}`);
      }
      let finished = false;
      return {
        async finish(status) {
          if (finished) throw new Error('LEDGER_RESULT_ALREADY_WRITTEN');
          await privateDirectory(directory);
          await writeExclusiveRecord(join(directory, `${digest}.result.json`), { schema: 1, authorizationId, runId, status, finishedAt: now() });
          await syncDirectoryRecord(directory);
          finished = true;
        },
      };
    },
    async audit(authorizationIds) {
      await privateDirectory(directory);
      if (authorizationIds !== undefined && (!Array.isArray(authorizationIds) || authorizationIds.length > 32 ||
        authorizationIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)))) {
        throw new Error('LEDGER_AUDIT_SCOPE_INVALID');
      }
      const scoped = authorizationIds !== undefined;
      const allNames = scoped ? [...new Set(authorizationIds)].map(id =>
        createHash('sha256').update(id).digest('hex')+'.consumed.json') : await readdir(directory);
      if (allNames.some((name) => !/^[a-f0-9]{64}\.(consumed|result)\.json$/.test(name))) throw new Error('LEDGER_UNEXPECTED_CONTENT');
      const names = allNames.filter((name) => name.endsWith('.consumed.json')).sort();
      if (allNames.some((name) => name.endsWith('.result.json') && !allNames.includes(name.replace('.result.json', '.consumed.json')))) {
        throw new Error('LEDGER_ORPHAN_RESULT');
      }
      return (await Promise.all(names.map(async (name) => {
        const digest = name.slice(0, -'.consumed.json'.length);
        const consumed = await readRecord(join(directory, name));
        const result = await readRecord(join(directory, `${digest}.result.json`));
        if (scoped && consumed.kind === 'MISSING' && result.kind === 'MISSING') return null;
        const identity = consumed.value?.authorizationId;
        const runId = consumed.value?.runId;
        const consumedValid = consumed.kind === 'VALID' && consumed.value?.schema === 1
          && consumed.value?.state === 'CONSUMED' && Number.isFinite(consumed.value?.consumedAt)
          && typeof runId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId)
          && typeof identity === 'string' && createHash('sha256').update(identity).digest('hex') === digest;
        const resultValid = result.kind === 'MISSING' || (result.kind === 'VALID' && result.value?.schema === 1
          && result.value?.authorizationId === identity && result.value?.runId === runId
          && typeof result.value?.status === 'string'
          && Number.isFinite(result.value?.finishedAt));
        return { digest, authorizationId: consumedValid ? identity : null, runId: consumedValid ? runId : null,
          state: !consumedValid || !resultValid ? 'LEDGER_RECORD_INVALID'
            : result.kind === 'MISSING' ? 'INTERRUPTED_OR_UNFINALIZED' : result.value.status };
      }))).filter(Boolean);
    },
  };
}
