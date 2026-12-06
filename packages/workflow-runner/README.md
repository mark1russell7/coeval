# @mark1russell7/workflow-runner

This package runs a workflow document of `@mark1russell7/workflow`. Each step is one call of a procedure. The runner keeps one append-only record for each run.

## Use

```ts
import { memoryStore, workflowRunner } from "@mark1russell7/workflow-runner";
import { realClock } from "@mark1russell7/algebra/clock";

const runner = workflowRunner({
  procedures: { "git.clone": { idempotent: true } },
  call: async ({ procedure, inputs, key }) => host.call(procedure, inputs, key),
  access: ({ from, access, target }) => grants.check(from, access, target),
  redact: (value) => secrets.redact(value),
  store: memoryStore(),
  clock: realClock,
});

const result = await runner.start({ doc, owner: "technical", trigger: { kind: "manual", id: "m-1" } });
```

## The ports

| Port | Task |
| --- | --- |
| `procedures` | The facts of each procedure: its workspace inputs, and `idempotent` when it removes a second call with the same key. |
| `call` | The host does one call. A secret input stays a reference, and the host reads its value. |
| `access` | The grant check. A deny, a throw and an unknown procedure each refuse the effect. |
| `redact` | The host removes each secret value from a value before the record. |
| `store` | The store of the records. An append at a wrong place gives `RecordConflict`. |
| `clock` | The clock of the time limits and the retry waits. |

## The run budget

The runner limits the runs that start in one workspace in a time. The limit `starts` (default 120) and the limit `startWindow` (default 10 minutes) set it. A run over the budget ends as `refused` with no call. A refused run does not count.

A store that gives the port `starts` makes the budget cover each runner of the store. With no such port, each runner counts its own runs. The decision D234 in `docs/DECISIONS.md` gives the reasons.

## The record

The record of a run is also the log of its resume. `runner.resume(run)` answers each recorded effect from the record, then it runs live. A call with a start and no end calls again only for an idempotent procedure. Else the run ends as `in-doubt`.

The decision D225 in `docs/DECISIONS.md` gives the reasons and the case against.

## The run graph

`runGraph(entries)` gives the graph of a run from its record. The nodes and the edges are the graph of the builder for the document of the run. Each node gets a state, a time and an outcome.

```ts
import { foldRunRecord, runFold, runGraph, runGraphOf } from "@mark1russell7/workflow-runner/graph";

const past = runGraph(await store.read(run)); // a past run
let fold = runFold(); // a live run: fold only the new entries after each append
fold = foldRunRecord(fold, await store.read(run));
const live = runGraphOf(fold);
```

| State | Statuses of the record |
| --- | --- |
| `waiting` | The node has not started. |
| `running` | A try started and has no end, also while the step waits for a retry. |
| `done` | `succeeded` |
| `failed` | `failed`, `timed-out`, `refused`, `in-doubt`. A step with no end in a run that ended is also failed. |
| `skipped` | `skipped`, `cancelled`. A step of a job that ended before it is also skipped. |

- A replay folds the first entries of a record. A live view and a replay use one fold, so they show the same graph.
- A step of a job with a matrix has one run for each row. It runs until each row ends, and it shows the worst status of its rows.
- Each run of a step holds its calls: the procedure, the try, the inputs after the redaction, and the outcome. It also holds the output of the step.
- The entry `/graph` has no import of the engine, so a browser page can use it.
