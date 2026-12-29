import { isRecord } from "@mark1russell7/coeval";
import { scopeAt } from "./check.ts";
import { formulaInputs, isFormula } from "./formula.ts";
import { type Catalog, type CatalogEntry, type ValueType, outputOfStep, procedureStep, typeAtPath, typeOfInput } from "./catalog.ts";
import { outputTypeTable, outputTypesOfCatalog } from "./values.ts";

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
 * an envelope, as the paths of the problems of `checkWorkflow` do. A record has only its own keys, thus a workflow with no
 * job `constructor` gives `undefined` for it.
 *
 * @param doc - The document.
 * @param at - The JSON path.
 * @returns The value, or `undefined`.
 */
export function getIn(doc: unknown, at: readonly Key[]): unknown {
  let here: unknown = doc;
  for (const key of at) {
    if (Array.isArray(here) && typeof key === "number") here = here[key];
    else if (isRecord(here) && typeof key === "string") here = Object.hasOwn(here, key) ? (here as Rec)[key] : undefined;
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
  const next = setIn(Object.hasOwn(record, String(key)) ? record[String(key)] : undefined, rest, value);
  if (next === undefined) delete copy[String(key)];
  // An assignment to `__proto__` writes no key. Thus the function defines each key.
  else Object.defineProperty(copy, String(key), { value: next, configurable: true, enumerable: true, writable: true });
  return copy;
}

const jobsOf = (doc: unknown): Rec => recordOr(getIn(doc, ["value", "jobs"]));
const needsOf = (job: unknown): string[] => listOr(getIn(job, ["value", "needs"])).filter((need): need is string => typeof need === "string");

/** This function changes the job ids of each group of jobs. A group with no job goes, and so does an empty map of groups. */
function withGroups(doc: unknown, change: (jobs: readonly unknown[]) => readonly unknown[]): unknown {
  const groups = getIn(doc, ["value", "groups"]);
  if (!isRecord(groups)) return doc;
  const kept = Object.entries(groups).flatMap(([id, group]) => {
    const jobs = change(listOr(getIn(group, ["jobs"])));
    return jobs.length === 0 ? [] : [[id, setIn(group, ["jobs"], jobs)] as const];
  });
  return setIn(doc, ["value", "groups"], kept.length === 0 ? undefined : Object.fromEntries(kept));
}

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
  // The program of a formula is data of another language. Only its inputs hold references of the workflow.
  if (isFormula(record)) return isRecord(record.value) && record.value["inputs"] !== undefined ? { ...(record as Rec), value: { ...record.value, inputs: renameRefs(record.value["inputs"], from, to) } } : record;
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
  return withGroups(out, (jobs) => jobs.filter((job) => job !== id));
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
  if (!Object.hasOwn(jobs, from)) return { ok: false, why: `The workflow has no job ${from}.` };
  if (from === to) return { ok: true, doc };
  if (Object.hasOwn(jobs, to)) return { ok: false, why: `The workflow has a job ${to} already.` };
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(to)) return { ok: false, why: "A job id has letters, digits, _ and -, and it starts with a letter or _." };
  const renamed = Object.entries(jobs).map(([id, job]): readonly [string, unknown] => {
    const needs = needsOf(job);
    const next = needs.includes(from) ? setIn(job, ["value", "needs"], needs.map((need) => (need === from ? to : need))) : job;
    return [id === from ? to : id, next];
  });
  const grouped = withGroups(doc, (ids) => ids.map((id) => (id === from ? to : id)));
  return { ok: true, doc: renameRefs(setIn(grouped, ["value", "jobs"], Object.fromEntries(renamed)), from, to) };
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
  if (!Object.hasOwn(jobs, job) || !Object.hasOwn(jobs, need)) return { ok: false, why: "The workflow has no such job." };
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
  else if (isFormula(doc)) knownStepReads(formulaInputs(doc), out);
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
  const outputType = scope.names.has("needs") || scope.names.has("jobs") ? outputTypeTable(doc, outputTypesOfCatalog(catalog)) : () => undefined;
  if (scope.names.has("needs") && scope.needs !== undefined) {
    for (const id of scope.needs) for (const name of Object.keys(recordOr(getIn(jobs[id], ["value", "outputs"])))) out.push(typed(outputType(id, name), "needs", "needs", id, "outputs", name));
  }
  // The rule of a group reads the results of its own jobs only.
  const read = Object.entries(jobs).filter(([id]) => scope.jobs?.has(id) !== false);
  if (scope.names.has("jobs")) for (const [id, job] of read) for (const name of Object.keys(recordOr(getIn(job, ["value", "outputs"])))) out.push(typed(outputType(id, name), "jobs", "jobs", id, "outputs", name));
  if (scope.names.has("pass")) out.push(...passChoices(doc, at, scope.pass ?? new Set(), catalog));
  return [...out, ...host];
}

/**
 * This function gives the reads of a pass (D254, D361): its number, the carried value, and after the pass its value. With a
 * catalog, the value of the pass has the fields of the output of the step.
 */
function passChoices(doc: unknown, at: readonly Key[], fields: ReadonlySet<string>, catalog: Catalog | undefined): RefChoice[] {
  const out: RefChoice[] = [];
  for (const field of ["number", "carry", "value"]) {
    if (!fields.has(field)) continue;
    if (field !== "value") {
      out.push(typed(field === "number" ? { kind: "number" } : undefined, "pass", "pass", field));
      continue;
    }
    const step = at[1] === "jobs" && at[4] === "steps" && typeof at[2] === "string" && typeof at[5] === "number" ? getIn(doc, ["value", "jobs", at[2], "value", "steps", at[5]]) : undefined;
    const procedure = procedureOfStep(step);
    const output = procedure === undefined ? undefined : outputOfStep(step, catalog?.entries.find((entry) => entry.key === procedure)?.output);
    out.push(typed(output, "pass", "pass", "value"));
    if (output !== undefined) for (const read of readsOfType(output)) out.push(typed(read.type, "pass", "pass", "value", ...read.path));
  }
  return out;
}

/** This function gives the output type of each step of the job at the path, by its id, from the catalog. */
function stepOutputs(doc: unknown, at: readonly Key[], catalog: Catalog): Map<string, ValueType> {
  const out = new Map<string, ValueType>();
  if (at[1] !== "jobs" || typeof at[2] !== "string") return out;
  const byKey = new Map(catalog.entries.map((entry) => [entry.key, entry.output]));
  for (const step of listOr(getIn(doc, ["value", "jobs", at[2], "value", "steps"]))) {
    const id = getIn(step, ["value", "id"]);
    const procedure = procedureOfStep(step);
    const output = procedure === undefined ? undefined : outputOfStep(step, byKey.get(procedure));
    if (typeof id === "string" && output !== undefined) out.set(id, output);
  }
  return out;
}

/** One change of the document that a choice of `outputChoices` needs before its reference is in scope. */
export type OutputEdit =
  /** The job `job` gets the need `need`. */
  | { readonly kind: "need"; readonly job: string; readonly need: string }
  /** The job `job` gets the output `name` with the expression `value`. */
  | { readonly kind: "output"; readonly job: string; readonly name: string; readonly value: unknown };

/** A value of another job, for the reverse pick: the reference, the job that gives it and the edits that bring it into scope. */
export interface OutputChoice extends RefChoice {
  /** The job that gives the value. */
  readonly job: string;
  /** The text of the source of a new output, for example `steps.build.folder`. A declared output has none. */
  readonly source?: string;
  /** The edits before the reference, in their order. An empty list tells that the value is in scope. */
  readonly edits: readonly OutputEdit[];
  /** This flag is true when the job has a matrix. The runner gives the outputs of the last row, and GitHub of the last row to end. */
  readonly lastRow?: true;
}

/** This function gives the job of a JSON path, or undefined. */
const jobAt = (at: readonly Key[]): string | undefined => (at[0] === "value" && at[1] === "jobs" && typeof at[2] === "string" ? at[2] : undefined);

/** This function gives an output name from a source path: the letters, digits and `_` of its parts, joined with `_`. */
function outputName(path: readonly string[]): string {
  const name = path.map((part) => part.replace(/[^A-Za-z0-9_]/gu, "_")).join("_");
  return /^[A-Za-z_]/u.test(name) ? name : `v_${name}`;
}

/**
 * This function gives the values of the other jobs for the reverse pick. A person picks the value first, and the edits
 * bring it into scope. In a job, each declared output of another job is a choice, with the edit `need` when the job is not a need
 * yet. Each read of a step of another job is a choice too, with the edit `output` that declares it. In the map
 * `outputs` of the workflow, each job gives its outputs and the reads of its steps, with no need. A job that runs after the
 * job of the path is not a choice, because its need makes a cycle. A choice of a job with a matrix has the flag `lastRow`,
 * because its value comes from one row of the matrix only.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param catalog - The catalog of procedures. It gives the fields of the output of each step.
 * @returns The choices, by job.
 */
export function outputChoices(doc: unknown, at: readonly Key[], catalog?: Catalog): OutputChoice[] {
  const scope = scopeAt(doc, at);
  if (scope === undefined) return [];
  const jobs = jobsOf(doc);
  const here = jobAt(at);
  const inJob = here !== undefined && scope.names.has("needs");
  const inWorkflow = here === undefined && scope.names.has("jobs");
  if (!inJob && !inWorkflow) return [];
  const known = knownStepReads(doc);
  const outputType = outputTypeTable(doc, outputTypesOfCatalog(catalog));
  const out: OutputChoice[] = [];
  for (const [id, job] of Object.entries(jobs)) {
    if (id === here || (here !== undefined && reaches(jobs, id, here)) || scope.jobs?.has(id) === false) continue;
    const row: { lastRow?: true } = getIn(job, ["value", "matrix"]) === undefined ? {} : { lastRow: true };
    const need: readonly OutputEdit[] = here === undefined || needsOf(jobs[here]).includes(id) ? [] : [{ kind: "need", job: here, need: id }];
    const refOf = (name: string): string[] => (here === undefined ? ["jobs", id, "outputs", name] : ["needs", id, "outputs", name]);
    const group = here === undefined ? "jobs" : "needs";
    const declared = recordOr(getIn(job, ["value", "outputs"]));
    for (const name of Object.keys(declared)) out.push({ ...typed(outputType(id, name), group, ...refOf(name)), job: id, edits: need, ...row });
    const taken = new Set(Object.keys(declared));
    const sources = new Set(Object.values(declared).map((source) => JSON.stringify(source)));
    const outputs = catalog === undefined ? new Map<string, ValueType>() : stepOutputs(doc, ["value", "jobs", id], catalog);
    for (const step of listOr(getIn(job, ["value", "steps"]))) {
      const stepId = getIn(step, ["value", "id"]);
      if (typeof stepId !== "string") continue;
      const output = outputs.get(stepId);
      const reads = new Map<string, ValueType | undefined>();
      if (output !== undefined) for (const read of readsOfType(output)) reads.set(read.path.join("."), read.type);
      for (const read of known.get(stepId) ?? []) if (!reads.has(read)) reads.set(read, output === undefined ? undefined : typeAtPath(output, read.split(".")));
      for (const [read, type] of reads) {
        const path = read.split(".");
        const value = nameRef("steps", stepId, ...path);
        // An output that the job declares for this value already is a choice above.
        if (sources.has(JSON.stringify(value))) continue;
        const name = freeId(taken, outputName(path));
        taken.add(name);
        out.push({ ...typed(type, group, ...refOf(name)), job: id, source: ["steps", stepId, ...path].join("."), edits: [{ kind: "output", job: id, name, value }, ...need], ...row });
      }
    }
  }
  return out;
}

/**
 * This function applies a choice of `outputChoices`: it makes each edit of the choice, then it writes the reference at the
 * path. A need that makes a cycle is refused, and the document does not change.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param picked - The choice.
 * @returns The new document, or the reason of a refusal.
 */
export function takeOutput(doc: unknown, at: readonly Key[], picked: OutputChoice): EditResult {
  let next = doc;
  for (const edit of picked.edits) {
    if (edit.kind === "need") {
      const result = setNeed(next, edit.job, edit.need, true);
      if (!result.ok) return result;
      next = result.doc;
    } else {
      if (!Object.hasOwn(jobsOf(next), edit.job)) return { ok: false, why: `The workflow has no job ${edit.job}.` };
      const outputs = recordOr(getIn(next, ["value", "jobs", edit.job, "value", "outputs"]));
      if (Object.hasOwn(outputs, edit.name)) return { ok: false, why: `The job ${edit.job} already has an output ${edit.name}.` };
      next = setIn(next, ["value", "jobs", edit.job, "value", "outputs"], { ...outputs, [edit.name]: edit.value });
    }
  }
  return { ok: true, doc: setIn(next, at, picked.doc) };
}


/** A value of another workflow of the workspace: an output of its procedure, read through a step of the job that calls it. */
export interface WorkflowValueChoice extends RefChoice {
  /** The key of the procedure of the workflow, for example `wf.home.backup`. */
  readonly procedure: string;
  /** The id and the workspace of the called workflow (the catalog field `workflow`). */
  readonly workflow: { readonly id: string; readonly workspace: string };
  /** The name of the output of the called workflow. */
  readonly output: string;
  /** The id of the step that calls the workflow. */
  readonly step: string;
  /** The new step that calls the workflow. The pick adds it before the position. A choice of an earlier call has none. */
  readonly adds?: unknown;
}

/** The options of `workflowValueChoices`. */
export interface WorkflowValueOptions {
  /** The id of the edited workflow in its store. A call of its own workflow makes a cycle, thus it is not a choice. */
  readonly self?: string;
}

/** This function gives the index of the step before which a new call goes. The position is a step field or the map `outputs` of a job. */
function callIndexAt(doc: unknown, at: readonly Key[]): number | undefined {
  const job = jobAt(at);
  if (job === undefined || at[3] !== "value") return undefined;
  if (at[4] === "steps" && typeof at[5] === "number") return at[5];
  if (at[4] === "outputs") return listOr(getIn(doc, ["value", "jobs", job, "value", "steps"])).length;
  return undefined;
}

/**
 * This function gives the catalog entries that a step of a workflow can call. An entry of the edited workflow (`self`)
 * is not in the list, because a call of it is a cycle. An entry of a workflow of another workspace is not in the list,
 * because the host refuses the call. Each entry that is not a workflow stays.
 *
 * @param doc - The workflow document.
 * @param catalog - The catalog of procedures, with the procedures of the workflows.
 * @param options - The options. The option `self` names the edited workflow.
 * @returns The entries, in the order of the catalog.
 */
export function callableEntries(doc: unknown, catalog: Catalog, options: WorkflowValueOptions = {}): readonly CatalogEntry[] {
  const workspace = getIn(doc, ["value", "workspace"]);
  const inWorkspace = (name: string): boolean => typeof workspace !== "string" || workspace === "" || name === workspace;
  return catalog.entries.filter(({ workflow }) => workflow === undefined || (workflow.id !== options.self && inWorkspace(workflow.workspace)));
}

/**
 * This function gives the values of the other workflows of the workspace that a position in a job can read. Each
 * workflow is a procedure of the catalog with the field `workflow`, and each field of its output is a choice. A person
 * picks the workflow, then the value, or picks the value first.
 *
 * - An earlier step of the job that calls the workflow gives the value with no edit. `refChoices` offers that value too.
 * - An earlier step in the mode `start` gives only the id of the run, thus it does not count as such a call.
 * - Else the choice has the step `adds`: a new call of the workflow before the position, with a free id.
 * - The edited workflow (`self`) and the workflows of another workspace are not choices. A call of them is a cycle or a refusal.
 * - A position in a step field reads the steps before it. A position in the map `outputs` of a job reads each step.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param catalog - The catalog of procedures, with the procedures of the workflows.
 * @param options - The options. The option `self` names the edited workflow.
 * @returns The choices, by workflow and in the order of the catalog.
 */
export function workflowValueChoices(doc: unknown, at: readonly Key[], catalog: Catalog, options: WorkflowValueOptions = {}): WorkflowValueChoice[] {
  const job = jobAt(at);
  const index = callIndexAt(doc, at);
  if (job === undefined || index === undefined || scopeAt(doc, at) === undefined) return [];
  const steps = listOr(getIn(doc, ["value", "jobs", job, "value", "steps"]));
  const taken = new Set(steps.flatMap((step) => {
    const id = getIn(step, ["value", "id"]);
    return typeof id === "string" ? [id] : [];
  }));
  /** The id of the first earlier step that calls each procedure and waits for it. A step in the mode `start` has no output of the workflow. */
  const earlier = new Map<string, string>();
  for (const step of steps.slice(0, index)) {
    const id = getIn(step, ["value", "id"]);
    const procedure = procedureOfStep(step);
    const waits = getIn(step, ["value", "mode"]) !== "start";
    if (typeof id === "string" && procedure !== undefined && waits && !earlier.has(procedure)) earlier.set(procedure, id);
  }
  const out: WorkflowValueChoice[] = [];
  for (const entry of callableEntries(doc, catalog, options)) {
    const { workflow } = entry;
    if (workflow === undefined || entry.output?.kind !== "record") continue;
    const known = earlier.get(entry.key);
    const step = known ?? freeId(taken, outputName([workflow.id]));
    if (known === undefined) taken.add(step);
    const adds = known === undefined ? { adds: procedureStep(entry, step) } : {};
    for (const [output, field] of Object.entries(entry.output.fields)) {
      out.push({ ...typed(field.type, "workflows", "steps", step, output), procedure: entry.key, workflow, output, step, ...adds });
    }
  }
  return out;
}

/**
 * This function applies a choice of `workflowValueChoices`. It adds the call step of the choice before the position, when
 * the choice has one, then it writes the reference at the position. The step of the position moves down by one. A step id
 * that the job has already is refused, and the document does not change.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param picked - The choice.
 * @returns The new document, or the reason of a refusal.
 */
export function takeWorkflowValue(doc: unknown, at: readonly Key[], picked: WorkflowValueChoice): EditResult {
  const job = jobAt(at);
  const index = callIndexAt(doc, at);
  if (job === undefined || index === undefined) return { ok: false, why: "A value of another workflow goes into a step or into the map outputs of a job." };
  if (picked.adds === undefined) return { ok: true, doc: setIn(doc, at, picked.doc) };
  const steps = listOr(getIn(doc, ["value", "jobs", job, "value", "steps"]));
  if (steps.some((step) => getIn(step, ["value", "id"]) === picked.step)) return { ok: false, why: `The job ${job} already has a step ${picked.step}.` };
  const next = addStep(doc, job, picked.adds, index);
  const moved = at[4] === "steps" ? [...at.slice(0, 5), index + 1, ...at.slice(6)] : at;
  return { ok: true, doc: setIn(next, moved, picked.doc) };
}
