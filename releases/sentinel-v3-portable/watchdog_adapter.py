"""Bound and drain watchdog ticks, using the same Rev.03 contract."""
def adapt(s):
    def replace(a,b):
        nonlocal s
        if s.count(a)!=1: raise ValueError('WATCHDOG_CONTEXT_DRIFT')
        s=s.replace(a,b)
    replace('  #runtimeError = null;', '  #runtimeError = null;\n  #timing;\n  #stopping = false;\n  #pending = null;')
    replace('safeError = () =>','triggerDelayMs = M30_WATCHDOG_TIMING.triggerDelayMs, safeError = () =>')
    s=s.replace('M30_WATCHDOG_TIMING.triggerDelayMs','this.#timing.triggerDelayMs').replace(
        'triggerDelayMs = this.#timing.triggerDelayMs','triggerDelayMs = M30_WATCHDOG_TIMING.triggerDelayMs')
    s=s.replace('M30_WATCHDOG_TIMING.availabilityGraceMs','this.#timing.availabilityGraceMs')
    replace('  async tick() {','''  tick(evidenceCloseMs=null) {
    if (this.#stopping || this.#pending) return Promise.resolve();
    const pending=this.#tick(evidenceCloseMs); this.#pending=pending;
    const clear=()=>{if(this.#pending===pending)this.#pending=null;};
    pending.then(clear,clear); return pending;
  }
  async #tick(evidenceCloseMs) {''')
    replace('  async start() {\n    if (this.#timer) return;', '  async start() {\n    if (this.#timer) return;\n    this.#stopping=false;')
    replace('  stop() {\n    if (this.#timer) clearInterval(this.#timer);\n    this.#timer = null;\n  }',
        '''  async stop() {
    this.#stopping=true;
    if(this.#timer)clearInterval(this.#timer);
    this.#timer=null; await this.#pending;
  }''')
    replace('    this.#store = store;', '''    this.#timing={...M30_WATCHDOG_TIMING,triggerDelayMs,
      availabilityGraceMs:Math.max(M30_WATCHDOG_TIMING.availabilityGraceMs,triggerDelayMs+1000)};
    this.#store = store;''')
    return s
