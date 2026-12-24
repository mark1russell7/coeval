/**
 * The change algebra of a workflow document. A change is an operation of the table of operations, thus a builder, a
 * program and an agent make the same changes. The entry `/versions` of `@mark1russell7/coeval` uses the algebra for the
 * versions of a workflow and for a proposal. A person keeps or drops each change of a proposal, and `decide` applies the
 * kept ones.
 */

import { isRecord } from "@mark1russell7/coeval";
import type { ChangeAlgebra } from "@mark1russell7/coeval/versions";
import { err, ok } from "@mark1russell7/optional";
import { getIn, removeJob } from "./edit.ts";
import { OPERATIONS, type Operation, type OperationContext, type OperationTable, applyOperations } from "./operations.ts";

type Key = string | number;
type Rec = Readonly<Record<string, unknown>>;

/** The options of `workflowChanges`. */
export interface WorkflowChangesOptions {
  /** The table of the operations. The default is the table of the core. A host adds the operations of its own steps. */
  readonly table?: OperationTable;
  /** The facts that some operations read, for example the catalog of procedures. */
  readonly context?: OperationContext;
}

const recordOr = (value: unknown): Rec => (isRecord(value) ? (value as Rec) : {});
const keysOf = (a: Rec, b: Rec): readonly string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])];

/** This function tells if two JSON values are equal. The order of the keys has no meaning, and a key with the value `undefined` is a missing key. */
function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, at) => sameJson(item, b[at]));
  if (!isRecord(a) || !isRecord(b)) return false;
  return keysOf(a as Rec, b as Rec).every((key) => sameJson((a as Rec)[key], (b as Rec)[key]));
}

/** The operation that writes a value at a path. With no value, the operation removes the key. */
const setAt = (at: readonly Key[], value: unknown): Operation => (value === undefined ? { op: "set", at } : { op: "set", at, value });

const isStepList = (at: readonly Key[]): boolean => at.length === 5 && at[1] === "jobs" && at[4] === "steps";
/** The envelopes that have parts of their own: the workflow, a job, a step and the call of a step. Each other envelope is one value, for example a reference. */
const isPartEnvelope = (at: readonly Key[]): boolean => at.length === 0 || (at[1] === "jobs" && (at.length === 3 || (at[4] === "steps" && (at.length === 6 || (at.length === 8 && at[7] === "do")))));

/** The ids of the steps of a list. The answer is `undefined` when a step has no id, or when two steps have the same id. */
function stepIds(steps: unknown): readonly string[] | undefined {
  if (!Array.isArray(steps)) return undefined;
  const ids = steps.map((step) => getIn(step, ["value", "id"]));
  return ids.every((id): id is string => typeof id === "string") && new Set(ids).size === ids.length ? ids : undefined;
}

/**
 * This function gives the changes of the steps of a job, from the last step to the first one. Thus a change moves no step
 * that a later change of the list names. A person can drop a change, and each other change still finds its step.
 */
function stepChanges(at: readonly Key[], before: readonly unknown[], after: readonly unknown[]): readonly Operation[] {
  const job = at[2] as string;
  const [old, next] = [stepIds(before), stepIds(after)];
  // A new order of the kept steps is one change of the whole list: a list of moves has places that depend on each other.
  if (old === undefined || next === undefined || !sameJson(old.filter((id) => next.includes(id)), next.filter((id) => old.includes(id)))) return [setAt(at, after)];
  const changes: Operation[] = [];
  // The steps of `after` from the place `end` on have their changes.
  let end = after.length;
  const add = (from: number, index: number): void => {
    while (end > from) changes.push({ op: "addStep", job, step: after[(end -= 1)], index });
  };
  for (let index = before.length - 1; index >= 0; index -= 1) {
    const to = next.indexOf(old[index] as string);
    if (to < 0) changes.push({ op: "removeStep", job, index });
    else {
      add(to + 1, index + 1);
      changes.push(...fieldChanges([...at, index], before[index], after[to]));
      end = to;
    }
  }
  add(0, 0);
  return changes;
}

/** This function gives the changes of one value of the document. It goes into the parts of the workflow, and a value of an input is one change. */
function fieldChanges(at: readonly Key[], before: unknown, after: unknown): readonly Operation[] {
  if (sameJson(before, after)) return [];
  if (isStepList(at) && Array.isArray(before) && Array.isArray(after)) return stepChanges(at, before, after);
  if (!isRecord(before) || !isRecord(after)) return [setAt(at, after)];
  const [a, b] = [before as Rec, after as Rec];
  const parts = isPartEnvelope(at) ? at.length === 0 || sameJson(a["type"], b["type"]) : a["type"] === undefined && b["type"] === undefined;
  return parts ? keysOf(a, b).flatMap((key) => fieldChanges([...at, key], a[key], b[key])) : [setAt(at, after)];
}

/** This function gives the changes from one workflow document to another. */
function diff(before: unknown, after: unknown): readonly Operation[] {
  const jobs = recordOr(getIn(after, ["value", "jobs"]));
  const gone = Object.keys(recordOr(getIn(before, ["value", "jobs"]))).filter((id) => jobs[id] === undefined);
  // A removed job also goes from the needs and the groups, thus the other changes start from the document with no such job.
  const rest = gone.reduce(removeJob, before);
  const changes: Operation[] = gone.map((job) => ({ op: "removeJob", job }));
  const triggers = ["value", "triggers"];
  const [old, next] = [getIn(rest, triggers), getIn(after, triggers)];
  const added = Array.isArray(old) && Array.isArray(next) && next.length > old.length && sameJson(old, next.slice(0, old.length)) && next.every(isRecord) ? next.slice(old.length) : [];
  for (const change of fieldChanges([], rest, after)) {
    if (added.length > 0 && sameJson(change["at"], triggers)) changes.push(...added.map((trigger) => ({ op: "addTrigger", trigger })));
    else changes.push(change);
  }
  return changes;
}

/** The largest number of characters of a value in the words of a change. */
const MOST_WORDS = 80;

/** This function gives a value as short JSON text for a person. */
function valueText(value: unknown): string {
  const text = [...(JSON.stringify(value) ?? "nothing")];
  return text.length > MOST_WORDS ? `${text.slice(0, MOST_WORDS - 1).join("")}…` : text.join("");
}

/** This function gives the name of a step for a person: its name, its id or its place. */
function stepText(step: unknown, index: unknown): string {
  const name = [getIn(step, ["value", "name"]), getIn(step, ["value", "id"])].find((one) => typeof one === "string" && one !== "");
  return typeof name === "string" ? `the step “${name}”` : `step ${typeof index === "number" ? String(index + 1) : "?"}`;
}

/** This function gives the words of a place of the document: the field, then its step and its job. */
function placeText(at: readonly Key[], doc: unknown): string {
  const inJob = at[0] === "value" && at[1] === "jobs" && at.length > 2;
  if (!inJob) return `“${at.slice(at[0] === "value" && at.length > 1 ? 1 : 0).join(".")}” of the workflow`;
  const job = `the job “${String(at[2])}”`;
  if (at.length === 3) return job;
  if (at[4] !== "steps" || at.length < 6) return `“${at.slice(at[3] === "value" && at.length > 4 ? 4 : 3).join(".")}” of ${job}`;
  const step = `${stepText(getIn(doc, at.slice(0, 6)), at[5])} of ${job}`;
  if (at.length === 6) return step;
  const field = at.slice(at[6] === "value" && at.length > 7 ? 7 : 6);
  if (field[0] !== "do" || field.length < 3) return field[0] === "do" ? `the call of ${step}` : `“${field.join(".")}” of ${step}`;
  return `the input “${field.slice(2).join(".")}” of ${step}`;
}

/** This function gives the words of one operation. It reads the names and the old value from the document before the operation. */
function changeText(change: Operation, before: unknown, table: OperationTable): string {
  const text = (name: string): string => `“${String(change[name])}”`;
  const jobAt = ["value", "jobs", String(change["job"]), "value", "steps"];
  const stepAt = (index: unknown): string => stepText(typeof index === "number" ? getIn(before, [...jobAt, index]) : undefined, index);
  switch (change.op) {
    case "set": {
      const at = Array.isArray(change["at"]) ? (change["at"] as Key[]) : [];
      const [place, old, value] = [placeText(at, before), getIn(before, at), change["value"]];
      if (value === undefined) return `Remove ${place}, now ${valueText(old)}`;
      return old === undefined ? `Set ${place} to ${valueText(value)}` : `Change ${place} from ${valueText(old)} to ${valueText(value)}`;
    }
    case "setName":
      return change["name"] === undefined ? "Remove the name of the workflow" : `Name the workflow ${text("name")}`;
    case "setWorkspace":
      return `Move the workflow to the workspace ${text("workspace")}`;
    case "addTrigger":
      return `Add the trigger ${valueText(change["trigger"])}`;
    case "addJob":
      return `Add a job${change["base"] === undefined ? "" : ` with the id ${text("base")}`}${change["job"] === undefined ? "" : `: ${valueText(change["job"])}`}`;
    case "removeJob":
      return `Remove the job ${text("job")} and each need of it`;
    case "renameJob":
      return `Rename the job ${text("from")} to ${text("to")}`;
    case "setNeed":
      return change["on"] === true ? `The job ${text("job")} waits for the job ${text("need")}` : `The job ${text("job")} does not wait for the job ${text("need")}`;
    case "addStep":
      return `Add ${stepText(change["step"], change["index"])} to the job ${text("job")}: ${valueText(getIn(change["step"], ["value", "do"]) ?? change["step"])}`;
    case "addProcedureStep":
      return `Add a step to the job ${text("job")} that calls ${text("procedure")}`;
    case "moveStep":
      return `Move ${stepAt(change["from"])} of the job ${text("job")} to place ${typeof change["to"] === "number" ? String(change["to"] + 1) : "?"}`;
    case "removeStep":
      return `Remove ${stepAt(change["index"])} of the job ${text("job")}`;
    case "takeOutput":
    case "takeWorkflowValue":
      return `Set ${placeText(Array.isArray(change["at"]) ? (change["at"] as Key[]) : [], before)} to the value ${change.op === "takeOutput" ? text("label") : `${text("output")} of ${text("procedure")}`}`;
    default:
      return `${change.op}: ${Object.hasOwn(table, change.op) ? (table[change.op]?.summary ?? "") : "an unknown operation"}`;
  }
}

/**
 * This function gives the change algebra of a workflow document, for `decide`, `replayAt` and the other functions of the
 * entry `/versions`. Each change of a `diff` stands alone: when a person drops one, each other change keeps its target.
 *
 * @param options - The table of the operations and the facts that they read.
 * @returns The algebra. Its problems are texts for a person.
 */
export function workflowChanges(options: WorkflowChangesOptions = {}): ChangeAlgebra<unknown, Operation, string> {
  const { table = OPERATIONS, context = {} } = options;
  const isChange = (value: unknown): boolean => isRecord(value) && typeof (value as Rec)["op"] === "string" && Object.hasOwn(table, (value as Rec)["op"] as string);
  return {
    empty: () => ({ type: "workflow", value: {} }),
    diff,
    apply: (doc, changes) => {
      if (!changes.every(isChange)) return err(["The list has a change that is not an operation of the table."]);
      const result = applyOperations(doc, changes, context, table);
      return result.ok ? ok(result.doc) : err([result.why]);
    },
    read: (data) => (getIn(data, ["type"]) === "workflow" && isRecord(getIn(data, ["value"])) ? ok(data) : err(["The data is not a workflow document."])),
    changeText: (change, before) => changeText(change, before, table),
    problemText: (problem) => problem,
    isChange,
  };
}
