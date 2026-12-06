---
"@mark1russell7/workflow-runner": patch
---

The new entry `/graph` gives the graph of a run from its record (W29, D231). `runGraph` gives each job and step with its state, its time and its outcome. `foldRunEntry` and `foldRunRecord` fold the new entries of a live record. A replay folds the first entries.
