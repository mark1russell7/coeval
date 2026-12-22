---
"@mark1russell7/workflow-runner": minor
---

An answer ends the doubt of a run. `settle` takes the answers of a person or asks the `reconcile` port, and the run goes on in the same try. `doubtsOf` gives the open calls.

- The runner asks the `reconcile` port also at the time limit of a step, in the limit `reconcileGrace` (default 5 seconds). After a throw, it asks again in the limit `reconcile`.
- The port has the new answers `running` and `not-happened` with `again: true`. A call and a question have the number `call`.
- A resume from a record that stops after the end of a failed, refused or doubtful job gives the correct status. Before, the run ended as `succeeded`.

MINOR: before 1.0.0, a breaking change raises MINOR. The function `open` of a store must also give the runs that `settle` opened again (`isOpenRun` tells it). A run can leave the status `in-doubt`, and a question after a throw of the port takes time.
