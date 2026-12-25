# @mark1russell7/workflow-github

The GitHub Actions add-on of the workflow language. It reads the YAML of a GitHub workflow into a workflow document, and it writes the document back as YAML.

```ts
import { checkGitHub, fromGitHub, toGitHub } from "@mark1russell7/workflow-github";

const { doc, issues } = fromGitHub(text, { file: "ci.yml", workspace: "main" });
const problems = checkGitHub(doc); // the checks of the workflow language, with the contexts of GitHub
const yaml = toGitHub(doc); // the same text when the document did not change
```

- Each GitHub expression `${{ ... }}` becomes a document of the formula kit. A text with expressions becomes a `template`. An `if:` without `${{ }}` is an expression too.
- `secrets.NAME` becomes a secret document. It is a reference, not a value.
- A `uses:` step, a `run:` step and a call of a reusable workflow are kinds of the namespace `github`. Only GitHub runs them.
- Each key that the core does not model stays in the layer `github` of its node, thus the round trip keeps it.
- The export changes only the edited values of the source tree. The comments and the forms of the other values stay.
- `parseExpression` and `printExpression` read and write one expression. `printExpression` gives a canonical text.

The design is in [`docs/WORKFLOW.md`](https://github.com/mark1russell7/coeval/blob/main/docs/WORKFLOW.md).

## The builder

The entry `@mark1russell7/workflow-github/builder` is the workflow builder for a host page. A person builds a general workflow or a GitHub workflow with clicks. The entry is one ES module. It holds React and each package that the builder uses, so it has no import.

```js
import { mountBuilder } from "@mark1russell7/workflow-github/builder";

const unmount = mountBuilder(element, { store, workspace });
unmount.update({ store: otherStore, workspace: "other" }); // the open workflow stays
unmount(); // removes the builder
```

- The host gives the store of its workspace: `list`, `save` and `remove`. Without a store, the builder has no saved workflows.
- One bar holds the open workflow: its name and the menu of new, sample and saved workflows. The bar also has the workspace, the check, the saved state, Save, Undo, Redo and Run.
- The props `workspaces` and `onWorkspace` put a menu of the workspaces in the bar. The host gets the choice and gives the new `workspace` with `update`. A choice is not an edit.
- With a store, a change after the last save shows "Unsaved changes" by Save, and the page warns before it goes.
- The menu Open, a starter and pasted YAML ask before they replace unsaved edits. Each request and each answer is a span `workflow.builder.replace` of the `tracer`.
- The prop `starters` gives the store of the starters of the workspace: `list`, `save` and `remove`. A person saves the open workflow as a starter and selects its blanks, and the gallery shows it to each person of the workspace. Each save and each remove is a span `workflow.builder.starter`.
- The prop `proposal` shows the changes of an agent for the open workflow, with an `id`, a sender, a note and the `changes`. `diffWorkflow` of `@mark1russell7/workflow` makes the changes. A person keeps or drops each change. The kept changes are one step of undo, and the save writes them. `onEdit` gets them as one edit with the operation `keep`. `onDecide` gets one decision for each change. Each decision is a span `workflow.builder.proposal`.
- Undo and Redo go back and forward through the edits of the document. The keys of one field in one second are one step.
- The host gives its catalog of procedures: a manifest of the format `procedures.manifest/1` in `manifest`, or its address in `manifestUrl`. Without the two, the builder shows a sample catalog.
- The prop `workflowId` gives the id of the first document in the store of the host. The builder then offers no call of the workflow itself.
- A schedule shows its next starts, or the reason that it has none. The times come from `@mark1russell7/algebra/cron`. The prop `nextFires` gives another source.
- The prop `hosts` gives the hosts of the workspace. A step of a procedure of another host (the field `host` of its entry) gets a warning.
- The picker groups the procedures by package (the field `package` of an entry, or the first part of its path). Its search reads all the entries.
- `mountBuilder` adds the style sheet to the head of the page, or to the shadow root of the element. The host sheets come after it, so they win.
- A host that links `@mark1russell7/workflow-github/builder.css` itself gives `{ styles: false }` as the third argument.
- `BUILDER_CSS` is the text of the sheet. `BUILDER_COLORS` and `BUILDER_OPTIONAL` are the lists below.

### The run graph

`mountRunGraph` mounts the graph of one run. The host gives the entries of the run record of `@mark1russell7/workflow-runner`.

```js
import { mountRunGraph } from "@mark1russell7/workflow-github/builder";

const runs = { [childRun]: { name: "Build the image", state: "running" } };
const onOpenRun = (run) => openRunPage(run);
const view = mountRunGraph(element, { entries, runs, onOpenRun });
view.update({ entries: longerEntries, runs, onOpenRun }); // a live run: the view folds only the new entries
view(); // removes the view
```

- The diagram is the diagram of the jobs of the builder. Each job shows its state as a word and a line style.
- A click on a job shows its steps. A click on a step shows the inputs and the outcome of each call, and the output of the step.
- A step that called a workflow is a node of the diagram, with the state of the called run. A dashed line comes from its job.
- The host gives `onOpenRun`, and a click on that node opens the called run. A step with more than one called run opens the list of its runs.
- The host gives `runs`, with the name and the newest state of each called run. A replay shows only the states of the record.
- The slider and the buttons replay the record from its start. **Follow the end** shows each new entry of a live run.

## The starters

The entry `@mark1russell7/workflow-github/starters` gives the starter workflows of the gallery as plain data. It imports nothing, so a host with a canvas of its own loads no builder.

```js
import { STARTERS, openBlanks } from "@mark1russell7/workflow-github/starters";

const starter = STARTERS.find((one) => one.id === "docker-image");
starter.source; // { kind: "github", text }, or { kind: "general", doc }
openBlanks(doc, starter.blanks); // each blank that the document still has, with its first place
```

- A blank is a mark text in angle brackets, for example `<image>`. `marksIn` gives each place of one mark, and `blankPlaces` gives the places of all the blanks.
- A mark in the source text that an import keeps is not a place to fill.
- The document of a general starter is shared data. A host makes a copy before an edit.
- `startersByTask` gives the starters in the groups of the gallery.

## The catalog components

The entry `@mark1russell7/workflow-github/catalog` gives the builder and the run view as components of the catalog of `@mark1russell7/splay`. Each part has a component record and a mount function. The entry `@mark1russell7/workflow-github/catalog/records` has the records alone, with no React.

| Record | Mount function | Rows |
| --- | --- | --- |
| `workflow.builder` | `mountWorkflowBuilder` | One workflow document, as the one row of the shape `table`. |
| `workflow.run` | `mountWorkflowRun` | The entries of one run record of `@mark1russell7/workflow-runner`, as the rows of the shape `table`. |

```js
import { mountWorkflowBuilder } from "@mark1russell7/workflow-github/catalog";

const view = mountWorkflowBuilder(element, {
  props: { procedures: [{ key: "git.clone", description: "Clone a repository" }] },
  rows: { rows: [doc] },
  emit: (event, { change, doc }) => save(doc), // the event is "edit"
  telemetry: { tracer, meter },
  logger,
});
view.update({ rows: [otherDoc] }, props); // a document that differs from the last edit loads
view.destroy(); // removes the nodes, the style sheet and each listener
```

- A step names its procedure from the prop `procedures`. Without the prop, the builder has no procedure to offer.
- Each edit gives the event `edit` with the typed change and the new document. The change is an operation of the table of operations, or `undo`, `redo` or `load`. The builder also has the props `doc` and `onEdit` for the same use.
- A document in `update` that equals the last edit changes nothing. A document that differs loads in the builder and gives no event.
- Each render has one span `workflow.catalog.render` and one point of the metrics `workflow.catalog.renders` and `workflow.catalog.render.duration`. The host gives the tracer and the meter.
- A wrong row or prop gives a log record to the `logger` of the host, and the view shows a message. A view that throws shows a message, and the page goes on.
- The view follows `color-scheme`. The input `theme` fixes it. The mount sets a default for each color that the host leaves empty, so the host keeps its own theme.
- Each view has a `details` element with its data as text. The builder gives the lines of the workflow. The run view gives a table of the jobs and the steps.
- The test `src/catalog/catalog.test.tsx` goes over all records. It fails when a mount function of the entry `/builder` has no record.

### The colors of the host

The sheet has no palette. It has no hex color, no `:root` block and no dark block. The host page gives each color as a CSS custom property. A host with a dark theme gives a dark value for each color.

| Custom property | Use |
| --- | --- |
| `--color-surface` | The background of the builder and of each card |
| `--color-surface-sunken` | The background of a code text, a caption and a hover |
| `--color-ink` | The text |
| `--color-ink-secondary` | The text of a title and of a hint |
| `--color-ink-muted` | The text of a label |
| `--color-rule` | The lines |
| `--color-control-border` | The border of a button and of a field |
| `--color-accent` | A primary button and the focus ring |
| `--ce-names` | A value that the workflow reads |
| `--ce-run` | The state of a run |
| `--ce-derive` | A job, and a pure calculation |
| `--ce-derive-wash` | The background of a pure calculation |
| `--ce-caps` | A secret |
| `--ce-focus` | The selected place and a passed check |
| `--ce-event` | The mark of an error and a failed check |
| `--ce-world` | The mark of a warning |
| `--ce-move` | A need between jobs |
| `--ce-answer-wash` | The background of a done action |
| `--ce-stop-wash` | The background of a problem |

These two custom properties are optional. The sheet has a fallback for each one.

| Custom property | Use |
| --- | --- |
| `--font-mono` | The font of the code |
| `--sl-nav-height` | The height of a fixed bar at the top of the page |

The sizes (`--space-*`, `--text-*` and `--radius`) have values in the root of the builder. The test `builder-css.test.ts` holds the sheet to these lists.
