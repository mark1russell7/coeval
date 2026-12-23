---
"@mark1russell7/workflow-github": patch
---

The builder has the starters of a workspace (D366). Give the new prop `starters`, a store with `list`, `save` and `remove`. A person saves the open workflow as a starter and selects the values that become blanks. The gallery shows the starters of the workspace before the starters of the builder. A secret stops the save. Each save and each remove gives a span `workflow.builder.starter`.

PATCH: a new optional prop and new types.
