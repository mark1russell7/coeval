---
"@mark1russell7/workflow-github": patch
---

The new entries `/catalog` and `/catalog/records` give the builder and the run view as components of the catalog of splay. Each has a component record and a mount function, with a span and metrics for each render and a log record for a wrong row.

The builder has the new optional props `doc` and `onEdit`. `onEdit` gets each edit as `{ change, doc }`: the typed change and the new document.

PATCH: a new entry and new optional props. The version is before 1.0.0, and nothing is removed.
