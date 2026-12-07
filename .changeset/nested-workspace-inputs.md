---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
---

The search of workspace inputs reads nested records, the items of a list, `anyOf`, `oneOf`, `allOf` and a local `$ref`. A nested input gets a JSON Pointer as its name. The part `*` stands for each item of a list. The check and the runner ask the grant of each target. A missing target stops the call.
