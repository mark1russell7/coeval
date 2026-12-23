import type { Kind, Namespace, PartShape as Shape, WorldPart } from "@mark1russell7/coeval";

/** The name of the format of a workflow document. */
export const WORKFLOW_FORMAT = "workflow/1";

const text: Shape = { shape: "text" };
/** An expression: a document, or a bare JSON value that is a literal. */
const term: Shape = { shape: "term", of: "lit" };
/** A document of the workflow: a trigger, a job, a step or a call. */
const node: Shape = { shape: "term" };
const data: Shape = { shape: "none" };
const terms: Shape = { shape: "map", item: term };

/**
 * The kinds of a trigger. A trigger is data, but a filter or a condition in it is a document. An add-on adds a trigger
 * kind to the namespace `trigger`, for example the events of one host.
 *
 * - The field `id` gives the trigger a name that stays when the order of the triggers changes. A host keeps the state of the trigger by it.
 * - The field `inputs` of a trigger of a source (schedule, event, feed) maps the fields of the event to the inputs of the workflow.
 *   Thus a run that an event starts reads its inputs, as a run that a call starts does.
 */
const TRIGGERS: Namespace = {
  kinds: {
    manual: {
      verbs: { eval: "workflow.trigger" },
      parts: { shape: "record", fields: { id: text, summary: text, layers: data }, closed: true },
      summary: "A person starts the workflow by a click, with the inputs of the workflow.",
    },
    schedule: {
      verbs: { eval: "workflow.trigger" },
      parts: { shape: "record", fields: { id: text, cron: text, zone: text, inputs: terms, layers: data }, required: ["cron"], closed: true },
      summary: "The clock starts the workflow at each time of a cron line, in a time zone.",
    },
    event: {
      verbs: { eval: "workflow.trigger" },
      parts: { shape: "record", fields: { id: text, event: text, types: { shape: "list", item: text }, when: term, inputs: terms, layers: data }, required: ["event"], closed: true },
      summary: "An event of the host starts the workflow. The condition when selects the events.",
    },
    feed: {
      verbs: { eval: "workflow.trigger" },
      parts: { shape: "record", fields: { id: text, from: text, collection: text, when: term, inputs: terms, layers: data }, required: ["from", "collection"], closed: true },
      summary: "A new or changed record of a collection of a workspace starts the workflow. This is a read of that workspace.",
    },
    call: {
      verbs: { eval: "workflow.trigger" },
      parts: { shape: "record", fields: { id: text, summary: text, layers: data }, closed: true },
      summary: "Another workflow calls this workflow as a procedure, with its inputs and its outputs.",
    },
  },
};

/**
 * The namespace `procedure`: each document under it is a call of a procedure. The keys after `procedure` are the path of the
 * procedure, for example `["procedure", "git", "clone"]`. The value is the record of the inputs, and each input is a
 * document. A call is on the run side, and its effect has the kind of its path, thus a grant names procedures.
 */
const PROCEDURES: Namespace = {
  kinds: {},
  fallback: {
    verbs: { eval: "workflow.call" },
    parts: { shape: "record", fields: {}, rest: term },
    side: "run",
    effects: "type",
    summary: "A call of a procedure. The path after procedure names the procedure, and the value holds its inputs.",
  },
};

/**
 * The repeat rule of a step (D254): the step runs again until the expression `until` gives `true`.
 *
 * - `passes` is the most passes of the step. `every` is the time between two passes, in seconds.
 * - `within` is the time limit of the loop, in seconds, from the start of the first pass.
 * - `carry` gives the value that the next pass reads as `pass.carry`. At the first pass, this value is `null`.
 */
const repeat: Shape = {
  shape: "record",
  fields: {
    until: term,
    passes: { shape: "number", whole: true, min: 1 },
    every: { shape: "number", min: 0 },
    within: { shape: "number", min: 0 },
    carry: term,
  },
  required: ["until"],
  closed: true,
};

/**
 * One group of jobs that repeats as one unit (D361). `jobs` has the ids of the jobs. In `repeat`, the expressions read `inputs`,
 * the results of the jobs of the group as `jobs`, and `pass`.
 */
const group: Shape = {
  shape: "record",
  fields: { name: text, jobs: { shape: "list", item: text }, repeat, layers: data },
  required: ["jobs", "repeat"],
  closed: true,
};

const step: Kind = {
  verbs: { eval: "workflow.step" },
  parts: {
    shape: "record",
    fields: {
      id: text,
      name: text,
      if: term,
      do: node,
      env: terms,
      retry: data,
      timeout: { shape: "number", min: 0 },
      continue: { shape: "one", values: [true, false] },
      repeat,
      mode: { shape: "one", values: ["call", "start"] },
      layers: data,
    },
    required: ["do"],
    closed: true,
  },
  summary: "One step of a job: a call of a procedure, with a condition, a retry rule, a time limit, a repeat rule and the mode of a call of a workflow.",
};

const job: Kind = {
  verbs: { eval: "workflow.job" },
  parts: {
    shape: "record",
    fields: {
      name: text,
      needs: { shape: "list", item: text },
      if: term,
      matrix: node,
      env: terms,
      steps: { shape: "list", item: node },
      outputs: terms,
      timeout: { shape: "number", min: 0 },
      layers: data,
    },
    required: ["steps"],
    closed: true,
  },
  summary: "A job: steps in order. The jobs run at the same time, unless one needs another.",
};

const matrix: Kind = {
  verbs: { eval: "workflow.matrix" },
  parts: { shape: "record", fields: { axes: terms, include: term, exclude: term, parallel: { shape: "number", whole: true, min: 1 } }, closed: true },
  summary: "A job runs one time for each combination of the values of its axes.",
};

/**
 * The recursion rule of a workflow: the workflow can start itself again through calls. `depth` is the most runs of the workflow
 * above a run in one chain of calls. Without this rule, a host refuses a save that makes a cycle of calls.
 */
const recursion: Shape = {
  shape: "record",
  fields: { depth: { shape: "number", whole: true, min: 1 } },
  required: ["depth"],
  closed: true,
};

const workflow: Kind = {
  verbs: { eval: "workflow.workflow" },
  parts: {
    shape: "record",
    fields: {
      name: text,
      summary: text,
      workspace: text,
      triggers: { shape: "list", item: node },
      inputs: data,
      secrets: data,
      env: terms,
      jobs: { shape: "map", item: node },
      groups: { shape: "map", item: group },
      outputs: terms,
      recursion,
      layers: data,
      catalogs: data,
    },
    required: ["name", "workspace", "triggers", "jobs"],
    closed: true,
  },
  summary: "A workflow: its triggers, its inputs, the names of its secrets, its recursion limit, its jobs, and the groups of jobs that repeat. It belongs to one workspace.",
};

/**
 * The world of the workflow language. The formula kit of the kernel gives the expressions: `lit`, `ref`, `if`,
 * `and`, `or` and the operations. This world adds the structure, the calls, the text templates and the secrets.
 */
export const WORKFLOW_WORLD: WorldPart = {
  kinds: {
    workflow,
    job,
    step,
    matrix,
    trigger: TRIGGERS,
    procedure: PROCEDURES,
    template: {
      verbs: { eval: "workflow.template" },
      parts: { shape: "list", of: "lit" },
      pure: true,
      summary: "A text with documents in it. Each text part stays, and each document gives its value as text.",
    },
    secret: {
      verbs: { eval: "workflow.secret" },
      pure: true,
      summary: "A reference to a secret by its name. It never holds the value, and only a call can use it.",
    },
  },
};
