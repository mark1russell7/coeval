---
"@mark1russell7/workflow-runner": patch
---

The time limit of a job counts from its recorded start, also across a resume. Before this fix, each resume of a run gave the job a new full limit.
