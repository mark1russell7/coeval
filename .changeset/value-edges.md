---
"@mark1russell7/workflow": minor
---

This release adds the reverse pick of a value of another job. `outputChoices` gives each value with the edits that bring it into scope, and `takeOutput` applies them. An output read of a job with no map `outputs` is a warning. A catalog entry keeps the manifest field `workflow`. `workflowGraph` has the option `outputs`, with a node for each output.
