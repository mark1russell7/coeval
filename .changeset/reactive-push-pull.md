---
"@mark1russell7/coeval": patch
---

The new entry `/reactive` has `pushPullSchedule`, a schedule with dirty marks. A change marks the readers of a node, and a read then visits only marked nodes. It uses a small port to a library of signals. A signal inside a value of the host is a read of the node (D295).
