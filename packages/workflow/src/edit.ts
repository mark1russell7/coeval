import { isRecord } from "@mark1russell7/coeval";
import { scopeAt } from "./check.ts";
import { type Catalog, type ValueType, typeAtPath, typeOfInput } from "./catalog.ts";

/**
 * The edits of a workflow document. Each edit gives a new document and keeps the original. A builder uses them on
 * each click, then it checks the new document. The edits name no host: a host gives its own step documents.
 */

type Key = string | number;
type Rec = Record<string, unknown>;

/** The result of an edit that can refuse: the new document, or the reason of the refusal. */
export type EditResult = { readonly ok: true; readonly doc: unknown } | { readonly ok: false; readonly why: string };

const recordOr = (value: unknown): Rec => (isRecord(value) ? (value as Rec) : {});
const listOr = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/**
 * This function reads the value at a JSON path. The path goes through records and lists, also through the `value` of
 * an envelope, as the paths of the problems of `checkWorkflow` do.
 *
 * @param doc - The document.
 * @param at - The JSON path.
 * @returns The value, or `undefined`.
 */
export function getIn(doc: unknown, at: readonly Key[]): unknown {
  let here: unknown = doc;
  for (const key of at) {
    if (Array.isArray(here) && typeof key === "number") here = here[key];
    else if (isRecord(here) && typeof key === "string") here = (here as Rec)[key];
    else return undefined;
  }
  return here;
}

/**
 * This function gives a copy of a document with a new value at a JSON path. The value `undefined` removes the key, or
 * the item of a list. A missing record on the path becomes an empty record.
 *
 * @param doc - The document.
 * @param at - The JSON path.
 * @param value - The new value.
 * @returns The new document.
 */
export function setIn(doc: unknown, at: readonly Key[], value: unknown): unknown {
  if (at.length === 0) return value;
  const [key, ...rest] = at as [Key, ...Key[]];
  if (Array.isArray(doc) && typeof key === "number") {
    const copy = [...doc];
    if (rest.length === 0 && value === undefined) copy.splice(key, 1);
    else copy[key] = setIn(doc[key], rest, value);
    return copy;
  }
  const record = recordOr(doc);
  const copy: Rec = { ...record };
  const next = setIn(record[String(key)], rest, value);
  if (next === undefined) delete copy[String(key)];
  else copy[String(key)] = next;
  return copy;
}

const jobsOf = (doc: unknown): Rec => recordOr(getIn(doc, ["value", "jobs"]));
const needsOf = (job: unknown): string[] => listOr(getIn(job, ["value", "needs"])).filter((need): need is string => typeof need === "string");

/** This function gives a new id from a base that no key of a record has: `base`, `base-2`, `base-3` and on. */
export function freeId(taken: Iterable<string>, base: string): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${String(n)}`)) return `${base}-${String(n)}`;
}

/**
 * This function adds a job with the given steps.
 *
 * @param doc - The workflow document.
 * @param base - The base of the id of the job.
 * @param steps - The step documents of the job.
 * @returns The new document and the id of the job.
 */
export function addJob(doc: unknown, base: string, steps: readonly unknown[]): { readonly doc: unknown; readonly id: string } {
  const id = freeId(Object.keys(jobsOf(doc)), base);
  return { doc: setIn(doc, ["value", "jobs", id], { type: "job", value: { steps: [...steps] } }), id };
}

/** This function changes each reference to a job in a document: `needs.<from>` and `jobs.<from>`. */
function renameRefs(value: unknown, from: string, to: string | undefined): unknown {
  if (Array.isArray(value)) return value.map((item) => renameRefs(item, from, to));
  if (!isRecord(value)) return value;
  const record = value as Rec;
  if (record["type"] === "ref" && Array.isArray(record["value"])) {
    const path = record["value"];
    if (path[0] === "names" && (path[1] === "needs" || path[1] === "jobs") && path[2] === from && to !== undefined) return { type: "ref", value: [path[0], path[1], to, ...path.slice(3)] };
    return record;
  }
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, renameRefs(item, from, to)]));
}

/**
 * This function removes a job, and removes it from the needs of the other jobs. A reference to its outputs stays, and
 * the check finds it.
 *
 * @param doc - The workflow document.
 * @param id - The id of the job.
 * @returns The new document.
 */
export function removeJob(doc: unknown, id: string): unknown {
  let out = setIn(doc, ["value", "jobs", id], undefined);
  for (const [other, job] of Object.entries(jobsOf(out))) {
    const needs = needsOf(job);
    if (needs.includes(id)) out = setIn(out, ["value", "jobs", other, "value", "needs"], needs.length === 1 ? undefined : needs.filter((need) => need !== id));
  }
  return out;
}

/**
 * This function gives a job a new id. The needs of the other jobs and each reference to the job change with it. The
 * order of the jobs stays.
 *
 * @param doc - The workflow document.
 * @param from - The id of the job.
 * @param to - The new id.
 * @returns The new document, or the reason of a refusal.
 */
export function renameJob(doc: unknown, from: string, to: string): EditResult {
  const jobs = jobsOf(doc);
  if (!(from in jobs)) return { ok: false, why: `The workflow has no job ${from}.` };
  if (from === to) return { ok: true, doc };
  if (to in jobs) return { ok: false, why: `The workflow has a job ${to} already.` };
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(to)) return { ok: false, why: "A job id has letters, digits, _ and -, and it starts with a letter or _." };
  const renamed: Rec = {};
  for (const [id, job] of Object.entries(jobs)) {
    const needs = needsOf(job);
    const next = needs.includes(from) ? setIn(job, ["value", "needs"], needs.map((need) => (need === from ? to : need))) : job;
    renamed[id === from ? to : id] = next;
  }
  return { ok: true, doc: renameRefs(setIn(doc, ["value", "jobs"], renamed), from, to) };
}

/** This function tells if a job reaches another job through the needs. */
function reaches(jobs: Rec, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const id = stack.pop() as string;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...needsOf(jobs[id]));
  }
  return false;
}

/**
 * This function adds a need to a job, or removes it. A need that makes a cycle is refused.
 *
 * @param doc - The workflow document.
 * @param job - The id of the job.
 * @param need - The id of the job that it needs.
 * @param on - `true` to add the need, `false` to remove it.
 * @returns The new document, or the reason of a refusal.
 */
export function setNeed(doc: unknown, job: string, need: string, on: boolean): EditResult {
  const jobs = jobsOf(doc);
  if (!(job in jobs) || !(need in jobs)) return { ok: false, why: "The workflow has no such job." };
  const needs = needsOf(jobs[job]);
  if (!on) return { ok: true, doc: setIn(doc, ["value", "jobs", job, "value", "needs"], needs.length <= 1 && needs.includes(need) ? undefined : needs.filter((id) => id !== need)) };
  if (needs.includes(need)) return { ok: true, doc };
  if (need === job || reaches(jobs, need, job)) return { ok: false, why: `The job ${need} already runs after ${job}. This need makes a cycle.` };
  return { ok: true, doc: setIn(doc, ["value", "jobs", job, "value", "needs"], [...needs, need]) };
}

/**
 * This function adds a step to a job.
 *
 * @param doc - The workflow document.
 * @param job - The id of the job.
 * @param step - The step document.
 * @param index - The place of the new step. The default is the end.
 * @returns The new document.
 */
export function addStep(doc: unknown, job: string, step: unknown, index?: number): unknown {
  const steps = [...listOr(getIn(doc, ["value", "jobs", job, "value", "steps"]))];
  steps.splice(index ?? steps.length, 0, step);
  return setIn(doc, ["value", "jobs", job, "value", "steps"], steps);
}

/**
 * This function moves a step of a job to another place in the job.
 *
 * @param doc - The workflow document.
 * @param job - The id of the job.
 * @param from - The place of the step.
 * @param to - The new place.
 * @returns The new document.
 */
export function moveStep(doc: unknown, job: string, from: number, to: number): unknown {
  const steps = [...listOr(getIn(doc, ["value", "jobs", job, "value", "steps"]))];
  if (from < 0 || from >= steps.length || to < 0 || to >= steps.length) return doc;
  const [step] = steps.splice(from, 1);
  steps.splice(to, 0, step);
  return setIn(doc, ["value", "jobs", job, "value", "steps"], steps);
}

/** A value that an expression can read at a position: the reference document and its text. */
export interface RefChoice {
  /** The group of the value, for example `inputs` or `needs`. */
  readonly group: string;
  /** The text of the value, for example `needs.build.outputs.folder`. */
  readonly label: string;
  readonly doc: unknown;
  /** The type of the value. A choice with no known type has none. */
  readonly type?: ValueType;
}

const nameRef = (...path: string[]): unknown => ({ type: "ref", value: ["names", ...path] });
const choice = (group: string, ...path: string[]): RefChoice => ({ group, label: path.join("."), doc: nameRef(...path) });
const typed = (type: ValueType | undefined, group: string, ...path: string[]): RefChoice => ({ ...choice(group, ...path), ...(type === undefined ? {} : { type }) });

/** The deepest read path into the output of a step that the offer gives. */
const MAX_READ_DEPTH = 2;

/** This function gives the read paths of a type: each field of a record, to the depth `MAX_READ_DEPTH`. A list gives no item path. */
function readsOfType(type: ValueType, prefix: readonly string[] = []): { readonly path: readonly string[]; readonly type: ValueType }[] {
  if (type.kind !== "record" || prefix.length >= MAX_READ_DEPTH) return [];
  return Object.entries(type.fields).flatMap(([name, field]) => [{ path: [...prefix, name], type: field.type }, ...readsOfType(field.type, [...prefix, name])]);
}

/** This function gives the path of the procedure that a step calls, with dots, or undefined. */
function procedureOfStep(step: unknown): string | undefined {
  const call = getIn(step, ["value", "do"]);
  const type = isRecord(call) ? (call as Rec)["type"] : undefined;
  return Array.isArray(type) && type[0] === "procedure" && type.length > 1 ? type.slice(1).join(".") : undefined;
}

/**
 * This function gives the paths into the result of each step that the references of the document read, for example
 * `folder` of `steps.source.folder`. The result of a step has no declared shape, thus the known reads are the offer.
 */
function knownStepReads(doc: unknown, out: Map<string, Set<string>> = new Map()): Map<string, Set<string>> {
  if (Array.isArray(doc)) for (const item of doc) knownStepReads(item, out);
  else if (isRecord(doc)) {
    const record = doc as Rec;
    const path = record["value"];
    if (record["type"] === "ref" && Array.isArray(path) && path[1] === "steps" && typeof path[2] === "string" && path.length > 3 && path.slice(3).every((key) => typeof key === "string")) {
      const reads = out.get(path[2]) ?? new Set<string>();
      reads.add(path.slice(3).join("."));
      out.set(path[2], reads);
    } else for (const item of Object.values(record)) knownStepReads(item, out);
  }
  return out;
}

/**
 * This function gives the values that an expression at a JSON path can read. These are the inputs, the env
 * values, the matrix axes, the outputs of the needed jobs and the known reads of the earlier steps. The list follows
 * the scope of `scopeAt`, thus each choice passes the check. With a catalog, each earlier step that calls a procedure
 * offers the fields of its output, and each choice has its type.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param host - More choices of the host, for example its contexts.
 * @param catalog - The catalog of procedures. It gives the type of the output of each step.
 * @returns The choices, in groups.
 */
export function refChoices(doc: unknown, at: readonly Key[], host: readonly RefChoice[] = [], catalog?: Catalog): RefChoice[] {
  const scope = scopeAt(doc, at);
  if (scope === undefined) return [...host];
  const out: RefChoice[] = [];
  const value = recordOr(getIn(doc, ["value"]));
  const jobs = recordOr(value["jobs"]);
  if (scope.names.has("inputs")) for (const [name, declaration] of Object.entries(recordOr(value["inputs"]))) out.push(typed(typeOfInput(declaration), "inputs", "inputs", name));
  if (scope.names.has("env")) {
    const job = at[1] === "jobs" && typeof at[2] === "string" ? jobs[at[2]] : undefined;
    const names = new Set([...Object.keys(recordOr(value["env"])), ...Object.keys(recordOr(getIn(job, ["value", "env"])))]);
    for (const name of names) out.push(typed({ kind: "text" }, "env", "env", name));
  }
  if (scope.names.has("matrix") && scope.matrix !== undefined && scope.matrix !== "any") for (const axis of scope.matrix) out.push(choice("matrix", "matrix", axis));
  if (scope.names.has("steps") && scope.steps !== undefined) {
    const known = knownStepReads(doc);
    const outputs = catalog === undefined ? new Map<string, ValueType>() : stepOutputs(doc, at, catalog);
    for (const id of scope.steps) {
      const output = outputs.get(id);
      const seen = new Set<string>();
      if (output !== undefined) {
        out.push(typed(output, "steps", "steps", id));
        for (const read of readsOfType(output)) {
          seen.add(read.path.join("."));
          out.push(typed(read.type, "steps", "steps", id, ...read.path));
        }
      }
      for (const read of known.get(id) ?? []) {
        if (seen.has(read)) continue;
        const path = read.split(".");
        out.push(typed(output === undefined ? undefined : typeAtPath(output, path), "steps", "steps", id, ...path));
      }
    }
  }
  if (scope.names.has("needs") && scope.needs !== undefined) {
    for (const id of scope.needs) for (const name of Object.keys(recordOr(getIn(jobs[id], ["value", "outputs"])))) out.push(choice("needs", "needs", id, "outputs", name));
  }
  if (scope.names.has("jobs")) for (const [id, job] of Object.entries(jobs)) for (const name of Object.keys(recordOr(getIn(job, ["value", "outputs"])))) out.push(choice("jobs", "jobs", id, "outputs", name));
  return [...out, ...host];
}

/** This function gives the output type of each step of the job at the path, by its id, from the catalog. */
function stepOutputs(doc: unknown, at: readonly Key[], catalog: Catalog): Map<string, ValueType> {
  const out = new Map<string, ValueType>();
  if (at[1] !== "jobs" || typeof at[2] !== "string") return out;
  const byKey = new Map(catalog.entries.map((entry) => [entry.key, entry.output]));
  for (const step of listOr(getIn(doc, ["value", "jobs", at[2], "value", "steps"]))) {
    const id = getIn(step, ["value", "id"]);
    const procedure = procedureOfStep(step);
    const output = procedure === undefined ? undefined : byKey.get(procedure);
    if (typeof id === "string" && output !== undefined) out.set(id, output);
  }
  return out;
}

