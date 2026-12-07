---
"@mark1russell7/workflow": patch
---

The check finds a read of `needs.<job>` or `jobs.<job>` with a field other than `result` and `outputs`. It also finds a read of an output that the job does not declare. The new option `caseless` reads the keys of a reference without case.
