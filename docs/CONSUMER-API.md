# Sentinel consumer boundary

Sentinel owns public-market collection, profiles, evidence, eligibility,
watchdog, and presentation. Compass is Sentinel's qualification service.
Trading owns the independent risk checks and execution. A consumer must reject
expired or incomplete evidence and establish its own execution authority.

## Local read routes

| Route | Current contract |
| --- | --- |
| `GET /api/state?profile=M30` | Snapshot and profile read model. Source, model mode, health, row state, last round and close, observation timing, coverage and history. The active service adds its watchdog state and startup preflight. |
| `GET /api/compass?profile=M30` | Compass schema 1. Classifier version, eligibility count, available/expiry timestamps, status, and pair × side classifications with reasons and evidence time where available. |
| `GET /app` | Loopback operator dashboard. Its local write controls are outside the consumer API. |

The observed live shape uses `mode=LIVE_DEV_PUBLIC`,
`source=BINANCE_USDM_PUBLIC_REST`, and `operationallyActionable=false`.
The local fixture launcher uses `FIXED_SYNTHETIC`. A recorder or synthetic view
must never be used as current live evidence. A successful HTTP response alone
does not establish validity. Read the snapshot status, freshness, row state
and timestamps. A valid empty set is different from missing, stale, or
inconclusive evidence. Compass `UNKNOWN` means insufficient evidence.
`HOT` describes strategy environment qualification.

The separate web app publishes a minimal versioned read model with a server-side
writer. Its schema and access model are in
[the web operations guide](../apps/sentinel-web/OPERATIONS.md).
External consumers should use an approved read-only contract and must never call
the local operator write routes. A formal Trading adapter is future work.
