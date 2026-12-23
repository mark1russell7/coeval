# The workflow language

This file is the design of the workflow language of coeval. The package is `packages/workflow` (`@mark1russell7/workflow`). The roadmap rows are W1 to W7, and the decision is D222.

## The goal

A workflow is a declarative document. A person builds it with clicks. A runner starts it from a trigger, and each step calls a procedure. The same document shows as a diagram, as a form of blocks and as the YAML of a host.

The core names no host. GitHub Actions is the first add-on. It reads and writes the YAML of GitHub, and it shows each GitHub expression as a block.

## The document

A workflow is the document `{ type: "workflow", value }`. Its value has these fields:

| Field | What it holds |
| --- | --- |
| `name`, `summary` | The text of the workflow. |
| `workspace` | The id of the workspace of the workflow. The workflow runs with the grants of this workspace only. |
| `triggers` | A list of trigger documents. |
| `inputs` | The inputs of the workflow, as data: a type, a default and a description for each one. |
| `secrets` | The names of the secrets of the workflow. It holds names, not values. |
| `env` | Values for each job, as expressions. |
| `jobs` | A map of job documents, by id. |
| `outputs` | The outputs of the workflow, as expressions over the jobs. |
| `layers` | The data of add-ons, for example the facts of one host that the core does not model. |

### Triggers

Each trigger is a kind of the namespace `trigger`.

| Kind | Starts the workflow when |
| --- | --- |
| `["trigger", "manual"]` | A person clicks. |
| `["trigger", "schedule"]` | A time of a cron line comes, in a time zone. |
| `["trigger", "event"]` | An event of the host comes. The condition `when` selects the events. |
| `["trigger", "feed"]` | A record of a collection of a workspace is new or changed. This is a read of that workspace. |
| `["trigger", "call"]` | Another workflow calls this workflow. |

An add-on adds its own trigger kinds to the namespace.

Each trigger can have two more fields (D241):

- `id` names the trigger. The name stays when the order of the triggers changes, and a host keeps the state of the trigger by it.
- `inputs` maps the fields of the event to the inputs of the workflow, for a schedule, an event or a feed. `triggerInputs` of the runner evaluates the map.

A step reads its values through `inputs`, not through the event. A call gives no event, so the check warns about a step that reads it.

### Starts (W27)

A host gives the starts of a workspace as a catalog of the format `workflow.starts/1`. D228 has the decision and the case against.

```json
{
  "format": "workflow.starts/1",
  "events": [{ "event": "push", "title": "A push", "types": ["branch", "tag"], "data": { "type": "object", "properties": { "ref": { "type": "string" } } } }],
  "feeds": [{ "workspace": "product", "collection": "ideas", "record": { "type": "object", "properties": { "title": { "type": "string" } } } }]
}
```

- `startsOf(doc)` reads a catalog. It does not throw, and it keeps the good parts. The catalog always holds the base starts: a click, a time and a call.
- The key of a start is the JSON text of its kind and its parts, for example `["feed","product","ideas"]`. `startKeyOf(trigger)` gives the key of a trigger.
- The host filters the catalog by the read grants of the workspace. The reader computes no hash.
- The builder offers the top-level fields of the data of a start to the condition `when`.

### Jobs and steps

A job is `{ type: "job", value }`. It has `steps` in order, and `needs`: the ids of the jobs that run before it. Jobs with no need between them run at the same time. A job can have a condition `if`, a `matrix`, `env`, `outputs` and a `timeout`.

A step is `{ type: "step", value }`. Its field `do` holds one call. A step can also have an `id`, a `name`, a condition `if`, `env`, a `retry` rule, a `timeout` and `continue` (the job continues after a failure of the step). A step that calls a workflow can have a `mode`.

### Loops

A step repeats with its field `repeat` (D254). A group of jobs repeats with the field `groups` of the workflow (D361):

```json
"groups": {
  "review": {
    "jobs": ["draft", "critic"],
    "repeat": {
      "until": { "type": "ref", "value": ["names", "jobs", "critic", "outputs", "accepted"] },
      "carry": { "type": "ref", "value": ["names", "jobs", "critic", "outputs", "notes"] },
      "passes": 5
    }
  }
}
```

- `until` ends the loop when it gives `true`. `passes`, `every` and `within` are its limits, in passes and in seconds.
- `carry` gives the value that the next pass reads as `pass.carry`. The first pass reads `null`.
- A group starts after all the needs of its jobs. The jobs after the group read the outputs of the last pass.
- The needs have no cycle, also with each group as one part. A job between two jobs of a group is in the group.
- GitHub Actions has no loop, thus the GitHub mode refuses each repeat.

### Calls

A call is a document of the namespace `procedure`. The keys after `procedure` are the path of the procedure:

```json
{ "type": ["procedure", "git", "clone"], "value": { "branch": "main" } }
```

Each input is an expression. A call is on the run side, and its effect has the kind of its path: `procedure.git.clone`. Thus a capability names procedures, and a run without the capability of a call refuses the call.

### Calls between workflows

Each workflow is a procedure, and `procedureOfWorkflow` gives its path: a prefix, the workspace and the id. Thus a step calls a workflow as it calls each other procedure. Two functions read these calls in a set of documents (D260):

- `workflowDependents(workflows, id, { prefix })` gives each caller of one workflow, with the names of the outputs that it reads. An output that is gone breaks its readers.
- A caller with `whole: true` reads all the outputs as one value. Each change of an output can then change the caller.
- `workflowCallCycles(workflows, { prefix })` gives each group of workflows that call each other. Its `path` is a shortest cycle through the first workflow of the group.
- A host puts the edited document first in the set. The first document with an id counts, and the cycle of its group then starts at it.

The field `mode` of a step tells if the step waits for the called run (D266):

```json
{ "type": "step", "value": { "id": "build", "mode": "start", "do": { "type": ["procedure", "workflow", "team", "build"], "value": {} } } }
```

| Mode | The step | Its value |
| --- | --- | --- |
| `call` (the default) | It waits for the end of the called run. A called run that does not succeed fails the step. | The outputs of the called workflow. |
| `start` | It starts the run and ends. The called run goes on by itself. | `{ "run": "<the run id>" }` |

- Only a step with one direct call of a workflow in `do` can have a mode. Else the check gives the error `step-mode`.
- The catalog tells which procedure is a workflow, with the fact `workflow: true`.
- A step in the mode `start` is still a call for `workflowDependents` and `workflowCallCycles`. It reads no output.

### Expressions

An expression is a document of the formula kit of the kernel: `lit`, `ref`, `if`, `and`, `or`, `let` and the operations. A bare JSON value in the position of an expression is a literal. The workflow language adds the operations `contains`, `startsWith`, `endsWith`, `join`, `toJSON`, `fromJSON` and `format`. A text with values in it is a `template`:

```json
{ "type": "template", "value": ["Release on ", { "type": "ref", "value": ["names", "inputs", "channel"] }] }
```

A reference reads a name or the event. The names are `inputs`, `env`, `matrix`, `job`, `steps` (only the earlier steps of the job), `needs` (only the jobs in `needs`) and `jobs` (only in the outputs of the workflow).

### Formulas of another language (W15)

A formula is the document `{ type: ["formula", engine], value: { program, inputs } }`. It stands in each place of an expression: a condition, an input, an output or the test of a repeat (D322).

- The program is data in the language of the engine. The check of the workflow does not read its names.
- Each input is an expression of the workflow. The program reads only these inputs. Thus the graph has an edge for each value that the program can read.
- The host gives each engine. `vexFormulas(vex, domains)` makes the engine `vex` from the module of Vex, so this package has no dependency on it.
- The runner evaluates a formula in the process, with no step and no entry in the record. A resumed run evaluates it again.
- The export to GitHub has no text for a formula, and it throws a `TypeError`.

### Secrets

A secret is the document `{ type: "secret", value: "NAME" }`. Its value is a frozen reference `{ secret: "NAME" }`, not the value of the secret. These rules keep the value out of each record:

- Only an input of a call or a value of `env` can hold a secret. The check refuses a secret in a text, a condition or an output.
- One test can read a secret: the presence test `secret != ''` (or `==`). It reads one bit, not the value. The host answers it.
- A template and each operation refuse a secret. No evaluation gives its value as text.
- The effect of a call holds the reference. The host of the procedure reads the secret at the boundary of the procedure, thus no log and no replay holds the value.
- A reference to `names.secrets` is an error. A secret is not a name.

## The checks

`checkWorkflow(doc, options)` gives each problem with its JSON path. It does not throw.

- The kernel `check` checks the kinds, the shapes, the operations and the names.
- The ids of jobs and steps are valid, and the ids of the steps of a job are unique.
- Each need names a job, and no cycle of needs exists (the kernel `cycles`).
- Each reference reads a name that its position can read. A step reads only the earlier steps, and a job reads only the jobs that it needs.
- Each secret is declared, and only an input of a call holds it.
- With the engines of formulas, each program is valid for its engine, and the document gives each input that the program reads.
- Each cron line has five fields.
- With a catalog of procedures, each call names a known procedure and gives the inputs that the procedure must have.
- With a catalog of starts (option `starts`), each trigger is a start of the catalog. Each type of an event is a type of that event. The level is a warning, or an error with `unknownStart: "error"`.
- A retry is `{ tries, delay, factor, cap }`. `tries` is a whole number of 1 or more, up to the limit `maxTries` of a runner. Each amount is a finite number of 0 or more.
- A time limit is in seconds, and it is above 0. A wait and a time limit are at most 2,147,483 seconds. A retry with no cap whose last wait is longer is an error.
- An axis of a matrix with no value gives a warning: the job runs zero times.
- The grant check of the workspaces checks each feed trigger and each call with a workspace input. A feed needs a read grant. A call needs a read or a write grant. A computed workspace input gives a warning, and the runner checks it at the run.

The grant check is a parameter: `(from, access, target) => { ok, why }`. The host binds its model of the workspaces. The package imports no model.

`workflowGraph(doc)` gives the nodes (triggers, jobs and steps), the edges (`start`, `needs`, `next` and `data`) and the layers of the jobs in the order of their needs. The data edges come from the references, thus the builder shows each value that moves between two steps.

## The GitHub add-on (W2)

The add-on is the package `packages/workflow-github` (`@mark1russell7/workflow-github`). It reads the YAML of a GitHub workflow into a workflow document with `fromGitHub`, and it writes the document back as YAML with `toGitHub`. `checkGitHub` checks the document with the contexts of GitHub.

- The parser is the `yaml` package, with `parseDocument`. The add-on keeps the tree of the source in its layer. The export changes only the nodes of the edits. Thus an unchanged file exports byte for byte, and an edited file keeps its comments.
- A GitHub expression `${{ ... }}` is a document of the formula kit. The layer keeps the source text of each expression, and the export prints that text again unless an edit changed the document.
- The grammar is the profile `GITHUB_SYNTAX` of the syntax kit (D239). The kit gives the index steps, `-` in a name, function names without case and the filter `.*`.
- A number is a JSON number, as the GitHub documentation tells. The add-on refuses `.5` and `1.`.
- `x[e]` with a computed key gives the operation `at`, and `x.*.y` gives the operation `pluck`. `hashFiles` and the functions of the run state (`success`, `always`, `cancelled`, `failure`) are operations that only GitHub evaluates.
- A `uses:` step and a `run:` step are kinds of the namespace `github`. Only GitHub runs them. The runner of the core runs only procedure calls.
- The function names of GitHub are not case-sensitive (`fromJson` and `fromJSON`). The profile reads both.
- An `if:` without `${{ }}` is an expression too.
- The add-on refuses YAML anchors in version 1. The corpus has none.
- Each key that the add-on does not model stays in the layer `github/1`, thus the round trip keeps it.

The corpus of the round trip is the workflow files of the template repository: 29 files, of which 15 are reusable, with 613 expressions. Only 6 expressions are in a `run:` script. 25 are in an `if:`, and 574 are in other values. Thus most expressions become blocks.

The result on 2026-12-05: the 670 values with expressions of the 29 files become documents (71 of them are templates), with no problem of the import. The 12 workflow files of this repository give 123 values. Each of the 41 files exports byte for byte, and new text from each document reads back to the same document. The check of the add-on finds no error in the 41 files.

## The builder (W3)

The builder is a live page of the site. A person adds triggers, jobs and steps by clicks, connects the data with drag and drop, and sees the YAML. Each expression is a block, not typed code. The builder leads with a form of blocks, and the diagram of the jobs is the second view. The diagram uses the layout of graphs and the routes of edges of the shared packages. The page works at the widths 1280 and 390, in the light and the dark theme, with a keyboard and with reduced motion.

The page holds only its view. The rules are in the packages (D224):

- `packages/workflow` gives the edits (`addJob`, `removeJob`, `renameJob`, `setNeed`, `addStep`, `moveStep`, `setIn`). `setNeed` refuses a need that makes a cycle, and `renameJob` changes each reference to the job.
- `scopeAt` gives the names that a place can read. The check uses the same function. `refChoices` gives the values of the tray from this scope, thus each choice passes the check.
- The result of a step has no declared shape. Thus the tray offers only the reads of a step that the document already makes.
- `ireko` puts each job after the jobs that it needs, and the corner router of `@mark1russell7/highways` routes each need. **Download as a board** gives the diagram as a document of `@mark1russell7/board`.
- A typed script goes through `readText` of the add-on when the field loses the focus. Thus each `${{ }}` of the script becomes a document, and the check sees it.
- The picker of a start reads the catalog of starts (W27). The host gives it in the prop `starts`, or the catalog panel loads it.
- A load of the panel reads the field `format`. A document of `workflow.starts/1` is a catalog of starts. Each other document is a manifest of procedures.
- The sample starts are not facts of a host. Thus a live manifest of procedures removes them, and the base starts stay.
- The host gives its catalog of procedures in the prop `manifest` or `manifestUrl` (W34). Then a person types no address, and the builder shows no sample.
- The picker groups the procedures by package. Its search reads all the entries and shows the first 8 matches.
- An entry of a manifest can name its package and its host. With the prop `hosts`, a step of a procedure of another host gets the warning `procedure-host`.
- A start shows the fields of its kind. A schedule has a cron line and a time zone. An event has its types. An event or a feed has a condition `when`. A click or a call has a summary.
- With the prop `nextFires`, a schedule shows its next three starts in its own zone, or the reason that it has none (D360). Without the prop, the builder does not check a cron line.
- The run rules of a job or a step are in a folded part. It has the time limit, the matrix, the retry rule, the repeat rule and `continue`.
- The tray of a value offers the values of the other jobs and of the workflows of the workspace. Each one tells what the pick adds before a person takes it.
- The part "Loops of jobs" makes a group of jobs that repeats. Its buttons put a job in the group or take it out.
- The run view shows each pass of a loop with its status, its time and the answer of its condition.

### Script injection

GitHub puts the value of each `${{ }}` into the text of a script before the shell reads it. A value that a person outside the repository writes can thus become a command. The add-on finds this case, and one click corrects it.

- `scriptInjections` examines the `run` of each step and the `script` input of `actions/github-script`. `checkGitHub` gives its problems.
- A list of full paths gives the safe reads: hashes, ids, run counters and names that GitHub limits to safe characters. Each other read is unsafe.
- A read of `github.event` or `github.head_ref` comes from outside the repository. It gives the error `script-injection`. A function of such a read, for example `toJSON(github.event)`, gives it too.
- Each other unsafe read gives the warning `script-injection`: an input, the output of a step, a value of `env` and `github.ref_name`. A caller can put an outside value in it.
- A script with a text `${{` that no reader read gives the error `raw-expression`. A typed script with an open `${{` gives it.
- `moveToEnv` puts each unsafe part in the `env` of the step. The script then reads the variable, and the form of the read follows the open quote at the place.
- A new variable takes no name of the `env` of the step, of the job or of the workflow. A name that starts with `GITHUB_`, `RUNNER_` or `ACTIONS_` gets the prefix `V_`.

| Language | Outside a quote | In `"` | In `'` | In a backtick |
| --- | --- | --- | --- | --- |
| `bash`, `sh` | `"${X}"` | `${X}` | `'"${X}"'` | |
| `pwsh` | `"${env:X}"` | `${env:X}` | refused | |
| JavaScript | `process.env.X` | `" + process.env.X + "` | `' + process.env.X + '` | `${process.env.X}` |

- The shell comes from the step, then from `defaults.run.shell` of the job and of the workflow, then from `runs-on`. A Windows runner starts `pwsh`, and another runner starts `bash`.
- The move refuses a `runs-on` with `${{ }}`, `cmd` and `python`. `cmd` expands `%X%` before it reads the line, thus a variable is not safe there.
- The scanner skips comments. Before a part that it does not read, the move refuses and the error stays. In a shell, these parts are a heredoc, `$'...'`, `$(` and a backtick. In JavaScript, they are `${` and a `/` that can start a regular expression.
- A test runs each moved script in `bash` and in `node` with hostile values. No value runs as code.

## The runner (W4)

The package `@mark1russell7/workflow-runner` runs a workflow. Each step is one call of a procedure. D225 has the decision and the case against.

- The state machines of a run and of a step are data of algebra (`RUN_MACHINE`, `STEP_MACHINE`). A test checks each recorded trace against them.
- Each run has one append-only record. Its first entry holds the document, its hash, the owner workspace, the trigger and the inputs.
- The record is also the log of a resume. A resume answers each recorded effect from the record, then it runs live.
- The address of an effect is the job, the hash of the matrix row, the step id, the try and the address of the kernel.
- Each call gets an idempotency key: the run id, the step and the address. The key has no try number.
- A call with a start and no end is in doubt. Only a procedure with `idempotent: true` gets a second call. Else the runner asks the `reconcile` port of the host, and with no answer the run ends as `in-doubt`.
- A later answer of the host or of a person ends the doubt. `settle` opens the run again, and the step goes on in the same try (D323).
- The workspace of a run comes from the host. Each effect asks the grant check for each workspace input of its procedure, and the record holds each answer.
- An unknown procedure or a refused grant makes no call, and the run ends as `refused`.
- A feed trigger asks for a read of its source workspace before the first effect. Example: a join workspace reads one workspace and writes in a second workspace. It can copy a record and send a notice. It can do nothing more. A test of the runner holds this case.
- The host gives a `redact` port. No secret value enters the record.
- A trigger can give the name and the type of its event, and the workspace and the collection of its feed. An expression reads them as `event.event`, `event.type`, `event.from` and `event.collection`. `event.name` is the kind of the trigger.
- The run id is the hash of the document, the owner, the kind and the id of the trigger, and its event or its collection. Two events with one id thus start two runs.
- The runner gives its limit of tries to `checkWorkflow`. One rule checks each retry.
- A host that gives the port `workflow` lets the runner start each called workflow in the same store. The wait of the caller is then in the record, not in a process (D266).
- The entry `child` names the called run before that run starts. Each try and each resume of the step thus finds the same run.
- A caller releases its lease when each of its running jobs waits. After a restart, a recovery takes the caller again when the called run ended.
- `runQueue` (the entry `/service`) holds the runs that wait, with a bound. It refuses a duplicate and a full queue.

| Status of a run | Meaning |
| --- | --- |
| `succeeded` | Each job succeeded or was skipped. |
| `failed` | A step failed or timed out, and no `continue` covered it. |
| `refused` | The owner, a trigger or a grant refused the run. |
| `invalid` | The document has an error. No effect happened. |
| `in-doubt` | A call has no outcome, and its procedure does not remove a second call. An answer to `settle` opens the run again. |

## The run graph (W29)

The run graph shows a live or a past run as the graph of the builder. D231 has the decision.

- `runGraph` (the entry `/graph` of the runner) folds the entries of a record. Each job and step gets a state, a time and an outcome.
- The five states are `waiting`, `running`, `done`, `failed` and `skipped`. The node also keeps the exact status of the record.
- A live view folds only the new entries after each append. A replay folds the first entries. One fold serves the two.
- `mountRunGraph` (the entry `/builder` of the GitHub add-on) draws the jobs with the layout of the builder.
- A click on a step shows the inputs and the outcome of each call, and the output of the step.

## The case against

One critic read the facts before the design was final. These are the points against it, and the answer to each one.

| Point | Answer |
| --- | --- |
| The address of an effect is its place in the document. An edit of the document moves each address, thus a replay fails. | The runner keys each effect by step id and try number, and it keeps the hash of the document of each run. |
| `replayer` gives `#REPLAY!` for an effect that is not in the log. Thus a resumed run cannot continue live. | A kernel row adds a `perform` that replays and then runs live (W4). |
| A schedule of the kernel makes a node of the run side a sink. Thus a schedule cannot carry the data between steps. | The runner uses a schedule only for the parts that derive. The steps run in the order of the jobs. |
| The law of the syntax kit is `parse(print(doc)) = doc`. An import needs `print(parse(text)) = text`. | Each expression node keeps its source text, and the export prints it unless an edit changed it. |
| A YAML round trip loses comments and the form of block texts. The corpus has 1197 comment lines and 163 block texts. | The add-on keeps the tree of the source and changes only the edited nodes. |
| `${{ github.event.* }}` in a `run:` script is a script injection. | `checkGitHub` gives the error `script-injection`, and `moveToEnv` moves such a value to `env:`. The script reads the variable (D224). The corpus has no such script. |
| A visual builder with a graph is hard to use at the width of a phone. | The builder leads with a form of blocks. The graph stays simple. |
| A second reader of GitHub expressions exists in the conventions package. Two readers drift. | The coeval profile is the one home of the grammar. The reader stays for its install weight, and a parity test holds the two readers (D240). The package `@mark1russell7/coeval-syntax` has the reader with no dependencies (D321). The copy ends when the linter uses it (W41). |
| A secret can leak through a text, a log or a replay. | Only an input of a call holds a secret, as a reference. A test searches each output of a run for a canary secret. |

## The rows

| ID | Item |
| --- | --- |
| W1 | The document, its kinds, its checks and its graph, as the package `@mark1russell7/workflow`. This file. |
| W2 | The GitHub add-on: import and export of YAML, a round trip on the corpus, each expression as a block. |
| W3 | The builder: a live page of the site. |
| W4 | The runner on the service runner, with record, replay and the grant check. |
| W5 | A feed between two workspaces as a workflow, on the runner. |
| W6 | The reader of GitHub expressions of the conventions package stays, and a parity test holds it (D240). |
| W7 | The first npm release of `@mark1russell7/workflow`. |
| W8 | The syntax kit gets index steps, `-` in names, function names without case and the filter `.*`. Then the GitHub grammar becomes a profile, and the parser of the add-on goes. |
| W10 | The guard of script injection reads more places that run text. |
| W11 | The check knows the outputs of a step and the table of contexts of GitHub. |
| W12 | Small fixes of the builder: board ids, null positions and a lazy load of `highways`. |
| W13 | The builder as an entry that mounts in each page, with the workflows of a host kept in its store and run by W4. |
| W14 | A general mode of the builder: a step picks a procedure from the live catalog, and its inputs come from its schema. |
| W15 | Vex formulas in steps, conditions and inputs. |
| W16 | A sample workflow that searches cited sources with BM25, asks a language model and cites each source. |
| W17 | Loops: a step that repeats until a condition, and a job that starts again. A decision with a critic comes first. |
| W18 | A `reconcile` port: the host tells if an in-doubt effect happened. |
| W19 | A blob store for large outcomes, and retention rules for the records. |
| W20 | The first npm release of `@mark1russell7/workflow-runner`. |
| W21 | Schedules: the fire times of a cron text come from the home of schedules, and a loop of the service starts each run. |
| W22 | Recovery: at its start, the service resumes each open run under a lease. A bound limits the depth of call triggers. |
| W24 | The client marks each workspace input with `x-workspace`, and the sample catalog comes from a released manifest. |
| W25 | The builder entry on npm. A host serves it, and the built copy goes. |
| W26 | The mode from the document, the difference of a new catalog, nested workspace inputs and a check of each value. |
| W27 | The starts and the jobs of the general mode: starts from a catalog of the host, jobs with no runner label. |
| W28 | Starter workflows by task in a gallery. Each one opens in the builder with its blanks marked. |
| W29 | The run graph: each job and step of a live or past run with its state, time and outcome. |
| W30 | Value edges between jobs and between workflows, picked from lists. |
| W31 | A waiting run releases its lease, and a nonce finds two processes with one runner id. |
| W32 | A run budget for each workspace stops a loop through a feed. |
| W38 | A later answer ends the doubt of a run, and the reconcile port also answers at a time limit. |
| W39 | A close releases the leases before a planned restart, and a recovery tries again at the end of a lease. A run that moved gives its own error. |
