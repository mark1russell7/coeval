---
"@mark1russell7/workflow-github": patch
---

The builder shows the reverse pick. The tray of a value has the values of the other jobs. Each one tells what the pick adds: an output, a need or a step. A value of a job with a matrix has the mark "last row". The group "Workflows of this workspace" has the outputs of the workflows, and it is the first group of the picker of a step. The picker leaves out the open workflow. A host gives its id with the new prop `workflowId`, and a saved workflow has its own id. The diagram has a box for each output, and a button takes the boxes away.

PATCH: a new optional prop and more parts of the page.
