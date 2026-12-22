---
"@mark1russell7/workflow-runner": patch
---

A resumed run ends with the status of a run with no stop. Before, a run that stopped after a failed job ended as `succeeded` after its resume. A run that stopped after a refusal ended as `failed` or `succeeded`. The runner reads the failed jobs, the refusals and the doubts from the record at each resume. Tests stop the runner after each append, and two hosts of one store do the same with schedules.

PATCH: a bug fix.
