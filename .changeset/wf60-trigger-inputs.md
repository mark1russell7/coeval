---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
---

Each trigger can have an `id` and a map `inputs` from the fields of the event to the inputs of the workflow (D241). `triggersOf` and `triggerIdOf` give the triggers, and `triggerInputs` of the runner evaluates a map. The check warns about a step that reads the event. Each new field is optional.
