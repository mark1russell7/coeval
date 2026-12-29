# @mark1russell7/workflow-runner

## 0.9.6

### Patch Changes

- 55d546d: `runBlobsOf` gives the words "a value of the run" for each unknown place, also when an object inherits the name of the place.
- Updated dependencies [55d546d]
- Updated dependencies [55d546d]
  - @mark1russell7/workflow@0.5.0
  - @mark1russell7/coeval@0.43.2

## 0.9.5

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).
- Updated dependencies
  - @mark1russell7/coeval@0.43.1
  - @mark1russell7/workflow@0.4.10

## 0.9.4

### Patch Changes

- Updated dependencies [ffbcd1a]
  - @mark1russell7/coeval@0.43.0
  - @mark1russell7/workflow@0.4.9

## 0.9.3

### Patch Changes

- 076d5f9: The new entry `/views` has pure functions for a page of one run. They read the calls to other workflows, the callers of the run and its large results. The root entry exports `DEFAULT_LIMITS`. PATCH: before 1.0.0, a feature is a PATCH.
- Updated dependencies [076d5f9]
- Updated dependencies [076d5f9]
  - @mark1russell7/coeval@0.42.3
  - @mark1russell7/workflow@0.4.8

## 0.9.2

### Patch Changes

- 22eae7a: A schedule needs no cron functions of the host. The option `cron` of `scheduler` and the prop `nextFires` of the builder have a default: the entry `/cron` of `@mark1russell7/algebra` 0.9.19. The builder thus shows the next starts of each schedule. PATCH: before 1.0.0, a feature is a PATCH.
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
  - @mark1russell7/coeval@0.42.2
  - @mark1russell7/workflow@0.4.7

## 0.9.1

### Patch Changes

- c194057: `runGraph` gives the called runs of each step in the new field `calls`: the id, the mode and the state of each run. The new exports `leaseOf`, `isRelease` and `waitEndOf` give the wait rule of a released lease. A workflow that states a recursion limit equal to the limit `loops` of the runner gets the code `#RECURSION!`. Before, that refusal had no code. PATCH: before 1.0.0, a feature and a fix are a PATCH.

## 0.9.0

### Minor Changes

- 21548f4: A run that the runner starts for a step has a trace of its own (a junction). The short span `workflow.launch` in the trace of the step and the span of the called run link to each other. The new option `callTraces` with the value `parent` keeps the called run below the step, as before. The package needs `@mark1russell7/otel-ts` 0.19 and `@mark1russell7/service` 0.15.1. That version of `service` accepts otel-ts 0.19, thus an install gives no peer warning. MINOR: before 1.0.0, a change of the default is a break.

## 0.8.1

### Patch Changes

- 50d9d8a: The declarations of the build mark each exported name with `export`, because the new version of the build tool prints them so. The API is the same.
- Updated dependencies [50d9d8a]
- Updated dependencies [50d9d8a]
  - @mark1russell7/coeval@0.42.1
  - @mark1russell7/workflow@0.4.6

## 0.8.0

### Minor Changes

- c1a0dd0: The limit `recordBytes` bounds the record of one run (D364). The default is 100,000,000 bytes of JSON text. A run at the limit starts no more work and ends as `failed`. Its reason gives the bytes of the record and the limit. An effect that started still writes its outcome. The span of the run has the bytes in `workflow.record.bytes`.
  
  MINOR: a run with a record above the default limit ended as `succeeded` before. Set a higher `recordBytes` to keep that result.
- c1a0dd0: A runner with no port `warn` gives each warning as a log record with the severity `WARN`. The record goes to the global logger provider of `@opentelemetry/api`, with the kind of the warning and the run id. Before, the default was `console.warn`.
  
  MINOR: the default no longer writes to the console. Give the port `warn` to keep a line on the console.

### Patch Changes

- c1a0dd0: `sweepBlobs` removes the blobs that no run record names (D365). An append that stops between its blob and its entry leaves such a blob. The sweep waits for a grace time, one day by default, and gives its state as data for the next sweep. A runner in another process can append during a sweep. For that, give a blob store with the method `has`: `blobRecords` then looks for each blob after the entry.
  
  PATCH: new exports, and an optional method of the blob port.
- c1a0dd0: A named group of jobs repeats as one unit until a condition (D361). A workflow gets the optional field `groups`, with the jobs and a rule `{ until, passes, every, within, carry }`. Each pass runs each job of the group one time, and the jobs after the group read the last pass. The check gives `group-cycle` when a job outside the group is between two of its jobs. The run graph has the passes of each repeated step and each group. The GitHub mode refuses a group with `github-repeat`.
  
  PATCH: an optional field, new exports and optional fields of the graph. Before 1.0.0, a feature is a PATCH.
- c1a0dd0: A schedule trigger starts its runs (D360). The entry `/service` of the runner has `scheduler`: its `tick` offers one run for each due time, and a full queue loses no due time. A second offer of a due time gives the same run id, thus one run. The host gives the cron functions as a port, and `@mark1russell7/algebra/cron` fits it. `@mark1russell7/workflow` has `nextFires` and `schedulesOf`. The builder has the prop `nextFires`: a schedule shows its next starts, or the reason that it has none.
  
  PATCH: new exports and one optional prop. Before 1.0.0, a feature is a PATCH.
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
  - @mark1russell7/coeval@0.42.0
  - @mark1russell7/workflow@0.4.5

## 0.7.0

### Minor Changes

- 8b9d193: `close` prepares a planned restart. The runner starts no more work, waits for the live calls and releases the lease of each run. The next recovery takes these runs at once.
  
  - `recover({ within })` tries a held run again at the end of its lease, and a waiting run at its time `after`.
  - A run that another runner took gives `RunMoved`, with the run, the holder and the end of the lease. The runner learns it during a long wait, not only at its end.
  - After a failed append, the runner reads the record. An entry that the store wrote is a success, also when its reply did not come.
  - The counter `coeval.workflow.lease.events` counts these events, and `close` has the span `workflow.close`.
  
  MINOR: before 1.0.0, a breaking change raises MINOR. The type `WorkflowRunner` has the new function `close`, and each implementation must give it. The `name` of the error of a moved run is `RunMoved`, and the class extends `RecordConflict`.
- 8b9d193: An answer ends the doubt of a run. `settle` takes the answers of a person or asks the `reconcile` port, and the run goes on in the same try. `doubtsOf` gives the open calls.
  
  - The runner asks the `reconcile` port also at the time limit of a step, in the limit `reconcileGrace` (default 5 seconds). After a throw, it asks again in the limit `reconcile`.
  - The port has the new answers `running` and `not-happened` with `again: true`. A call and a question have the number `call`.
  - A resume from a record that stops after the end of a failed, refused or doubtful job gives the correct status. Before, the run ended as `succeeded`.
  
  MINOR: before 1.0.0, a breaking change raises MINOR. The function `open` of a store must also give the runs that `settle` opened again (`isOpenRun` tells it). A run can leave the status `in-doubt`, and a question after a throw of the port takes time.

### Patch Changes

- 3d25be5: A workflow can call itself with a stated limit: `recursion: { depth: 3 }`. The runner refuses the call that is over the limit with the code `#RECURSION!`, and the calling step gets that code.
  
  - `recursionDepthOf` reads the limit. `checkWorkflow` has the option `maxRecursion` and the problem `recursion-depth`.
  - `workflowCallCycles` has the option `unlimited`: only the cycles through no workflow with a limit.
  - The entry `end` of a record has the optional field `code`.
  
  PATCH: before 1.0.0, a feature raises PATCH. Each new field and each new option is optional.
- 8b9d193: A condition, an input or an output of a workflow can hold a formula of another language: `{ type: ["formula", engine], value: { program, inputs } }`. `vexFormulas(vex, domains)` makes the engine of Vex. The option `formulas` of `checkWorkflow`, `workflowRunner` and `triggerInputs` takes the engines.
  
  PATCH: new exports and optional options. The versions are before 1.0.0.
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [3d25be5]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
  - @mark1russell7/coeval@0.41.0
  - @mark1russell7/workflow@0.4.4

## 0.6.0

### Minor Changes

- 16d074f: A step calls a workflow in one of two modes (D266). With the field `mode` as `call`, the step waits for the outputs of the called run. With `start`, it gives the run id. The optional port `workflow` of the runner gives the document, and the runner starts the run in the same store. The wait is in the record: a caller releases its lease, and any runner goes on after the end of the called run. A reader of records that knows each kind of entry must read the new kind `child`. A resume after a late stop keeps the outputs of the run.

### Patch Changes

- 16d074f: Each run gives a tree of OpenTelemetry spans: the run, its jobs and its steps. A pass of a repeated step has its own span. Each error of a step is an event on its span, with the text after the port `redact`.
  
  A workflow that a step starts is in the trace of its parent. The `start` entry of a record has the optional field `traceparent`, so a resume continues the trace of the run.
  
  The package exports the names `WORKFLOW_SPANS` and `WORKFLOW_ATTRIBUTES`. It uses the global tracer of `@opentelemetry/api`. With no provider, the spans do nothing.
  
  PATCH: new spans, new exports and an optional field. Before 1.0.0, a feature is a PATCH.
- Updated dependencies [16d074f]
- Updated dependencies [16d074f]
- Updated dependencies [37e825c]
- Updated dependencies [37e825c]
  - @mark1russell7/coeval@0.40.0
  - @mark1russell7/workflow@0.4.3

## 0.5.9

### Patch Changes

- Updated dependencies [b9598db]
  - @mark1russell7/coeval@0.39.9
  - @mark1russell7/workflow@0.4.2

## 0.5.8

### Patch Changes

- Updated dependencies [8096616]
  - @mark1russell7/coeval@0.39.8
  - @mark1russell7/workflow@0.4.1

## 0.5.7

### Patch Changes

- Updated dependencies [321fc58]
  - @mark1russell7/workflow@0.4.0

## 0.5.6

### Patch Changes

- Updated dependencies [1628c56]
  - @mark1russell7/coeval@0.39.7
  - @mark1russell7/workflow@0.3.5

## 0.5.5

### Patch Changes

- Updated dependencies [b4078ca]
- Updated dependencies [72b6de2]
  - @mark1russell7/coeval@0.39.6
  - @mark1russell7/workflow@0.3.4

## 0.5.4

### Patch Changes

- Updated dependencies [6f8f1d9]
  - @mark1russell7/coeval@0.39.5
  - @mark1russell7/workflow@0.3.3

## 0.5.3

### Patch Changes

- Updated dependencies [04a44b8]
  - @mark1russell7/workflow@0.3.2

## 0.5.2

### Patch Changes

- Updated dependencies [9ba5d92]
  - @mark1russell7/coeval@0.39.4
  - @mark1russell7/workflow@0.3.1

## 0.5.1

### Patch Changes

- Updated dependencies [460bf4c]
- Updated dependencies [f82814a]
- Updated dependencies [c783fe5]
  - @mark1russell7/workflow@0.3.0
  - @mark1russell7/coeval@0.39.3

## 0.5.0

### Minor Changes

- b4b1dbd: A step repeats until a condition (D254). The field `repeat` has `until`, `passes`, `every`, `within` and `carry`. The runner records each pass as an instance `job/step#n` and a new record entry `pass`. The runner limit `repeatPasses` counts all the passes of a run. A reader of records that knows each kind of entry must read the kind `pass`.

### Patch Changes

- 5800655: The time limit of a job counts from its recorded start, also across a resume. Before this fix, each resume of a run gave the job a new full limit.
- Updated dependencies [b4b1dbd]
  - @mark1russell7/workflow@0.2.9

## 0.4.0

### Minor Changes

- c826e1b: The run budget gets a budget port for each workspace and a share for each document (default 0.5). A trace of the origin of each run finds a loop exactly (D252).

## 0.3.7

### Patch Changes

- d9137e3: The check and the runner examine each step value against the input schema of its procedure. A bad field gives the error `input-schema` or the code `#INPUT!` (D251).
- 7437a18: A workspace input can tell its default workspace with the keyword `x-workspace-default`: `caller` or `{ workspace }`. A `null` or a missing value then gets the grant check of that default (D250).
- Updated dependencies [d9137e3]
- Updated dependencies [7437a18]
  - @mark1russell7/workflow@0.2.8

## 0.3.6

### Patch Changes

- 76e278f: A run store adapter keeps each large value of a run record in a content-addressed blob store. Retention rules as data decide which ended runs go (D249).

## 0.3.5

### Patch Changes

- e7b6948: The search of workspace inputs reads nested records, the items of a list, `anyOf`, `oneOf`, `allOf` and a local `$ref`. A nested input gets a JSON Pointer as its name. The part `*` stands for each item of a list. The check and the runner ask the grant of each target. A missing target stops the call.
- Updated dependencies [3da7a73]
- Updated dependencies [59c3dcf]
- Updated dependencies [e7b6948]
  - @mark1russell7/workflow@0.2.7

## 0.3.4

### Patch Changes

- Updated dependencies [ee52ee4]
  - @mark1russell7/workflow@0.2.6

## 0.3.3

### Patch Changes

- eaf4667: Each trigger can have an `id` and a map `inputs` from the fields of the event to the inputs of the workflow (D241). `triggersOf` and `triggerIdOf` give the triggers, and `triggerInputs` of the runner evaluates a map. The check warns about a step that reads the event. Each new field is optional.
- Updated dependencies [eaf4667]
  - @mark1russell7/workflow@0.2.5

## 0.3.2

### Patch Changes

- Updated dependencies [23e59d8]
  - @mark1russell7/coeval@0.39.2
  - @mark1russell7/workflow@0.2.4

## 0.3.1

### Patch Changes

- 386eb54: Each workflow is a procedure (D238). The function `procedureOfWorkflow` gives the path, the workspace and the input and output schemas of a workflow. A run that succeeded gives the outputs of the workflow in its result and in its end entry.
- Updated dependencies [386eb54]
  - @mark1russell7/workflow@0.2.3

## 0.3.0

### Minor Changes

- 20a56e4: A run that waits for a long time releases its lease (W31, D236). A nonce in each lease finds a second process with one runner id. The new parts are the limit `releaseWait`, the port `warn` and the type `RunnerWarning`. A recovery gives the list `waiting`, and a lease entry has the fields `nonce` and `due`. A restart with a stable `holder` id waits for the end of its old lease, so the change is MINOR.

### Patch Changes

- 65ea908: An optional `reconcile` port tells if a call in doubt happened (W18, D235). An answer becomes the outcome of the effect, and the run continues. The new parts are the types `ReconcileRequest` and `ReconcileAnswer`, the limit `reconcile` and the field `reconciled` of an `effect-end` entry.

## 0.2.4

### Patch Changes

- cc4b496: The runner limits the runs that start in one workspace in a time (W32, D234). The new limits are `starts` and `startWindow`, and a store can give the port `starts`.

## 0.2.3

### Patch Changes

- Updated dependencies [6d0daa7]
  - @mark1russell7/workflow@0.2.2

## 0.2.2

### Patch Changes

- c21696c: The new entry `/graph` gives the graph of a run from its record (W29, D231). `runGraph` gives each job and step with its state, its time and its outcome. `foldRunEntry` and `foldRunRecord` fold the new entries of a live record. A replay folds the first entries.

## 0.2.1

### Patch Changes

- Updated dependencies [39a056d]
  - @mark1russell7/workflow@0.2.1

## 0.2.0

### Minor Changes

- 4375234: A trigger has the new optional fields `event`, `type` and `collection`, and an expression reads them as `event.event`, `event.type`, `event.from` and `event.collection`. The run id holds the name of an event or the collection of a feed, thus two events with one id start two runs. A trigger without these fields keeps its run id.
  
  The runner gives its limit of tries to `checkWorkflow` and has no second retry check. A document with a time limit of 0 or a retry wait past the bound of the check is `invalid` in this version.
  
  MINOR: a document that ran before can be `invalid` in this version.

### Patch Changes

- 9322131: A lookup of a procedure reads own keys only. A path, for example `constructor`, names no procedure, and the run refuses it.
- f30fc44: The runner resumes open runs under a lease. A `lease` entry in the run record holds a run for one runner, and the runner renews it during the run. `resume` gives the error `RunHeld` when another runner holds a live lease. The new function `recover` resumes each open run of a store that gives `open`. A trigger has a call depth: the runner refuses a depth above the limit `callDepth` (default 8), and each procedure call gets the depth.
- Updated dependencies [83c3880]
- Updated dependencies [4375234]
  - @mark1russell7/workflow@0.2.0

## 0.1.0

### Minor Changes

- 1cc3783: The first release of the runner of workflows (W4, W20, D225). It runs a workflow document of `@mark1russell7/workflow` with one append-only record for each run. It resumes a run from its record and checks a grant at each effect.
