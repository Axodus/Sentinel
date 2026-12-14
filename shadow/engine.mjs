import { M5, M30, cutoff, fromKline, finalFrame, iso, m30SymbolOK, check } from './bars.mjs';
import { acceptM30, snapshotKey } from './m30-evidence.mjs';
import { watchEvidence } from './watch-evidence.mjs';
import { projectCompass } from '../releases/compass-hot-v03/overlay/bridge.mjs';

const end = rows => Date.parse(rows.at(-1)?.closeAt) || 0;
const stream = symbol => symbol.toLowerCase() + '@kline_5m';
const empty = (symbol, side, reason) => ({ symbol, side, state:'UNKNOWN', reasons:[reason] });

// The transport receives only stream identifiers. There is no network implementation here.
export function shadow({ clock, socket, rest, meter, priority, cache, evaluate, publish = () => {},
  mode = 'SYNTHETIC_SHADOW', brokeredGet = null }) {
  if(!['SYNTHETIC_SHADOW','LIVE_DEV_PUBLIC'].includes(mode))throw Error('SHADOW_MODE_INVALID');
  if(brokeredGet && (mode!=='LIVE_DEV_PUBLIC'||typeof brokeredGet!=='function'))
    throw Error('SHADOW_BROKER_INVALID');
  const series = new Map(), jobs = new Map(), decisions = new Map();
  let members = new Map(), tracked = new Set(), generation = 0, connection = 0, session, snapshot, binding;
  let connected = false, request, repairJob, restStatus = 'IDLE', cursor = 0, revision = 0;
  const eligible = () => snapshot && Date.parse(snapshot.lastRound.closeAt) === cutoff(clock(),M30)
    && Date.parse(snapshot.lastRound.finishedAt) <= clock();
  const visible = (symbol,side) => {
    const item = decisions.get(symbol);
    if (!eligible()) return empty(symbol,side,'M30_EXPIRED');
    if (item && item.side === side && Date.parse(item.expiresAt) > clock() &&
      item.m5CloseAt === iso(cutoff(clock(),M5))) return item;
    const entry = series.get(symbol);
    return empty(symbol,side,entry?.pending.size ? 'GAP' : !connected ? 'DISCONNECTED' :
      !entry || entry.m30.length < 96 || entry.m5.length < 96 ? 'WARMING' :
      end(entry.m30) !== cutoff(clock(),M30) ? 'M30_PENDING' : 'M5_PENDING');
  };
  function view() {
    const results = [...members].map(([symbol,side]) => visible(symbol,side));
    const covered = results.filter(x => x.state !== 'UNKNOWN').length;
    return { source:mode, modelVersion:'COMPASS_M5_TREND_V0_3_PULLBACK_HOT',
      m30Reused:results.filter(r=>r.m30Basis==='SENTINEL_RECEIVED_AT').length,
      revision, connected, restStatus, asOf:iso(clock()), closeAt:iso(cutoff(clock(),M5)),
      sentinelCloseAt:snapshot?.lastRound.closeAt ?? null, covered, eligible:results.length,
      status:!eligible() ? 'EXPIRED' : !results.length ? 'EMPTY' : covered === results.length ? 'CURRENT' : 'PARTIAL',
      results };
  }
  function emit(symbol) { revision++; publish(view(),symbol); }
  function enqueue(symbol, operation) {
    const job = (jobs.get(symbol) ?? Promise.resolve()).then(operation).catch(() => {
      decisions.delete(symbol);
      restStatus = 'EVIDENCE_ERROR';
      emit(symbol);
    });
    jobs.set(symbol,job);
    return job.finally(() => { if (jobs.get(symbol) === job) jobs.delete(symbol); });
  }

  async function classify(symbol, token) {
    const s = series.get(symbol), now = clock();
    if (token !== generation || !eligible() || !members.has(symbol) || !s ||
        end(s.m5) !== cutoff(now,M5) || end(s.m30) !== cutoff(now,M30)) return;
    const context = s.m30.at(-1);
    if (context.availabilityBasis === 'SENTINEL_RECEIVED_AT' && context.snapshotKey !== binding) return;
    const tail = s.m5.at(-1);
    if (decisions.get(symbol)?.m5CloseAt === tail.closeAt) return;
    const row = snapshot.rows.find(x => x.symbol === symbol);
    const evidence = { m5:s.m5, m30:s.m30, evidenceRef:(mode==='LIVE_DEV_PUBLIC'?'ws:':'synthetic:')+symbol+':'+tail.closeAt,
      evidenceDeadlineAt:iso(end(s.m5)+M5) };
    const output = await projectCompass({...snapshot, rows:[row]}, {now, evaluate, evidenceBySymbol:{[symbol]:evidence}});
    const result = output.results[0];
    if (token !== generation || !eligible() || !result || result.m5CloseAt !== iso(cutoff(clock(),M5)) ||
      Date.parse(result.expiresAt) <= clock()) return;
    const received = Date.parse(tail.availableAt);
    decisions.set(symbol,{ ...result, sentinelFingerprint:binding, m30CloseAt:context.closeAt, m30ReceivedAt:context.availableAt,
      m30Basis:context.availabilityBasis, receivedAt:tail.availableAt, basis:tail.availabilityBasis,
      closeToReceiveMs:received-end(s.m5), receiveToPublishMs:clock()-received });
    emit(symbol);
  }

  async function merge(symbol, step, bars, token) {
    if (token !== generation) return;
    const entry = series.get(symbol), key = step === M5 ? 'm5' : 'm30';
    if (!entry) return;
    let rows = entry[key];
    if (bars.length === 96 && end(bars) > end(rows)) rows = bars;
    else for (const bar of bars) {
      const close = Date.parse(bar.closeAt);
      if (close <= end(rows)) continue;
      if (rows.length && close === end(rows)+step) rows = [...rows.slice(-95),bar];
      else if (step === M5 && !entry.pending.has(close)) entry.pending.set(close,bar);
    }
    if (step === M5) {
      while (rows.length && entry.pending.has(end(rows)+M5))
        rows = [...rows.slice(1),entry.pending.get(end(rows)+M5)];
      for (const at of entry.pending.keys()) if (at <= end(rows) || at <= clock()-96*M5) entry.pending.delete(at);
    }
    if (rows === entry[key]) return;
    await cache.save(symbol,step,rows);
    entry[key] = rows;
    await classify(symbol,token);
  }

  function reconnect() {
    const id = ++connection;
    session?.close();
    connected = false;
    if (!eligible() || !tracked.size) return;
    session = socket.connect([...tracked].flatMap(symbol=>[stream(symbol), symbol.toLowerCase()+'@kline_30m']), {
      open() { if (id === connection) { connected = true; emit(); } },
      close() { if (id === connection) { connected = false; emit(); } },
      message(raw) {
        const time = clock(), token = generation;
        if (id !== connection || !connected) return;
        let frame;
        let step=M5;
        try { const parsed=JSON.parse(raw); if ((parsed.data??parsed).k?.i==='30m') step=M30;
          frame = finalFrame(raw,time,step); } catch { return; }
        const {symbol,bar} = frame;
        // At an M30 boundary a subscribed final may precede the new
        // universe. Cache only that boundary bar; classify still requires
        // fresh eligibility and both windows for the new cutoff.
        const boundary = Date.parse(snapshot.lastRound.closeAt)+M30;
        if (!tracked.has(symbol) || (!eligible() &&
          !(Date.parse(bar.closeAt) === boundary && time >= boundary && time < boundary+M5))) return;
        return enqueue(symbol,() => merge(symbol,step,[bar],token));
      },
    });
  }

  async function update(state, handoff = new Map()) {
    const token = ++generation;
    ++connection;
    session?.close(); session = null; connected = false;
    request?.abort();
    decisions.clear(); members.clear(); tracked.clear(); snapshot = null;
    const r = state?.lastRound;
    if (!(mode==='SYNTHETIC_SHADOW' && state?.synthetic === true &&
          state.source === 'RECORDED_BINANCE_USDM_PUBLIC' && state.mode === 'RECORDED_R1M3' ||
          mode==='LIVE_DEV_PUBLIC' && state?.synthetic !== true &&
          state.source === 'BINANCE_USDM_PUBLIC_REST' && state.mode === 'LIVE_DEV_PUBLIC' &&
          state.preflight?.status === 'PASS') ||
        state.health !== 'VALID_DATA' || r?.terminalState !== 'COMPLETED' ||
        r.closeAt !== iso(cutoff(clock(),M30)) || !(Date.parse(r.collectedAt) >= Date.parse(r.closeAt) &&
        Date.parse(r.finishedAt) >= Date.parse(r.collectedAt) && Date.parse(r.finishedAt) <= clock()) ||
        !Array.isArray(state.rows) || state.rows.length > 1000 || new Set(state.rows.map(x=>x?.symbol)).size !== state.rows.length) {
      emit(); return;
    }
    snapshot = structuredClone(state);
    binding = snapshotKey(snapshot);
    members = new Map(snapshot.rows.filter(x => x?.state === 'ELIGIBLE' && !x.skipped && m30SymbolOK(x.symbol) &&
      x.lastObservedAt === r.closeAt && ['LONG','SHORT'].includes(x.direction)).map(x=>[x.symbol,x.direction]));
    tracked = new Set(snapshot.rows.filter(x => ['ELIGIBLE','WATCH'].includes(x?.state) && !x.skipped && m30SymbolOK(x.symbol) && x.lastObservedAt === r.closeAt).map(x=>x.symbol));
    for (const symbol of series.keys()) if (!tracked.has(symbol)) series.delete(symbol);
    emit();
    await Promise.all([...tracked].map(symbol => enqueue(symbol,async () => {
      if (generation !== token) return;
      if (!series.has(symbol)) {
        const [m5,m30] = await Promise.all([M5,M30].map(step=>cache.load(symbol,step)));
        if (generation !== token) return;
        series.set(symbol,{m5,m30,pending:new Map(),bootstrap:{}});
      }
      const entry = series.get(symbol);
      const last = entry.m30.at(-1);
      if (last?.availabilityBasis === 'SENTINEL_RECEIVED_AT' && last.closeAt === r.closeAt &&
          last.snapshotKey !== binding) {
        // A corrected snapshot for the same close must not silently inherit
        // another round's handoff. Keep the prior 95 closes for one-bar repair.
        entry.m30 = entry.m30.slice(0,-1);
      }
      const prior = end(entry.m30);
      if (prior + M30 === Date.parse(r.closeAt) && handoff.has(symbol)) {
        let bar;
        try { bar = acceptM30(handoff.get(symbol),symbol,snapshot,clock(),binding); }
        catch { restStatus = 'M30_HANDOFF_INVALID'; }
        if (bar) return merge(symbol,M30,[bar],token);
      }
      await classify(symbol,token);
    })));
    if (generation === token) reconnect();
  }

  // At most six requests per service tick. Every dispatch uses the original shared meter.
  async function reconcile() {
    const token = generation;
    if (priority()) { restStatus = 'SENTINEL_PRIORITY'; return; }
    if (!eligible() || !tracked.size) return;
    const symbols = [...tracked];
    const start = cursor % symbols.length;
    let count = 0;
    restStatus = 'IDLE';
    for (let i=0;i<symbols.length;i++) {
      const symbol = symbols[(start+i)%symbols.length], s = series.get(symbol);
      if (!s) continue;
      for (const [step,interval,key] of [[M30,'30m','m30'],[M5,'5m','m5']]) {
        if (token !== generation || !eligible() || priority() || count >= 6) return;
        const last = end(s[key]);
        let target = cutoff(clock(),step);
        if (step === M5 && s.pending.size) target = Math.min(...s.pending.keys()) - step;
        else if (step === M5 && last && connected && clock()-target < 5000) continue;
        if (last >= target) continue;
        const cold=!last;
        if(cold && s.bootstrap[key]?.target!==target)delete s.bootstrap[key];
        const firstPage=cold&&!s.bootstrap[key];
        const limit=cold?(firstPage?50:46):Math.min(50,(target-last)/step);
        const pageTarget=cold&&firstPage?target-46*step:target;
        const controller = new AbortController();
        request = controller;
        try {
          if(!brokeredGet)await meter.reserve('COMPASS',1);
          if (token !== generation || priority() || controller.signal.aborted || !eligible()) return;
          if (end(s[key]) !== last || cutoff(clock(),step) < target) continue;
          count++;
          const query={symbol,interval,limit:String(limit),endTime:String(pageTarget-1)};
          const response = brokeredGet
            ? await brokeredGet('/fapi/v1/klines',query,5000,controller.signal)
            : await rest.get('/fapi/v1/klines',query,5000,controller.signal);
          if(!brokeredGet)await meter.observe(response);
          if ([418,429].includes(response.status)) { restStatus = 'BACKOFF'; return; }
          check(response.status === 200);
          const data = await response.json(), now = clock();
          check(Array.isArray(data) && data.length === limit);
          const bars = data.map((row,j) => {
            const bar = fromKline(row,step,now);
            check(Date.parse(bar.closeAt) === pageTarget-(limit-1-j)*step);
            return bar;
          });
          if (token !== generation || priority() || controller.signal.aborted || !eligible()) return;
          if(cold&&firstPage)s.bootstrap[key]={target,rows:bars};
          else {
            const window=cold?[...s.bootstrap[key].rows,...bars]:bars;
            if(cold){check(window.length===96);delete s.bootstrap[key];}
            await enqueue(symbol,() => merge(symbol,step,window,token));
          }
          restStatus = 'RECONCILED';
        } catch(error) {
          restStatus = controller.signal.aborted ? 'SENTINEL_PRIORITY' :
            error.message === 'SHARED_METER_BUDGET_EXHAUSTED' ? 'BUDGET_OR_BACKOFF' : 'REST_UNAVAILABLE';
          return;
        } finally { request = null; }
      }
      cursor = (start+i+1)%symbols.length;
    }
  }
  return { update, view, watchEvidence() { return watchEvidence(snapshot, Object.fromEntries([...series].map(([k,v])=>[k,{m5:v.m5,m30:v.m30}])), clock()); }, reconnect, pauseForSentinel() { request?.abort(); },
    repair() { return repairJob ??= reconcile().finally(()=>{ repairJob=null; }); },
    async close() {
      ++generation; ++connection; request?.abort(); session?.close();
      await Promise.all([...jobs.values(),repairJob]);
    } };
}
