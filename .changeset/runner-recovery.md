---
"@mark1russell7/workflow-runner": patch
---

The runner resumes open runs under a lease. A `lease` entry in the run record holds a run for one runner, and the runner renews it during the run. `resume` gives the error `RunHeld` when another runner holds a live lease. The new function `recover` resumes each open run of a store that gives `open`. A trigger has a call depth: the runner refuses a depth above the limit `callDepth` (default 8), and each procedure call gets the depth.
