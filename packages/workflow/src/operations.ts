import { isRecord } from "@mark1russell7/coeval";
import { type Catalog, procedureStep } from "./catalog.ts";
import type { TextShapes } from "./text-shapes.ts";
import { addJob, addStep, freeId, getIn, moveStep, outputChoices, removeJob, renameJob, setIn, setNeed, takeOutput, takeWorkflowValue, workflowValueChoices } from "./edit.ts";

/**
 * The operations of a workflow document as data. Each operation has an id, a summary, a JSON Schema of its input and
 * a pure function. A builder, a program and an agent change a document only through `applyOperation`, thus each of
 * them has the same operations.
 */

type Key = string | number;
type Rec = Record<string, unknown>;

/** The result of an operation: the new document, or the reason of the refusal. An operation that adds a job names it. */
export type OperationResult =
  | { readonly ok: true; readonly doc: unknown; readonly created?: string }
  | { readonly ok: false; readonly why: string };

/** The facts that some operations read: the catalog of procedures, and the shapes of typed texts that the host adds. */
export interface OperationContext {
  readonly catalog?: Catalog;
  readonly shapes?: TextShapes;
}

/** One operation: its summary, the JSON Schema of its input, and the pure function that applies it. */
export interface OperationSpec {
  readonly summary: string;
  readonly input: Readonly<Rec>;
  readonly apply: (doc: unknown, input: Readonly<Rec>, context: OperationContext) => OperationResult;
}

/** A table of operations by id. A host adds its own operations to the core table. */
export type OperationTable = Readonly<Record<string, OperationSpec>>;

/** One call of an operation: its id in `op`, and its input in the other fields. */
export interface Operation {
  readonly op: string;
  readonly [field: string]: unknown;
}

const refuse = (why: string): OperationResult => ({ ok: false, why });
const done = (doc: unknown, created?: string): OperationResult => (created === undefined ? { ok: true, doc } : { ok: true, doc, created });
const jobsOf = (doc: unknown): Rec => (isRecord(getIn(doc, ["value", "jobs"])) ? (getIn(doc, ["value", "jobs"]) as Rec) : {});

export const TEXT = { type: "string", minLength: 1 } as const;
const INDEX = { type: "integer", minimum: 0 } as const;
export const PATH = { type: "array", items: { type: ["string", "integer"] } } as const;

/** This function gives the JSON Schema of an input object with the given properties. */
export function inputOf(properties: Rec, required: readonly string[]): Rec {
  return { type: "object", properties, required: [...required], additionalProperties: false };
}

/** This function reads a text field. An empty text is not a value. */
function text(input: Readonly<Rec>, name: string): string | undefined {
  const value = input[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** This function reads a field that is an index: an integer of 0 or more. */
function index(input: Readonly<Rec>, name: string): number | undefined {
  const value = input[name];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** This function reads a JSON path: a list of texts and integers. */
function path(input: Readonly<Rec>, name: string): readonly Key[] | undefined {
  const value = input[name];
  if (!Array.isArray(value)) return undefined;
  return value.every((key) => typeof key === "string" || (typeof key === "number" && Number.isInteger(key))) ? (value as Key[]) : undefined;
}

/** This function reads the id of a job of the document. */
function job(doc: unknown, input: Readonly<Rec>, name = "job"): string | OperationResult {
  const id = text(input, name);
  if (id === undefined) return refuse(`The field ${name} is not the id of a job.`);
  return Object.hasOwn(jobsOf(doc), id) ? id : refuse(`The workflow has no job ${id}.`);
}

/** This function reads the steps of a job. */
const stepsOf = (doc: unknown, id: string): readonly unknown[] => {
  const steps = getIn(doc, ["value", "jobs", id, "value", "steps"]);
  return Array.isArray(steps) ? steps : [];
};

/** The ids of the operations of the core. */
export type OperationId =
  | "set"
  | "setName"
  | "setWorkspace"
  | "addTrigger"
  | "addJob"
  | "removeJob"
  | "renameJob"
  | "setNeed"
  | "addStep"
  | "addProcedureStep"
  | "moveStep"
  | "removeStep"
  | "takeOutput"
  | "takeWorkflowValue";

/**
 * The operations of the core. Each one changes a general workflow, and a host adds the operations of its own steps.
 * The operation `set` writes any path, and the other operations know the shape of the document.
 */
export const OPERATIONS: Readonly<Record<OperationId, OperationSpec>> = {
  set: {
    summary: "This operation writes a value at a JSON path of the document. A missing value removes the key or the item.",
    input: inputOf({ at: PATH, value: {} }, ["at"]),
    apply: (doc, input) => {
      const at = path(input, "at");
      if (at === undefined || at.length === 0) return refuse("The field at is not a JSON path into the document.");
      return done(setIn(doc, at, input["value"]));
    },
  },
  setName: {
    summary: "This operation sets the name of the workflow. A missing name removes it.",
    input: inputOf({ name: { type: "string" } }, []),
    apply: (doc, input) => done(setIn(doc, ["value", "name"], text(input, "name"))),
  },
  setWorkspace: {
    summary: "This operation moves the workflow to a workspace.",
    input: inputOf({ workspace: TEXT }, ["workspace"]),
    apply: (doc, input) => {
      const workspace = text(input, "workspace");
      return workspace === undefined ? refuse("The field workspace is not a name.") : done(setIn(doc, ["value", "workspace"], workspace));
    },
  },
  addTrigger: {
    summary: "This operation adds a trigger document at the end of the triggers.",
    input: inputOf({ trigger: { type: "object" } }, ["trigger"]),
    apply: (doc, input) => {
      if (!isRecord(input["trigger"])) return refuse("The field trigger is not a trigger document.");
      const triggers = getIn(doc, ["value", "triggers"]);
      if (triggers !== undefined && !Array.isArray(triggers)) return refuse("The field triggers of the workflow is not a list.");
      return done(setIn(doc, ["value", "triggers"], [...((triggers ?? []) as readonly unknown[]), input["trigger"]]));
    },
  },
  addJob: {
    summary: "This operation adds a job with a free id. The given job document replaces the empty job.",
    input: inputOf({ base: TEXT, job: { type: "object" } }, []),
    apply: (doc, input) => {
      if (input["job"] !== undefined && !isRecord(input["job"])) return refuse("The field job is not a job document.");
      const added = addJob(doc, text(input, "base") ?? "job", []);
      return done(input["job"] === undefined ? added.doc : setIn(added.doc, ["value", "jobs", added.id], input["job"]), added.id);
    },
  },
  removeJob: {
    summary: "This operation removes a job and each need of it.",
    input: inputOf({ job: TEXT }, ["job"]),
    apply: (doc, input) => {
      const id = job(doc, input);
      return typeof id === "string" ? done(removeJob(doc, id)) : id;
    },
  },
  renameJob: {
    summary: "This operation gives a job a new id, and changes each need and each reference of it.",
    input: inputOf({ from: TEXT, to: TEXT }, ["from", "to"]),
    apply: (doc, input) => {
      const from = job(doc, input, "from");
      const to = text(input, "to");
      if (typeof from !== "string") return from;
      return to === undefined ? refuse("The field to is not the id of a job.") : renameJob(doc, from, to.trim());
    },
  },
  setNeed: {
    summary: "This operation adds or removes a need of a job. A need that makes a cycle is refused.",
    input: inputOf({ job: TEXT, need: TEXT, on: { type: "boolean" } }, ["job", "need", "on"]),
    apply: (doc, input) => {
      const id = job(doc, input);
      const need = job(doc, input, "need");
      if (typeof id !== "string") return id;
      if (typeof need !== "string") return need;
      return typeof input["on"] === "boolean" ? setNeed(doc, id, need, input["on"]) : refuse("The field on is not true or false.");
    },
  },
  addStep: {
    summary: "This operation adds a step document to a job, at an index or at the end.",
    input: inputOf({ job: TEXT, step: { type: "object" }, index: INDEX }, ["job", "step"]),
    apply: (doc, input) => {
      const id = job(doc, input);
      if (typeof id !== "string") return id;
      if (!isRecord(input["step"])) return refuse("The field step is not a step document.");
      const at = index(input, "index");
      if (input["index"] !== undefined && (at === undefined || at > stepsOf(doc, id).length)) return refuse(`The job ${id} has no index ${String(input["index"])}.`);
      return done(addStep(doc, id, input["step"], at));
    },
  },
  addProcedureStep: {
    summary: "This operation adds a step that calls a procedure of the catalog. Each needed input gets its first value.",
    input: inputOf({ job: TEXT, procedure: TEXT }, ["job", "procedure"]),
    apply: (doc, input, context) => {
      const id = job(doc, input);
      if (typeof id !== "string") return id;
      const key = text(input, "procedure");
      const entry = context.catalog?.entries.find((one) => one.key === key);
      if (entry === undefined) return refuse(`The catalog has no procedure ${String(key)}.`);
      const taken = stepsOf(doc, id).map((step) => String(getIn(step, ["value", "id"]) ?? ""));
      return done(addStep(doc, id, procedureStep(entry, freeId(taken, entry.path[entry.path.length - 1] ?? "step"))));
    },
  },
  moveStep: {
    summary: "This operation moves a step of a job from one index to another.",
    input: inputOf({ job: TEXT, from: INDEX, to: INDEX }, ["job", "from", "to"]),
    apply: (doc, input) => {
      const id = job(doc, input);
      if (typeof id !== "string") return id;
      const from = index(input, "from");
      const to = index(input, "to");
      const count = stepsOf(doc, id).length;
      if (from === undefined || to === undefined || from >= count || to >= count) return refuse(`The job ${id} has ${String(count)} steps, thus the move is not possible.`);
      return done(moveStep(doc, id, from, to));
    },
  },
  removeStep: {
    summary: "This operation removes a step of a job.",
    input: inputOf({ job: TEXT, index: INDEX }, ["job", "index"]),
    apply: (doc, input) => {
      const id = job(doc, input);
      if (typeof id !== "string") return id;
      const at = index(input, "index");
      if (at === undefined || at >= stepsOf(doc, id).length) return refuse(`The job ${id} has no step ${String(input["index"])}.`);
      return done(setIn(doc, ["value", "jobs", id, "value", "steps", at], undefined));
    },
  },
  takeOutput: {
    summary: "This operation writes a value of another job at a path, with the edits that bring it into scope.",
    input: inputOf({ at: PATH, label: TEXT }, ["at", "label"]),
    apply: (doc, input, context) => {
      const at = path(input, "at");
      if (at === undefined) return refuse("The field at is not a JSON path into the document.");
      const label = text(input, "label");
      const choice = outputChoices(doc, at, context.catalog).find((one) => one.label === label);
      return choice === undefined ? refuse(`The path has no value ${String(label)} of another job.`) : takeOutput(doc, at, choice);
    },
  },
  takeWorkflowValue: {
    summary: "This operation writes an output of another workflow of the workspace at a path, and adds the step that calls the workflow when no earlier step does.",
    input: inputOf({ at: PATH, procedure: TEXT, output: TEXT, self: TEXT }, ["at", "procedure", "output"]),
    apply: (doc, input, context) => {
      const at = path(input, "at");
      if (at === undefined) return refuse("The field at is not a JSON path into the document.");
      if (context.catalog === undefined) return refuse("The operation takeWorkflowValue needs the catalog of procedures.");
      const [procedure, output, self] = [text(input, "procedure"), text(input, "output"), text(input, "self")];
      const choice = workflowValueChoices(doc, at, context.catalog, self === undefined ? {} : { self }).find((one) => one.procedure === procedure && one.output === output);
      return choice === undefined ? refuse(`The path cannot read the output ${String(output)} of the workflow ${String(procedure)}.`) : takeWorkflowValue(doc, at, choice);
    },
  },
};

/**
 * This function applies one operation to a document. The input of the operation is in the other fields of the call. A
 * missing operation or a bad input is a refusal, and the document does not change.
 *
 * @param doc - The workflow document.
 * @param operation - The id of the operation in `op`, and its input.
 * @param context - The catalog of procedures, for the operations that read it.
 * @param table - The table of operations. The default is the table of the core.
 * @returns The new document, or the reason of the refusal.
 */
export function applyOperation(doc: unknown, operation: Operation, context: OperationContext = {}, table: OperationTable = OPERATIONS): OperationResult {
  const spec = Object.hasOwn(table, operation.op) ? table[operation.op] : undefined;
  if (spec === undefined) return refuse(`The operation ${operation.op} does not exist.`);
  const { op: _op, ...input } = operation;
  return spec.apply(doc, input, context);
}

/** The result of a list of operations: the new document and the added jobs, or the index and the reason of the refusal. */
export type OperationsResult =
  | { readonly ok: true; readonly doc: unknown; readonly created: readonly string[] }
  | { readonly ok: false; readonly why: string; readonly refused: number };

/**
 * This function applies operations in their order. The first refusal stops the list, and the document does not
 * change. The result names the index of the refused operation.
 */
export function applyOperations(doc: unknown, operations: readonly Operation[], context: OperationContext = {}, table: OperationTable = OPERATIONS): OperationsResult {
  let next = doc;
  const created: string[] = [];
  for (const [at, operation] of operations.entries()) {
    const result = applyOperation(next, operation, context, table);
    if (!result.ok) return { ok: false, why: result.why, refused: at };
    next = result.doc;
    if (result.created !== undefined) created.push(result.created);
  }
  return { ok: true, doc: next, created };
}
