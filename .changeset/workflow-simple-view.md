---
"@mark1russell7/workflow-github": patch
---

The builder has a simple view. It shows a column of blocks, a `+` between two blocks, and the output of each block after a run. The new props `view`, `run` and `tracer` are optional. Each edit command and each run gives a span through the `tracer` port.
