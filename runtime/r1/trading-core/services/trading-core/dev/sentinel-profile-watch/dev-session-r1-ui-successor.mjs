import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export const PRIVATE_RECEIPTS = '/var/lib/axodus/sentinel/profile-watch-dev-session-r1/receipts';
export const PUBLIC_MODEL = '/var/lib/axodus-public/sentinel-profile-watch-dev-r1/read-model.json';
const RECEIPT_NAME = /^[a-f0-9]{64}\.round\.json$/;
const fail = (code) => { throw new Error(code); };

async function directory(path, mode, owner, group = null) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== owner
    || (info.mode & 0o777) !== mode || (group !== null && info.gid !== group)
    || await realpath(path) !== path) fail('UI_PUBLICATION_DIRECTORY_UNTRUSTED');
}

export async function publishSanitizedReceipt({ receiptPath, readReceipt, project,
  privateDirectory = PRIVATE_RECEIPTS, publicModel = PUBLIC_MODEL, owner = process.getuid(),
  trustedPublicParent = false, publicGroup, recover = false }) {
  if (typeof readReceipt !== 'function' || typeof project !== 'function') fail('UI_PUBLICATION_DEPENDENCY_MISSING');
  if (!Number.isSafeInteger(publicGroup) || publicGroup < 0) fail('UI_PUBLICATION_READER_GROUP_INVALID');
  if (!recover && (dirname(receiptPath) !== privateDirectory || !RECEIPT_NAME.test(basename(receiptPath))
    || resolve(receiptPath) !== receiptPath)) fail('UI_PUBLICATION_RECEIPT_PATH_INVALID');
  await directory(privateDirectory, 0o700, owner);
  const trustedReceipt = (info) => info.isFile() && !info.isSymbolicLink() && info.uid === owner
    && info.nlink === 1 && (info.mode & 0o777) === 0o600;
  if (!recover && !trustedReceipt(await lstat(receiptPath))) fail('UI_PUBLICATION_RECEIPT_UNTRUSTED');
  const outputDirectory = dirname(publicModel);
  await directory(outputDirectory, 0o750, owner, publicGroup);
  if (!trustedPublicParent) {
    const parent = dirname(outputDirectory);
    await directory(parent, 0o755, 0);
  }
  let previousModel = null;
  try {
    const previous = await lstat(publicModel);
    if (!previous.isFile() || previous.isSymbolicLink() || previous.uid !== owner
      || previous.nlink !== 1 || previous.gid !== publicGroup
      || (previous.mode & 0o777) !== 0o640) fail('UI_PUBLICATION_TARGET_UNTRUSTED');
    const handle = await open(publicModel, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== previous.dev || opened.ino !== previous.ino
        || opened.uid !== owner || opened.gid !== publicGroup || (opened.mode & 0o777) !== 0o640
        || opened.nlink !== 1 || opened.size !== previous.size || opened.size > 1_000_000) {
        fail('UI_PUBLICATION_TARGET_UNTRUSTED');
      }
      previousModel = JSON.parse(await handle.readFile('utf8'));
    } finally { await handle.close(); }
  } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  if (recover && (previousModel?.lastRound?.terminalState !== 'INCONCLUSIVE'
    || previousModel.lastSuccessfulRound)) return null;
  const sourceReceipt = recover ? null : await readReceipt(receiptPath);
  const { projectReceiptForLivePublication } = await import('./sentinel-inconclusive-publication.mjs');
  let projected = recover ? previousModel : projectReceiptForLivePublication(sourceReceipt, project);
  const snapshot = (model) => model?.lastRound?.terminalState === 'COMPLETED' && Array.isArray(model.rows)
    ? {lastRound:model.lastRound, rows:model.rows, newCandidates:model.newCandidates ?? [],
      operationallyActionable:false} : null;
  if (projected.lastRound?.terminalState === 'INCONCLUSIVE') {
    let lastGood=snapshot(previousModel) ?? previousModel?.lastSuccessfulRound ?? null;
    if (!lastGood) {
      // Recovery reads matching, trusted receipt files only and publishes their sanitized projection.
      const names=(await readdir(privateDirectory)).filter(name=>RECEIPT_NAME.test(name));
      const recent=[];
      for (const name of names) {
        const path=join(privateDirectory,name);
        const info=await lstat(path).catch(()=>null);
        if(info&&trustedReceipt(info))recent.push({path,mtime:info.mtimeMs});
      }
      for (const {path} of recent.sort((a,b)=>b.mtime-a.mtime).slice(0,24)) {
        try {
          const candidate=await readReceipt(path);
          if(candidate.terminalState!=='COMPLETED'||!(candidate.closeAt<projected.lastRound.closeAt))continue;
          const next=snapshot(project(candidate));
          if(next&&(!lastGood||next.lastRound.closeAt>lastGood.lastRound.closeAt))lastGood=next;
        }catch{ /* unavailable historical receipts never promote live rows */ }
      }
    }
    if (lastGood?.lastRound.closeAt < projected.lastRound.closeAt) {
      projected.lastSuccessfulRound=lastGood;
      projected.lastGoodCloseAt=lastGood.lastRound.closeAt;
      const priorRows=lastGood.rows;
      if (projected.rows.length<priorRows.length) {
        const rows=new Map(projected.rows.map(row=>[row.symbol,row]));
        for (const row of priorRows) if (!rows.has(row.symbol)) rows.set(row.symbol,{symbol:row.symbol,profileId:'M30',
          state:'STALE',recordedState:'STALE',confirmations:0,softChecks:{},direction:null,reasons:['data:not-collected'],
          lastObservedAt:null,ticker24hChangePct:null,ticker24hObservedAt:null,skipped:true});
        projected.rows=[...rows.values()];
      }
    }
  }
  const history=new Map([...(previousModel?.history??[]),
    ...(projected.lastSuccessfulRound ? [{...projected.lastSuccessfulRound.lastRound,changes:[]}] : []),
    ...(projected.history??[])].map(round=>[round.closeAt,round]));
  projected.history=[...history.values()].sort((a,b)=>a.closeAt.localeCompare(b.closeAt)).slice(-100);
  if (recover && !projected.lastSuccessfulRound) return null;
  if (projected?.readModelVersion !== 1 || projected?.operationallyActionable !== false
    || projected?.mode !== 'RECORDED_R1M3') fail('UI_PUBLICATION_MODEL_INVALID');
  const bytes = Buffer.from(`${JSON.stringify(projected)}\n`);
  if (bytes.length > 1_000_000) fail('UI_PUBLICATION_MODEL_TOO_LARGE');
  const temporary = join(outputDirectory, `.read-model.${process.pid}.${Date.now()}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(bytes);
    await file.chown(owner, publicGroup);
    await file.chmod(0o640);
    await file.sync();
  } finally { await file.close(); }
  try { await rename(temporary, publicModel); }
  catch (error) { await (await import('node:fs/promises')).unlink(temporary); throw error; }
  const folder = await open(outputDirectory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await folder.sync(); } finally { await folder.close(); }
  return { readModelVersion: 1, publicModel };
}

export function withUiPublication(controller, publish) {
  if (typeof controller?.run !== 'function' || typeof controller?.preflight !== 'function'
    || typeof publish !== 'function') fail('UI_PUBLICATION_CONTROLLER_INVALID');
  return { preflight: () => controller.preflight(), async run() {
    const result = await controller.run();
    if (result.receiptPath) await publish(result.receiptPath);
    return { status: result.status, terminalState: result.terminalState ?? null,
      cursor: result.cursor ?? null, requests: result.requests ?? 0, receiptPath: null,
      receipt: result.receipt ? { evaluatedCount: result.receipt.evaluatedCount ?? null,
        universeCount: result.receipt.universeCount ?? null, closeAt: result.receipt.closeAt ?? null,
        failure: result.receipt.failure ?? null } : null };
  } };
}
