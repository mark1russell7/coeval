---
"@mark1russell7/workflow-github": patch
---

The run graph shows each step that called a workflow as a node, with the state of the called run. `mountRunGraph` has two new optional props. `onOpenRun` opens the called run after a click on its node. `runs` gives the name and the newest state of each called run. PATCH: before 1.0.0, a feature is a PATCH.
