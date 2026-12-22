---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
---

A workflow can call itself with a stated limit: `recursion: { depth: 3 }`. The runner refuses the call that is over the limit with the code `#RECURSION!`, and the calling step gets that code.

- `recursionDepthOf` reads the limit. `checkWorkflow` has the option `maxRecursion` and the problem `recursion-depth`.
- `workflowCallCycles` has the option `unlimited`: only the cycles through no workflow with a limit.
- The entry `end` of a record has the optional field `code`.

PATCH: before 1.0.0, a feature raises PATCH. Each new field and each new option is optional.
