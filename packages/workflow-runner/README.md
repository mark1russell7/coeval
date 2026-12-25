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
| `workflow` | Optional. The host gives the document and the owner of the workflow that a step calls. The runner starts the run. |
| `access` | The grant check. A deny, a throw and an unknown procedure each refuse the effect. |
| `redact` | The host removes each secret value from a value before the record. |
| `store` | The store of the records. An append at a wrong place gives `RecordConflict`. |
| `reconcile` | Optional. The host tells if a call in doubt happened, and its outcome. |
| `clock` | The clock of the time limits and the retry waits. |
| `formulas` | Optional. The engines of the formulas in the conditions, the inputs and the outputs, for example `vexFormulas(vex, domains)`. |
| `warn` | Optional. The runner tells the host that a second process uses its `holder` id. The default is a log record with the severity WARN. |

## The schedules

A document tells its times in a trigger `schedule`. The entry `/service` has the scheduler that starts the runs.

```ts
import { runQueue, scheduler } from "@mark1russell7/workflow-runner/service";
import { loop } from "@mark1russell7/service/loop";

const queue = runQueue(runner, 100);
const schedules = scheduler({ workflows: () => store.workflows(), offer: queue.offer });
loop(schedule, schedules.round, { name: "schedules" }).start(); // `schedule` is a period of 15 s, for example
```

- Each due time starts one run. The due time is in the id of the event, so a second offer gives the same run.
- A full queue keeps the due time, and the next tick offers it again.
- Give the field `since` of each workflow from the store. The scheduler then takes the due times of the time when no process ran.
- After missed due times, one run starts, and `event.data.missed` has the count of the others. The option `missed: "all"` starts each one.
- The fire times come from the entry `/cron` of `@mark1russell7/algebra`. The option `cron` gives other functions of the type `CronHome`.
- Each due time gives a span `coeval.workflow.schedule` and a point of `coeval.workflow.schedule.lateness`. A bad schedule gives one log record.

## The lease of a run

A run record holds the lease of its run. The runner renews the lease after each third of its time (the limit `lease`, default 60 seconds).

- Each running job of a run can wait for a retry, with the limit `releaseWait` or more left. Then the runner releases the lease. The default of `releaseWait` is the time of the lease.
- The release is one entry with the field `due`. A recovery does not take the run before `due` and one lease time, and it reports the run in `waiting`.
- At the end of the wait, the runner takes the lease again. During the wait it looks at the record, first after one lease time and then less often.
- When another runner took the run, the first runner stops with `RunMoved`. The fields `run`, `holder` and `until` tell where the run goes on. `RunMoved` is a `RecordConflict`.
- Each runner instance writes a random nonce in its leases. A live lease with the same `holder` id and another nonce gives `RunHeld` and a warning to the port `warn`.
- A restart with a stable `holder` id waits for the end of its old lease. `recover({ within: 120_000 })` tries each held run again at the end of its lease, for 2 minutes at most.
- A store can write an entry and then fail to answer. The runner reads the record after each failed append, and an entry at its place is a success.
- Each of these events gives one point of the counter `coeval.workflow.lease.events`.

### A planned restart

`close` gives the runs to the next process with no wait for a lease. Call it when the process gets its stop signal.

```ts
const { released, kept } = await runner.close({ within: 20_000 });
```

- From this call, no run and no call of a step starts. `start`, `resume`, `recover` and `settle` reject with `RunnerClosed`.
- The runner waits for the live calls, for the time `within` (default 20 seconds). Their outcomes go into the record.
- Then it releases the lease of each run. The promise of each such run rejects with `RunnerClosed`, and the next recovery takes the run at once.
- An idempotent call that still runs at the end of the time gets the abort signal. The next runner calls again with the same key.
- Another call that still runs keeps the lease of its run. The report gives it in `kept`, with the addresses of the calls. When the process then stops, the call is in doubt.
- Close a run queue before the runner. A request that stays in a queue is not in a record.

The decision D236 in `docs/DECISIONS.md` gives the reasons.

## A step that calls a workflow

A step calls a workflow in one of two modes. With the mode `call`, the step waits, and its value is the outputs of the called run. With the mode `start`, the step does not wait, and its value is `{ run }`, the id of the called run.

```ts
const runner = workflowRunner({
  ...ports,
  procedures: { "workflow.team.build": { workflow: true } },
  workflow: async ({ procedure }) => {
    const saved = await documents.find(procedure);
    return saved === undefined ? undefined : { doc: saved.doc, owner: saved.workspace, document: saved.id };
  },
});
```

- The runner writes the entry `child` with the id of the called run, and then it starts that run in the same store. Each try and each resume finds the same run.
- The wait holds no process. The runner releases the lease, and the release names the called runs in `children`. A wait with no time limit has no timer.
- The end of the called run wakes the caller. After a restart, `recover` takes each called run and then its caller. The caller ends one time.
- A recovery with another `holder` id takes the caller one lease time after the end of the called run. Until then, the caller is in `waiting` with its `children`.
- `waitEndOf` gives that time for the release in a record. `leaseOf` gives the last lease of an open run, and `isRelease` tells if it is a release.
- `runGraph` gives the called runs of each step in the field `calls`, with the state of each run from the outcome of the call.
- A called run that does not succeed fails the step with the code `#CALL!`. A retry of the step gives the same run and the same end.
- The time limit of the step ends the wait, and the called run goes on. After a restart, the time limit of the step starts again.
- Keep the record of a called run while its caller is open. With no record, a resume of the caller starts the workflow again.
- Without the port `workflow`, the port `call` gets the call, and the host starts the workflow. A step with the mode `start` then makes the document `invalid`.

Each call gives one span `coeval.workflow.call` and one point of the histogram `coeval.workflow.call.duration`. A call with no value also gives a log record. They have the mode and the outcome, and only the span has the run id. The signals go to the global providers of `@opentelemetry/api`.

The decision D266 in `docs/DECISIONS.md` gives the reasons.

## The run budget

A workflow can state a recursion limit in its field `recursion: { depth }`. The runner refuses the run that is over the limit, before its first call.

- The run ends as `refused` with the code `#RECURSION!`. The step that called it gets the same code, and the spans have it in `error.type`.
- The limits `loops` and `callDepth` stay the upper limits. A stated limit above them is the problem `recursion-depth`, and the run ends as `invalid`.

The runner limits the runs that start in one workspace in a time. The limit `starts` (default 120) and the limit `startWindow` (default 10 minutes) set it. A run over the budget ends as `refused` with no call. A refused run does not count.

A store that gives the port `starts` makes the budget cover each runner of the store. With no such port, each runner counts its own runs. The decision D234 in `docs/DECISIONS.md` gives the reasons.

## The record

The record of a run is also the log of its resume. `runner.resume(run)` answers each recorded effect from the record, then it runs live. A call with a start and no end calls again only for an idempotent procedure. Else the run ends as `in-doubt`. `runner.settle` opens such a run again after an answer.

The decision D225 in `docs/DECISIONS.md` gives the reasons and the case against.

`sweepBlobs` removes the blobs that no record names, for example the blob of an append that stopped before its entry (D365). A blob goes only after a grace time, one day by default. Use a blob store that has blobs of the runs only.

```ts
import { blobStore, folderBytes } from "@mark1russell7/backup";
import { blobRecords, sweepBlobs } from "@mark1russell7/workflow-runner";

const bytes = folderBytes("data/run-blobs");
const blobs = blobStore(bytes);
const store = blobRecords(records, blobs);
const report = await sweepBlobs({ blobs, bytes, records: { runs: listRuns, stored: store.stored }, state, now: Date.now() });
// Keep report.state for the next sweep.
```

The limit `recordBytes` bounds the record of one run (default 100,000,000 bytes of JSON text). A run at the limit starts no more work and ends as `failed`. Its reason gives the bytes of the record and the limit. An effect that started still writes its outcome. The decision D364 gives the reasons.

## The reconcile port

A host can give the optional port `reconcile`. The runner asks it about each call in doubt of a procedure that is not idempotent. The host finds the call by the key, the try and the number of the call in its try.

```ts
const runner = workflowRunner({
  ...ports,
  reconcile: async ({ key, try: attempt, call: number }) => {
    const call = await ledger.find(key, attempt, number);
    if (call === undefined) return { kind: "unknown", why: "The ledger has no entry." };
    if (call.state === "running") return { kind: "running", why: "The call has no result yet.", after: 5000 };
    if (call.state === "cancelled") return { kind: "not-happened", why: "The host cancelled the call." };
    return { kind: "happened", outcome: { ok: true, value: call.value } };
  },
});
```

| Answer | The runner |
| --- | --- |
| `happened` | It records the outcome as the `effect-end` of the effect, with `reconciled: true`. It does not call again, and the run continues. |
| `not-happened` | It records a failure with the code `#LOST!`. The retry rule of the step applies. |
| `not-happened` with `again: true` | It records the same failure and calls again in the same try. The new call has the same key and the next number `call`. |
| `running` | It waits `after` milliseconds and asks again. The default wait grows from 1 second. |
| `unknown` | It records no outcome. The run ends as `in-doubt`, as with no port. |

The field `moment` of the question tells when it comes:

- `resume`: a resume found a call with a start and no outcome.
- `limit`: the time limit of the step ended during the call. The host has the time `reconcileGrace` (default 5 seconds) for its answer. The call itself can also give its outcome in that time, and the first outcome wins.
- `settle`: the host called `settle` for a run in doubt.

These rules hold for each question:

- An answer of a wrong shape and no answer in the limit `reconcile` (default 30 seconds) give `in-doubt`. After a throw, the runner asks again in that limit.
- Give `not-happened` only when the host can stop a late arrival of the call. Else give `unknown`.
- Give `happened` with `ok: true` only with the full value of the call. Each question on one call gets the same answer.
- A later resume answers from the record and does not ask again. The decisions D235 and D323 in `docs/DECISIONS.md` give the reasons.

Each answer gives one point of the counter `coeval.workflow.reconcile.answers` and one event on the span of the step.

## The end of a doubt

A run that ended as `in-doubt` is not lost. `doubtsOf` gives its open calls for a view, and `settle` takes the answers.

```ts
const doubts = doubtsOf(await store.read(run));
const result = await runner.settle({
  run,
  by: "operator-7",
  answers: [{ at: doubts[0].at, answer: { kind: "happened", outcome: { ok: true, value: { id: 41 } } } }],
});
```

- The runner asks the `reconcile` port about each call with no answer in the request. A service can thus call `settle({ run })` after a new fact.
- With an answer for each call, the run is open again. The step goes on in the same try, and each step that the doubt cancelled starts.
- With an open call left, the record does not change. The field `doubts` of the result gives these calls and the reasons.
- The first answer about a call wins. A second `settle` gives the same outcome, also after a stop in the first one.
- The time in doubt does not count for the time limit of a job or of a loop.
- The host checks that the person can settle the run. The runner checks the grant before a question to the port only.
- A step that called the run in doubt keeps its failure. A retry of that step finds the new end.
- The function `open` of a store also gives the runs that `settle` opened again. `isOpenRun` tells it from the entries.

## The span tree

Each run gives a tree of OpenTelemetry spans. The runner uses the global tracer of `@opentelemetry/api` and registers nothing. With no provider in the host, the spans do nothing.

```text
workflow.run Build
├─ workflow.job build
│  ├─ workflow.step fetch
│  └─ workflow.step test      ← an event `exception` for each try that fails
└─ workflow.job ship
   └─ workflow.step publish
      └─ workflow.launch      ← the runner starts a workflow for the step: a link to workflow.run Child

workflow.run Child            ← a trace of its own: a link back to workflow.launch
└─ workflow.job inner
```

- A run is a child of the active span at `start`. The host does each call with the span of the step as the active span. Thus a run that the host starts in its port `call` is in the trace of the step.
- A run that the runner starts through the port `workflow` has a trace of its own (a junction). The short span `workflow.launch` stays in the trace of the step, and it ends when the run has its first entry.
- The two spans of a junction link to each other. Thus a run of hours makes no large trace, and each side keeps its own sampling.
- The option `callTraces: { call: "parent", start: "parent" }` puts the called run below the span of the step. Each mode has its own value.
- The called run gets the planned ids of its junction from a tracer provider of `@mark1russell7/otel-ts`. With another provider, only the link back joins the two traces.
- A child run in another process needs the trace context in the call. The transport of the host carries it.
- Each pass of a group of jobs has its own job spans, with `workflow.group.id` and `workflow.group.pass`.
- Each pass of a repeated step has a span below the span of the step. Each row of a matrix has its own `workflow.step.instance`.
- Each error of a step is an event `exception` on its span, with the text after `redact` and the number of the try. The span is an error only when the step ends with an error.
- The `start` entry keeps the `traceparent` of the first span of the run. A resume continues that trace, with `workflow.run.resumed` and a link to the span of its caller.
- A step or a job with a recorded end does no work at a resume, so it gets no second span.

| Attribute | Spans | Value |
| --- | --- | --- |
| `cicd.pipeline.name` | run | The name of the workflow |
| `cicd.pipeline.run.id` | all | The run id |
| `cicd.pipeline.result` | run | `success`, `failure`, `error` or `cancellation` |
| `cicd.pipeline.task.name` | job, step | The id of the job |
| `cicd.pipeline.task.run.result` | job | The result of the job, in the same words, with `skip` and `timeout` |
| `workflow.workspace`, `workflow.document.id`, `workflow.trigger.kind`, `workflow.run.resumed` | run | The facts of the start |
| `workflow.step.id`, `workflow.step.instance`, `workflow.step.tries`, `workflow.step.pass` | step | The step, its key in the record, its last try and its pass |
| `coeval.workflow.call.mode` | launch | The mode of the step: `call` or `start` |
| `junction.role` | launch, called run | `stub` or `root` |
| `workflow.status` | all | The final status, as in the record |
| `error.type` | all | The code of the error, for example `#CALL!`, or the final status |

`WORKFLOW_ATTRIBUTES` and `WORKFLOW_SPANS` export these names. The decisions D274 and D387 in `docs/DECISIONS.md` give the reasons.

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

## The calls and the files of a run

The entry `/views` has pure functions for a page of one run. It has no import of the engine, so a browser page can use it. A host that keeps a document for each run gives the documents as `RunHead` values.

```ts
import { callStackOf, callsOfRun, runBlobsOf, runParentOf } from "@mark1russell7/workflow-runner/views";

const parent = runParentOf(start, readRun); // the run and the step that called this run
const calls = callsOfRun(entries, heads); // each call to a workflow, with the run that it started
const stack = callStackOf(entries, heads); // the callers of this run, the first one first
const blobs = runBlobsOf(entries); // the large results that the record keeps outside its entries
```

- The idempotency key of the call joins a call and its run. A second try gives one call.
- The option `called` tells which procedures start a workflow. With no option, only a call with an entry `child` counts.
- A run with no document stays in the stack with `known: false`. Such a call has no `run`.
- `callsOutsideGraph` leaves out the calls that the run graph shows with a run.
- `DEFAULT_LIMITS.lease` of the root entry is the default lease time, for a page that shows a wait.
