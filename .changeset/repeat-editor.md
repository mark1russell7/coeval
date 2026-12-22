---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-github": patch
---

The builder edits the loops of a workflow (D254, D361). A step gets a rule with its condition, its limits and the value for the next pass. A part "Loops of jobs" makes a group of jobs that repeats. The editor tells that GitHub Actions has no loop, and a GitHub workflow with the rule shows the error in the editor. The run view shows each pass of a step, of a job and of a group. Each pass has its status, its time and the answer of its condition. The function `refChoices` offers the reads of a pass: `pass.number`, `pass.carry` and `pass.value` with the fields of the output.

PATCH: more choices and more parts of the page. No export changes.
