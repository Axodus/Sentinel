# Isolated integrated rehearsal

The sealed rehearsal archive runs the real M30 store and scanner with synthetic
exchange responses, warmed M5 evidence, depth20 at 500 ms, the Compass v0.3
evaluator, the local SSE server, and Chromium `/app` rendering. It forks the
same projected prior-close state into two disposable stores, compares the
accumulated state and rejects an older Compass delivery. Its SHA-256 manifest
lists every packaged source file. This is an offline executable, not a host
installer or evidence of live market latency.

From an extracted archive on the IdeaPad:

```sh
unshare --user --map-current-user --keep-caps --net /bin/bash -ec \
  'ip link set lo up; P0_DOM=1 node --test test/p0-integrated-replay.test.mjs'
```

The protected production state has no installed narrow prior-state export, and
the approved V2 route scope is not provisioned. The active Sentinel service
must remain untouched until a separately verified isolated host trial can use
those two boundaries. Do not use the expired V1 shadow scope. A live result
requires the exact candidate digest bound to the V2 scope, an isolated transient
unit, the same pre-close state projection, and a browser frame correlated to its
M30 cutoff and fingerprint. The V2 contract admits depth20 at 500 ms; 100 ms
is fixture comparison only.

`shadow/export-preclose.mjs` implements a one-shot projection for a process
running as the store owner. It requires a root-owned, read-only stage binding
and manifest, a private owner-only store, the exact predecessor package digest,
and the previous M30 cutoff. It reads the state file without initializing the
store and writes only the small projection to stdout. It has not been run on
the protected host state. Its fixture covers wrong binding, wrong cutoff, and
unsafe directory permissions. It does not install an API or export receipt or
lock contents.
