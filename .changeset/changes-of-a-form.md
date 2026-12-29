---
"@mark1russell7/workflow": minor
"@mark1russell7/workflow-github": minor
---

The change algebra of a workflow has the changes of a form: `renameJob`, and `setText` for a typed text (D406).

- A `set` can have `when`, a second place whose value must be as it was. It can also have `entry`, the mark of an entry with a free name.
- `TEXT_SHAPES` and `readTextShape` read the typed texts of the plain values. A host adds its shapes through the field `shapes` of `OperationContext`.
- An apply refuses a write through a value that is not a record or a list. It also refuses a write past the end of a list, and a new part with no name.
- The edits read only the own keys of a record. A job with the id `constructor` is a good job, and a removal of such a job that does not exist is refused.

The type `WorkflowChange` has two more members. A program with a `switch` over `op` needs a branch for each of them.

In `workflow-github`, the changes of a proposal and of the builder have this type, so they have the new members too.
