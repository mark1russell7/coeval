---
"@mark1russell7/workflow-runner": patch
---

`runGraph` gives the called runs of each step in the new field `calls`: the id, the mode and the state of each run. The new exports `leaseOf`, `isRelease` and `waitEndOf` give the wait rule of a released lease. A workflow that states a recursion limit equal to the limit `loops` of the runner gets the code `#RECURSION!`. Before, that refusal had no code. PATCH: before 1.0.0, a feature and a fix are a PATCH.
