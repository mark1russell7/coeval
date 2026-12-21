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
- `jobOutputs` gives each declared output of each job with its source and its type. The check compares that type with the input that takes it.
- `workflowValueChoices` gives the outputs of the other workflows of the workspace that a step can read. `takeWorkflowValue` adds the call step and the reference.
- A step that calls a workflow can have the `mode` `call` (the step waits for the outputs) or `start` (the step gives the run id).

```ts
import { workflowCallCycles, workflowDependents } from "@mark1russell7/workflow";

const step = (id: string) => ({ type: "step", value: { id: "s", do: { type: ["procedure", "workflow", "team", id], value: {} } } });
const flow = (id: string, calls: string) => ({ id, doc: { type: "workflow", value: { name: id, workspace: "team", triggers: [], jobs: { main: { type: "job", value: { steps: [step(calls)] } } } } } });
const set = [flow("a", "b"), flow("b", "a")];

workflowDependents(set, "b"); // [{ id: "a", outputs: [], whole: false }]
workflowCallCycles(set); // [{ workflows: ["a", "b"], path: ["a", "b", "a"] }]
```

The design is in [`docs/WORKFLOW.md`](https://github.com/mark1russell7/coeval/blob/main/docs/WORKFLOW.md).
