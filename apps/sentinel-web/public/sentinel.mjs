const byId = id => document.getElementById(id);
const labels = { ELIGIBLE: 'Eligible', WATCH: 'Watching', EXCLUDED: 'Excluded' };
const statuses = { CURRENT: 'Current snapshot', STALE: 'Snapshot stale', UNAVAILABLE: 'Feed unavailable' };
const isoUTC = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? value.replace('T', ' ').slice(0, 19) : '—';
let expiryTimer;
let active = false;

function render(view) {
  clearTimeout(expiryTimer);
  const snapshot = view?.snapshot;
  let status = Object.hasOwn(statuses, view?.status) ? view.status : 'UNAVAILABLE';
  const expiry = Date.parse(view?.expiresAt);
  if (status === 'CURRENT' && (!Number.isFinite(expiry) || expiry <= Date.now())) status = 'STALE';
  byId('status').textContent = statuses[status];
  byId('status').dataset.status = status;
  byId('source').textContent = snapshot?.source === 'BINANCE_USDM_PUBLIC_REST' ? 'Binance USD-M public' : '—';
  byId('close').textContent = isoUTC(snapshot?.closeAt);
  byId('observed').textContent = isoUTC(snapshot?.observedAt);
  const { evaluated, universe } = snapshot?.coverage ?? {};
  byId('coverage').textContent = Number.isSafeInteger(evaluated) && Number.isSafeInteger(universe)
    ? `${evaluated} / ${universe}` : '—';
  const rows = byId('rows');
  rows.replaceChildren();
  const safeRows = status === 'CURRENT' && Array.isArray(snapshot?.rows) ? snapshot.rows : [];
  for (const entry of safeRows) {
    if (typeof entry?.symbol !== 'string' || !/^[A-Z0-9]{1,20}USDT$/.test(entry.symbol)
      || !Object.hasOwn(labels, entry.state)) continue;
    const row = document.createElement('tr');
    const name = document.createElement('td');
    const state = document.createElement('td');
    name.textContent = entry.symbol;
    state.textContent = labels[entry.state];
    state.dataset.state = entry.state;
    row.append(name, state);
    rows.append(row);
  }
  byId('safe-table').hidden = !rows.childElementCount;
  const empty = byId('empty');
  empty.hidden = !!rows.childElementCount;
  empty.textContent = status === 'CURRENT' ? 'No observed pairs are available for this table.'
    : status === 'STALE' ? 'The observation has expired. Waiting for a newer snapshot.'
      : 'Current observations are unavailable.';
  if (status === 'CURRENT') expiryTimer = setTimeout(() => render({ ...view, status: 'STALE' }), expiry - Date.now());
}

async function readFeed() {
  if (active) return;
  active = true;
  try {
    const result = await fetch('/api/state', { method: 'GET', cache: 'no-store',
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000) });
    render(result.ok ? await result.json() : { status: 'UNAVAILABLE' });
  } catch {
    render({ status: 'UNAVAILABLE' });
  } finally {
    active = false;
  }
}
void readFeed();
setInterval(readFeed, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void readFeed(); });
