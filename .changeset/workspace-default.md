---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
---

A workspace input can tell its default workspace with the keyword `x-workspace-default`: `caller` or `{ workspace }`. A `null` or a missing value then gets the grant check of that default (D250).
