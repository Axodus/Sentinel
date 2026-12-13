const M30_MS = 30 * 60_000;

export const M30_WATCHDOG_POLICY = 'SENTINEL_DEV_INSTALL_CONTINUOUS_V3';
export const M30_WATCHDOG_TIMING = Object.freeze({
  triggerDelayMs: 30_000,
  availabilityGraceMs: 120_000,
  pollIntervalMs: 1_000,
});

const CONTENDED = 'CYCLE_ALREADY_RUNNING_OR_UNRECOVERED';
const CANCEL_TICK = Symbol('cancel tick');
const closeAt = (ms) => new Date(ms).toISOString();

export class M30CloseWatchdog {
  #store;
  #clock;
  #runRound;
  #preflight;
  #isBusy;
  #safeError;
  #timer = null;
  #running = false;
  #runtimeError = null;

  constructor({ store, clock = Date.now, runRound, preflight, isBusy = () => false,
    safeError = () => 'DEV_SERVICE_ANALYSIS_FAILED' } = {}) {
    if (!store || typeof store.updateWatchdog !== 'function' || typeof runRound !== 'function'
      || typeof preflight !== 'function' || typeof clock !== 'function') {
      throw new Error('WATCHDOG_DEPENDENCY_INVALID');
    }
    this.#store = store; this.#clock = clock; this.#runRound = runRound;
    this.#preflight = preflight; this.#isBusy = isBusy; this.#safeError = safeError;
  }

  setExecutor({ runRound, isBusy }) {
    if (typeof runRound !== 'function' || typeof isBusy !== 'function') {
      throw new Error('WATCHDOG_EXECUTOR_INVALID');
    }
    this.#runRound = runRound;
    this.#isBusy = isBusy;
  }

  async #recoverInterrupted() {
    await this.#store.updateWatchdog((watchdog) => {
      if (watchdog.status !== 'RUNNING') throw CANCEL_TICK;
      return { ...watchdog, status: watchdog.enabled ? 'ARMED' : 'PAUSED',
        lastOutcome: 'INTERRUPTED', lastError: 'Previous scheduled run was interrupted.' };
    });
    this.#runtimeError = null;
  }

  async initialize() {
    const state = await this.#store.read();
    if (state.watchdog.status === 'RUNNING') {
      try { await this.#recoverInterrupted(); }
      catch (error) {
        if (error?.message === CONTENDED) this.#runtimeError = CONTENDED;
        else if (error !== CANCEL_TICK) throw error;
      }
    }
    return this.snapshot();
  }

  async snapshot() {
    const state = await this.#store.read();
    const watchdog = state.watchdog;
    const now = this.#clock();
    const currentClose = Math.floor(now / M30_MS) * M30_MS;
    const dueAt = currentClose + M30_WATCHDOG_TIMING.triggerDelayMs;
    const expired = now > currentClose + M30_WATCHDOG_TIMING.availabilityGraceMs;
    const currentWasHandled = watchdog.lastHandledCloseAt === closeAt(currentClose);
    const useCurrentClose = watchdog.enabled && !expired && !currentWasHandled;
    const nextClose = useCurrentClose ? currentClose : currentClose + M30_MS;
    return {
      policy: M30_WATCHDOG_POLICY,
      enabled: watchdog.enabled,
      status: watchdog.status,
      phase: !watchdog.enabled ? watchdog.status
        : this.#runtimeError === CONTENDED ? 'CYCLE_CONTENTION'
        : now < dueAt ? 'WAITING_FOR_CLOSE_GRACE'
          : expired ? 'MISSED_CLOSE_GRACE' : watchdog.status,
      lastHandledCloseAt: watchdog.lastHandledCloseAt,
      lastOutcome: watchdog.lastOutcome,
      lastError: this.#runtimeError ?? watchdog.lastError,
      lastTrigger: watchdog.lastTrigger,
      nextScheduledCloseAt: closeAt(nextClose),
      nextAttemptAt: closeAt(nextClose + M30_WATCHDOG_TIMING.triggerDelayMs),
      graceEndsAt: closeAt(nextClose + M30_WATCHDOG_TIMING.availabilityGraceMs),
    };
  }

  async setEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('WATCHDOG_ENABLE_VALUE_INVALID');
    if (enabled) await this.#preflight();
    await this.#store.updateWatchdog((watchdog) => ({ ...watchdog, enabled,
      status: enabled ? 'ARMED' : 'PAUSED', lastError: null }));
    return this.snapshot();
  }

  async noteManual(close, outcome, attempted) {
    if (!attempted || !Number.isFinite(Date.parse(close))) return this.snapshot();
    await this.#store.updateWatchdog((watchdog) => ({ ...watchdog,
      lastHandledCloseAt: close,
      status: watchdog.enabled ? 'ARMED' : watchdog.status === 'OFF' ? 'OFF' : 'PAUSED',
      lastOutcome: outcome,
      lastError: null,
      lastTrigger: 'MANUAL',
    }));
    return this.snapshot();
  }

  async tick() {
    if (this.#running || this.#isBusy()) return;
    this.#running = true;
    try {
      let { watchdog } = await this.#store.read();
      if (this.#isBusy()) return;
      if (watchdog.status === 'RUNNING') {
        await this.#recoverInterrupted();
        ({ watchdog } = await this.#store.read());
      }
      if (!watchdog.enabled || this.#isBusy()) return;
      const now = this.#clock();
      const closeMs = Math.floor(now / M30_MS) * M30_MS;
      const close = closeAt(closeMs);
      if (now < closeMs + M30_WATCHDOG_TIMING.triggerDelayMs
          || watchdog.lastHandledCloseAt === close) return;

      const expired = now > closeMs + M30_WATCHDOG_TIMING.availabilityGraceMs;
      // Claim the close through the real store lock before calling the executor.
      await this.#store.updateWatchdog((current) => {
        if (!current.enabled || this.#isBusy() || current.lastHandledCloseAt === close) throw CANCEL_TICK;
        const claimedAt = this.#clock();
        if (Math.floor(claimedAt / M30_MS) * M30_MS !== closeMs
            || (!expired && claimedAt > closeMs + M30_WATCHDOG_TIMING.availabilityGraceMs)) throw CANCEL_TICK;
        return { ...current, lastHandledCloseAt: close, lastError: null, lastTrigger: 'SCHEDULE',
          status: expired ? 'SKIPPED_AVAILABILITY_GRACE' : 'RUNNING',
          lastOutcome: expired ? 'SKIPPED_AVAILABILITY_GRACE' : null };
      });
      this.#runtimeError = null;
      if (expired) return;

      let result;
      let reason = null;
      try { result = await this.#runRound(); }
      catch (error) {
        if (error?.message === CONTENDED) throw error;
        reason = this.#reason(error);
      }
      const exhausted = result?.status === 'POLICY_EXHAUSTED';
      await this.#store.updateWatchdog((current) => ({ ...current,
        enabled: exhausted ? false : current.enabled,
        status: exhausted ? 'POLICY_EXHAUSTED' : current.enabled ? 'ARMED'
          : current.status === 'OFF' ? 'OFF' : 'PAUSED',
        lastOutcome: reason ? 'FAILED' : result?.status ?? 'UNKNOWN',
        lastError: reason, lastTrigger: 'SCHEDULE' }));
    } catch (error) {
      // The next poll may retry acquisition within the existing grace period.
      // Keep diagnostics in memory while a store write is unavailable.
      if (error !== CANCEL_TICK) this.#runtimeError = this.#reason(error);
    } finally {
      this.#running = false;
    }
  }

  #reason(error) {
    if (error?.message === CONTENDED) return CONTENDED;
    try { return this.#safeError(error) || 'DEV_SERVICE_ANALYSIS_FAILED'; }
    catch { return 'DEV_SERVICE_ANALYSIS_FAILED'; }
  }

  async start() {
    if (this.#timer) return;
    await this.initialize();
    this.#timer = setInterval(() => {
      void this.tick().catch(() => { this.#runtimeError = 'DEV_SERVICE_ANALYSIS_FAILED'; });
    }, M30_WATCHDOG_TIMING.pollIntervalMs);
    this.#timer.unref?.();
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
