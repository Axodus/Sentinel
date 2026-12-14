// One-shot protected projection. No store initialization or writes.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectPriorState} from './prior-state.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
const regular=(s,uid,mode)=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&
  s.uid===uid&&(s.mode&0o777)===mode;

export async function exportPreclose({stage,store,packageSha256,target,stageUid=0}) {
  if(!/^[a-f0-9]{64}$/.test(packageSha256)||!Number.isSafeInteger(target))
    throw Error('PRE_CLOSE_INPUT_INVALID');
  const owner=process.getuid();
  if(owner===0)throw Error('PRE_CLOSE_IDENTITY_INVALID');
  const [sd,dir]=await Promise.all([lstat(stage),lstat(store)]);
  if(!sd.isDirectory()||sd.isSymbolicLink()||sd.uid!==stageUid||(sd.mode&0o777)!==0o755||
     !dir.isDirectory()||dir.isSymbolicLink()||dir.uid!==owner||(dir.mode&0o777)!==0o700)
    throw Error('PRE_CLOSE_PATH_UNTRUSTED');
  const bindingPath=join(stage,'STAGE-BINDING.json');
  const manifestPath=join(stage,'MANIFEST.json');
  const [bs,ms]=await Promise.all([lstat(bindingPath),lstat(manifestPath)]);
  if(!regular(bs,stageUid,0o444)||!regular(ms,stageUid,0o444))
    throw Error('PRE_CLOSE_STAGE_UNTRUSTED');
  const binding=JSON.parse(await readFile(bindingPath,'utf8'));
  const manifest=await readFile(manifestPath);
  if(binding.packageSha256!==packageSha256||binding.manifestSha256!==sha(manifest))
    throw Error('PRE_CLOSE_STAGE_UNTRUSTED');
  const file=await open(join(store,'profile-watch-state.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const stat=await file.stat();
    if(!regular(stat,owner,0o600)||stat.size>8_000_000)
      throw Error('PRE_CLOSE_STATE_UNTRUSTED');
    const state=JSON.parse(await file.readFile('utf8'));
    if(state.schemaVersion!==1||state.source!=='BINANCE_USDM_PUBLIC_REST')
      throw Error('PRE_CLOSE_STATE_UNTRUSTED');
    return projectPriorState(state,target);
  } finally {await file.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const [stage,store,packageSha256,target]=process.argv.slice(2);
    if(process.argv.length!==6)throw Error('PRE_CLOSE_INPUT_INVALID');
    process.stdout.write(JSON.stringify(await exportPreclose({stage,store,packageSha256,
      target:Number(target)}))+'\n');
  } catch(error) {
    process.stderr.write((/^PRE_CLOSE_[A-Z_]+$/.test(error.message)?error.message:'PRE_CLOSE_UNAVAILABLE')+'\n');
    process.exitCode=2;
  }
}
