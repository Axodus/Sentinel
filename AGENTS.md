# Axodus Sentinel

Eurides owns Sentinel product and engineering. The canonical checkout is
`~/Github/Axodus/Sentinel`. Verify `git rev-parse --show-toplevel` before editing.
Publish Sentinel only to `Axodus/Sentinel` when explicitly authorized. Previous
Rogerinho assignments and authorizations do not carry over.

Sentinel owns market collection, monitoring profiles, selection, the watchdog,
the API and dashboard, and the Compass qualification product and its profiles.
Rogerinho owns Trading engineering. Trading Core, execution strategies
(WhiteRabbit, Microtrend and EMA Scalper), risk, capital and orders belong to
`Axodus/Trading`. Integrate through an explicit contract.

Write product UI and documentation in English and report work in Portuguese.
Use an explicit file list and record source digests for imports. Keep Trading
Git history, secrets, installed state, locks, journals, receipts and private
samples out of Sentinel. Test the user entry point in an independent clone
with synthetic fixtures and no exchange requests. Report remaining gaps.
Live services, host configuration, credentials, production routes and
publication require separate authorization.
