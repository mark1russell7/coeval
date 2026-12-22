---
"@mark1russell7/coeval": patch
---

The entry `/reactive` has `pushSchedule`, a push schedule by height. A host observes nodes, and `flush` evaluates only the changed nodes that they need. Each listener gets only changed results (D296).
