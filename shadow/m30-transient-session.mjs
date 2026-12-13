// Supervisable one-close session. Socket and comparison are injected; no ambient network access.
import {M30,finalFrame} from './bars.mjs';
export async function runTransientSession({runner,target,clock=Date.now,frames,compare,report=()=>{}}){
 if(!runner?.receive||!runner?.run||!Number.isSafeInteger(target)||target%M30||!frames?.[Symbol.asyncIterator]||typeof compare!=='function')throw Error('TRANSIENT_SESSION_INVALID');
 let received=0,accepted=0;
 for await(const raw of frames){
  received++;
  try{const parsed=finalFrame(raw,clock(),M30);if(Date.parse(parsed.bar.closeAt)!==target)continue;
   if(runner.receive(raw))accepted++;
  }catch{/* Invalid frames are not evidence. */}
 }
 if(!accepted||clock()<target)throw Error('TRANSIENT_M30_EVIDENCE_MISSING');
 const snapshot=await runner.run(target);
 if(snapshot.closeAt!==new Date(target).toISOString())throw Error('TRANSIENT_SNAPSHOT_CUTOFF_MISMATCH');
 if (!['SUCCESS_WITH_CANDIDATES','SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(snapshot.result?.status))
  throw Error('TRANSIENT_SHADOW_COLLECTION_FAILED');
 const comparison=await compare(snapshot);
 const result={event:'SHADOW_PRODUCER_FINISHED',source:'ISOLATED_M30_SHADOW',closeAt:snapshot.closeAt,
  received,accepted,latencyMs:snapshot.latencyMs,comparison};
 report(result);return result;
}
