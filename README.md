# Sentinel
Axodus Sentinel monitors and screens markets. Its built-in Compass qualifies eligible pairs against strategy rules, without executing trades.

## Run the isolated dashboard

Requires Node.js 22+ and Python 3 for the Compass evaluator. The local dashboard
needs no dependency install. From the repository root:

```bash
npm start
```

Open [Sentinel at 127.0.0.1:4181](http://127.0.0.1:4181/app). Run Analysis
advances the three explicitly synthetic M30 observations. The launcher uses a
fixed fixture clock and a disposable store. Compass reports no current Sentinel
evidence in this mode. Stop the process with Ctrl+C. Pass `-- --port 0` for a
private ephemeral loopback port.

- [Consumer API and product ownership](docs/CONSUMER-API.md)
- [Migration inventory, variants, validation and open items](docs/MIGRATION.md)
- [Run Analysis R1 release and rollback](releases/run-analysis/OPERATIONS.md)
- [Compass v0.3 candidate and rollback](releases/compass-hot-v03/OPERATIONS.md)
- [Standalone read-only web app](apps/sentinel-web/OPERATIONS.md)
