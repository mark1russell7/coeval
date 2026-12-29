# @mark1russell7/workflow

A workflow as a document of coeval: triggers, jobs, steps that call procedures, the data between the steps, conditions, matrices and references to secrets.

```ts
import { SAMPLE_WORKFLOW, checkWorkflow, workflowGraph, workflowMachine } from "@mark1russell7/workflow";

const issues = checkWorkflow(SAMPLE_WORKFLOW); // [] for a good workflow
const graph = workflowGraph(SAMPLE_WORKFLOW); // the nodes, the edges and the layers of the jobs
const machine = workflowMachine(); // the kernel machine of the language
```

- `checkWorkflow` gives each problem with its JSON path. It takes a grant check of the workspaces and a catalog of procedures as options.
- `workflowGraph` gives the triggers, the jobs and the steps, with the edges of the needs and of the data.
- `workflowMachine` gives the machine for `check`, `prepare` and `run` of the kernel. A call of a procedure is one effect, with the path of the procedure as its kind.
- `workflowDependents` gives the workflows of a set that call one workflow, with the names of the outputs that each caller reads.
- `workflowCallCycles` gives each group of workflows of a set that call each other, with a shortest cycle of each group.
- A workflow that calls itself can state a limit: `recursion: { depth: 3 }`. The first run and 3 recursive runs then start in one chain of calls.
- With `{ unlimited: true }`, `workflowCallCycles` gives only the cycles through no workflow that states a limit. A host refuses a save on such a cycle.
- `jobOutputs` gives each declared output of each job with its source and its type. The check compares that type with the input that takes it.
- `workflowValueChoices` gives the outputs of the other workflows of the workspace that a step can read. `takeWorkflowValue` adds the call step and the reference.
- `workflowChanges` gives the change algebra of a workflow for the entry `/versions` of `@mark1russell7/coeval`. With `decide`, a person keeps or drops each change of an agent.
- `diffWorkflow` gives the changes between two documents, `applyWorkflowChanges` applies them and `inverseOf` gives the changes back. A change holds the value before it, thus it does not write over a later edit (D395).
- The changes of a form are in the same algebra: `renameJob`, and `setText` for a text that a person typed. The field `when` guards a second place, and `entry` marks an entry with a free name (D406).
- `TEXT_SHAPES` reads the typed texts of the plain values. A host adds its own shapes, for example for an expression: `workflowChanges(workspace, { shapes })`.
- `workflowChangeText` gives the words of a change, and `workflowChangePlace` gives its job and its step for a diagram.
- A step that calls a workflow can have the `mode` `call` (the step waits for the outputs) or `start` (the step gives the run id).

```ts
import { workflowCallCycles, workflowDependents } from "@mark1russell7/workflow";

const step = (id: string) => ({ type: "step", value: { id: "s", do: { type: ["procedure", "workflow", "team", id], value: {} } } });
const flow = (id: string, calls: string) => ({ id, doc: { type: "workflow", value: { name: id, workspace: "team", triggers: [], jobs: { main: { type: "job", value: { steps: [step(calls)] } } } } } });
const set = [flow("a", "b"), flow("b", "a")];

workflowDependents(set, "b"); // [{ id: "a", outputs: [], whole: false }]
workflowCallCycles(set); // [{ workflows: ["a", "b"], path: ["a", "b", "a"] }]
```

## A formula of another language

A condition, an input or an output can hold a formula of another language, for example Vex. The host gives the language as an engine.

```ts
import { checkWorkflow, formulaLanguage, vexFormulas, workflowMachine } from "@mark1russell7/workflow";
import * as vex from "@mark1russell7/vex";
import { NumDomain } from "@mark1russell7/vex-domains";

const engine = vexFormulas(vex, [NumDomain]);
const machine = workflowMachine(formulaLanguage(engine)); // for `check`, `prepare` and `run` of the kernel
const issues = checkWorkflow(doc, { formulas: [engine] });
```

This condition is true when the total of an order is more than 100:

```json
{
  "type": ["formula", "vex"],
  "value": {
    "program": { "type": ["ops", "gt"], "value": [{ "type": "ref", "value": ["self", "total"] }, 100] },
    "inputs": { "total": { "type": "ref", "value": ["names", "steps", "order", "total"] } }
  }
}
```

- The program reads only the values of `inputs`. Each input is an expression of the workflow, so the graph and the checks see each reference.
- The check gives `formula-program` for a program that the engine refuses. It gives `formula-input` for an input that the document does not give.
- The result is a JSON value. A list of Vex becomes a JSON list. A value with no JSON form, for example a vector, is an error.
- A formula cannot read a secret.
- An engine of your own is an object with `name` and `read(program)`.

The design is in [`docs/WORKFLOW.md`](https://github.com/mark1russell7/coeval/blob/main/docs/WORKFLOW.md).
