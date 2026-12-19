---
"@mark1russell7/workflow": minor
---

A job output has a type. `jobOutputs` gives each declared output of each job with the value that it reads and its type. The type comes from a step output in the catalog, an input, a literal, or an output of a needed job. The picks of `refChoices` and `outputChoices` carry the type of each output of another job.

The check uses the type of each output of another job. A reference with a kind that does not fit its input gives the warning `ref-type`. A read into an output for a field that its type does not have gives the error `ref-needs-output-field` or `ref-job-output-field`.

`workflowValueChoices` gives the outputs of the other workflows of the workspace that a position can read, from the catalog field `workflow`. `takeWorkflowValue` adds the call step before the position when no earlier step calls the workflow, then it writes the reference. The operation `takeWorkflowValue` of the table does the same. The edited workflow and the workflows of another workspace are not choices.

MINOR: the two new errors can refuse a document that the check took before. Such a document reads a value that its run does not have. Before 1.0.0, a change that can break a caller is a MINOR.
