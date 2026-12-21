/**
 * The component records of the workflow package, for the entry `/catalog` of `@mark1russell7/splay`. A record is plain data.
 * The host serves the files of `build/` of this package below `/shared/workflow-github/`. A host with a different address
 * changes `module.href`.
 *
 * Each visual part of the package has one record: the builder, which edits one workflow document, and the run view,
 * which shows one run. The test `catalog.test.tsx` fails when a part has no record.
 *
 * The types here have the shape of the types of the entry `/catalog` of splay. This entry imports no package, so a host
 * that lists the records needs no more than the records. The test assigns each record to the type of splay.
 */

/** The kind of a view, as in the catalog of splay. */
export type RecordKind = "chart" | "table" | "diagram" | "cards" | "sequence" | "figures" | "text" | "frame";

/** A shape that a component accepts, with the smallest and the largest count of rows of its first part. */
export interface RecordAccept {
  readonly shape: string;
  readonly min?: number;
  readonly max?: number;
}

/** An event that a component emits, with the JSON Schema of its payload. */
export interface RecordAction {
  readonly event: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly says: string;
}

/** A sample input of a component. */
export interface RecordFixture {
  readonly props?: unknown;
  readonly rows?: unknown;
}

/** A bad input of a component, with the JSON Pointer of the bad field. */
export interface RecordMisfit extends RecordFixture {
  readonly field: string;
}

/** A component record, version 1 of the catalog of splay. */
export interface WorkflowComponentRecord {
  readonly id: string;
  readonly version: string;
  readonly kind: RecordKind;
  readonly places: readonly string[];
  readonly title: string;
  readonly hint: string;
  readonly icon: readonly string[];
  readonly layer: string;
  readonly order: number;
  readonly accepts: readonly RecordAccept[];
  /** The JSON Schema (draft 2020-12) of the props. */
  readonly props: Readonly<Record<string, unknown>>;
  readonly actions: readonly RecordAction[];
  readonly module: { readonly href: string; readonly export: string };
  readonly fits: readonly { readonly words: readonly string[]; readonly weight: number }[];
  readonly preview: RecordFixture;
  readonly tests: { readonly fit: readonly RecordFixture[]; readonly misfit: readonly RecordMisfit[] };
}

/** The pattern of the key of a procedure: names of letters, digits, hyphens and underscores, with dots between them. */
export const PROCEDURE_KEY: string = "^[A-Za-z][A-Za-z0-9_-]*(\\.[A-Za-z][A-Za-z0-9_-]*)*$";

/** The one row of the builder: a workflow document with no job. */
const WORKFLOW_ROW = { type: "workflow", value: { name: "Check the build", jobs: {} } };

/** The JSON Schema of the list of procedures that a step can name. A host gives it as the prop `procedures`. */
const PROCEDURES = {
  type: "array",
  description: "The procedures that a step can call. A step of a general workflow names one of them.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["key"],
    properties: {
      key: { type: "string", pattern: PROCEDURE_KEY, description: "The key of the procedure, for example `git.clone`." },
      description: { type: "string", minLength: 1, description: "One line about the procedure, for a person." },
    },
  },
};

/** The component record of the workflow builder. It accepts the shape `table` with one row: a workflow document. */
export const WORKFLOW_BUILDER_RECORD: WorkflowComponentRecord = {
  id: "workflow.builder",
  version: "1.0.0",
  kind: "frame",
  places: ["page"],
  title: "Workflow builder",
  hint: "Edits one workflow document with triggers, jobs and steps. A step names its procedure from the list of the host. Each edit is an event.",
  icon: ["M4 5h16v4H4z", "M4 11h16v4H4z", "M4 17h10v2H4z"],
  layer: "workflow",
  order: 10,
  accepts: [{ shape: "table", min: 1, max: 1 }],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the builder for a person who does not see it." },
      procedures: PROCEDURES,
      workspace: { type: "string", minLength: 1, description: "The workspace that a new workflow belongs to." },
      view: { enum: ["simple", "full"], description: "The first view: the simple column of blocks or the full form." },
    },
  },
  actions: [
    {
      event: "edit",
      payload: {
        type: "object",
        additionalProperties: false,
        required: ["change", "doc"],
        properties: {
          change: {
            type: "object",
            required: ["op"],
            properties: { op: { type: "string", minLength: 1 } },
            description: "The typed change: an operation of the table of operations with its input, `undo`, `redo` or `load`.",
          },
          doc: { type: "object", description: "The workflow document after the change." },
        },
      },
      says: "A person changed the workflow. The event has the typed change and the new document.",
    },
  ],
  module: { href: "/shared/workflow-github/catalog.js", export: "mountWorkflowBuilder" },
  fits: [
    { words: ["workflow", "builder", "edit", "pipeline", "automation"], weight: 3 },
    { words: ["job", "step", "trigger", "procedure", "build"], weight: 2 },
  ],
  preview: {
    props: { label: "Check the build", procedures: [{ key: "git.clone", description: "Clone a repository" }, { key: "text.search" }] },
    rows: { rows: [WORKFLOW_ROW] },
  },
  tests: {
    fit: [
      { props: {}, rows: { rows: [WORKFLOW_ROW] } },
      { props: { view: "simple", workspace: "team", procedures: [{ key: "llm.complete" }] }, rows: { rows: [WORKFLOW_ROW] } },
    ],
    misfit: [
      { props: {}, rows: { rows: [] }, field: "/rows/rows" },
      { props: {}, rows: { rows: [WORKFLOW_ROW, WORKFLOW_ROW] }, field: "/rows/rows" },
      { props: { view: "wide" }, rows: { rows: [WORKFLOW_ROW] }, field: "/props/view" },
      { props: { procedures: [{ key: "git clone" }] }, rows: { rows: [WORKFLOW_ROW] }, field: "/props/procedures/0/key" },
      { props: { procedures: [{ description: "No key" }] }, rows: { rows: [WORKFLOW_ROW] }, field: "/props/procedures/0/key" },
      { props: { colour: "red" }, rows: { rows: [WORKFLOW_ROW] }, field: "/props/colour" },
    ],
  },
};

/** The first entry of a run record, as the sample of the run view. */
const START = {
  type: "start",
  run: "run-1",
  docHash: "h1",
  doc: { type: "workflow", value: { name: "Check the build", jobs: { build: { type: "job", value: { steps: [] } } } } },
  owner: "team",
  workspace: "team",
  trigger: { kind: "manual" },
  inputs: {},
  time: 1000,
};

/** The component record of the run view. It accepts the shape `table`: the entries of one run record of `workflow-runner`. */
export const WORKFLOW_RUN_RECORD: WorkflowComponentRecord = {
  id: "workflow.run",
  version: "1.0.0",
  kind: "diagram",
  places: ["page"],
  title: "Workflow run",
  hint: "Shows one run: the graph of its jobs with their states, the steps of a job, and the inputs and the output of each call. A slider replays the record.",
  icon: ["M4 6h5v4H4z", "M15 6h5v4h-5z", "M9.5 8h5", "M4 14h5v4H4z", "M15 14h5v4h-5z"],
  layer: "workflow",
  order: 20,
  accepts: [{ shape: "table", min: 1 }],
  props: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, description: "The name of the view for a person who does not see it." },
    },
  },
  actions: [],
  module: { href: "/shared/workflow-github/catalog.js", export: "mountWorkflowRun" },
  fits: [
    { words: ["run", "workflow", "job", "history", "result"], weight: 3 },
    { words: ["step", "record", "replay", "failed", "state"], weight: 2 },
  ],
  preview: {
    props: { label: "The run of the build" },
    rows: { rows: [START, { type: "end", status: "succeeded", why: "", time: 2000 }] },
  },
  tests: {
    fit: [
      { props: {}, rows: { rows: [START] } },
      { props: { label: "A run" }, rows: { rows: [START, { type: "end", status: "failed", why: "A step failed.", time: 3000 }] } },
    ],
    misfit: [
      { props: {}, rows: { rows: ["start"] }, field: "/rows/rows/0" },
      { props: { label: "" }, rows: { rows: [START] }, field: "/props/label" },
      { props: { follow: true }, rows: { rows: [START] }, field: "/props/follow" },
    ],
  },
};

/** All the records of the package, in the order of their `order`. */
export const WORKFLOW_RECORDS: readonly WorkflowComponentRecord[] = [WORKFLOW_BUILDER_RECORD, WORKFLOW_RUN_RECORD];
