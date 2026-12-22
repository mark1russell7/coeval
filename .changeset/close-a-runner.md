---
"@mark1russell7/workflow-runner": minor
---

`close` prepares a planned restart. The runner starts no more work, waits for the live calls and releases the lease of each run. The next recovery takes these runs at once.

- `recover({ within })` tries a held run again at the end of its lease, and a waiting run at its time `after`.
- A run that another runner took gives `RunMoved`, with the run, the holder and the end of the lease. The runner learns it during a long wait, not only at its end.
- After a failed append, the runner reads the record. An entry that the store wrote is a success, also when its reply did not come.
- The counter `coeval.workflow.lease.events` counts these events, and `close` has the span `workflow.close`.

MINOR: before 1.0.0, a breaking change raises MINOR. The type `WorkflowRunner` has the new function `close`, and each implementation must give it. The `name` of the error of a moved run is `RunMoved`, and the class extends `RecordConflict`.
