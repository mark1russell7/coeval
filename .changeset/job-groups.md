---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
"@mark1russell7/workflow-github": patch
---

A named group of jobs repeats as one unit until a condition (D361). A workflow gets the optional field `groups`, with the jobs and a rule `{ until, passes, every, within, carry }`. Each pass runs each job of the group one time, and the jobs after the group read the last pass. The check gives `group-cycle` when a job outside the group is between two of its jobs. The run graph has the passes of each repeated step and each group. The GitHub mode refuses a group with `github-repeat`.

PATCH: an optional field, new exports and optional fields of the graph. Before 1.0.0, a feature is a PATCH.
