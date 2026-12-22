---
"@mark1russell7/workflow-runner": minor
---

The limit `recordBytes` bounds the record of one run (D364). The default is 100,000,000 bytes of JSON text. A run at the limit starts no more work and ends as `failed`. Its reason gives the bytes of the record and the limit. An effect that started still writes its outcome. The span of the run has the bytes in `workflow.record.bytes`.

MINOR: a run with a record above the default limit ended as `succeeded` before. Set a higher `recordBytes` to keep that result.
