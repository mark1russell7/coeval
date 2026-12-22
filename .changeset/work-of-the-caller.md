---
"@mark1russell7/coeval": minor
---

A closure of another evaluation spends the work of the evaluation that applies it. An operation, for example `map`, stops with `#WORK!` at the limit `maxWork` of its own machine. A call from the host after the end of an evaluation still starts a new count.

MINOR before 1.0.0: an evaluation that applies such a closure can give `#WORK!`.
