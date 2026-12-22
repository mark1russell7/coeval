---
"@mark1russell7/workflow": patch
"@mark1russell7/workflow-runner": patch
---

A condition, an input or an output of a workflow can hold a formula of another language: `{ type: ["formula", engine], value: { program, inputs } }`. `vexFormulas(vex, domains)` makes the engine of Vex. The option `formulas` of `checkWorkflow`, `workflowRunner` and `triggerInputs` takes the engines.

PATCH: new exports and optional options. The versions are before 1.0.0.
