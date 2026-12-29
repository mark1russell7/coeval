# @mark1russell7/workflow

## 0.5.0

### Minor Changes

- 55d546d: The change algebra of a workflow has the changes of a form: `renameJob`, and `setText` for a typed text (D406).
  
  - A `set` can have `when`, a second place whose value must be as it was. It can also have `entry`, the mark of an entry with a free name.
  - `TEXT_SHAPES` and `readTextShape` read the typed texts of the plain values. A host adds its shapes through the field `shapes` of `OperationContext`.
  - An apply refuses a write through a value that is not a record or a list. It also refuses a write past the end of a list, and a new part with no name.
  - The edits read only the own keys of a record. A job with the id `constructor` is a good job, and a removal of such a job that does not exist is refused.
  - The operation `addTrigger` makes a list on a workflow with no `triggers`. Before, it made a record with the key `0`. It refuses a field `triggers` that is not a list.
  - The operations of the changes have a JSON Schema with each field of their input.
  
  The type `WorkflowChange` has two more members. A program with a `switch` over `op` needs a branch for each of them.
  
  In `workflow-github`, the changes of a proposal and of the builder have this type, so they have the new members too.

### Patch Changes

- Updated dependencies [55d546d]
  - @mark1russell7/coeval@0.43.2

## 0.4.10

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).
- Updated dependencies
  - @mark1russell7/coeval@0.43.1

## 0.4.9

### Patch Changes

- Updated dependencies [ffbcd1a]
  - @mark1russell7/coeval@0.43.0

## 0.4.8

### Patch Changes

- 076d5f9: The builder shows the changes of an agent as a proposal, and a person keeps or drops each change. The new functions `diffWorkflow`, `applyWorkflowChanges`, `inverseOf` and `workflowChanges` are the change algebra of a workflow. A kept change does not write over a later edit. PATCH: before 1.0.0, a feature is a PATCH.
- Updated dependencies [076d5f9]
  - @mark1russell7/coeval@0.42.3

## 0.4.7

### Patch Changes

- 22eae7a: The check of a schedule accepts a list of names in a cron line, for example `JAN,DEC`. It also accepts a step after a range of names. Before, it refused these lines. PATCH: a fix.
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
  - @mark1russell7/coeval@0.42.2

## 0.4.6

### Patch Changes

- Updated dependencies [50d9d8a]
- Updated dependencies [50d9d8a]
  - @mark1russell7/coeval@0.42.1

## 0.4.5

### Patch Changes

- c1a0dd0: The builder offers the values of the other jobs and of the other workflows of the workspace. Each pick shows its edits. The diagram shows the outputs and the routes of their values. The new function `callableEntries` gives the procedures that a workflow can call. The new function `githubOutputChoicesAt` gives the outputs of the other jobs at a key of GitHub (D347).
- c1a0dd0: A named group of jobs repeats as one unit until a condition (D361). A workflow gets the optional field `groups`, with the jobs and a rule `{ until, passes, every, within, carry }`. Each pass runs each job of the group one time, and the jobs after the group read the last pass. The check gives `group-cycle` when a job outside the group is between two of its jobs. The run graph has the passes of each repeated step and each group. The GitHub mode refuses a group with `github-repeat`.
  
  PATCH: an optional field, new exports and optional fields of the graph. Before 1.0.0, a feature is a PATCH.
- c1a0dd0: The builder edits the loops of a workflow (D254, D361). A step gets a rule with its condition, its limits and the value for the next pass. A part "Loops of jobs" makes a group of jobs that repeats. The editor tells that GitHub Actions has no loop, and a GitHub workflow with the rule shows the error in the editor. The run view shows each pass of a step, of a job and of a group. Each pass has its status, its time and the answer of its condition. The function `refChoices` offers the reads of a pass: `pass.number`, `pass.carry` and `pass.value` with the fields of the output.
  
  PATCH: more choices and more parts of the page. No export changes.
- c1a0dd0: A schedule trigger starts its runs (D360). The entry `/service` of the runner has `scheduler`: its `tick` offers one run for each due time, and a full queue loses no due time. A second offer of a due time gives the same run id, thus one run. The host gives the cron functions as a port, and `@mark1russell7/algebra/cron` fits it. `@mark1russell7/workflow` has `nextFires` and `schedulesOf`. The builder has the prop `nextFires`: a schedule shows its next starts, or the reason that it has none.
  
  PATCH: new exports and one optional prop. Before 1.0.0, a feature is a PATCH.
- Updated dependencies [7cd163f]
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
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
  - @mark1russell7/coeval@0.42.0

## 0.4.4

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
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
  - @mark1russell7/coeval@0.41.0

## 0.4.3

### Patch Changes

- 16d074f: A step calls a workflow in one of two modes (D266). With the field `mode` as `call`, the step waits for the outputs of the called run. With `start`, it gives the run id. The optional port `workflow` of the runner gives the document, and the runner starts the run in the same store. The wait is in the record: a caller releases its lease, and any runner goes on after the end of the called run. A reader of records that knows each kind of entry must read the new kind `child`. A resume after a late stop keeps the outputs of the run.
- Updated dependencies [16d074f]
- Updated dependencies [37e825c]
- Updated dependencies [37e825c]
  - @mark1russell7/coeval@0.40.0

## 0.4.2

### Patch Changes

- Updated dependencies [b9598db]
  - @mark1russell7/coeval@0.39.9

## 0.4.1

### Patch Changes

- Updated dependencies [8096616]
  - @mark1russell7/coeval@0.39.8

## 0.4.0

### Minor Changes

- 321fc58: A job output has a type. `jobOutputs` gives each declared output of each job with the value that it reads and its type. The type comes from a step output in the catalog, an input, a literal, or an output of a needed job. The picks of `refChoices` and `outputChoices` carry the type of each output of another job.
  
  The check uses the type of each output of another job. A reference with a kind that does not fit its input gives the warning `ref-type`. A read into an output for a field that its type does not have gives the error `ref-needs-output-field` or `ref-job-output-field`.
  
  `workflowValueChoices` gives the outputs of the other workflows of the workspace that a position can read, from the catalog field `workflow`. `takeWorkflowValue` adds the call step before the position when no earlier step calls the workflow, then it writes the reference. The operation `takeWorkflowValue` of the table does the same. The edited workflow and the workflows of another workspace are not choices.
  
  MINOR: the two new errors can refuse a document that the check took before. Such a document reads a value that its run does not have. Before 1.0.0, a change that can break a caller is a MINOR.

## 0.3.5

### Patch Changes

- Updated dependencies [1628c56]
  - @mark1russell7/coeval@0.39.7

## 0.3.4

### Patch Changes

- Updated dependencies [b4078ca]
- Updated dependencies [72b6de2]
  - @mark1russell7/coeval@0.39.6

## 0.3.3

### Patch Changes

- Updated dependencies [6f8f1d9]
  - @mark1russell7/coeval@0.39.5

## 0.3.2

### Patch Changes

- 04a44b8: Two functions read the calls in a set of workflow documents. `workflowDependents` gives the workflows that call one workflow, with the names of the outputs that each caller reads. `workflowCallCycles` gives each group of workflows that call each other, with a shortest cycle of each group. PATCH: a new feature, and before 1.0.0 a new feature is a PATCH.

## 0.3.1

### Patch Changes

- Updated dependencies [9ba5d92]
  - @mark1russell7/coeval@0.39.4

## 0.3.0

### Minor Changes

- 460bf4c: This release adds the reverse pick of a value of another job. `outputChoices` gives each value with the edits that bring it into scope, and `takeOutput` applies them. An output read of a job with no map `outputs` is a warning. A catalog entry keeps the manifest field `workflow`. `workflowGraph` has the option `outputs`, with a node for each output.

### Patch Changes

- c783fe5: The table `OPERATIONS` gives each change of a workflow document as data. Each operation has an id, a summary, a JSON Schema of its input and a pure function. `applyOperation` and `applyOperations` apply them, and `newGeneralWorkflow` is in the core. `GITHUB_OPERATIONS` adds the fix of a script injection, and the builder changes a document only through it.
- Updated dependencies [f82814a]
  - @mark1russell7/coeval@0.39.3

## 0.2.9

### Patch Changes

- b4b1dbd: A step repeats until a condition (D254). The field `repeat` has `until`, `passes`, `every`, `within` and `carry`. The runner records each pass as an instance `job/step#n` and a new record entry `pass`. The runner limit `repeatPasses` counts all the passes of a run. A reader of records that knows each kind of entry must read the kind `pass`.

## 0.2.8

### Patch Changes

- d9137e3: The check and the runner examine each step value against the input schema of its procedure. A bad field gives the error `input-schema` or the code `#INPUT!` (D251).
- 7437a18: A workspace input can tell its default workspace with the keyword `x-workspace-default`: `caller` or `{ workspace }`. A `null` or a missing value then gets the grant check of that default (D250).

## 0.2.7

### Patch Changes

- 3da7a73: The steps of a workflow give the mode of the builder. A call of a procedure gives a general workflow, and a step of GitHub gives a GitHub workflow. The bar shows the mode. The general check gives the error `step-call` for a step that is not a call of the host. The GitHub check gives this error for a call of a procedure.
- 59c3dcf: A workflow keeps the hashes of its catalogs in the field `catalogs`. The functions `catalogHash` and `startsHash` compute them from the facts of the check. The check gives the warning `catalog-changed` for an old hash. The function `catalogDiff` gives the changes of each procedure. The builder shows the changes for the open workflow after a load of a catalog, and a save writes the new hashes.
- e7b6948: The search of workspace inputs reads nested records, the items of a list, `anyOf`, `oneOf`, `allOf` and a local `$ref`. A nested input gets a JSON Pointer as its name. The part `*` stands for each item of a list. The check and the runner ask the grant of each target. A missing target stops the call.

## 0.2.6

### Patch Changes

- ee52ee4: The check finds a read of `needs.<job>` or `jobs.<job>` with a field other than `result` and `outputs`. It also finds a read of an output that the job does not declare. The new option `caseless` reads the keys of a reference without case.

## 0.2.5

### Patch Changes

- eaf4667: Each trigger can have an `id` and a map `inputs` from the fields of the event to the inputs of the workflow (D241). `triggersOf` and `triggerIdOf` give the triggers, and `triggerInputs` of the runner evaluates a map. The check warns about a step that reads the event. Each new field is optional.

## 0.2.4

### Patch Changes

- Updated dependencies [23e59d8]
  - @mark1russell7/coeval@0.39.2

## 0.2.3

### Patch Changes

- 386eb54: Each workflow is a procedure (D238). The function `procedureOfWorkflow` gives the path, the workspace and the input and output schemas of a workflow. A run that succeeded gives the outputs of the workflow in its result and in its end entry.

## 0.2.2

### Patch Changes

- 6d0daa7: The catalog keeps the output type of each procedure (`CatalogEntry.output`, `typeOfSchema`, `typeAtPath`, `typeLabel`, `typeFits`, `typeOfInput`). `refChoices` takes a catalog: it offers each field of the output of an earlier step, and each choice has its type. `checkWorkflow` gives the error `ref-output` for a read of a field that the output does not have. It gives the warning `ref-type` for a value whose type does not fit its input.

## 0.2.1

### Patch Changes

- 39a056d: The catalog reader keeps two optional text fields of each manifest entry (W34, D230). `package` is the package that defines the procedure. `host` is the host that runs it. `checkWorkflow` takes the new option `hosts`. A step that calls a procedure of a host outside that list gets the warning `procedure-host` with the name of the host.

## 0.2.0

### Minor Changes

- 4375234: The catalog of starts (D228). `startsOf` reads a catalog of the format `workflow.starts/1`. The catalog holds the events of a host, with their types and the schema of their data. It also holds the feeds of a workspace. `startKeyOf` gives the key of a trigger. With the option `starts`, `checkWorkflow` finds a trigger that the catalog does not have, and `unknownStart: "error"` makes it an error.
  
  The check holds the retry rule: `tries` is a whole number of 1 or more, and each amount is finite. The option `maxTries` gives the limit of a runner. These values are errors: a time limit of 0, and a wait or a time limit past 2,147,483 seconds. A retry with no cap whose last wait passes that bound is also an error. An axis of a matrix with no value gives a warning.
  
  MINOR: a document with such a value passed the check before, and it gets an error in this version.

### Patch Changes

- 83c3880: The catalog of procedures: `catalogOfManifest` reads a manifest of the client (`procedures.manifest/1`) into entries with typed fields. `proceduresOfCatalog` gives the facts of the check, and `procedureStep` gives a step that calls a procedure. The function does not throw: a bad entry becomes a problem.

## 0.1.0

### Minor Changes

- 3bd5266: The first release of the workflow language and of its GitHub add-on (W7, D223, D224). `@mark1russell7/workflow` gives the workflow documents, their checks and their edits. `@mark1russell7/workflow-github` reads and writes GitHub Actions YAML, and finds a script injection.
