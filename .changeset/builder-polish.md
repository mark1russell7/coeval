---
"@mark1russell7/workflow-github": patch
---

A new null in a flow list reads back as `null`. The board ids come from the job ids with a short hash, thus each export gives the same ids. The page imports the diagram module only for a workflow with a job (D253).
