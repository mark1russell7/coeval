import { type Key, type Machine, type NodeGraph, check, cycles, isEnvelope, isRecord, nodeLayers } from "@mark1russell7/coeval";
import { CATALOG_NAMES, type CatalogHashes } from "./stamp.ts";
import { workflowMachine } from "./language.ts";
import { type StartEntry, startKeyOf } from "./starts.ts";
import { inputProblems, knownInputs } from "./input-schema.ts";
import { type FieldKind, type ValueType, inputTargets, outputOfStep, typeAtPath, typeFits, typeLabel, typeOfInput, workspaceDefaultOf } from "./catalog.ts";
import { type WorkflowGroup, groupOfJobs, groupsOf } from "./groups.ts";
import { outputTypeTable } from "./values.ts";
import { type FormulaEngine, formulaInputs, formulaLanguage, formulaProblems, isFormula } from "./formula.ts";

/** This function gives the value of a literal document, or undefined for an expression that only the run knows. */
const literalOf = (doc: unknown): { readonly value: unknown } | undefined => (isEnvelope(doc) ? (doc.type === "lit" ? { value: doc.value } : undefined) : { value: doc });

/** One problem of a workflow, at the JSON path of its value. */
export interface WorkflowIssue {
  readonly level: "error" | "warning";
  /** A stable code, for example `needs-unknown`. A kernel issue keeps its code, for example `#NAME?`. */
  readonly code: string;
  /** The keys from the root JSON value of the document to the value with the problem. */
  readonly at: readonly Key[];
  readonly message: string;
}

/** The answer of a grant check: `ok`, and the words of the reason. */
export interface AccessAnswer {
  readonly ok: boolean;
  readonly why: string;
}

/**
 * The grant check of the workspaces: can the workspace `from` read or write the workspace `target`? The host binds its
 * model of the workspaces. A workflow runs with the grants of its own workspace only.
 */
export type Access = (from: string, access: "read" | "write", target: string) => AccessAnswer;

/**
 * The workspace that a procedure uses when a workspace input is `null` or missing (keyword `x-workspace-default`).
 * The value `caller` is the workspace of the call. A record `{ workspace }` names one workspace.
 */
export type WorkspaceDefault = "caller" | { readonly workspace: string };

/** The facts of one procedure for a check. */
export interface ProcedureInfo {
  /**
   * The inputs that name a workspace, by the access of the call to that workspace.
   * The field `defaults` gives the default workspace of an input, by its name. Without a default, a `null` input stops the call.
   */
  readonly workspaces?: { readonly read?: readonly string[]; readonly write?: readonly string[]; readonly defaults?: Readonly<Record<string, WorkspaceDefault>> };
  /** The names of the inputs that the procedure needs. */
  readonly required?: readonly string[];
  /** The host that runs the procedure. With the option `hosts`, a host outside that list gives the warning `procedure-host`. */
  readonly host?: string;
  /** The type of the value that the procedure gives. With it, a read of a field that the output does not have is an error. */
  readonly output?: ValueType;
  /** The kind of each input. With it, a reference whose type does not fit its input gives a warning. */
  readonly inputKinds?: Readonly<Record<string, FieldKind>>;
  /**
   * The input schema of the procedure: a JSON Schema of draft 2020-12 (D251).
   * With it, the check gives the error `input-schema` for each bad literal value, and the runner refuses bad inputs with `#INPUT!`.
   */
  readonly input?: unknown;
  /** `true` when the procedure is a workflow. Only a step that calls such a procedure can have the field `mode`. */
  readonly workflow?: boolean;
}

/** The options of `checkWorkflow`. */
export interface WorkflowCheckOptions {
  /** The machine. The default is `workflowMachine()` with the engines of `formulas`. An add-on gives the machine with its language. */
  readonly machine?: Machine;
  /**
   * The engines of the formulas (D322). The check reads each program with its engine, and it gives the errors
   * `formula-program` and `formula-input`. A machine of the caller must have `formulaLanguage` with the same engines.
   */
  readonly formulas?: readonly FormulaEngine[];
  /** The grant check. Without it, the check finds no grant problem. */
  readonly access?: Access;
  /** The procedures that a step can call, by the path with dots, for example `git.clone`. Without it, each path is known. */
  readonly procedures?: Readonly<Record<string, ProcedureInfo>>;
  /**
   * The hosts that run procedures for the workspace. Without it, the check does not compare hosts. A step that calls a
   * procedure of another host gives the warning `procedure-host` with the name of that host.
   */
  readonly hosts?: readonly string[];
  /** The names that the host binds, for example the contexts of a host. A reference to such a name is always valid. */
  readonly hostNames?: readonly string[];
  /** The namespaces of calls, besides `procedure`. An input of such a call can hold a secret. */
  readonly callNamespaces?: readonly string[];
  /** With `true`, a secret needs no declaration: the host gives the secrets of the workspace. The default is `false`. */
  readonly openSecrets?: boolean;
  /**
   * The starts that the workspace can use, from `startsOf`. Without it, each start is known. A trigger that is not in the
   * list gives `event-unknown`, `feed-unknown` or `start-unknown`, and a type that its event does not have gives
   * `event-type-unknown`.
   */
  readonly starts?: readonly StartEntry[];
  /** The level of a start that is not in `starts`. A builder keeps the default `warning`. The save check of a host gives `error`. */
  readonly unknownStart?: "warning" | "error";
  /**
   * The most tries of a retry. A runner gives its limit, and more tries are an error. Without it, more than
   * `TRIES_WARNING` tries give a warning.
   */
  readonly maxTries?: number;
  /**
   * The most passes of a repeated step. A runner gives its limit `repeatPasses`, and more passes are an error. Without
   * it, more than `PASSES_WARNING` passes give a warning.
   */
  readonly maxPasses?: number;
  /** The most depth of a stated recursion. A runner gives its limits, and a deeper recursion is an error. Without it, each depth of 1 or more is good. */
  readonly maxRecursion?: number;
  /**
   * With `true`, the keys of a reference have no case, as in the expressions of GitHub. These keys are the ids of
   * inputs, steps, jobs and axes, and the fields of a job. The default is `false`: `needs.build.Outputs` then names no field of the job `build`.
   */
  readonly caseless?: boolean;
  /**
   * The hashes of the catalogs of the host, from `catalogHash` and `startsHash`. A document that has another hash in its
   * field `catalogs` gives the warning `catalog-changed`: the catalog changed after the last save.
   */
  readonly catalogs?: CatalogHashes;
}

/** The count of tries of a retry above which the check gives a warning, when no limit of tries is given. */
export const TRIES_WARNING = 10;

/** The count of passes of a repeat above which the check gives a warning, when no limit of passes is given. */
export const PASSES_WARNING = 100;

/** The fields of the name `pass` that the inputs of a repeated step can read. */
const PASS_INPUT_FIELDS: ReadonlySet<string> = new Set(["number", "carry"]);
/** The fields of the name `pass` that the expressions `until` and `carry` of a repeat can read. */
const PASS_REPEAT_FIELDS: ReadonlySet<string> = new Set(["number", "carry", "value"]);
const REPEAT_FIELDS: ReadonlySet<string> = new Set(["do", "env"]);

/**
 * The longest wait and the longest time limit, in seconds: 2,147,483 seconds, approximately 24.8 days. A runner holds the lease of a
 * run during each wait. A longer wait is a schedule, not a retry.
 */
export const MAX_WAIT_SECONDS = 2_147_483;

const RETRY_FIELDS = new Set(["tries", "delay", "factor", "cap"]);

const ID = /^[A-Za-z_][A-Za-z0-9_-]*$/;
/** The form of the id of a trigger: letters, digits and hyphens, with a letter first. */
const TRIGGER_ID = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
/** The kinds of a trigger that a source fires. Its inputs come from the event, through its map `inputs`. */
const SOURCE_TRIGGERS: ReadonlySet<string> = new Set(["trigger.schedule", "trigger.event", "trigger.feed"]);
const CRON_FIELD = /^(\*|(\d+|[A-Za-z]{3})(-(\d+|[A-Za-z]{3}))?)(\/\d+)?(,(\*|(\d+|[A-Za-z]{3})(-(\d+|[A-Za-z]{3}))?)(\/\d+)?)*$/;

type Record_ = Readonly<Record<string, unknown>>;
const recordOr = (value: unknown): Record_ => (isRecord(value) ? value : {});
const listOr = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** The names that an expression at a position can read, besides the root `event` and the names of the host. */
export interface WorkflowScope {
  /** The names, for example `inputs` and `steps`. */
  readonly names: ReadonlySet<string>;
  /** The ids of the steps that the position can read: the earlier steps of the job. */
  readonly steps?: ReadonlySet<string>;
  /** The ids of the jobs that the position can read: the needs of the job. */
  readonly needs?: ReadonlySet<string>;
  /** The axes of the matrix of the job. `any` is a computed matrix. */
  readonly matrix?: ReadonlySet<string> | "any" | undefined;
  /** The jobs that the name `jobs` has. Only the rule of a group limits them: it reads the jobs of the group. */
  readonly jobs?: ReadonlySet<string>;
  /** The fields of the name `pass` that the position can read. Only a position in a repeated step or in a job of a group has them. */
  readonly pass?: ReadonlySet<string>;
}
type Scope = WorkflowScope;

/** This function adds the name `pass` with its fields to a scope. */
function withPass(scope: WorkflowScope, fields: ReadonlySet<string>): WorkflowScope {
  return { ...scope, names: new Set([...scope.names, "pass"]), pass: fields };
}

/**
 * This function gives the scope of a field of a step. The inputs of a repeated step (`do` and `env`) read `pass.number`
 * and `pass.carry`. The expressions `until` and `carry` of its repeat also read `pass.value`. The condition `if` reads no `pass`.
 */
function stepFieldScope(scope: WorkflowScope, step: Readonly<Record<string, unknown>>, field: unknown): WorkflowScope {
  if (step["repeat"] === undefined) return scope;
  if (field === "repeat") return withPass(scope, PASS_REPEAT_FIELDS);
  return typeof field === "string" && REPEAT_FIELDS.has(field) ? withPass(scope, PASS_INPUT_FIELDS) : scope;
}

/** This function gives the axes of the matrix of a job: `undefined` with no matrix, `any` for a computed one. */
function matrixAxes(matrix: unknown): ReadonlySet<string> | "any" | undefined {
  if (matrix === undefined) return undefined;
  if (!isEnvelope(matrix) || matrix.type !== "matrix") return "any";
  const m = recordOr(matrix.value);
  const keys = new Set(Object.keys(recordOr(m["axes"])));
  // A row of include can add a key. A computed include can add each key.
  const include = m["include"];
  if (include === undefined) return keys;
  if (Array.isArray(include)) {
    for (const row of include) for (const k of Object.keys(recordOr(row))) keys.add(k);
    return keys;
  }
  if (isEnvelope(include) && include.type === "list" && Array.isArray(include.value)) {
    for (const row of include.value) if (isEnvelope(row) && row.type === "record") for (const k of Object.keys(recordOr(row.value))) keys.add(k);
    return keys;
  }
  return "any";
}

/** The part of a job that holds an expression. A step part gives the index of the step. */
type JobPart = "if" | "env" | "matrix" | "outputs" | { readonly step: number };

/** This function gives the scope of the rule of a group of jobs: the inputs, the results of the jobs of the group, and `pass`. */
function groupScope(group: WorkflowGroup | undefined): WorkflowScope {
  return withPass({ names: new Set(["inputs", "jobs"]), jobs: new Set(group?.jobs) }, PASS_INPUT_FIELDS);
}

/** This function gives the scope of an expression in a part of a job. A job of a group also reads the pass of its group. */
function jobScopeOf(job: Readonly<Record<string, unknown>>, part: JobPart, grouped: boolean): WorkflowScope {
  const scope = jobScope(job, part);
  return grouped ? withPass(scope, PASS_INPUT_FIELDS) : scope;
}

function jobScope(job: Readonly<Record<string, unknown>>, part: JobPart): WorkflowScope {
  const needs = new Set(listOr(job["needs"]).filter((need): need is string => typeof need === "string"));
  if (part === "matrix") return { names: new Set(["inputs", "needs"]), needs };
  const axes = matrixAxes(job["matrix"]);
  const steps = listOr(job["steps"]);
  const count = part === "outputs" ? steps.length : typeof part === "object" ? part.step : 0;
  const seen = new Set<string>();
  for (const step of steps.slice(0, count)) {
    const id = isEnvelope(step) ? recordOr(step.value)["id"] : undefined;
    if (typeof id === "string") seen.add(id);
  }
  const names = ["inputs", "env", "needs", "job", ...(axes === undefined ? [] : ["matrix"]), ...(seen.size > 0 ? ["steps"] : [])];
  return { names: new Set(names), steps: seen, needs, matrix: axes };
}

/**
 * This function gives the scope of an expression at a JSON path of a workflow document: the names that it can read.
 * The check uses the same rules. A builder uses it to offer only the values that a position can read.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression, for example `["value", "jobs", "build", "value", "steps", 1, "value", "do"]`.
 * @returns The scope, or `undefined` when the path is not in a workflow.
 */
export function scopeAt(doc: unknown, at: readonly Key[]): WorkflowScope | undefined {
  if (!isEnvelope(doc) || doc.type !== "workflow" || !isRecord(doc.value) || at[0] !== "value") return undefined;
  const [, field, id, , part, index, , stepField] = at;
  if (field === "triggers") return { names: new Set() };
  if (field === "env") return { names: new Set(["inputs"]) };
  if (field === "outputs") return { names: new Set(["inputs", "jobs"]) };
  if (field === "groups") return at[3] === "repeat" ? groupScope(groupsOf(doc).find((group) => group.id === id)) : undefined;
  if (field !== "jobs" || typeof id !== "string") return undefined;
  const grouped = groupOfJobs(doc).has(id);
  const job = recordOr(doc.value["jobs"])[id];
  if (!isEnvelope(job)) return undefined;
  const j = recordOr(job.value);
  if (part === "steps" && typeof index === "number") {
    const step = listOr(j["steps"])[index];
    return stepFieldScope(jobScopeOf(j, { step: index }, grouped), isEnvelope(step) ? recordOr(step.value) : {}, stepField);
  }
  if (part === "if" || part === "env" || part === "matrix" || part === "outputs") return jobScopeOf(j, part, grouped);
  return undefined;
}

/**
 * This function gives the reference paths in a document: each envelope `ref` and its path. The program of a formula is data
 * of another language, so a reference in it is not a reference of the workflow. The inputs of the formula are.
 */
export function refsIn(value: unknown, at: readonly Key[], out: { path: readonly unknown[]; at: readonly Key[] }[] = []): { path: readonly unknown[]; at: readonly Key[] }[] {
  if (Array.isArray(value)) value.forEach((item, index) => refsIn(item, [...at, index], out));
  else if (isFormula(value)) refsIn(formulaInputs(value), [...at, "value", "inputs"], out);
  else if (isRecord(value)) {
    if (value["type"] === "ref" && Array.isArray(value["value"])) out.push({ path: value["value"], at });
    for (const [key, item] of Object.entries(value)) refsIn(item, [...at, key], out);
  }
  return out;
}

const isEmptyText = (doc: unknown): boolean => doc === "" || (isEnvelope(doc) && doc.type === "lit" && doc.value === "");
const isSecretDoc = (doc: unknown): boolean => isRecord(doc) && doc["type"] === "secret";

/**
 * This function tells if a document is the test of the presence of a secret: `eq` or `ne` of a secret and the empty
 * text. The test reads one bit, not the value. The host answers it.
 *
 * @param doc - The document.
 * @returns `true` for a presence test.
 */
export function isPresenceTest(doc: unknown): boolean {
  if (!isEnvelope(doc) || !Array.isArray(doc.type) || doc.type.length !== 2 || doc.type[0] !== "ops") return false;
  if (doc.type[1] !== "eq" && doc.type[1] !== "ne") return false;
  const args = doc.value;
  if (!Array.isArray(args) || args.length !== 2) return false;
  return (isSecretDoc(args[0]) && isEmptyText(args[1])) || (isSecretDoc(args[1]) && isEmptyText(args[0]));
}

/**
 * This function gives the secret documents in a value, and tells if each one is in a permitted place. A place is
 * permitted in the value of a call, in a map `env` and in a presence test, through plain records and lists only. Another document around
 * the secret, for example a template or an operation, makes the place not permitted.
 */
function secretsIn(value: unknown, at: readonly Key[], allowed: boolean, calls: ReadonlySet<string>, out: { name: unknown; at: readonly Key[]; inCall: boolean }[] = []): { name: unknown; at: readonly Key[]; inCall: boolean }[] {
  if (Array.isArray(value)) value.forEach((item, index) => secretsIn(item, [...at, index], allowed, calls, out));
  else if (isFormula(value)) secretsIn(formulaInputs(value), [...at, "value", "inputs"], false, calls, out);
  else if (isRecord(value)) {
    if (value["type"] === "secret") {
      out.push({ name: value["value"], at, inCall: allowed });
      return out;
    }
    if (isEnvelope(value)) {
      const head = Array.isArray(value.type) ? value.type[0] : value.type;
      // A presence test compares a secret with the empty text. It reads one bit, not the value.
      const call = isPresenceTest(value) || (typeof head === "string" && calls.has(head));
      secretsIn(value.value, [...at, "value"], call, calls, out);
      return out;
    }
    for (const [key, item] of Object.entries(value)) secretsIn(item, [...at, key], key === "env" ? true : allowed, calls, out);
  }
  return out;
}

/**
 * This function gives the recursion limit that a workflow states in its field `recursion: { depth }`, or undefined when it states none.
 *
 * - The limit is the most runs of the workflow above a run in one chain of calls. With the depth 3, the first run and 3 recursive runs start.
 * - The runner refuses the next run with the code `#RECURSION!`. The limits of the runner stay the upper limits.
 * - A value of another form gives undefined. The check gives a problem for it.
 *
 * @param doc - The document `{ type: "workflow", value }`.
 */
export function recursionDepthOf(doc: unknown): number | undefined {
  if (!isEnvelope(doc) || doc.type !== "workflow") return undefined;
  const depth = recordOr(recordOr(doc.value)["recursion"])["depth"];
  return typeof depth === "number" && Number.isInteger(depth) && depth >= 1 ? depth : undefined;
}

type Report = (level: "error" | "warning", code: string, at: readonly Key[], message: string) => void;

const isAmount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** This function checks a time limit of a job or a step. The limit is in seconds, above 0 and up to `MAX_WAIT_SECONDS`. */
function timeoutIssues(timeout: unknown, at: readonly Key[], report: Report): void {
  if (typeof timeout !== "number") return;
  if (!isAmount(timeout) || timeout <= 0) report("error", "timeout-value", at, `A time limit is a number of seconds above 0. ${String(timeout)} is not one.`);
  else if (timeout > MAX_WAIT_SECONDS) report("error", "timeout-value", at, `A time limit is at most ${String(MAX_WAIT_SECONDS)} seconds, about 24 days.`);
}

/**
 * This function checks a retry rule `{ tries, delay?, factor?, cap? }`. The kernel does not check it, because a retry is
 * data. The wait before the try n + 1 is `delay` times `factor` to the power n - 1, up to `cap`, in seconds.
 */
function retryIssues(retry: unknown, at: readonly Key[], maxTries: number | undefined, report: Report): void {
  if (!isRecord(retry)) return report("error", "retry-form", at, "A retry is the record { tries, delay, factor, cap }.");
  const tries = retry["tries"];
  if (typeof tries !== "number" || !Number.isInteger(tries) || tries < 1) report("error", "retry-tries", [...at, "tries"], "A retry needs tries: a whole number of 1 or more.");
  else if (maxTries !== undefined && tries > maxTries) report("error", "retry-tries", [...at, "tries"], `The runner gives at most ${String(maxTries)} tries.`);
  else if (maxTries === undefined && tries > TRIES_WARNING) report("warning", "retry-tries-many", [...at, "tries"], `More than ${String(TRIES_WARNING)} tries can pass the limit of a runner.`);
  for (const key of Object.keys(retry)) if (!RETRY_FIELDS.has(key)) report("warning", "retry-field-unknown", [...at, key], `A retry has no field ${key}. The runner ignores it.`);
  let good = true;
  for (const key of ["delay", "factor", "cap"] as const) {
    const value = retry[key];
    if (value === undefined) continue;
    if (!isAmount(value) || value < 0) {
      good = false;
      report("error", "retry-value", [...at, key], `The retry ${key} is a number of 0 or more.`);
    } else if (key !== "factor" && value > MAX_WAIT_SECONDS) {
      good = false;
      report("error", "retry-value", [...at, key], `The retry ${key} is at most ${String(MAX_WAIT_SECONDS)} seconds, about 24 days.`);
    }
  }
  if (!good || typeof tries !== "number" || !Number.isInteger(tries) || tries < 2 || retry["cap"] !== undefined) return;
  const last = (isAmount(retry["delay"]) ? retry["delay"] : 1) * (isAmount(retry["factor"]) ? retry["factor"] : 2) ** (tries - 2);
  if (last > MAX_WAIT_SECONDS) report("error", "retry-wait-long", at, `The wait before the last try is longer than ${String(MAX_WAIT_SECONDS)} seconds. Give a cap.`);
}

/**
 * This function checks a repeat rule `{ until, passes?, every?, within?, carry? }` (D254). The kernel checks its shape.
 * This function compares `passes` with the limit of the runner, and `every` and `within` with `MAX_WAIT_SECONDS`.
 */
function repeatIssues(repeat: unknown, at: readonly Key[], maxPasses: number | undefined, report: Report): void {
  if (!isRecord(repeat)) return;
  const passes = repeat["passes"];
  if (typeof passes === "number" && Number.isInteger(passes) && passes >= 1) {
    if (maxPasses !== undefined && passes > maxPasses) report("error", "repeat-passes", [...at, "passes"], `The runner gives at most ${String(maxPasses)} passes to the loops of one run.`);
    else if (maxPasses === undefined && passes > PASSES_WARNING) report("warning", "repeat-passes-many", [...at, "passes"], `More than ${String(PASSES_WARNING)} passes can pass the limit of a runner.`);
  }
  for (const key of ["every", "within"] as const) {
    const value = repeat[key];
    if (isAmount(value) && value > MAX_WAIT_SECONDS) report("error", "repeat-value", [...at, key], `The repeat ${key} is at most ${String(MAX_WAIT_SECONDS)} seconds, approximately 24 days.`);
  }
}

/** This function warns about an axis of a matrix with no value: the job then runs zero times. */
function matrixIssues(matrix: unknown, at: readonly Key[], report: Report): void {
  if (!isEnvelope(matrix) || matrix.type !== "matrix") return;
  for (const [name, axis] of Object.entries(recordOr(recordOr(matrix.value)["axes"]))) {
    const values = isEnvelope(axis) && (axis.type === "lit" || axis.type === "list") ? axis.value : axis;
    if (Array.isArray(values) && values.length === 0) report("warning", "matrix-axis-empty", [...at, "value", "axes", name], `The axis ${name} has no value, thus the job runs zero times.`);
  }
}

/**
 * This function checks a workflow document. It gives each problem with its JSON path, and it does not throw.
 *
 * - The kernel checks the kinds, the shapes and the operations (`check`).
 * - The workflow rules check the ids, the needs of the jobs and their cycles, and each reference of each expression.
 * - They also check the secrets, the cron lines and the grants of the workspace.
 * - They check each retry and each time limit, and with a catalog of starts, each trigger.
 *
 * @param doc - The document `{ type: "workflow", value }`.
 * @param options - The machine, the grant check and the procedures.
 * @returns The problems. An empty list means a good workflow.
 */
export function checkWorkflow(doc: unknown, options: WorkflowCheckOptions = {}): readonly WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const error = (code: string, at: readonly Key[], message: string): void => void issues.push({ level: "error", code, at, message });
  const warn = (code: string, at: readonly Key[], message: string): void => void issues.push({ level: "warning", code, at, message });
  const report: Report = (level, code, at, message) => void issues.push({ level, code, at, message });
  const starts = options.starts === undefined ? undefined : new Map(options.starts.map((entry) => [entry.key, entry]));
  const startLevel = options.unknownStart ?? "warning";
  if (!isEnvelope(doc) || doc.type !== "workflow" || !isRecord(doc.value)) {
    error("workflow-form", [], "A workflow is the document { type: \"workflow\", value: { name, workspace, triggers, jobs } }.");
    return issues;
  }
  const formulas = options.formulas ?? [];
  const machine = options.machine ?? (formulas.length === 0 ? workflowMachine() : workflowMachine(formulaLanguage(...formulas)));
  // The kernel knows the name `pass` everywhere. The workflow rules permit it only in a repeated step (`ref-name`).
  const names = ["inputs", "env", "steps", "needs", "job", "jobs", "matrix", "pass", ...(options.hostNames ?? [])];
  for (const issue of check(machine, doc, { names })) {
    // A kernel issue has the JSON path of its value when it has one, else the place through the parts.
    error(issue.code, issue.at ?? issue.place, issue.reason);
  }
  const value = doc.value;
  const root: readonly Key[] = ["value"];
  if (formulas.length > 0) for (const problem of formulaProblems(value, formulas, root)) error(problem.code, problem.at, problem.message);
  const workspace = typeof value["workspace"] === "string" ? value["workspace"] : "";
  const inputs = new Set(Object.keys(recordOr(value["inputs"])));
  const secretNames = new Set(Object.keys(recordOr(value["secrets"])));
  const jobs = recordOr(value["jobs"]);
  const jobIds = new Set(Object.keys(jobs));
  const hostNames = options.hostNames ?? [];
  /** The namespaces of the calls that the host runs. */
  const calls = new Set(["procedure", ...(options.callNamespaces ?? [])]);

  // The kernel checks the shape of the recursion rule. The runner gives the most depth that it holds.
  const depth = recursionDepthOf(doc);
  if (depth !== undefined && options.maxRecursion !== undefined && depth > options.maxRecursion) {
    error("recursion-depth", [...root, "recursion", "depth"], `The runner gives at most ${String(options.maxRecursion)} runs of one workflow above a run in a chain of calls.`);
  }

  // The field catalogs holds the hashes of the catalogs of the last save.
  const stamped = value["catalogs"];
  if (stamped !== undefined) {
    const names: readonly string[] = CATALOG_NAMES;
    if (!isRecord(stamped) || Object.entries(stamped).some(([name, hash]) => !names.includes(name) || typeof hash !== "string")) {
      error("catalogs", [...root, "catalogs"], "The field catalogs is a record { procedures, starts } of the hashes of catalogHash and startsHash.");
    } else {
      for (const name of CATALOG_NAMES) {
        const was = stamped[name];
        const now = options.catalogs?.[name];
        if (typeof was !== "string" || now === undefined || was === now) continue;
        warn("catalog-changed", [...root, "catalogs", name], name === "procedures" ? "The catalog of procedures changed after the last save. Look at the steps that call a changed procedure, then save." : "The catalog of starts changed after the last save. Look at the triggers, then save.");
      }
    }
  }

  /** The output type of each step of the current job, by its id, from the procedures of the options. */
  let stepTypes = new Map<string, ValueType>();
  const outputOf = (step: unknown): ValueType | undefined => {
    const call = isEnvelope(step) ? recordOr(step.value)["do"] : undefined;
    if (!isEnvelope(call) || !Array.isArray(call.type) || call.type[0] !== "procedure") return undefined;
    const path = call.type.slice(1).join(".");
    return outputOfStep(step, options.procedures !== undefined && Object.hasOwn(options.procedures, path) ? options.procedures[path]?.output : undefined);
  };

  /** The type of each declared output of a job, from its expression and the output types of the procedures. */
  const outputType = outputTypeTable(doc, (path) => (options.procedures !== undefined && Object.hasOwn(options.procedures, path) ? options.procedures[path]?.output : undefined));
  const same = (a: string, b: string): boolean => (options.caseless === true ? a.toLowerCase() === b.toLowerCase() : a === b);
  /** This function gives the job and the name of a declared output that a reference names, with the case rule of the options. */
  const declaredOutput = (key: string, output: unknown): { readonly job: string; readonly name: string } | undefined => {
    const job = [...jobIds].find((own) => same(own, key));
    if (job === undefined || typeof output !== "string") return undefined;
    const name = Object.keys(recordOr(recordOr(recordOr(jobs[job])["value"])["outputs"])).find((own) => same(own, output));
    return name === undefined ? undefined : { job, name };
  };

  /** This function gives the type of the value of a reference, or undefined when the check does not know it. */
  const typeOfRef = (path: readonly unknown[]): ValueType | undefined => {
    const [first, name, key, ...rest] = path;
    if (first !== "names" || typeof key !== "string") return undefined;
    if (name === "inputs") return Object.hasOwn(recordOr(value["inputs"]), key) ? typeOfInput(recordOr(value["inputs"])[key]) : undefined;
    if (name === "env") return { kind: "text" };
    if (name === "needs" || name === "jobs") {
      const found = typeof rest[0] === "string" && same(rest[0], "outputs") ? declaredOutput(key, rest[1]) : undefined;
      const type = found === undefined ? undefined : outputType(found.job, found.name);
      const tail = rest.slice(2);
      return type === undefined || !tail.every((part): part is string => typeof part === "string") ? undefined : typeAtPath(type, tail);
    }
    const output = name === "steps" ? stepTypes.get(key) : undefined;
    if (output === undefined || !rest.every((part): part is string => typeof part === "string")) return undefined;
    return typeAtPath(output, rest);
  };

  const has = (names: ReadonlySet<string>, key: string): boolean => names.has(key) || (options.caseless === true && [...names].some((own) => same(own, key)));

  /**
   * The value of a job for a later part is `{ result, outputs }`. This function checks the rest of a reference to it.
   * With a map `outputs` in the job, a read of an output that the map does not declare is an error. A job with no map
   * `outputs` gives no output, thus a read of one of its outputs is a warning.
   */
  const jobResultIssues = (prefix: "needs" | "job", id: string, rest: readonly unknown[], at: readonly Key[]): void => {
    const [field, output] = rest;
    if (typeof field !== "string") return;
    const code = prefix === "needs" ? "ref-needs" : "ref-job";
    if (!same(field, "result") && !same(field, "outputs")) {
      error(`${code}-field`, at, `The value of the job ${id} has the fields result and outputs. It has no field ${field}.`);
      return;
    }
    const job = jobs[id];
    const declared = isEnvelope(job) ? recordOr(job.value)["outputs"] : undefined;
    if (!same(field, "outputs") || typeof output !== "string") return;
    if (!isRecord(declared)) {
      warn(`${code}-output-none`, at, `The job ${id} has no map outputs, thus it gives no output ${output}. Declare the output in the job.`);
      return;
    }
    const names = Object.keys(declared);
    if (!names.some((own) => same(own, output))) {
      error(`${code}-output`, at, `The job ${id} declares no output ${output}. Its outputs are ${names.join(", ") || "none"}.`);
      return;
    }
    // A read into the value of an output: the type of the output, when the check knows it, has each part of the read.
    const tail = rest.slice(2);
    const found = declaredOutput(id, output);
    const type = found === undefined ? undefined : outputType(found.job, found.name);
    if (type === undefined || tail.length === 0 || !tail.every((part): part is string => typeof part === "string")) return;
    if (typeAtPath(type, tail) === undefined) error(`${code}-output-field`, at, `The output ${output} of the job ${id} has the type ${typeLabel(type)}. It has no field ${tail.join(".")}.`);
  };

  const checkRefs = (expr: unknown, at: readonly Key[], scope: Scope, inTrigger = false): void => {
    for (const ref of refsIn(expr, at)) {
      const [first, name, key] = ref.path;
      if (first === "event") {
        // A call gives no event. A value of the event goes through the map inputs of a trigger, so each start gives the same inputs.
        if (!inTrigger) warn("event-read", ref.at, "This part reads the event, but a call of the workflow gives no event. Give the value through the map inputs of the trigger.");
        continue;
      }
      if (first !== "names") {
        error("ref-root", ref.at, `A workflow reads only names and the event. The root ${JSON.stringify(first)} is not one.`);
        continue;
      }
      if (typeof name !== "string") continue;
      if (hostNames.includes(name)) continue;
      if (name === "secrets") {
        error("secret-ref", ref.at, "A secret is not a name. Use a document { type: \"secret\", value: NAME } as an input of a call.");
        continue;
      }
      if (!scope.names.has(name)) {
        error("ref-name", ref.at, `The name ${name} is not available here. Here a workflow can read: ${[...scope.names].join(", ") || "only the event"}.`);
        continue;
      }
      if (typeof key !== "string") continue;
      if (name === "pass" && scope.pass !== undefined && !scope.pass.has(key)) {
        error("ref-pass", ref.at, `The name pass has no field ${key} here. Here a workflow can read: ${[...scope.pass].map((field) => `pass.${field}`).join(", ")}.`);
      }
      if (name === "inputs" && !has(inputs, key)) error("ref-input", ref.at, `The workflow has no input ${key}.`);
      if (name === "steps" && scope.steps !== undefined && !has(scope.steps, key)) error("ref-step", ref.at, `No earlier step of this job has the id ${key}.`);
      else if (name === "steps" && stepTypes.has(key) && ref.path.length > 3 && typeOfRef(ref.path) === undefined && ref.path.slice(3).every((part) => typeof part === "string")) {
        error("ref-output", ref.at, `The output of the step ${key} has no field ${ref.path.slice(3).join(".")}.`);
      }
      const job = name === "needs" || name === "jobs" ? [...jobIds].find((own) => same(own, key)) : undefined;
      if (name === "needs" && scope.needs !== undefined && !has(scope.needs, key)) error("ref-needs", ref.at, `The job does not need the job ${key}. Add ${key} to its needs.`);
      else if (name === "needs" && job !== undefined) jobResultIssues("needs", job, ref.path.slice(3), ref.at);
      if (name === "jobs" && job === undefined) error("ref-job", ref.at, `The workflow has no job ${key}.`);
      else if (name === "jobs" && scope.jobs !== undefined && !has(scope.jobs, key)) error("ref-group", ref.at, `The rule of a group reads the jobs of the group only. The job ${key} is not one of them.`);
      else if (name === "jobs" && job !== undefined) jobResultIssues("job", job, ref.path.slice(3), ref.at);
      if (name === "matrix" && scope.matrix !== undefined && scope.matrix !== "any" && !has(scope.matrix, key)) error("ref-matrix", ref.at, `The matrix of the job has no axis ${key}.`);
    }
  };

  // The triggers.
  const triggerIds = new Set<string>();
  const declared = recordOr(value["inputs"]);
  const necessary = Object.keys(declared).filter((key) => recordOr(declared[key])["required"] === true && recordOr(declared[key])["default"] === undefined);
  listOr(value["triggers"]).forEach((trigger, index) => {
    const at = [...root, "triggers", index];
    if (!isEnvelope(trigger)) return;
    const data = recordOr(trigger.value);
    const kind = Array.isArray(trigger.type) ? trigger.type.join(".") : String(trigger.type);
    const id = data["id"];
    if (id !== undefined && (typeof id !== "string" || !TRIGGER_ID.test(id))) {
      error("trigger-id", [...at, "value", "id"], `The id of a trigger has letters, digits and hyphens, with a letter first. ${JSON.stringify(id)} is not one.`);
    } else if (typeof id === "string" && triggerIds.has(id)) {
      error("trigger-id", [...at, "value", "id"], `Two triggers have the id ${id}. Give each trigger its own id.`);
    } else if (typeof id === "string") triggerIds.add(id);
    const map = recordOr(data["inputs"]);
    for (const [key, expr] of Object.entries(map)) {
      if (!inputs.has(key)) error("trigger-input", [...at, "value", "inputs", key], `The workflow has no input ${key}.`);
      checkRefs(expr, [...at, "value", "inputs", key], { names: new Set() }, true);
    }
    if (SOURCE_TRIGGERS.has(kind)) {
      const missing = necessary.filter((key) => !Object.hasOwn(map, key));
      if (missing.length > 0) warn("trigger-inputs", [...at, "value", "inputs"], `The workflow needs the inputs ${missing.join(", ")}, but the map inputs of this trigger does not give them.`);
    }
    if (kind === "trigger.schedule" && typeof data["cron"] === "string") {
      const fields = data["cron"].trim().split(/\s+/);
      if (fields.length !== 5 || !fields.every((field) => CRON_FIELD.test(field))) {
        error("cron", [...at, "value", "cron"], `A cron line has five fields: minute, hour, day, month and weekday. ${JSON.stringify(data["cron"])} is not one.`);
      }
    }
    if (kind === "trigger.feed" && typeof data["from"] === "string" && options.access !== undefined) {
      const answer = options.access(workspace, "read", data["from"]);
      if (!answer.ok) error("grant", [...at, "value", "from"], `The workspace ${workspace} cannot read ${data["from"]}: ${answer.why}`);
    }
    if (data["when"] !== undefined) checkRefs(data["when"], [...at, "value", "when"], { names: new Set() }, true);
    if (starts !== undefined) checkStart(trigger, kind, data, at);
  });
  if (listOr(value["triggers"]).length === 0) warn("triggers-none", [...root, "triggers"], "The workflow has no trigger, thus nothing starts it.");

  const top: Scope = { names: new Set(["inputs"]) };
  for (const [key, expr] of Object.entries(recordOr(value["env"]))) checkRefs(expr, [...root, "env", key], top);
  for (const [key, expr] of Object.entries(recordOr(value["outputs"]))) checkRefs(expr, [...root, "outputs", key], { names: new Set(["inputs", "jobs"]) });

  // The groups of jobs that repeat, and the jobs.
  const members = groupOfJobs(doc);
  checkGroups();
  const graph = new Map<string, { edges: { to: string; lazy: boolean }[] }>();
  for (const [id, job] of Object.entries(jobs)) {
    const at = [...root, "jobs", id];
    if (!ID.test(id)) error("job-id", at, `A job id has letters, digits, _ and -, and it does not start with a digit or -. ${JSON.stringify(id)} does not.`);
    if (!isEnvelope(job) || job.type !== "job") {
      error("job-form", at, "A job is the document { type: \"job\", value: { steps } }.");
      continue;
    }
    const j = recordOr(job.value);
    const grouped = members.has(id);
    const needs = listOr(j["needs"]).filter((need): need is string => typeof need === "string");
    graph.set(id, { edges: needs.map((to) => ({ to, lazy: false })) });
    needs.forEach((need, index) => {
      if (need === id) error("needs-self", [...at, "value", "needs", index], `The job ${id} cannot need itself.`);
      else if (!jobIds.has(need)) error("needs-unknown", [...at, "value", "needs", index], `The workflow has no job ${need}.`);
    });
    if (j["matrix"] !== undefined) checkRefs(j["matrix"], [...at, "value", "matrix"], jobScopeOf(j, "matrix", grouped));
    matrixIssues(j["matrix"], [...at, "value", "matrix"], report);
    timeoutIssues(j["timeout"], [...at, "value", "timeout"], report);
    if (j["if"] !== undefined) checkRefs(j["if"], [...at, "value", "if"], jobScopeOf(j, "if", grouped));
    for (const [key, expr] of Object.entries(recordOr(j["env"]))) checkRefs(expr, [...at, "value", "env", key], jobScopeOf(j, "env", grouped));
    const seen = new Set<string>();
    stepTypes = new Map();
    for (const step of listOr(j["steps"])) {
      const stepId = isEnvelope(step) ? recordOr(step.value)["id"] : undefined;
      const output = outputOf(step);
      if (typeof stepId === "string" && output !== undefined) stepTypes.set(stepId, output);
    }
    listOr(j["steps"]).forEach((step, index) => {
      const sat = [...at, "value", "steps", index];
      if (!isEnvelope(step) || step.type !== "step") {
        error("step-form", sat, "A step is the document { type: \"step\", value: { do } }.");
        return;
      }
      const s = recordOr(step.value);
      const scope = jobScopeOf(j, { step: index }, grouped);
      for (const field of ["if", "do", "env"] as const) if (s[field] !== undefined) checkRefs(s[field], [...sat, "value", field], stepFieldScope(scope, s, field));
      if (s["retry"] !== undefined) retryIssues(s["retry"], [...sat, "value", "retry"], options.maxTries, report);
      if (s["repeat"] !== undefined) {
        repeatIssues(s["repeat"], [...sat, "value", "repeat"], options.maxPasses, report);
        const rule = recordOr(s["repeat"]);
        for (const field of ["until", "carry"] as const) if (rule[field] !== undefined) checkRefs(rule[field], [...sat, "value", "repeat", field], stepFieldScope(scope, s, "repeat"));
      }
      timeoutIssues(s["timeout"], [...sat, "value", "timeout"], report);
      const call = s["do"];
      const head = isEnvelope(call) && Array.isArray(call.type) ? call.type[0] : undefined;
      if (head === "procedure" && isEnvelope(call) && Array.isArray(call.type)) checkCall(call.type.slice(1).join("."), recordOr(call.value), [...sat, "value", "do"]);
      // The runner runs calls only. A step of another kind, for example a GitHub step in a general workflow, cannot run on this host.
      else if (isEnvelope(call) && !(typeof head === "string" && calls.has(head))) {
        const kind = Array.isArray(call.type) ? call.type.join(".") : String(call.type);
        error("step-call", [...sat, "value", "do"], `The step does ${kind}. This host runs calls of ${[...calls].join(", ")} only, for example { type: ["procedure", "git", "clone"], value }.`);
      }
      if (s["mode"] !== undefined) {
        const path = head === "procedure" && isEnvelope(call) && Array.isArray(call.type) ? call.type.slice(1).join(".") : undefined;
        const info = path !== undefined && options.procedures !== undefined && Object.hasOwn(options.procedures, path) ? options.procedures[path] : undefined;
        if (path === undefined) error("step-mode", [...sat, "value", "mode"], "Only a step that calls a workflow has a mode. The field do of this step is not a call of a procedure.");
        else if (info !== undefined && info.workflow !== true) error("step-mode", [...sat, "value", "mode"], `Only a step that calls a workflow has a mode. The procedure ${path} is not a workflow.`);
      }
      if (typeof s["id"] === "string") {
        if (!ID.test(s["id"])) error("step-id", [...sat, "value", "id"], `A step id has letters, digits, _ and -. ${JSON.stringify(s["id"])} does not.`);
        else if (seen.has(s["id"])) error("step-id-twice", [...sat, "value", "id"], `Two steps of the job ${id} have the id ${s["id"]}.`);
        seen.add(s["id"]);
      }
    });
    if (listOr(j["steps"]).length === 0) warn("steps-none", [...at, "value", "steps"], `The job ${id} has no step.`);
    for (const [key, expr] of Object.entries(recordOr(j["outputs"]))) checkRefs(expr, [...at, "value", "outputs", key], jobScopeOf(j, "outputs", grouped));
  }

  /**
   * The groups of jobs (D361). A job is in one group at most. With each group as one unit, the needs have no cycle. Thus no
   * job outside a group is between two jobs of the group.
   */
  function checkGroups(): void {
    const groups = groupsOf(doc);
    const taken = new Map<string, string>();
    for (const group of groups) {
      const at = [...root, "groups", group.id];
      if (!ID.test(group.id)) error("group-id", at, `The id of a group has letters, digits, _ and -, and it does not start with a digit or -. ${JSON.stringify(group.id)} does not.`);
      else if (jobIds.has(group.id)) error("group-id", at, `A job has the id ${group.id} already. Give the group its own id.`);
      const given = recordOr(recordOr(value["groups"])[group.id]);
      const listed = listOr(given["jobs"]);
      if (listed.length === 0) error("group-empty", [...at, "jobs"], `The group ${group.id} has no job.`);
      listed.forEach((job, index) => {
        if (typeof job !== "string") return;
        const first = taken.get(job);
        if (!jobIds.has(job)) error("group-job", [...at, "jobs", index], `The workflow has no job ${job}.`);
        else if (first !== undefined) error("group-job-twice", [...at, "jobs", index], first === group.id ? `The group ${group.id} names the job ${job} two times.` : `The job ${job} is in the group ${first} already. A job is in one group at most.`);
        else taken.set(job, group.id);
      });
      repeatIssues(given["repeat"], [...at, "repeat"], options.maxPasses, report);
      const rule = recordOr(given["repeat"]);
      for (const field of ["until", "carry"] as const) if (rule[field] !== undefined) checkRefs(rule[field], [...at, "repeat", field], groupScope(group));
    }
    if (groups.length === 0) return;
    const unitOf = (job: string): string => (members.has(job) ? `group ${members.get(job)?.id ?? ""}` : `job ${job}`);
    const units = new Map<string, { edges: { to: string; lazy: boolean }[] }>();
    for (const [id, job] of Object.entries(jobs)) {
      const unit = unitOf(id);
      const edges = units.get(unit)?.edges ?? [];
      const needs = isEnvelope(job) ? listOr(recordOr(job.value)["needs"]) : [];
      // The needs between two jobs of one group are the order in a pass, not an edge between two units.
      for (const need of needs) if (typeof need === "string" && jobIds.has(need) && unitOf(need) !== unit) edges.push({ to: unitOf(need), lazy: false });
      units.set(unit, { edges });
    }
    for (const cycle of cycles(units as NodeGraph<string>)) {
      const group = groups.find((one) => cycle.nodes.includes(`group ${one.id}`));
      // A cycle of jobs with no group gives the error needs-cycle.
      if (cycle.certain && group !== undefined) error("group-cycle", [...root, "groups", group.id, "jobs"], `The group ${group.id} runs as one unit, but these parts need each other in a cycle: ${cycle.nodes.join(", ")}. Put each job between two jobs of the group in the group.`);
    }
  }

  /** The start of a trigger is in the catalog of the workspace, and so is each type of its event. */
  function checkStart(trigger: unknown, kind: string, data: Record_, at: readonly Key[]): void {
    const key = startKeyOf(trigger);
    if (key === undefined || starts === undefined) return;
    const entry = starts.get(key);
    if (entry === undefined) {
      if (kind === "trigger.event") report(startLevel, "event-unknown", [...at, "value", "event"], `The workspace has no event ${String(data["event"])}.`);
      else if (kind === "trigger.feed") report(startLevel, "feed-unknown", [...at, "value", "collection"], `The workspace has no feed of ${String(data["collection"])} of ${String(data["from"])}.`);
      else report(startLevel, "start-unknown", at, `The workspace has no start ${kind}.`);
      return;
    }
    if (entry.types.length === 0) return;
    listOr(data["types"]).forEach((type, index) => {
      if (typeof type === "string" && !entry.types.includes(type)) report(startLevel, "event-type-unknown", [...at, "value", "types", index], `The event ${entry.label} has no type ${type}. Its types are ${entry.types.join(", ")}.`);
    });
  }

  function checkCall(path: string, inputsOfCall: Record_, at: readonly Key[]): void {
    const info = options.procedures === undefined || !Object.hasOwn(options.procedures, path) ? undefined : options.procedures[path];
    if (options.procedures !== undefined && info === undefined) {
      warn("procedure-unknown", at, `No procedure has the path ${path}.`);
      return;
    }
    if (options.hosts !== undefined && info?.host !== undefined && !options.hosts.includes(info.host)) {
      warn("procedure-host", at, `The procedure ${path} runs on the host ${info.host}. No host of the workspace runs it yet.`);
    }
    for (const name of info?.required ?? []) if (!(name in inputsOfCall)) error("input-missing", [...at, "value"], `The procedure ${path} needs the input ${name}.`);
    for (const [name, input] of Object.entries(inputsOfCall)) {
      const kind = info?.inputKinds?.[name];
      if (kind === undefined || !isRecord(input) || input["type"] !== "ref" || !Array.isArray(input["value"])) continue;
      const type = typeOfRef(input["value"]);
      if (type !== undefined && !typeFits(type, kind)) warn("ref-type", [...at, "value", name], `The input ${name} of ${path} has the kind ${kind}. The value has the type ${typeLabel(type)}.`);
    }
    // Each literal value against the input schema. An expression is known only at the run, thus its place is not checked.
    const known = knownInputs(inputsOfCall);
    const checked = inputProblems(info, known.value, known.computed);
    if (checked.schemaProblem !== undefined) warn("input-schema-unread", at, `The check cannot read the input schema of ${path}, thus it does not check the values: ${checked.schemaProblem}`);
    for (const problem of checked.problems) {
      // A missing input that the facts name already gives the error input-missing.
      if (problem.keyword === "required" && problem.at.length === 1 && info?.required?.includes(String(problem.at[0])) === true) continue;
      error("input-schema", [...at, "value", ...problem.at], `${path}: ${problem.message}`);
    }
    if (options.access === undefined) return;
    for (const access of ["read", "write"] as const) {
      for (const name of info?.workspaces?.[access] ?? []) {
        for (const target of inputTargets(inputsOfCall, name, literalOf, workspaceDefaultOf(info?.workspaces, name, workspace))) {
          const place = [...at, "value", ...target.at];
          const label = target.at.join(".");
          if (typeof target.value !== "string") {
            warn("grant-at-run", place, target.computed ? `The input ${label} is computed, thus the runner checks the grant at the run.` : `The input ${label} has no text, thus the runner refuses the call.`);
            continue;
          }
          const answer = options.access(workspace, access, target.value);
          if (!answer.ok) error("grant", place, `The workspace ${workspace} cannot ${access} ${target.value}: ${answer.why}`);
        }
      }
    }
  }

  // The cycles of the needs.
  for (const cycle of cycles(graph as NodeGraph<string>)) {
    if (cycle.certain) error("needs-cycle", [...root, "jobs", cycle.nodes[0] as string, "value", "needs"], `The jobs ${cycle.nodes.join(", ")} need each other in a cycle.`);
  }

  // The secrets: each one is declared, and only a call reads it.
  for (const secret of secretsIn(value, root, false, calls)) {
    if (options.openSecrets !== true && typeof secret.name === "string" && !secretNames.has(secret.name)) error("secret-unknown", secret.at, `The workflow declares no secret ${secret.name}.`);
    if (!secret.inCall) error("secret-place", secret.at, "A secret can only be an input of a call, a value of env or a test of its presence (secret != ''). A text, a condition or an output cannot hold it.");
  }
  return issues;
}

/** One node of the graph of a workflow. */
export interface WorkflowNode {
  readonly id: string;
  /** The kind of the node. The kind `output` occurs only with the option `outputs` of `workflowGraph`. */
  readonly kind: "trigger" | "job" | "step" | "output";
  /** The job of a step or of a job output. A workflow output has none. */
  readonly job?: string;
  /** The id of the group of a job, when the job repeats with a group (D361). */
  readonly group?: string;
  readonly label: string;
  /** The JSON path of the node in the document. */
  readonly at: readonly Key[];
}

/** One edge of the graph of a workflow. `needs` orders two jobs, `data` carries a value, `start` joins a trigger to a job. */
export interface WorkflowEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "needs" | "data" | "start" | "next";
}

/** The graph of a workflow: its nodes, its edges, and the layers of its jobs in the order of their needs. */
export interface WorkflowGraph {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly layers: readonly (readonly string[])[];
}

function labelOf(value: Record_, fallback: string): string {
  return typeof value["name"] === "string" && value["name"] !== "" ? value["name"] : fallback;
}

/** One trigger of a workflow, as `triggersOf` gives it. */
export interface WorkflowTrigger {
  /** The field `id` of the trigger, or the text of its index when it has no valid id. */
  readonly id: string;
  readonly index: number;
  /** The kind of the trigger, for example `trigger.feed`. */
  readonly kind: string;
  /** The fields of the trigger, without its map `inputs`. */
  readonly data: Readonly<Record<string, unknown>>;
  /** The map from the fields of the event to the inputs of the workflow. Each value is an expression that reads `event`. */
  readonly inputs: Readonly<Record<string, unknown>>;
}

/** This function gives the id of a trigger: its field `id`, or the text of its index when the field is not a valid id. */
export function triggerIdOf(trigger: unknown, index: number): string {
  const id = isEnvelope(trigger) ? recordOr(trigger.value)["id"] : undefined;
  return typeof id === "string" && TRIGGER_ID.test(id) ? id : String(index);
}

/**
 * This function gives the triggers of a workflow document, in their order. A host derives its table of starts from them.
 * A part of the list that is not a document is not a trigger.
 */
export function triggersOf(doc: unknown): readonly WorkflowTrigger[] {
  if (!isEnvelope(doc)) return [];
  return listOr(recordOr(doc.value)["triggers"]).flatMap((trigger, index): WorkflowTrigger[] => {
    if (!isEnvelope(trigger)) return [];
    const { inputs, ...data } = recordOr(trigger.value);
    const kind = Array.isArray(trigger.type) ? trigger.type.join(".") : String(trigger.type);
    return [{ id: triggerIdOf(trigger, index), index, kind, data, inputs: recordOr(inputs) }];
  });
}

/** This function gives the text of the path of a call, for example `git.clone`, or an empty text. */
export function callPath(doc: unknown): string {
  return isEnvelope(doc) && Array.isArray(doc.type) && doc.type[0] === "procedure" ? doc.type.slice(1).join(".") : "";
}

/** The options of `workflowGraph`. */
export interface WorkflowGraphOptions {
  /**
   * True: each output of a job and of the workflow is a node. Each value that moves through an output has two data
   * edges. One goes from the step that the output reads to the output. One goes from the output to each reader. The
   * default is false.
   */
  readonly outputs?: boolean;
}

/**
 * This function gives the graph of a workflow from its document. The data edges come from the references of the
 * expressions. Thus the graph shows each value that moves from a step or a job to another.
 *
 * @param doc - The workflow document.
 * @param options - The options. The option `outputs` adds a node for each output.
 * @returns The nodes, the edges, and the layers of the jobs.
 */
export function workflowGraph(doc: unknown, options: WorkflowGraphOptions = {}): WorkflowGraph {
  const nodes: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];
  if (!isEnvelope(doc) || !isRecord(doc.value)) return { nodes, edges, layers: [] };
  const value = doc.value;
  const jobs = recordOr(value["jobs"]);
  const jobGraph = new Map<string, { edges: { to: string; lazy: boolean }[] }>();
  const groups = groupOfJobs(doc);
  // The output nodes, known before the jobs, because a step can read an output of a job that comes later in the map.
  const outputNodes = new Set<string>();
  if (options.outputs === true) {
    for (const [id, job] of Object.entries(jobs)) for (const name of Object.keys(recordOr(isEnvelope(job) ? recordOr(job.value)["outputs"] : undefined))) outputNodes.add(`output:${id}:${name}`);
  }
  const sourceOf = (path: readonly unknown[], stepIds: ReadonlyMap<string, string>): string | undefined => {
    const [first, name, key, field, output] = path;
    if (first !== "names" || typeof key !== "string") return undefined;
    if (name === "steps") return stepIds.get(key);
    if ((name === "needs" || name === "jobs") && Object.hasOwn(jobs, key)) {
      const node = `output:${key}:${String(output)}`;
      return field === "outputs" && typeof output === "string" && outputNodes.has(node) ? node : name === "needs" ? `job:${key}` : undefined;
    }
    return undefined;
  };
  listOr(value["triggers"]).forEach((trigger, index) => {
    const kind = isEnvelope(trigger) && Array.isArray(trigger.type) ? String(trigger.type[1]) : "trigger";
    const data = isEnvelope(trigger) ? recordOr(trigger.value) : {};
    const detail = typeof data["event"] === "string" ? data["event"] : typeof data["cron"] === "string" ? data["cron"] : typeof data["from"] === "string" ? data["from"] : "";
    nodes.push({ id: `trigger:${triggerIdOf(trigger, index)}`, kind: "trigger", label: detail === "" ? kind : `${kind}: ${detail}`, at: ["value", "triggers", index] });
  });
  for (const [id, job] of Object.entries(jobs)) {
    const j = isEnvelope(job) ? recordOr(job.value) : {};
    const needs = listOr(j["needs"]).filter((need): need is string => typeof need === "string" && Object.hasOwn(jobs, need));
    jobGraph.set(id, { edges: needs.map((to) => ({ to, lazy: false })) });
    const group = groups.get(id);
    nodes.push({ id: `job:${id}`, kind: "job", ...(group === undefined ? {} : { group: group.id }), label: labelOf(j, id), at: ["value", "jobs", id] });
    for (const need of needs) edges.push({ from: `job:${need}`, to: `job:${id}`, kind: "needs" });
    if (needs.length === 0) listOr(value["triggers"]).forEach((trigger, index) => edges.push({ from: `trigger:${triggerIdOf(trigger, index)}`, to: `job:${id}`, kind: "start" }));
    const stepIds = new Map<string, string>();
    let previous: string | undefined;
    listOr(j["steps"]).forEach((step, index) => {
      const s = isEnvelope(step) ? recordOr(step.value) : {};
      const node = `step:${id}:${index}`;
      const path = callPath(s["do"]);
      nodes.push({ id: node, kind: "step", job: id, label: labelOf(s, typeof s["id"] === "string" ? s["id"] : path || `step ${index + 1}`), at: ["value", "jobs", id, "value", "steps", index] });
      edges.push({ from: previous ?? `job:${id}`, to: node, kind: "next" });
      previous = node;
      const seen = new Set<string>();
      for (const ref of refsIn(step, [])) {
        const from = sourceOf(ref.path, stepIds);
        if (from !== undefined && !seen.has(from)) {
          seen.add(from);
          edges.push({ from, to: node, kind: "data" });
        }
      }
      if (typeof s["id"] === "string") stepIds.set(s["id"], node);
    });
    if (options.outputs === true) {
      for (const [name, expr] of Object.entries(recordOr(j["outputs"]))) {
        const node = `output:${id}:${name}`;
        nodes.push({ id: node, kind: "output", job: id, label: name, at: ["value", "jobs", id, "value", "outputs", name] });
        const froms = new Set(refsIn(expr, []).flatMap((ref) => sourceOf(ref.path, stepIds) ?? []));
        for (const from of froms.size === 0 ? [`job:${id}`] : froms) edges.push({ from, to: node, kind: "data" });
      }
    }
  }
  if (options.outputs === true) {
    for (const [name, expr] of Object.entries(recordOr(value["outputs"]))) {
      const node = `output:${name}`;
      nodes.push({ id: node, kind: "output", label: name, at: ["value", "outputs", name] });
      for (const from of new Set(refsIn(expr, []).flatMap((ref) => sourceOf(ref.path, new Map()) ?? []))) edges.push({ from, to: node, kind: "data" });
    }
  }
  const layers = nodeLayers(jobGraph as NodeGraph<string>);
  return { nodes, edges, layers };
}
