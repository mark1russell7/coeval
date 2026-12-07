---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-github": patch
---

The table `OPERATIONS` gives each change of a workflow document as data. Each operation has an id, a summary, a JSON Schema of its input and a pure function. `applyOperation` and `applyOperations` apply them, and `newGeneralWorkflow` is in the core. `GITHUB_OPERATIONS` adds the fix of a script injection, and the builder changes a document only through it.
