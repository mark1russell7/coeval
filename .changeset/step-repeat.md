---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": minor
"@mark1russell7/workflow-github": patch
---

A step repeats until a condition (D254). The field `repeat` has `until`, `passes`, `every`, `within` and `carry`. The runner records each pass as an instance `job/step#n` and a new record entry `pass`. The runner limit `repeatPasses` counts all the passes of a run. A reader of records that knows each kind of entry must read the kind `pass`.
