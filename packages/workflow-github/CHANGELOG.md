# @mark1russell7/workflow-github

## 0.2.1

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).

## 0.2.0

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
- Updated dependencies [55d546d]
- Updated dependencies [55d546d]
  - @mark1russell7/workflow@0.5.0
  - @mark1russell7/coeval@0.43.2
  - @mark1russell7/workflow-runner@0.9.6

## 0.1.44

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).
- Updated dependencies
  - @mark1russell7/coeval@0.43.1
  - @mark1russell7/workflow@0.4.10
  - @mark1russell7/workflow-runner@0.9.5

## 0.1.43

### Patch Changes

- Updated dependencies [ffbcd1a]
  - @mark1russell7/coeval@0.43.0
  - @mark1russell7/workflow@0.4.9
  - @mark1russell7/workflow-runner@0.9.4

## 0.1.42

### Patch Changes

- 076d5f9: The builder shows the changes of an agent as a proposal, and a person keeps or drops each change. The new functions `diffWorkflow`, `applyWorkflowChanges`, `inverseOf` and `workflowChanges` are the change algebra of a workflow. A kept change does not write over a later edit. PATCH: before 1.0.0, a feature is a PATCH.
- Updated dependencies [076d5f9]
- Updated dependencies [076d5f9]
- Updated dependencies [076d5f9]
  - @mark1russell7/coeval@0.42.3
  - @mark1russell7/workflow@0.4.8
  - @mark1russell7/workflow-runner@0.9.3

## 0.1.41

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).

## 0.1.40

### Patch Changes

- 22eae7a: A schedule needs no cron functions of the host. The option `cron` of `scheduler` and the prop `nextFires` of the builder have a default: the entry `/cron` of `@mark1russell7/algebra` 0.9.19. The builder thus shows the next starts of each schedule. PATCH: before 1.0.0, a feature is a PATCH.
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
- Updated dependencies [22eae7a]
  - @mark1russell7/coeval@0.42.2
  - @mark1russell7/workflow@0.4.7
  - @mark1russell7/workflow-runner@0.9.2

## 0.1.39

### Patch Changes

- c194057: The run graph shows each step that called a workflow as a node, with the state of the called run. `mountRunGraph` has two new optional props. `onOpenRun` opens the called run after a click on its node. `runs` gives the name and the newest state of each called run. PATCH: before 1.0.0, a feature is a PATCH.
- Updated dependencies [c194057]
  - @mark1russell7/workflow-runner@0.9.1

## 0.1.38

### Patch Changes

- Updated dependencies [21548f4]
  - @mark1russell7/workflow-runner@0.9.0

## 0.1.37

### Patch Changes

- 50d9d8a: The workflow builder obeys the rules of `axe-core`. The two views of the workflow are buttons with a pressed state, and no longer half a tab list. A code box that scrolls is a region that the keyboard can reach. Four default colors of the light theme are darker, thus a small text has a contrast of 4.5 or more on each ground. The name of each job in a diagram holds the text of its box, thus a voice command finds it. PATCH: a correction, with no change of the API.
- 50d9d8a: The build works with the new version of the declaration bundler. The declarations are the same.
- Updated dependencies [50d9d8a]
- Updated dependencies [50d9d8a]
  - @mark1russell7/coeval@0.42.1
  - @mark1russell7/workflow-runner@0.8.1
  - @mark1russell7/workflow@0.4.6

## 0.1.36

### Patch Changes

- c1a0dd0: The builder offers the values of the other jobs and of the other workflows of the workspace. Each pick shows its edits. The diagram shows the outputs and the routes of their values. The new function `callableEntries` gives the procedures that a workflow can call. The new function `githubOutputChoicesAt` gives the outputs of the other jobs at a key of GitHub (D347).
- c1a0dd0: A named group of jobs repeats as one unit until a condition (D361). A workflow gets the optional field `groups`, with the jobs and a rule `{ until, passes, every, within, carry }`. Each pass runs each job of the group one time, and the jobs after the group read the last pass. The check gives `group-cycle` when a job outside the group is between two of its jobs. The run graph has the passes of each repeated step and each group. The GitHub mode refuses a group with `github-repeat`.
  
  PATCH: an optional field, new exports and optional fields of the graph. Before 1.0.0, a feature is a PATCH.
- c1a0dd0: The builder edits the loops of a workflow (D254, D361). A step gets a rule with its condition, its limits and the value for the next pass. A part "Loops of jobs" makes a group of jobs that repeats. The editor tells that GitHub Actions has no loop, and a GitHub workflow with the rule shows the error in the editor. The run view shows each pass of a step, of a job and of a group. Each pass has its status, its time and the answer of its condition. The function `refChoices` offers the reads of a pass: `pass.number`, `pass.carry` and `pass.value` with the fields of the output.
  
  PATCH: more choices and more parts of the page. No export changes.
- c1a0dd0: A value of a job with a matrix has the mark "last row" in the tray of a value. A host gives the id of the open workflow with the new prop `workflowId`, and a saved workflow has its own id. The builder does not offer a call of that workflow. It offers no workflow of another workspace, because a host refuses such a call.
  
  PATCH: a new optional prop and more parts of the page.
- c1a0dd0: A schedule trigger starts its runs (D360). The entry `/service` of the runner has `scheduler`: its `tick` offers one run for each due time, and a full queue loses no due time. A second offer of a due time gives the same run id, thus one run. The host gives the cron functions as a port, and `@mark1russell7/algebra/cron` fits it. `@mark1russell7/workflow` has `nextFires` and `schedulesOf`. The builder has the prop `nextFires`: a schedule shows its next starts, or the reason that it has none.
  
  PATCH: new exports and one optional prop. Before 1.0.0, a feature is a PATCH.
- c1a0dd0: The builder has the starters of a workspace (D366). Give the new prop `starters`, a store with `list`, `save` and `remove`. A person saves the open workflow as a starter and selects the values that become blanks. The gallery shows the starters of the workspace before the starters of the builder. A secret stops the save. Each save and each remove gives a span `workflow.builder.starter`.
  
  PATCH: a new optional prop and new types.
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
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
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
- Updated dependencies [7cd163f]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [c1a0dd0]
- Updated dependencies [7cd163f]
  - @mark1russell7/coeval@0.42.0
  - @mark1russell7/workflow-runner@0.8.0
  - @mark1russell7/workflow@0.4.5

## 0.1.35

### Patch Changes

- 8b9d193: The new entry `/starters` gives the starter workflows of the gallery as plain data: `STARTERS`, `marksIn`, `blankPlaces`, `openBlanks` and `startersByTask`. It imports nothing.
  
  A mark in the source text that an import keeps is no longer a place to fill.
  
  PATCH: a new entry. The version is before 1.0.0, and nothing is removed.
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
- Updated dependencies [3d25be5]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
- Updated dependencies [8b9d193]
  - @mark1russell7/coeval@0.41.0
  - @mark1russell7/workflow-runner@0.7.0
  - @mark1russell7/workflow@0.4.4

## 0.1.34

### Patch Changes

- 16d074f: The builder asks before the menu Open, a starter or pasted YAML replaces unsaved edits. A choice in the workspace menu is not an edit, thus an empty workflow shows no count of problems. The tray of blocks is in the place of the selected value, thus it covers no row of the form. The span `workflow.builder.replace` tells each request and each answer. PATCH: fixes, and before 1.0.0 a new feature is a PATCH.
- 16d074f: A step calls a workflow in one of two modes (D266). With the field `mode` as `call`, the step waits for the outputs of the called run. With `start`, it gives the run id. The optional port `workflow` of the runner gives the document, and the runner starts the run in the same store. The wait is in the record: a caller releases its lease, and any runner goes on after the end of the called run. A reader of records that knows each kind of entry must read the new kind `child`. A resume after a late stop keeps the outputs of the run.
- e9501dd: The new entries `/catalog` and `/catalog/records` give the builder and the run view as components of the catalog of splay. Each has a component record and a mount function, with a span and metrics for each render and a log record for a wrong row.
  
  The builder has the new optional props `doc` and `onEdit`. `onEdit` gets each edit as `{ change, doc }`: the typed change and the new document.
  
  PATCH: a new entry and new optional props. The version is before 1.0.0, and nothing is removed.
- Updated dependencies [16d074f]
- Updated dependencies [16d074f]
- Updated dependencies [16d074f]
- Updated dependencies [37e825c]
- Updated dependencies [37e825c]
  - @mark1russell7/coeval@0.40.0
  - @mark1russell7/workflow-runner@0.6.0
  - @mark1russell7/workflow@0.4.3

## 0.1.33

### Patch Changes

- Updated dependencies [b9598db]
  - @mark1russell7/coeval@0.39.9
  - @mark1russell7/workflow@0.4.2
  - @mark1russell7/workflow-runner@0.5.9

## 0.1.32

### Patch Changes

- Updated dependencies [8096616]
  - @mark1russell7/coeval@0.39.8
  - @mark1russell7/workflow@0.4.1
  - @mark1russell7/workflow-runner@0.5.8

## 0.1.31

### Patch Changes

- Updated dependencies [321fc58]
  - @mark1russell7/workflow@0.4.0
  - @mark1russell7/workflow-runner@0.5.7

## 0.1.30

### Patch Changes

- Updated dependencies [1628c56]
  - @mark1russell7/coeval@0.39.7
  - @mark1russell7/workflow@0.3.5
  - @mark1russell7/workflow-runner@0.5.6

## 0.1.29

### Patch Changes

- Updated dependencies [b4078ca]
- Updated dependencies [72b6de2]
  - @mark1russell7/coeval@0.39.6
  - @mark1russell7/workflow@0.3.4
  - @mark1russell7/workflow-runner@0.5.5

## 0.1.28

### Patch Changes

- Updated dependencies [6f8f1d9]
  - @mark1russell7/coeval@0.39.5
  - @mark1russell7/workflow@0.3.3
  - @mark1russell7/workflow-runner@0.5.4

## 0.1.27

### Patch Changes

- Updated dependencies [04a44b8]
  - @mark1russell7/workflow@0.3.2
  - @mark1russell7/workflow-runner@0.5.3

## 0.1.26

### Patch Changes

- 9ba5d92: The builder starts calm: a new workflow shows "Add the first step", and the check counts problems after the first edit. One bar holds the open workflow, with its name, the menu Open, the workspace, the check, the saved state, Save, Undo, Redo and Run. A job shows its steps first, and its other parts are in the fold "Job settings". The tray of blocks shows only for a selected place. The new optional props `workspaces` and `onWorkspace` put a menu of the workspaces in the bar. PATCH: the props are optional, and before 1.0.0 a new feature is a PATCH.
- 7b9ad3b: The span `workflow.builder.run` ends when the person stops a run, opens the full view or opens another workflow. It also ends when the builder leaves the page. Each span ends one time only, with the status `cancelled` for a stopped run. The attribute `workflow.builder.run.end` tells why the span ended.
- Updated dependencies [9ba5d92]
  - @mark1russell7/coeval@0.39.4
  - @mark1russell7/workflow@0.3.1
  - @mark1russell7/workflow-runner@0.5.2

## 0.1.25

### Patch Changes

- 2f195df: The builder has a simple view. It shows a column of blocks, a `+` between two blocks, and the output of each block after a run. The new props `view`, `run` and `tracer` are optional. Each edit command and each run gives a span through the `tracer` port.

## 0.1.24

### Patch Changes

- c783fe5: The table `OPERATIONS` gives each change of a workflow document as data. Each operation has an id, a summary, a JSON Schema of its input and a pure function. `applyOperation` and `applyOperations` apply them, and `newGeneralWorkflow` is in the core. `GITHUB_OPERATIONS` adds the fix of a script injection, and the builder changes a document only through it.
- Updated dependencies [460bf4c]
- Updated dependencies [f82814a]
- Updated dependencies [c783fe5]
  - @mark1russell7/workflow@0.3.0
  - @mark1russell7/coeval@0.39.3
  - @mark1russell7/workflow-runner@0.5.1

## 0.1.23

### Patch Changes

- b4b1dbd: A step repeats until a condition (D254). The field `repeat` has `until`, `passes`, `every`, `within` and `carry`. The runner records each pass as an instance `job/step#n` and a new record entry `pass`. The runner limit `repeatPasses` counts all the passes of a run. A reader of records that knows each kind of entry must read the kind `pass`.
- Updated dependencies [5800655]
- Updated dependencies [b4b1dbd]
  - @mark1russell7/workflow-runner@0.5.0
  - @mark1russell7/workflow@0.2.9

## 0.1.22

### Patch Changes

- ce05cdd: The gallery has the starter "Answer from your documents", in the new task "Answer" (D243). It reads the text files of a folder and ranks their passages with BM25 for a question. Then a language model answers, with a citation for each fact. The sample catalog has the procedures `text.load` and `text.search`.

## 0.1.21

### Patch Changes

- 136991c: A new null in a flow list reads back as `null`. The board ids come from the job ids with a short hash, thus each export gives the same ids. The page imports the diagram module only for a workflow with a job (D253).

## 0.1.20

### Patch Changes

- Updated dependencies [c826e1b]
  - @mark1russell7/workflow-runner@0.4.0

## 0.1.19

### Patch Changes

- Updated dependencies [d9137e3]
- Updated dependencies [7437a18]
  - @mark1russell7/workflow@0.2.8
  - @mark1russell7/workflow-runner@0.3.7

## 0.1.18

### Patch Changes

- Updated dependencies [76e278f]
  - @mark1russell7/workflow-runner@0.3.6

## 0.1.17

### Patch Changes

- 3da7a73: The steps of a workflow give the mode of the builder. A call of a procedure gives a general workflow, and a step of GitHub gives a GitHub workflow. The bar shows the mode. The general check gives the error `step-call` for a step that is not a call of the host. The GitHub check gives this error for a call of a procedure.
- 59c3dcf: A workflow keeps the hashes of its catalogs in the field `catalogs`. The functions `catalogHash` and `startsHash` compute them from the facts of the check. The check gives the warning `catalog-changed` for an old hash. The function `catalogDiff` gives the changes of each procedure. The builder shows the changes for the open workflow after a load of a catalog, and a save writes the new hashes.
- Updated dependencies [3da7a73]
- Updated dependencies [59c3dcf]
- Updated dependencies [e7b6948]
  - @mark1russell7/workflow@0.2.7
  - @mark1russell7/workflow-runner@0.3.5

## 0.1.16

### Patch Changes

- f22079f: The tray of a GitHub workflow offers only the contexts that GitHub gives at the key of the selected place. The add-on exports `contextKeyAt` and `githubChoicesAt`.

## 0.1.15

### Patch Changes

- ee52ee4: The check of a GitHub workflow knows the table of contexts of GitHub. A context or a special function that a key does not give is an error. A field that a GitHub step does not give is an error. An output that the script of a step does not write is a warning. The add-on exports `GITHUB_CONTEXT_TABLE`, `githubContextIssues` and `scriptOutputs`.
- Updated dependencies [ee52ee4]
  - @mark1russell7/workflow@0.2.6
  - @mark1russell7/workflow-runner@0.3.4

## 0.1.14

### Patch Changes

- aefc859: The builder has a gallery of six starter workflows, in a group for each task (D242). Each blank of a starter is a mark text in angle brackets. The card of the blanks shows each blank that is not filled, with a link to its place.

## 0.1.13

### Patch Changes

- Updated dependencies [eaf4667]
  - @mark1russell7/workflow@0.2.5
  - @mark1russell7/workflow-runner@0.3.3

## 0.1.12

### Patch Changes

- c7536eb: The GitHub expression grammar is the profile `GITHUB_SYNTAX` of the syntax kit (D239), and the parser of the add-on goes. `printExpression` writes a name key after a filter step between brackets, thus the text reads back to the same document.
- Updated dependencies [23e59d8]
  - @mark1russell7/coeval@0.39.2
  - @mark1russell7/workflow@0.2.4
  - @mark1russell7/workflow-runner@0.3.2

## 0.1.11

### Patch Changes

- Updated dependencies [386eb54]
  - @mark1russell7/workflow@0.2.3
  - @mark1russell7/workflow-runner@0.3.1

## 0.1.10

### Patch Changes

- 70ef852: The figure of the run graph has the full width of its host again, with its graph of the jobs. Before, it had the class of the parts of an infix operation, and it became an inline row of no width. The parts of an infix operation have the new class `wfb-infix-part`. A test gives each root of a view classes that no other element uses.

## 0.1.9

### Patch Changes

- Updated dependencies [65ea908]
- Updated dependencies [20a56e4]
  - @mark1russell7/workflow-runner@0.3.0

## 0.1.8

### Patch Changes

- Updated dependencies [cc4b496]
  - @mark1russell7/workflow-runner@0.2.4

## 0.1.7

### Patch Changes

- 5a870b8: The tray of a general workflow does not offer the contexts of GitHub. The general check refused each of them.

## 0.1.6

### Patch Changes

- 6d0daa7: The builder edits the inputs, the env and the outputs of a general workflow and of each job. The tray shows the type of each value, and a step tells the fields of its output.
- Updated dependencies [6d0daa7]
  - @mark1russell7/workflow@0.2.2
  - @mark1russell7/workflow-runner@0.2.3

## 0.1.5

### Patch Changes

- 9d1d50d: The guard of script injection reads more places that run text. It reads the code inputs of known actions. It finds a write of an unsafe value to `GITHUB_ENV`, `GITHUB_OUTPUT` or `GITHUB_PATH`. It finds a checkout of the head of a pull request in a workflow with the secrets of the repository.
- dab3acf: With a catalog of the host, the pick of "A new workflow" in the start select gives a job with no step. Before, the new job called the first entry of the catalog, and the check showed a problem. The first mount and the select use one rule.

## 0.1.4

### Patch Changes

- 45bf01c: The sample catalog of the builder has 7 entries of the manifest of the client site, at one commit. Before, its entries were a short form by hand. `SAMPLE_MANIFEST_SOURCE` gives the address, the commit and the hash of the manifest.

## 0.1.3

### Patch Changes

- c21696c: The entry `/builder` has the new function `mountRunGraph` (W29, D231). It draws the jobs of a run with the layout of the builder. A click on a step shows the inputs and the output of each call. The slider replays the record, and `update` gives a longer record of a live run.
- Updated dependencies [c21696c]
  - @mark1russell7/workflow-runner@0.2.2

## 0.1.2

### Patch Changes

- 39a056d: The builder takes the catalog of procedures of the host (W34, D230). The new prop `manifest` gives a manifest, and the new prop `manifestUrl` gives its address. The builder loads it at the start, thus a person types no address. The new prop `hosts` gives the hosts of the workspace to the check. The picker groups the procedures by package, and its search reads all the entries. Without a catalog of the host, the builder shows the sample.
- Updated dependencies [39a056d]
  - @mark1russell7/workflow@0.2.1

## 0.1.1

### Patch Changes

- b53e81b: The entry `/builder`: the workflow builder for a host page (W25, D229). `mountBuilder` mounts it in an element, and its answer has `update`. The module holds React, so it has no import. The sheet `builder.css` has no palette: the host page gives each color in `BUILDER_COLORS` as a CSS custom property.
- Updated dependencies [83c3880]
- Updated dependencies [4375234]
  - @mark1russell7/workflow@0.2.0

## 0.1.0

### Minor Changes

- 3bd5266: The first release of the workflow language and of its GitHub add-on (W7, D223, D224). `@mark1russell7/workflow` gives the workflow documents, their checks and their edits. `@mark1russell7/workflow-github` reads and writes GitHub Actions YAML, and finds a script injection.

### Patch Changes

- Updated dependencies [3bd5266]
  - @mark1russell7/workflow@0.1.0
