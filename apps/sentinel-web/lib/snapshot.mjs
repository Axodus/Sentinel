export const PROFILE = 'M30';
export const SOURCE = 'BINANCE_USDM_PUBLIC_REST';
export const CLOSE_MS = 30 * 60_000;
export const MAX_SNAPSHOT_BYTES = 64 * 1024;
const PUBLISH_GRACE_MS = 2 * 60_000;
const FUTURE_MARGIN_MS = 5_000;
const MAX_ROWS = 1000;
const SYMBOL = /^[A-Z0-9]{1,20}USDT$/;
const ROW_STATES = new Set(['ELIGIBLE', 'WATCH', 'EXCLUDED']);
const LOCAL_HEALTH = new Set(['VALID_DATA', 'PARTIAL_OR_STALE', 'COLLECTION_FAILURE', 'HISTORICAL_OBSERVATION_EXPIRED']);

function require(value) {
  if (!value) throw new Error('SNAPSHOT_INVALID');
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function exact(value, fields) {
  return object(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
}

function utc(value) {
  if (typeof value !== 'string' || value.length !== 24) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_ROWS;
}

export function validateSnapshot(snapshot, now) {
  require(Number.isSafeInteger(now));
  require(exact(snapshot, ['version', 'profile', 'source', 'closeAt', 'finishedAt', 'observedAt', 'coverage', 'outcome', 'rows'])
    && snapshot.version === 1 && snapshot.profile === PROFILE && snapshot.source === SOURCE);
  const close = utc(snapshot.closeAt);
  const finished = utc(snapshot.finishedAt);
  const observed = snapshot.observedAt === null ? null : utc(snapshot.observedAt);
  require(close > 0 && close % CLOSE_MS === 0 && finished >= close
    && finished <= now + FUTURE_MARGIN_MS && (observed === null || observed >= close && observed <= finished));
  require(exact(snapshot.coverage, ['evaluated', 'universe'])
    && count(snapshot.coverage.evaluated) && count(snapshot.coverage.universe)
    && snapshot.coverage.evaluated <= snapshot.coverage.universe);
  require(Array.isArray(snapshot.rows) && snapshot.rows.length <= snapshot.coverage.evaluated);
  require(snapshot.outcome === 'COMPLETED' && observed !== null && snapshot.coverage.evaluated > 0
    || snapshot.outcome === 'INCONCLUSIVE' && snapshot.rows.length === 0);
  const unique = new Set();
  for (const row of snapshot.rows) {
    require(exact(row, ['symbol', 'state']) && typeof row.symbol === 'string' && SYMBOL.test(row.symbol)
      && ROW_STATES.has(row.state) && !unique.has(row.symbol));
    unique.add(row.symbol);
  }
  return {
    version: 1, profile: PROFILE, source: SOURCE, closeAt: snapshot.closeAt,
    finishedAt: snapshot.finishedAt, observedAt: snapshot.observedAt,
    coverage: { evaluated: snapshot.coverage.evaluated, universe: snapshot.coverage.universe },
    outcome: snapshot.outcome, rows: snapshot.rows.map(({ symbol, state }) => ({ symbol, state }))
      .sort((left, right) => left.symbol < right.symbol ? -1 : left.symbol > right.symbol ? 1 : 0),
  };
}

export function projectLocalState(state, now) {
  require(state?.mode === 'LIVE_DEV_PUBLIC' && state.readModelVersion === 1
    && state.source === SOURCE && state.profileId === PROFILE && state.operationallyActionable === false
    && state.preflight?.status === 'PASS' && Array.isArray(state.rows) && state.rows.length <= MAX_ROWS
    && LOCAL_HEALTH.has(state.health));
  const round = state.lastRound;
  require(object(round) && ['COMPLETED', 'INCONCLUSIVE'].includes(round.terminalState));
  const rows = [];
  const completed = round.terminalState === 'COMPLETED' && ['VALID_DATA', 'PARTIAL_OR_STALE'].includes(state.health);
  if (completed) {
    require(['SUCCESS_WITH_CANDIDATES', 'SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(round.status));
    for (const row of state.rows) {
      require(object(row));
      // Only this round's observed rows may appear in the public table.
      if (row.skipped !== false || row.lastObservedAt !== round.closeAt || !ROW_STATES.has(row.state)) continue;
      rows.push({ symbol: row.symbol, state: row.state });
    }
  }
  return validateSnapshot({
    version: 1, profile: PROFILE, source: SOURCE, closeAt: round.closeAt,
    finishedAt: round.finishedAt, observedAt: round.collectedAt ?? null,
    coverage: { evaluated: round.evaluatedCount, universe: round.universeCount },
    outcome: completed ? 'COMPLETED' : 'INCONCLUSIVE', rows,
  }, now);
}

export function publicView(snapshot, now) {
  const expires = Math.min(utc(snapshot.closeAt) + CLOSE_MS + PUBLISH_GRACE_MS, utc(snapshot.observedAt) + CLOSE_MS);
  const status = snapshot.outcome !== 'COMPLETED' ? 'UNAVAILABLE' : now >= expires ? 'STALE' : 'CURRENT';
  return { version: 1, status, snapshot: { ...snapshot, rows: status === 'CURRENT' ? snapshot.rows : [] },
    expiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : null };
}
