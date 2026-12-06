---
"@mark1russell7/workflow-github": patch
---

The entry `/builder` has the new function `mountRunGraph` (W29, D231). It draws the jobs of a run with the layout of the builder. A click on a step shows the inputs and the output of each call. The slider replays the record, and `update` gives a longer record of a live run.
