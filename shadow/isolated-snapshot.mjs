// Synthetic replay only. The eligibility state is supplied by the replay harness.
import {writeFile,rename,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {m30Handoff} from './playback.mjs';
export async function produce({directory,closeAt,symbols,source,alter}) {
 const result=await m30Handoff(closeAt,symbols,{source,alter});
 const snapshot={...result.state,synthetic:true};
 const temp=join(directory,'snapshot.tmp'),dest=join(directory,'snapshot.json');
 await writeFile(temp,JSON.stringify(snapshot),{mode:0o600,flag:'wx'});
 await rename(temp,dest);
 return {state:JSON.parse(await readFile(dest,'utf8')),handoff:result.handoff,queries:result.queries};
}
