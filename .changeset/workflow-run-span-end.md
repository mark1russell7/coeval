---
"@mark1russell7/workflow-github": patch
---

The span `workflow.builder.run` ends when the person stops a run, opens the full view or opens another workflow. It also ends when the builder leaves the page. Each span ends one time only, with the status `cancelled` for a stopped run. The attribute `workflow.builder.run.end` tells why the span ended.
