---
"@mark1russell7/workflow-runner": minor
---

A run that waits for a long time releases its lease (W31, D236). A nonce in each lease finds a second process with one runner id. The new parts are the limit `releaseWait`, the port `warn` and the type `RunnerWarning`. A recovery gives the list `waiting`, and a lease entry has the fields `nonce` and `due`. A restart with a stable `holder` id waits for the end of its old lease, so the change is MINOR.
