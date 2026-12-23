---
"@mark1russell7/workflow-runner": minor
---

A run that the runner starts for a step has a trace of its own (a junction). The short span `workflow.launch` in the trace of the step and the span of the called run link to each other. The new option `callTraces` with the value `parent` keeps the called run below the step, as before. The package needs `@mark1russell7/otel-ts` 0.19 and `@mark1russell7/service` 0.15.1. That version of `service` accepts otel-ts 0.19, thus an install gives no peer warning. MINOR: before 1.0.0, a change of the default is a break.
