import {readFile,open,rename,realpath,stat,mkdir,link as linkFile,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createLoadingProgress} from './loading.mjs';
import {evaluateM30,verifyCalibration,M30,WINDOW} from './selection.mjs';

const revision='AXODUS-SENTINEL-V3-REQ-01-REV03';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const iso = t => new Date(t).toISOString();
const symbolOk = value => /^[A-Z0-9]{1,20}USDT$/.test(value);

// Reuse the sealed normal API/server, watchdog and candle cache. All I/O to
// Binance remains behind the caller's authorized socket and metered REST adapter.
export async function startV3({runtime, directory, instruments, calibration, arrivalMs,
  connectMarket, meteredHistory, compassWorker=null, compassM5=null, guardRound=async()=>true, onActivity=async()=>{}, clock=Date.now, onTiming=()=>{}, onRepair=()=>{}, telemetryAvailable=()=>true, batchTimers={set:setTimeout,clear:clearTimeout}, bootstrapOnStart=false, archiveRounds=false, liveSource='BINANCE_USDM_PUBLIC_REST', port=0}) {
  verifyCalibration(calibration);
  if (!Number.isSafeInteger(arrivalMs)||arrivalMs<1||arrivalMs>180000 ||
      typeof connectMarket!=='function' || typeof meteredHistory!=='function' ||
      !Array.isArray(instruments)||!instruments.length ||
      instruments.some(row=>!symbolOk(row.symbol)||typeof row.supported!=='boolean') ||
      new Set(instruments.map(row=>row.symbol)).size!==instruments.length)
    throw Error('V3_CONFIGURATION_INVALID');
  const profile=join(runtime,'trading-core/services/trading-core/dev/sentinel-profile-watch');
  const [{startProfileWatchServer},{ProfileWatchStore},{M30CloseWatchdog},{barCache,finalFrame,windowOK}]=await Promise.all(
    ['server.mjs','profile-watch.mjs','m30-close-watchdog.mjs','shadow/bars.mjs'].map(file=>import(join(profile,file))));
  if (await realpath(directory)!==directory || ((await stat(directory)).mode&0o777)!==0o700)
    throw Error('V3_SCRATCH_UNTRUSTED');
  const cache=await barCache(join(directory,'bars'),clock,'LIVE_PUBLIC_SHADOW');
  const windows=new Map(), supported=new Set(instruments.filter(row=>row.supported).map(row=>row.symbol));
  const universeIdentity=instruments.map(({symbol,supported})=>[symbol,supported]).sort(([a],[b])=>a.localeCompare(b));
  const universeSha256=digest(universeIdentity);
  const discovery=new Set(instruments.filter(row=>row.discoveryCandidate===true).map(row=>row.symbol));
  const model=join(directory,'rev03-scheduled.json');
  const manualModel=join(directory,'rev03-manual.json');
  let latestManual=null;
  let summaries=[];
  const archive=join(directory,'rounds');
  if(archiveRounds)await mkdir(archive,{mode:0o700,recursive:true});
  let lastCompleteRound=null, closeRepairTimer;
  const progress=createLoadingProgress({supported,windows,clock,arrivalMs,available:telemetryAvailable});
  let lastPublishedClose=0, timer, scheduledRound, repairTimer, progressTimer, queuedRepair, nextRepairAt=0, stopped=false, active=false, link, app, repairActive=false;
  const writes=new Map(), shortAt=new Map(), lastComplete=new Map(), attemptedAt=new Map();
  let repairOrder=0, lastRepairStop=null, retryAt=0;
  let batch=null, batchTimer=null, batchPumping=false, repairJob=null;
  const budgetCodes=new Set(['V3_REPAIR_QUOTA','V3_REPAIR_EXCHANGE_BACKOFF',
    'SHARED_METER_BUDGET_EXHAUSTED','SHARED_METER_BACKOFF','SHARED_METER_LOCK_TIMEOUT']);
  const pageStats=()=>meteredHistory.stats?.()??{attempted:0,received:0,maxConcurrency:0};
  async function persist(symbol,rows) {
    const previous=writes.get(symbol)??Promise.resolve();
    const job=previous.catch(()=>{}).then(()=>cache.save(symbol,M30,rows));
    writes.set(symbol,job);
    try { await job; } finally { if(writes.get(symbol)===job)writes.delete(symbol); }
  }
  try {
    const prior=JSON.parse(await readFile(model,'utf8'));
    lastPublishedClose=Date.parse(prior.lastRound.closeAt);
    summaries=prior.history??[];
    lastCompleteRound=prior.coverage?.missing===0 ? prior : prior.lastSuccessfulRound??null;
    if(prior.parameterRevision!==revision || prior.universeSha256!==universeSha256 || prior.snapshotVersion!==3 || !Number.isSafeInteger(lastPublishedClose)||lastPublishedClose%M30||
       lastPublishedClose>clock())throw Error('V3_SNAPSHOT_INVALID');
  } catch(error) {if(error.code!=='ENOENT')throw error;}
  try {
    const prior=JSON.parse(await readFile(manualModel,'utf8'));
    if(prior.parameterRevision!==revision || prior.universeSha256!==universeSha256 || prior.trigger!=='MANUAL'||prior.snapshotVersion!==3||prior.operationallyActionable!==false||
       !/^[a-f0-9]{64}$/.test(prior.evidenceSha256)||!Array.isArray(prior.rows))
      throw Error('V3_MANUAL_SNAPSHOT_INVALID');
    latestManual=prior;
  } catch(error){if(error.code!=='ENOENT')throw error;}
  for(const symbol of supported) {
    const rows=await cache.load(symbol,M30);
    if(rows.length){windows.set(symbol,rows);lastComplete.set(symbol,rows);progress.noteWindow(symbol,rows);}
  }
  progress.update();
  async function writeSnapshot(snapshot, target=model) {
    const temp=join(directory,randomUUID()+'.tmp');
    const fd=await open(temp,'wx',0o600);
    try {await fd.writeFile(JSON.stringify(snapshot));await fd.sync();}
    finally {await fd.close();}
    await rename(temp,target);
    const parent=await open(directory,'r');
    try {await parent.sync();} finally {await parent.close();}
  }
  const closeNow=()=>Math.floor(clock()/M30)*M30;
  function buildSnapshot(close,observedAt,captured,trigger) {
    const rows=instruments.map(({symbol,supported})=>{
      const selected=evaluateM30({symbol,supported,bars:captured.get(symbol),close,observedAt,calibration});
      return {...selected,lastObservedAt:selected.state==='STALE'?null:iso(close),skipped:selected.state==='STALE',
        recordedState:selected.state,selectionStage:selected.state,confirmations:0,
        ticker24hChangePct:selected.change24hPct,ticker24hObservedAt:selected.change24hPct===null?null:iso(close)};
    }).sort((a,b)=>
      Math.abs(b.change24hPct??0)-Math.abs(a.change24hPct??0)||a.symbol.localeCompare(b.symbol));
    const evaluated=rows.filter(row=>supported.has(row.symbol)&&row.state!=='STALE').length;
    const coverage={supported:supported.size,evaluated,missing:supported.size-evaluated};
    const finishedAt=iso(clock());
    const evidence=rows.filter(row=>row.state!=='STALE'&&supported.has(row.symbol))
      .sort((a,b)=>a.symbol.localeCompare(b.symbol))
      .map(row=>[row.symbol,captured.get(row.symbol).map(bar=>
        [bar.closeAt,bar.availableAt,bar.open,bar.high,bar.low,bar.close,bar.quoteVolume])]);
    const evidenceSha256=digest([revision,close,universeSha256,evidence]);
    const snapshot={snapshotVersion:3,readModelVersion:1,mode:'RECORDED_R1M3',
      source:'RECORDED_BINANCE_USDM_PUBLIC',operationallyActionable:false,profileId:'M30',
      asOfAt:finishedAt,availableAt:finishedAt,validUntil:iso(close+M30),
      universeSha256,evidenceSha256,snapshotId:digest([trigger,evidenceSha256]),
      health:coverage.missing?'PARTIAL_OR_STALE':'VALID_DATA',
      parameterRevision:revision,
      marketEvidenceSource:'M30_CLOSED_KLINES_WS_WITH_METERED_REPAIR',calibration,coverage,rows,history:[],newCandidates:[],
      lastRound:{trigger,closeAt:iso(close),collectedAt:iso(observedAt),finishedAt,terminalState:coverage.missing?'INCONCLUSIVE':'COMPLETED',
        status:coverage.missing?'INSUFFICIENT_OR_STALE_DATA':rows.some(row=>row.state==='ELIGIBLE')?'SUCCESS_WITH_CANDIDATES':'SUCCESS_NO_ELIGIBLE_CANDIDATES',
        evaluatedCount:evaluated,universeCount:supported.size}};
    return snapshot;
  }

  async function runManual(requestAt, scheduledBusy) {
    if(active||stopped)throw Error('ANALYSIS_ALREADY_RUNNING');
    active=true;
    try {
      const close=Math.floor(requestAt/M30)*M30;
      // Any concurrent cache repair replaces its array. Capturing the references
      // before authorization completes fixes the inputs at request time.
      const captured=new Map(windows);
      if(await scheduledBusy())throw Error('ANALYSIS_ALREADY_RUNNING');
      if(await guardRound()!==true)throw Error('V3_ROUND_NOT_ADMITTED');
      const snapshot=buildSnapshot(close,requestAt,captured,'MANUAL');
      if(latestManual?.evidenceSha256===snapshot.evidenceSha256)return {duplicate:true,result:latestManual};
      snapshot.trigger='MANUAL';
      await writeSnapshot(snapshot,manualModel);
      latestManual=snapshot;
      return {duplicate:false,result:snapshot};
    } finally {active=false;}
  }

  const controller={
    isActive:()=>active,
    preflight:async()=>{if(await guardRound()!==true)throw Error('V3_ROUND_NOT_ADMITTED');return {status:'PASS'};},
    async run() {
      const close=closeNow();
      if (close<=lastPublishedClose || active || stopped) return {status:'DUPLICATE_CLOSED_CANDLE',requests:0};
      if(clock()<close+arrivalMs && !complete(close))return {status:'NO_NEW_OBSERVATION',requests:0};
      active=true;
      try {
        await onActivity(true);
        if(await guardRound()!==true)throw Error('V3_ROUND_NOT_ADMITTED');
        const observedAt=Math.min(clock(),close+arrivalMs);
        const snapshot=buildSnapshot(close,observedAt,windows,'SCHEDULE');
        if(snapshot.coverage.missing){
          if(lastCompleteRound){
            snapshot.lastSuccessfulRound={...lastCompleteRound,health:'HISTORICAL_OBSERVATION_EXPIRED',
              historical:true,validUntil:iso(Date.parse(lastCompleteRound.lastRound.closeAt)+M30)};
          }
        }
        if(archiveRounds){
          const archivePath=join(archive,String(close)+'.json');
          let recorded;
          try{recorded=JSON.parse(await readFile(archivePath,'utf8'));}
          catch(error){if(error.code!=='ENOENT')throw error;}
          if(recorded){
            if(recorded.universeSha256!==universeSha256||recorded.lastRound?.closeAt!==iso(close)||
               recorded.lastRound?.trigger!=='SCHEDULE')throw Error('V3_ROUND_ARCHIVE_INVALID');
            Object.assign(snapshot,recorded);
          }else {
            snapshot.history=[...summaries,{closeAt:iso(close),status:snapshot.lastRound.status,changes:[]}].slice(-64);
            const temporary=join(archive,randomUUID()+'.tmp');
            const fd=await open(temporary,'wx',0o600);
            try{
              try{await fd.writeFile(JSON.stringify(snapshot));await fd.sync();}
              finally{await fd.close();}
              await linkFile(temporary,archivePath);
              const directoryHandle=await open(archive,'r');
              try{await directoryHandle.sync();}finally{await directoryHandle.close();}
            }finally{await unlink(temporary);}
          }
        }
        await writeSnapshot(snapshot);
        summaries=snapshot.history;
        if(!snapshot.coverage.missing)lastCompleteRound=snapshot;
        lastPublishedClose=close;
        return {status:snapshot.lastRound.status,terminalState:snapshot.lastRound.terminalState,receiptPath:model,requests:0};
      } finally {active=false;await onActivity(false);}
    }
  };
  const store=new ProfileWatchStore(join(directory,'rev03-watchdog'));
  const existingWatchdog = await stat(join(directory,'rev03-watchdog','profile-watch-state.json'))
    .then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
  const watchdog=new M30CloseWatchdog({store,clock,runRound:async()=>{},preflight:controller.preflight,triggerDelayMs:arrivalMs});
  const complete=close=>[...supported].every(symbol=>{
    const bars=windows.get(symbol);
    return bars?.length===WINDOW && Date.parse(bars.at(-1).closeAt)===close;
  });
  function schedule(after = 0) {
    clearTimeout(timer);
    clearTimeout(closeRepairTimer);
    if (stopped) return;
    const close=closeNow();
    const target=close>Math.max(lastPublishedClose,after) && clock()<=close+arrivalMs ? close : close+M30;
    const delay=target===close && complete(close)?0:Math.max(0,target+arrivalMs-clock());
    if(!complete(target)){
      closeRepairTimer=setTimeout(()=>{
        if(stopped || active || closeNow()!==target || target<=lastPublishedClose ||
           clock()>=target+arrivalMs || !telemetryAvailable() || repairActive ||
           batchActive() || clock()<retryAt)return;
        const warmMissing=[...supported].filter(symbol=>lastComplete.has(symbol)&&repairPlan(symbol,target));
        if(warmMissing.length)void repair(warmMissing.length,null,target+arrivalMs).catch(()=>{});
      },Math.max(0,target+Math.min(1000,Math.floor(arrivalMs/2))-clock()));
      closeRepairTimer.unref();
    }
    timer=setTimeout(async()=>{
      scheduledRound=watchdog.tick(target);
      try {await scheduledRound;} catch { /* watchdog remains the fallback */ }
      finally { scheduledRound=null; }
      if (!stopped) schedule(target);
    },delay);
    timer.unref();
  }
  function receive(raw) {
    if(stopped)return false;
    let frame;
    try{frame=finalFrame(raw,clock(),M30);}catch{return false;}
    const {symbol,bar}=frame;
    if(!supported.has(symbol) || Date.parse(bar.closeAt)!==closeNow())return false;
    const previous=windows.get(symbol)??[], end=Date.parse(previous.at(-1)?.closeAt);
    if(Date.parse(bar.closeAt)<=end)return false;
    const rows=end+M30===Date.parse(bar.closeAt)?[...previous,bar].slice(-WINDOW):[bar];
    windows.set(symbol,rows);
    if(rows.length===WINDOW){lastComplete.set(symbol,rows);progress.noteWindow(symbol,rows);void persist(symbol,rows).catch(()=>{});}
    if(complete(closeNow()))schedule();
    return true;
  }
  function repairPlan(symbol, expected) {
    const current=windows.get(symbol), newest=current?.at(-1);
    if(current?.length===WINDOW && Date.parse(newest.closeAt)>=expected)return null;
    if(shortAt.get(symbol)===expected)return null;
    const anchor=lastComplete.get(symbol);
    const hasFinal=Date.parse(newest?.closeAt)===expected;
    const end=hasFinal ? expected-M30 : expected;
    const gap=(end-Date.parse(anchor?.at(-1)?.closeAt))/M30;
    return anchor && Number.isInteger(gap) && gap>=0 && gap<WINDOW
      ? {symbol,end,count:gap,anchor}
      : {symbol,end:expected,count:WINDOW,anchor:null};
  }

  // Repair is serial, bounded and uses only the supplied metered authority.
  // A bootstrap overlapping a final WS frame must not replace that frame.
  function repair(limit, job=null, deadline=null) {
    if(repairJob||stopped)return Promise.resolve();
    const pending=repairSlice(limit,job,deadline);
    repairJob=pending;
    const clear=()=>{if(repairJob===pending)repairJob=null;};
    pending.then(clear,clear);
    return pending;
  }
  async function repairSlice(limit, job, deadline) {
    if(stopped||repairActive||!Number.isSafeInteger(limit)||limit<1||limit>Math.max(30,supported.size))return;
    repairActive=true;
    const expected=closeNow();
    if(job)for(const symbol of job.pending) {
      const rows=windows.get(symbol);
      if(rows?.length===WINDOW&&Date.parse(rows.at(-1).closeAt)>=expected)job.pending.delete(symbol);
      else if(shortAt.get(symbol)===expected){job.pending.delete(symbol);job.short.add(symbol);}
    }
    const report={ closeAt:iso(expected), attempted:0, complete:0, shortHistory:0, stoppedBy:null };
    try{
      let remaining=limit;
      const plans=[...(job?.pending??supported)].map(symbol=>repairPlan(symbol,expected)).filter(Boolean);
      const priorStates=new Map(lastCompleteRound?.rows.map(row=>[row.symbol,row.state]));
      const priority=({symbol})=>{
        const state=priorStates.get(symbol);
        if(state==='ELIGIBLE')return 0;
        if(state==='WATCHING')return 1;
        if(discovery.has(symbol))return 2;
        return state==='EXCLUDED'?4:3;
      };
      const order=(a,b)=>(attemptedAt.get(a.symbol)??0)-(attemptedAt.get(b.symbol)??0)||a.symbol.localeCompare(b.symbol);
      const candidates=(deadline===null?plans:plans.filter(plan=>plan.anchor));
      while (remaining>0 && candidates.length) {
        if(stopped||active||(!job&&batchActive())||(deadline!==null&&clock()>=deadline))break;
        // Give one in five dispatches to the longest waiting pair.
        candidates.sort((a,b)=>repairOrder%5===4 ? order(a,b) :
          priority(a)-priority(b)||order(a,b));
        const first=candidates.shift();
        const plan=repairPlan(first.symbol,expected);
        if(!plan)continue;
        const {symbol,end,count,anchor}=plan;
        remaining--;
        report.attempted++;
        let rows;
        try { rows=count===0?[]:await meteredHistory(symbol,end,count); }
        catch (error) {
          if(error?.message!=='V3_REPAIR_SYMBOL_HISTORY_SHORT')throw error;
          shortAt.set(symbol,expected);
          attemptedAt.set(symbol,++repairOrder);
          report.shortHistory++;
          if(job){job.pending.delete(symbol);job.short.add(symbol);}
          continue;
        }
        attemptedAt.set(symbol,++repairOrder);
        if(stopped)break;
        if(!Array.isArray(rows)||rows.length!==count ||
          rows.some((bar,index)=>Date.parse(bar.closeAt)!==end-(count-1-index)*M30))
          throw Error('V3_BOOTSTRAP_CLOSE_MISMATCH');
        const current=windows.get(symbol), live=current?.at(-1);
        const liveEnd=Date.parse(live?.closeAt);
        if(liveEnd>expected+M30 || (current?.length===WINDOW&&liveEnd>=expected)){
          if(job&&current?.length===WINDOW)job.pending.delete(symbol);
          continue;
        }
        const merged=anchor?[...anchor,...rows]:[...rows];
        if(liveEnd===end+M30)merged.push(live);
        else if(liveEnd===end)merged[merged.length-1]=live;
        const window=merged.slice(-WINDOW);
        windowOK(window,M30,clock());
        if(Date.parse(window.at(-1).closeAt)<expected)throw Error('V3_BOOTSTRAP_CLOSE_MISMATCH');
        windows.set(symbol,window);
        lastComplete.set(symbol,window);
        progress.noteWindow(symbol,window);
        await persist(symbol,window);
        report.complete++;
        job?.pending.delete(symbol);
      }
    }catch(error){
      const code=error?.message;
      retryAt=budgetCodes.has(code)?(Number.isSafeInteger(error.retryAt)
        ? Math.max(clock()+1,error.retryAt):clock()+60000):0;
      report.stoppedBy=budgetCodes.has(code)?code:/^(?:V3_REPAIR_(?:NOT_ADMITTED|QUOTA|WINDOW_INCOMPLETE|RESPONSE_UNAVAILABLE|YIELD_TO_ANALYSIS)|V3_PROTECTED_SCOPE_(?:INVALID|CHANGED)|SHARED_METER_(?:BUDGET_EXHAUSTED|BACKOFF|UNAVAILABLE|INVALID))$/.test(code??'')
        ? code : 'REPAIR_UNAVAILABLE';
      throw error;
    }finally{
      lastRepairStop=report.stoppedBy;
      if(!report.stoppedBy)retryAt=0;
      repairActive=false;progress.update();
      if(report.attempted)try{onRepair(report);}catch{/* diagnostics are best effort */}
      // A manual request can adopt a scheduled slice that was already in flight.
      if(batch && !job && !batchPumping)armBatch(0);
    }
  }
  const waitingForBudget=()=>budgetCodes.has(lastRepairStop);
  const batchActive=()=>batch&&['RUNNING','WAITING_FOR_BUDGET','WAITING_FOR_ANALYSIS'].includes(batch.status);
  function batchView() {
    if(!batch)return null;
    const stats=batch.finalPages??pageStats();
    return {jobId:batch.id,status:batch.status,startedAt:iso(batch.startedAt),total:batch.total,
      complete:batch.total-batch.pending.size-batch.short.size,shortHistory:batch.short.size,
      pending:batch.pending.size,pagesAttempted:stats.attempted-batch.pages.attempted,
      pagesReceived:stats.received-batch.pages.received,dispatchConcurrency:1,
      budgetReason:batch.status==='WAITING_FOR_BUDGET'?lastRepairStop:null,
      nextAttemptAt:batch.nextAttemptAt===null?null:iso(batch.nextAttemptAt)};
  }
  function armBatch(delay){
    if(stopped||batchTimer||!batchActive())return;
    batchTimer=batchTimers.set(()=>{batchTimer=null;void pumpBatch();},delay);
    batchTimer.unref?.();
  }
  async function pumpBatch(){
    if(stopped||!batchActive()||batchPumping)return;
    if(!telemetryAvailable()){batch.status='UNAVAILABLE';batch.nextAttemptAt=null;return;}
    // The existing request or collection lock wins. No second repair flow.
    if(repairActive)return;
    if(active){
      batch.status='WAITING_FOR_ANALYSIS';batch.nextAttemptAt=null;
      armBatch(200);
      return;
    }
    if(waitingForBudget() && clock()<retryAt){
      batch.status='WAITING_FOR_BUDGET';batch.nextAttemptAt=retryAt;
      armBatch(retryAt-clock());
      return;
    }
    batchPumping=true;
    batch.status='RUNNING';
    batch.nextAttemptAt=null;
    try{
      await repair(batch.total,batch);
      if(!batch.pending.size){
        batch.status=batch.short.size?'COMPLETE_WITH_GAPS':'COMPLETE';
        batch.finalPages=pageStats();
      } else armBatch(200);
    }catch{
      if(waitingForBudget()){
        batch.status='WAITING_FOR_BUDGET';batch.nextAttemptAt=retryAt;
        armBatch(Math.max(1,retryAt-clock()));
      }else if(lastRepairStop==='V3_REPAIR_YIELD_TO_ANALYSIS'){
        batch.status='WAITING_FOR_ANALYSIS';armBatch(200);
      }else {batch.status='UNAVAILABLE';batch.finalPages=pageStats();}
    }finally{batchPumping=false;}
  }
  function startBatch() {
    if(stopped||!telemetryAvailable())return {status:'UNAVAILABLE'};
    if(batchActive())return {status:'IN_PROGRESS',batch:batchView()};
    if(complete(closeNow()))return {status:'UP_TO_DATE'};
    clearTimeout(queuedRepair);queuedRepair=null;
    const stats=pageStats();
    const pages={...stats,attempted:stats.attempted-(stats.inFlight??0)};
    batch={id:randomUUID(),total:supported.size,startedAt:clock(),pages,pending:new Set(supported),
      short:new Set(),status:'RUNNING',nextAttemptAt:null};
    // Account for already-valid windows immediately, even if budget is closed.
    for(const symbol of supported){
      const rows=windows.get(symbol);
      if(rows?.length===WINDOW&&Date.parse(rows.at(-1).closeAt)===closeNow())batch.pending.delete(symbol);
    }
    void pumpBatch();
    return {status:'STARTED',batch:batchView()};
  }
  function readLoading() {
    const sample=progress.read();
    if(sample.status!=='CURRENT')return sample;
    const worker=complete(closeNow())?'UP_TO_DATE':repairActive?'IN_PROGRESS':
      waitingForBudget()?'WAITING_FOR_BUDGET':queuedRepair?'WAITING_FOR_WORKER':
      lastRepairStop?'REPAIR_UNAVAILABLE':'IDLE';
    return {...sample,worker,batch:batchView()};
  }
  function queueRepair() {
    if(stopped||!telemetryAvailable())return;
    if(batchActive()){void pumpBatch();return;}
    if(complete(closeNow())||repairActive)return;
    const waitMs=Math.max(0,nextRepairAt-clock(),retryAt-clock());
    if(waitMs===0 && !active){
      clearTimeout(queuedRepair);queuedRepair=null;
      nextRepairAt=clock()+15000;
      void repair(4).catch(()=>{});
    } else if(!queuedRepair){
      queuedRepair=setTimeout(()=>{queuedRepair=null;queueRepair();},Math.max(waitMs,1000));
      queuedRepair.unref();
    }
  }
  app=await startProfileWatchServer({port,clock,stateDirectory:join(directory,'rev03-watchdog'),
    readModelPath:model,liveController:controller,watchdog,liveSource,
    readV3Loading:readLoading,requestV3Cache:startBatch,
    runV3Manual:runManual,readV3Manual:()=>Date.parse(latestManual?.validUntil)>clock()?latestManual:null,
    initialPreflight:{status:'PASS'},publishLiveReceipt:async()=>{},compassWorker,wsCache:compassM5,
    onV3Publication: ({closeAt,publishedAt})=>onTiming({closeAt,publishedAt,
      closeToSseMs:Date.parse(publishedAt)-Date.parse(closeAt)})});
  try {
    if (!existingWatchdog) await watchdog.setEnabled(true);
    // Each subscription uses the existing market route's kline syntax.
    // The transport owns per-socket caps and reconnects.
    for (let i=0, streams=[...supported].map(s=>s.toLowerCase()+'@kline_30m');i<streams.length;i+=400)
      (link??=[]).push(connectMarket(streams.slice(i,i+400),receive));
    schedule();
    progressTimer=setInterval(()=>progress.update(),1000);
    progressTimer.unref();
    repairTimer=setInterval(queueRepair,15000);
    repairTimer.unref();
    if(bootstrapOnStart)startBatch();
  } catch(error) {await app.close();link?.forEach(socket=>socket.close());throw error;}
  return {address:app.address,repair,
    m30Series(symbol,end){
      const series=windows.get(symbol);
      return series?.length===WINDOW && Date.parse(series.at(-1).closeAt)===end
        ? structuredClone(series) : null;
    },
    async close(){stopped=true;clearTimeout(timer);clearTimeout(closeRepairTimer);clearInterval(repairTimer);clearTimeout(queuedRepair);batchTimers.clear(batchTimer);clearInterval(progressTimer);link?.forEach(socket=>socket.close());
      await scheduledRound?.catch(()=>{});await repairJob?.catch(()=>{});await app.close();await Promise.allSettled(writes.values());}};
}
