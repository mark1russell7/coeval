---
"@mark1russell7/workflow": patch
---

Two functions read the calls in a set of workflow documents. `workflowDependents` gives the workflows that call one workflow, with the names of the outputs that each caller reads. `workflowCallCycles` gives each group of workflows that call each other, with a shortest cycle of each group. PATCH: a new feature, and before 1.0.0 a new feature is a PATCH.
