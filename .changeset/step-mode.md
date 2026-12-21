---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": minor
"@mark1russell7/workflow-github": patch
---

A step calls a workflow in one of two modes (D266). With the field `mode` as `call`, the step waits for the outputs of the called run. With `start`, it gives the run id. The optional port `workflow` of the runner gives the document, and the runner starts the run in the same store. The wait is in the record: a caller releases its lease, and any runner goes on after the end of the called run. A reader of records that knows each kind of entry must read the new kind `child`. A resume after a late stop keeps the outputs of the run.
