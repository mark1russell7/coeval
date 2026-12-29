/**
 * The change algebra of a workflow document: typed changes with an apply, an inverse and a diff (D395, D406).
 *
 * - Each change is an operation of a table, as in `operations.ts`. The operations `set` and `removeJob` are those of the
 *   core. This module adds the operations of a step by its id, because an index changes when a person drops a change.
 * - The entry `/versions` of `@mark1russell7/coeval` takes `workflowChanges(workspace)` as its algebra. Thus the versions
 *   and the proposals of a workflow use the one core. The inverse is the function `inverseOf` of that entry.
 * - Each change holds the value before it (`before`). An apply refuses a change when the document has another value at its
 *   place. Thus a kept change does not write over an edit that came after the proposal.
 * - A change stands alone where the document lets it. A new step names each step before it, so it finds its place also
 *   without a dropped neighbour.
 * - The changes of a form are `renameJob` and `setText`, and the fields `when` and `entry` of a `set`. A diff does not give them.
 * - The laws (`changes.test.ts`): `apply(a, diff(a, b))` gives `b`, and `apply(apply(a, cs), inverseOf(a, cs))` gives `a`.
 *   Two documents are equal when their canonical JSON is equal. The order of the keys of an object does not count.
 */
import { type ChangeAlgebra, inverseOf as inverseOfChanges } from "@mark1russell7/coeval/versions";
import { err, ok, type Result } from "@mark1russell7/optional";
import { fieldOf, isRecord, recordOf, textOf } from "@mark1russell7/optional/read";
import { canonicalJson } from "@mark1russell7/rigor-generators";
import { countOf } from "@mark1russell7/text";
import { truncate } from "@mark1russell7/text/length";
import { getIn, setIn } from "./edit.ts";
import { OPERATIONS, type OperationContext, type OperationResult, type OperationTable, PATH, TEXT, applyOperations, inputOf } from "./operations.ts";
import { readTextShape } from "./text-shapes.ts";

type Key = string | number;

/**
 * A change of a workflow document. A missing `value` takes the field out, and a missing `before` tells that the field did not exist.
 *
 * - `set`: the value at a path of the document. A new job is a `set` of its place.
 * - `removeJob`: a job goes, and each need of it goes also.
 * - `addStep`: a new step comes after the first step of `after` that the job has, or at the start. `after` starts with the nearest step.
 * - `editStep` and `removeStep`: the step with the id `id` changes or goes.
 * - `renameJob`: a job gets the id `to`, and each need and each reference of it changes also.
 * - `setText`: the value at a path comes from the text that a person typed. `shape` is the name of a shape of `TEXT_SHAPES` or of
 *   the host. An empty text takes the field out.
 *
 * With `entry`, the place is an entry of a record where a person gives the names, for example a variable. A new entry then
 * needs a good name, and an empty list stays an empty list.
 */
export type WorkflowChange =
  | { readonly op: "set"; readonly at: readonly Key[]; readonly value?: unknown; readonly before?: unknown; readonly when?: ChangeGuard; readonly entry?: true }
  | { readonly op: "removeJob"; readonly job: string; readonly before: unknown }
  | { readonly op: "addStep"; readonly job: string; readonly after: readonly string[]; readonly step: unknown }
  | { readonly op: "editStep"; readonly job: string; readonly id: string; readonly step: unknown; readonly before: unknown }
  | { readonly op: "removeStep"; readonly job: string; readonly id: string; readonly before: unknown }
  | { readonly op: "renameJob"; readonly job: string; readonly to: string }
  | { readonly op: "setText"; readonly at: readonly Key[]; readonly shape: string; readonly text: string; readonly before?: unknown; readonly when?: ChangeGuard; readonly entry?: true };

/**
 * A second place whose value must be as it was. A path with the index of a step does not name the step, and a new field
 * has no value before it. Thus the change of such a field gives the id of the step here. An apply refuses the change when
 * another change moved the step.
 */
export interface ChangeGuard {
  readonly at: readonly Key[];
  readonly value?: unknown;
}

/** The place of a change on the diagram: its job, and its step when the change is of one step. A change of the workflow itself has no job. */
export interface WorkflowChangePlace {
  readonly job?: string;
  readonly step?: string;
}

/** This function tells if two values of a document are equal. The order of the keys does not count, and a missing value is not `null`. */
export const sameValue = (a: unknown, b: unknown): boolean => (a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b));

const listIn = (doc: unknown, at: readonly Key[]): readonly unknown[] => {
  const value = getIn(doc, at);
  return Array.isArray(value) ? value : [];
};
const stepsAt = (job: string): readonly Key[] => ["value", "jobs", job, "value", "steps"];
/** This function gives the id of a step document. */
const stepId = (step: unknown): string | undefined => textOf(fieldOf(step, "value"), "id");
const refused = (why: string): OperationResult => ({ ok: false, why });

/** This function gives the words of a place of the document for a person. */
function placeWords(at: readonly Key[]): string {
  if (at[0] !== "value") return `the field ${at.join(".")}`;
  if (at[1] === "jobs" && at.length === 3) return `the job ${String(at[2])}`;
  if (at[1] === "jobs" && at[3] === "value" && at.length > 4) return `the field ${at.slice(4).join(".")} of the job ${String(at[2])}`;
  if (at[1] === "jobs" && at.length > 3) return `the field ${at.slice(3).join(".")} of the job ${String(at[2])}`;
  return at.length === 1 ? "the workflow" : `the field ${at.slice(1).join(".")}`;
}

/** This function refuses a change whose place has another value than at the time of the change. */
const guard = (now: unknown, before: unknown, what: string, go: () => OperationResult): OperationResult => (sameValue(now, before) ? go() : refused(`${capital(what)} is not as it was at the time of the proposal.`));
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** This function does an operation on the one step with the id `id` of a job. */
function onStep(doc: unknown, input: Readonly<Record<string, unknown>>, go: (at: readonly Key[], index: number) => OperationResult): OperationResult {
  const [job, id] = [String(input["job"]), String(input["id"])];
  const steps = listIn(doc, stepsAt(job));
  const index = steps.findIndex((step) => stepId(step) === id);
  if (index < 0) return refused(`The job ${job} has no step ${id}.`);
  return guard(steps[index], input["before"], `the step ${id} of the job ${job}`, () => go([...stepsAt(job), index], index));
}

/** The name of a new entry of a record where a person gives the names. */
const ENTRY_NAME = /^[A-Za-z_][\w.-]*$/;
const pathOf = (at: unknown): readonly Key[] => (Array.isArray(at) ? (at as readonly Key[]) : []);

/**
 * This function tells why a value has no place at a path, or gives `undefined`. A write through a text or a number loses that
 * value, and a write with a wrong kind of key loses a list. An index after the end of a list makes a hole.
 */
function placeFault(doc: unknown, at: readonly Key[]): string | undefined {
  for (const [index, key] of at.entries()) {
    const parent = getIn(doc, at.slice(0, index));
    const what = index === 0 ? "the document" : placeWords(at.slice(0, index));
    if (typeof key === "number" && !Array.isArray(parent)) return `${capital(what)} is not a list.`;
    if (typeof key === "number" && (key < 0 || key > (parent as readonly unknown[]).length)) return `${capital(what)} has no place ${String(key)}.`;
    // A write makes each missing record of the path.
    if (typeof key === "string" && index > 0 && parent !== undefined && !isRecord(parent)) return `${capital(what)} is not a record.`;
  }
  return undefined;
}

/** This function tells why a new part has a bad name, or gives `undefined`. A part that the document has already keeps its name. */
function nameFault(doc: unknown, at: readonly Key[], entry: boolean): string | undefined {
  const empty = at.indexOf("", 1);
  if (empty > 0 && getIn(doc, at.slice(0, empty + 1)) === undefined) return "The new part has no name. Give it a name first.";
  const name = String(at.at(-1));
  const bad = entry && getIn(doc, at) === undefined && (!ENTRY_NAME.test(name) || name === "__proto__");
  return bad ? "A name starts with a letter or _, and it has letters, digits, hyphens, points and _." : undefined;
}

/** This function puts a value at a path, after the checks of the place, of the guard and of the value before the change. */
function setAt(doc: unknown, input: Readonly<Record<string, unknown>>, value: unknown, context: OperationContext): OperationResult {
  if (!isPlaced(input)) return refused("The change has a path or a guard with a wrong form.");
  const at = pathOf(input["at"]);
  const job = at[1] === "jobs" && at.length > 3 ? String(at[2]) : undefined;
  if (job !== undefined && getIn(doc, ["value", "jobs", job]) === undefined) return refused(`The workflow has no job ${job}.`);
  const go = (): OperationResult => {
    const fault = value === undefined ? undefined : (placeFault(doc, at) ?? nameFault(doc, at, input["entry"] === true));
    if (fault !== undefined) return refused(fault);
    // A field that the document does not have cannot go. A removal through a missing part must not make that part.
    if (value === undefined && getIn(doc, at) === undefined) return { ok: true, doc };
    return OPERATIONS.set.apply(doc, { at, value }, context);
  };
  const same = (): OperationResult => guard(getIn(doc, at), input["before"], placeWords(at), go);
  const when = input["when"] as ChangeGuard | undefined;
  return when === undefined ? same() : guard(getIn(doc, when.at), when.value, placeWords(when.at), same);
}

const STEP = { type: "object" } as const;
/** The fields of a change at a path: the path, the value before the change, the guard and the mark of an entry. */
const PLACED = { at: { ...PATH, minItems: 1 }, before: {}, when: inputOf({ at: { ...PATH, minItems: 1 }, value: {} }, ["at"]), entry: { const: true } } as const;

/** The operations of the changes. The operations `set` and `removeJob` are those of the core, after the check of the value before the change. */
export const WORKFLOW_CHANGE_OPERATIONS: OperationTable = {
  set: {
    ...OPERATIONS.set,
    input: inputOf({ ...PLACED, value: {} }, ["at"]),
    apply: (doc, input, context) => setAt(doc, input, input["value"], context),
  },
  setText: {
    summary: "This operation reads a typed text by its shape, and it puts the value at a path of the document. An empty text takes the field out.",
    input: inputOf({ ...PLACED, shape: TEXT, text: { type: "string" } }, ["at", "shape", "text"]),
    apply: (doc, input, context) => {
      const [at, text] = [pathOf(input["at"]), input["text"]];
      if (typeof text !== "string") return refused("The change has no text.");
      const read = readTextShape(String(input["shape"]), text, { doc, now: getIn(doc, at), entry: input["entry"] === true }, context.shapes);
      return read.tag === "ok" ? setAt(doc, input, read.value, context) : refused(`${capital(placeWords(at))}: ${read.error}`);
    },
  },
  renameJob: {
    ...OPERATIONS.renameJob,
    input: inputOf({ job: TEXT, to: TEXT }, ["job", "to"]),
    apply: (doc, input, context) => OPERATIONS.renameJob.apply(doc, { from: input["job"], to: input["to"] }, context),
  },
  removeJob: {
    ...OPERATIONS.removeJob,
    input: inputOf({ job: TEXT, before: {} }, ["job", "before"]),
    apply: (doc, input, context) => {
      const job = String(input["job"]);
      return guard(getIn(doc, ["value", "jobs", job]), input["before"], `the job ${job}`, () => OPERATIONS.removeJob.apply(doc, input, context));
    },
  },
  addStep: {
    summary: "This operation adds a step after the first step of `after` that the job has, or at the start of the job.",
    input: inputOf({ job: TEXT, after: { type: "array", items: { type: "string" } }, step: STEP }, ["job", "after", "step"]),
    apply: (doc, input) => {
      const job = String(input["job"]);
      if (getIn(doc, ["value", "jobs", job]) === undefined) return refused(`The workflow has no job ${job}.`);
      const steps = listIn(doc, stepsAt(job));
      const ids = steps.map(stepId);
      const id = stepId(input["step"]);
      if (id === undefined || ids.includes(id)) return refused(`The job ${job} has the step ${String(id)} already.`);
      const after = Array.isArray(input["after"]) ? (input["after"] as readonly string[]) : [];
      const near = after.find((one) => ids.includes(one));
      const at = near === undefined ? 0 : ids.indexOf(near) + 1;
      return { ok: true, doc: setIn(doc, stepsAt(job), [...steps.slice(0, at), input["step"], ...steps.slice(at)]) };
    },
  },
  editStep: {
    summary: "This operation gives the step with the id `id` a new document.",
    input: inputOf({ job: TEXT, id: TEXT, step: STEP, before: STEP }, ["job", "id", "step", "before"]),
    apply: (doc, input) => onStep(doc, input, (at) => ({ ok: true, doc: setIn(doc, at, input["step"]) })),
  },
  removeStep: {
    summary: "This operation removes the step with the id `id`.",
    input: inputOf({ job: TEXT, id: TEXT, before: STEP }, ["job", "id", "before"]),
    apply: (doc, input) => onStep(doc, input, (at) => ({ ok: true, doc: setIn(doc, at, undefined) })),
  },
};

/** This function gives a `set` at a path. A missing value has no key, so the change is the same after a write to a file. */
const setChange = (at: readonly Key[], before: unknown, value: unknown): WorkflowChange => ({ op: "set", at, ...(value === undefined ? {} : { value }), ...(before === undefined ? {} : { before }) });

/** This function gives a `set` for each key of two records that differs, without the keys of `skip`. */
function fieldChanges(at: readonly Key[], before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>, skip: readonly string[] = []): WorkflowChange[] {
  const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])].filter((key) => !skip.includes(key));
  return keys.flatMap((key) => {
    const [was, is] = [getIn(before, [key]), getIn(after, [key])];
    return sameValue(was, is) ? [] : [setChange([...at, key], was, is)];
  });
}

/** This function gives the ids of the steps of a list, or undefined when a step has no id of its own. */
function idsOf(steps: unknown): readonly string[] | undefined {
  if (!Array.isArray(steps)) return undefined;
  const ids = steps.map(stepId);
  return ids.every((id) => id !== undefined) && new Set(ids).size === ids.length ? (ids as string[]) : undefined;
}

/** This function gives the changes of the steps of a job. Steps with no ids, and steps in another order, give one change of the whole list. */
function stepChanges(job: string, before: unknown, after: unknown): WorkflowChange[] {
  if (sameValue(before, after)) return [];
  const [old, next] = [idsOf(before), idsOf(after)];
  const whole = [setChange(stepsAt(job), before, after)];
  if (old === undefined || next === undefined) return whole;
  const [stay, stayed] = [old.filter((id) => next.includes(id)), next.filter((id) => old.includes(id))];
  if (stay.join("\n") !== stayed.join("\n")) return whole;
  const [from, to] = [before as readonly unknown[], after as readonly unknown[]];
  return [
    ...stay.flatMap((id): WorkflowChange[] => {
      const [was, is] = [from[old.indexOf(id)], to[next.indexOf(id)]];
      return sameValue(was, is) ? [] : [{ op: "editStep", job, id, step: is, before: was }];
    }),
    ...next.flatMap((id, index): WorkflowChange[] => (old.includes(id) ? [] : [{ op: "addStep", job, after: next.slice(0, index).reverse(), step: to[index] }])),
    ...old.flatMap((id, index): WorkflowChange[] => (next.includes(id) ? [] : [{ op: "removeStep", job, id, before: from[index] }])),
  ];
}

/** This function gives the changes of one job that both documents have. */
function jobChanges(job: string, before: unknown, after: unknown): WorkflowChange[] {
  const [was, is] = [recordOf(before, "value"), recordOf(after, "value")];
  const at = ["value", "jobs", job];
  if (!isRecord(before) || !isRecord(after) || was === undefined || is === undefined) return [setChange(at, before, after)];
  return [...fieldChanges(at, before, after, ["value"]), ...fieldChanges([...at, "value"], was, is, ["steps"]), ...stepChanges(job, was["steps"], is["steps"])];
}

/**
 * This function applies changes in order, or gives the reason of the first change that does not fit. A value from a file that
 * does not have the form of a change is refused too.
 *
 * @param doc - The workflow document.
 * @param changes - The changes, in their order.
 * @param context - The shapes of the texts that the host adds, for the change `setText`.
 */
export function applyWorkflowChanges(doc: unknown, changes: readonly WorkflowChange[], context: OperationContext = {}): Result<unknown, readonly string[]> {
  if (!changes.every(isWorkflowChange)) return err(["The list has a value that is not a change of a workflow."]);
  const result = applyOperations(doc, changes, context, WORKFLOW_CHANGE_OPERATIONS);
  return result.ok ? ok(result.doc) : err([result.why]);
}

/**
 * This function gives the changes from `before` to `after`: the fields first, then the new jobs, the changed jobs and the jobs that go.
 * Small changes do not always give `after`, for example with a need of a job that does not exist. Then the function gives one change of the whole value.
 */
export function diffWorkflow(before: unknown, after: unknown): readonly WorkflowChange[] {
  const [from, to] = [isRecord(before) ? before : {}, isRecord(after) ? after : {}];
  const [was, is] = [recordOf(from, "value") ?? {}, recordOf(to, "value") ?? {}];
  const [old, next] = [recordOf(was, "jobs") ?? {}, recordOf(is, "jobs") ?? {}];
  const changes: WorkflowChange[] = [
    ...fieldChanges([], from, to, ["value"]),
    ...fieldChanges(["value"], was, is, ["jobs"]),
    ...Object.keys(next).flatMap((job) => (Object.hasOwn(old, job) ? [] : [setChange(["value", "jobs", job], undefined, next[job])])),
    ...Object.keys(next).flatMap((job) => (Object.hasOwn(old, job) && !sameValue(old[job], next[job]) ? jobChanges(job, old[job], next[job]) : [])),
    ...Object.keys(old).flatMap((job): WorkflowChange[] => (Object.hasOwn(next, job) ? [] : [{ op: "removeJob", job, before: old[job] }])),
  ];
  const made = applyWorkflowChanges(before, changes);
  if (made.tag === "ok" && sameValue(made.value, after)) return changes;
  return [...fieldChanges([], from, to, ["value"]), setChange(["value"], from["value"], to["value"])];
}

/**
 * This function gives the changes that undo `changes` on the document `before`, or the reason when they do not fit it. It is
 * `inverseOf` of the entry `/versions` for the algebra of the workflows. The apply of the inverse needs no shape of the host.
 */
export function inverseOf(before: unknown, changes: readonly WorkflowChange[], context: OperationContext = {}): Result<readonly WorkflowChange[], readonly string[]> {
  return inverseOfChanges(workflowChanges(undefined, context), before, changes);
}

const isPath = (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every((key) => typeof key === "string" || Number.isInteger(key));
/** This function tells if the fields of a change at a path have their form: the path, the guard and the mark of an entry. */
function isPlaced(value: Readonly<Record<string, unknown>>): boolean {
  const [when, entry] = [value["when"], value["entry"]];
  return isPath(value["at"]) && (entry === undefined || entry === true) && (when === undefined || (isRecord(when) && isPath(when["at"])));
}

/** This function tells if a value from a file has the form of a change. */
export function isWorkflowChange(value: unknown): value is WorkflowChange {
  if (!isRecord(value)) return false;
  const [job, id] = [textOf(value, "job") !== undefined, textOf(value, "id") !== undefined];
  if (value["op"] === "set") return isPlaced(value);
  if (value["op"] === "setText") return isPlaced(value) && typeof value["text"] === "string" && textOf(value, "shape") !== undefined;
  if (value["op"] === "renameJob") return job && textOf(value, "to") !== undefined;
  if (value["op"] === "removeJob") return job && Object.hasOwn(value, "before");
  if (value["op"] === "addStep") return job && isRecord(value["step"]) && Array.isArray(value["after"]) && value["after"].every((one) => typeof one === "string");
  if (value["op"] === "editStep") return job && id && isRecord(value["step"]) && isRecord(value["before"]);
  return value["op"] === "removeStep" && job && id && isRecord(value["before"]);
}

/** The most letters of a value in the words of a change, with the mark of a cut. */
const VALUE_WORDS = 61;

/** This function gives a short text of a value. */
function valueWords(value: unknown): string {
  const text = typeof value === "string" ? `“${value}”` : JSON.stringify(value);
  return truncate(text, VALUE_WORDS);
}

/** The most fields of a step in the words of one change. */
const FIELDS_SHOWN = 3;

/** This function gives the path of each field of two values that differs. It goes into records, and a list or a value with a type is one field. */
function changedFields(before: unknown, after: unknown, at: readonly string[] = []): readonly (readonly string[])[] {
  if (sameValue(before, after)) return [];
  const parts = at.length < 2 || (at.length < 4 && at[0] === "value" && at[1] === "do");
  const open = (value: unknown): value is Readonly<Record<string, unknown>> => isRecord(value) && (parts || value["type"] === undefined);
  if (!open(before) || !open(after)) return [at];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) => changedFields(getIn(before, [key]), getIn(after, [key]), [...at, key]));
}

/** This function gives the words of the fields that change in a step, for example `the input title from “Two” to “Second”`. */
function stepEditWords(before: unknown, after: unknown): string {
  const fields = changedFields(before, after);
  const words = fields.slice(0, FIELDS_SHOWN).map((at) => {
    const [was, is] = [getIn(before, at), getIn(after, at)];
    const inner = at[0] === "value" ? at.slice(1) : at;
    const name = inner[0] !== "do" ? `the field ${inner.join(".")}` : inner[1] === "value" && inner.length > 2 ? `the input ${inner.slice(2).join(".")}` : "the procedure";
    if (was === undefined) return `${name} is new, ${valueWords(is)}`;
    return is === undefined ? `${name} goes, it was ${valueWords(was)}` : `${name} from ${valueWords(was)} to ${valueWords(is)}`;
  });
  return [...words, ...(fields.length > FIELDS_SHOWN ? [`and ${countOf(fields.length - FIELDS_SHOWN, "more field")}`] : [])].join(", ");
}

/** This function gives the words of a change for a person. */
export function workflowChangeText(change: WorkflowChange): string {
  if (change.op === "renameJob") return `The job ${change.job} gets the id ${change.to.trim()}`;
  if (change.op === "setText") return `${capital(placeWords(change.at))} ${change.text.trim() !== "" ? `is ${valueWords(change.text)}` : change.entry === true && change.shape === "list" ? "is empty" : "goes"}`;
  if (change.op === "removeJob") return `The job ${change.job} goes, with each need of it`;
  if (change.op === "removeStep") return `The step ${change.id} of the job ${change.job} goes`;
  if (change.op === "editStep") return `The step ${change.id} of the job ${change.job} changes: ${stepEditWords(change.before, change.step)}`;
  if (change.op === "addStep") return `The step ${stepId(change.step) ?? ""} is new in the job ${change.job}`;
  const what = placeWords(change.at);
  const isJob = change.at[1] === "jobs" && change.at.length === 3;
  if (isJob && change.before === undefined) return `${capital(what)} is new, with ${countOf(listIn(change.value, ["value", "steps"]).length, "step")}`;
  if (isJob || change.at.length === 1) return `${capital(what)} changes`;
  if (change.before === undefined) return `${capital(what)} is new: ${valueWords(change.value)}`;
  if (change.value === undefined) return `${capital(what)} goes. It was ${valueWords(change.before)}`;
  return `${capital(what)} changes from ${valueWords(change.before)} to ${valueWords(change.value)}`;
}

/** This function gives the place of a change on the diagram. */
export function workflowChangePlace(change: WorkflowChange): WorkflowChangePlace {
  if (change.op === "set" || change.op === "setText") return change.at[1] === "jobs" && change.at.length > 2 ? { job: String(change.at[2]) } : {};
  if (change.op === "removeJob" || change.op === "renameJob") return { job: change.job };
  const step = change.op === "addStep" ? stepId(change.step) : change.id;
  return { job: change.job, ...(step === undefined ? {} : { step }) };
}

/**
 * This function gives the change algebra of the workflows, for `decide`, `replayAt` and the other functions of the entry
 * `/versions` of `@mark1russell7/coeval`.
 *
 * @param workspace - The workspace of the empty document. Without it, the empty document names no workspace.
 * @param context - The shapes of the texts that the host adds, for the change `setText`.
 * @returns The algebra. Its problems are texts for a person.
 */
export function workflowChanges(workspace?: string, context: OperationContext = {}): ChangeAlgebra<unknown, WorkflowChange, string> {
  return {
    empty: () => ({ type: "workflow", value: workspace === undefined ? {} : { workspace } }),
    diff: diffWorkflow,
    apply: (doc, changes) => applyWorkflowChanges(doc, changes, context),
    read: (data) => (isRecord(data) && data["type"] === "workflow" && recordOf(data, "value") !== undefined ? ok(data) : err(["The value is not a workflow document."])),
    changeText: workflowChangeText,
    problemText: (problem) => problem,
    isChange: isWorkflowChange,
  };
}
