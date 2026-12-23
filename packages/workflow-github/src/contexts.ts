import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { type Catalog, type OutputChoice, type RefChoice, type WorkflowIssue, getIn, outputChoices, refChoices, setIn } from "@mark1russell7/workflow";
import { parseExpression, splitText } from "./expression.ts";
import { GITHUB_CONTEXT_CHOICES } from "./language.ts";

/**
 * The places of the contexts of GitHub, and the outputs of a GitHub step.
 *
 * GitHub gives each context only at some keys of a workflow. The table of contexts is data, from the page "Contexts
 * reference" of the GitHub documentation. A step of GitHub gives `outputs`, `outcome` and `conclusion`. A `run` step
 * writes its outputs to the file `GITHUB_OUTPUT`.
 */

type Key = string | number;
type Rec = Record<string, unknown>;

/** The contexts and the special functions that an expression can use at one key of a workflow. */
export interface ContextRule {
  readonly contexts: readonly string[];
  readonly functions: readonly string[];
}

const rule = (contexts: string, functions = ""): ContextRule => ({
  contexts: contexts.split(", "),
  functions: functions === "" ? [] : functions.split(", "),
});

const STATUS = "always, cancelled, success, failure";
const STEP = "github, needs, strategy, matrix, job, runner, env, vars, secrets, steps, inputs";
const JOB = "github, needs, strategy, matrix, vars, inputs";

/**
 * The table of contexts of GitHub: for each key of a workflow, the contexts and the special functions that its
 * expressions can use. A context is available only at the keys that give it. A special function is available only at
 * the keys that give it. Each other function is available at each key. The source is the section "Context availability"
 * of https://docs.github.com/en/actions/reference/workflows-and-actions/contexts, read on 2026-12-07.
 */
export const GITHUB_CONTEXT_TABLE: Readonly<Record<string, ContextRule>> = {
  "run-name": rule("github, inputs, vars"),
  concurrency: rule("github, inputs, vars"),
  env: rule("github, secrets, inputs, vars"),
  "jobs.<job_id>.concurrency": rule(JOB),
  "jobs.<job_id>.container": rule(JOB),
  "jobs.<job_id>.container.credentials": rule("github, needs, strategy, matrix, env, vars, secrets, inputs"),
  "jobs.<job_id>.container.env.<env_id>": rule("github, needs, strategy, matrix, job, runner, env, vars, secrets, inputs"),
  "jobs.<job_id>.container.image": rule(JOB),
  "jobs.<job_id>.continue-on-error": rule(JOB),
  "jobs.<job_id>.defaults.run": rule("github, needs, strategy, matrix, env, vars, inputs"),
  "jobs.<job_id>.env": rule("github, needs, strategy, matrix, vars, secrets, inputs"),
  "jobs.<job_id>.environment": rule(JOB),
  "jobs.<job_id>.environment.url": rule("github, needs, strategy, matrix, job, runner, env, vars, steps, inputs"),
  "jobs.<job_id>.if": rule("github, needs, vars, inputs", STATUS),
  "jobs.<job_id>.name": rule(JOB),
  "jobs.<job_id>.outputs.<output_id>": rule(STEP),
  "jobs.<job_id>.runs-on": rule(JOB),
  "jobs.<job_id>.secrets.<secret_id>": rule("github, needs, strategy, matrix, secrets, inputs, vars"),
  "jobs.<job_id>.services": rule(JOB),
  "jobs.<job_id>.services.<service_id>.credentials": rule("github, needs, strategy, matrix, env, vars, secrets, inputs"),
  "jobs.<job_id>.services.<service_id>.env.<env_id>": rule("github, needs, strategy, matrix, job, runner, env, vars, secrets, inputs"),
  "jobs.<job_id>.steps.continue-on-error": rule(STEP, "hashFiles"),
  "jobs.<job_id>.steps.env": rule(STEP, "hashFiles"),
  "jobs.<job_id>.steps.if": rule("github, needs, strategy, matrix, job, runner, env, vars, steps, inputs", `${STATUS}, hashFiles`),
  "jobs.<job_id>.steps.name": rule(STEP, "hashFiles"),
  "jobs.<job_id>.steps.run": rule(STEP, "hashFiles"),
  "jobs.<job_id>.steps.timeout-minutes": rule(STEP, "hashFiles"),
  "jobs.<job_id>.steps.with": rule(STEP, "hashFiles"),
  "jobs.<job_id>.steps.working-directory": rule(STEP, "hashFiles"),
  "jobs.<job_id>.strategy": rule("github, needs, vars, inputs"),
  "jobs.<job_id>.timeout-minutes": rule(JOB),
  "jobs.<job_id>.with.<input_id>": rule(JOB),
  "on.workflow_call.inputs.<inputs_id>.default": rule("github, inputs, vars"),
  "on.workflow_call.outputs.<output_id>.value": rule("github, jobs, vars, inputs"),
};

/** The special functions: a function that the table names is available only at the keys that give it. */
const SPECIAL: ReadonlySet<string> = new Set(Object.values(GITHUB_CONTEXT_TABLE).flatMap((row) => row.functions));

/** One place of an expression: its JSON path, its key in the table, its value, and its job and step. */
interface Place {
  readonly at: readonly Key[];
  readonly key: string;
  readonly value: unknown;
  readonly job?: string;
}

/** One read of an expression: a context with its reference path, or a special function. */
type Read = { readonly at: readonly Key[]; readonly context: string; readonly path: readonly unknown[] } | { readonly at: readonly Key[]; readonly fn: string };

const rec = (value: unknown): Rec => (isRecord(value) ? (value as Rec) : {});
const githubLayer = (value: Rec): Rec => rec(rec(value["layers"])["github"]);

/** This function gives each place of an expression in a workflow, with its key in the table of contexts. */
function contextPlaces(doc: unknown): Place[] {
  const places: Place[] = [];
  const add = (at: readonly Key[], key: string, value: unknown, job?: string): void => {
    if (value !== undefined) places.push(job === undefined ? { at, key, value } : { at, key, value, job });
  };
  const each = (at: readonly Key[], key: string, map: unknown, job?: string): void => {
    for (const [name, value] of Object.entries(rec(map))) add([...at, name], key, value, job);
  };
  if (!isEnvelope(doc) || doc.type !== "workflow") return places;
  const w = rec(doc.value);
  const gh = githubLayer(w);
  const lat: Key[] = ["value", "layers", "github"];
  each(["value", "env"], "env", w["env"]);
  add([...lat, "env"], "env", gh["env"]);
  each(["value", "outputs"], "on.workflow_call.outputs.<output_id>.value", w["outputs"]);
  for (const [name, def] of Object.entries(rec(w["inputs"]))) add(["value", "inputs", name, "default"], "on.workflow_call.inputs.<inputs_id>.default", rec(def)["default"]);
  const keys = rec(gh["keys"]);
  add([...lat, "keys", "run-name"], "run-name", keys["run-name"]);
  add([...lat, "keys", "concurrency"], "concurrency", keys["concurrency"]);
  for (const [id, job] of Object.entries(rec(w["jobs"]))) {
    if (!isEnvelope(job)) continue;
    const j = rec(job.value);
    const jat: Key[] = ["value", "jobs", id, "value"];
    const jg = githubLayer(j);
    const jl: Key[] = [...jat, "layers", "github"];
    const J = "jobs.<job_id>.";
    const S = `${J}steps.`;
    add([...jat, "if"], `${J}if`, j["if"], id);
    add([...jat, "name"], `${J}name`, j["name"], id);
    add([...jl, "name"], `${J}name`, jg["name"], id);
    each([...jat, "env"], `${J}env`, j["env"], id);
    add([...jl, "env"], `${J}env`, jg["env"], id);
    add([...jat, "matrix"], `${J}strategy`, j["matrix"], id);
    add([...jl, "strategy"], `${J}strategy`, jg["strategy"], id);
    add([...jl, "strategyRaw"], `${J}strategy`, jg["strategyRaw"], id);
    each([...jat, "outputs"], `${J}outputs.<output_id>`, j["outputs"], id);
    add([...jl, "outputs"], `${J}outputs.<output_id>`, jg["outputs"], id);
    add([...jl, "timeout"], `${J}timeout-minutes`, jg["timeout"], id);
    add([...jl, "with"], `${J}with.<input_id>`, jg["with"], id);
    add([...jl, "secrets"], `${J}secrets.<secret_id>`, jg["secrets"], id);
    for (const [name, value] of Object.entries(rec(jg["keys"]))) {
      const at: Key[] = [...jl, "keys", name];
      const parts = (map: unknown, rules: Readonly<Record<string, string>>, rest: string): void => {
        for (const [part, item] of Object.entries(rec(map))) {
          if (part === "env") each([...at, part], rules["env"] ?? rest, item, id);
          else add([...at, part], rules[part] ?? rest, item, id);
        }
      };
      if (name === "runs-on" || name === "concurrency" || name === "continue-on-error") add(at, `${J}${name}`, value, id);
      else if (name === "defaults") add([...at, "run"], `${J}defaults.run`, rec(value)["run"], id);
      else if (name === "environment" && isRecord(value)) parts(value, { url: `${J}environment.url` }, `${J}environment`);
      else if (name === "environment") add(at, `${J}environment`, value, id);
      else if (name === "container" && isRecord(value)) parts(value, { credentials: `${J}container.credentials`, env: `${J}container.env.<env_id>`, image: `${J}container.image` }, `${J}container`);
      else if (name === "container") add(at, `${J}container`, value, id);
      else if (name === "services") {
        for (const [service, config] of Object.entries(rec(value))) {
          const sat: Key[] = [...at, service];
          if (!isRecord(config)) add(sat, `${J}services`, config, id);
          for (const [part, item] of Object.entries(rec(config))) {
            if (part === "credentials") add([...sat, part], `${J}services.<service_id>.credentials`, item, id);
            else if (part === "env") each([...sat, part], `${J}services.<service_id>.env.<env_id>`, item, id);
            else add([...sat, part], `${J}services`, item, id);
          }
        }
      }
    }
    const steps = Array.isArray(j["steps"]) ? (j["steps"] as unknown[]) : [];
    steps.forEach((step, index) => {
      if (!isEnvelope(step)) return;
      const s = rec(step.value);
      const sat: Key[] = [...jat, "steps", index, "value"];
      const sg = githubLayer(s);
      const sl: Key[] = [...sat, "layers", "github"];
      add([...sat, "if"], `${S}if`, s["if"], id);
      add([...sat, "name"], `${S}name`, s["name"], id);
      add([...sl, "name"], `${S}name`, sg["name"], id);
      each([...sat, "env"], `${S}env`, s["env"], id);
      add([...sl, "env"], `${S}env`, sg["env"], id);
      add([...sl, "continue"], `${S}continue-on-error`, sg["continue"], id);
      add([...sl, "timeout"], `${S}timeout-minutes`, sg["timeout"], id);
      add([...sl, "with"], `${S}with`, sg["with"], id);
      const call = s["do"];
      const kind = isEnvelope(call) && Array.isArray(call.type) ? call.type.join(".") : "";
      const cv = isEnvelope(call) ? rec(call.value) : {};
      const dat: Key[] = [...sat, "do", "value"];
      if (kind === "github.run") {
        add([...dat, "script"], `${S}run`, cv["script"], id);
        add([...dat, "cwd"], `${S}working-directory`, cv["cwd"], id);
      } else if (kind === "github.action") each([...dat, "with"], `${S}with`, cv["with"], id);
      else if (kind === "github.workflow") {
        each([...dat, "with"], `${J}with.<input_id>`, cv["with"], id);
        each([...dat, "secrets"], `${J}secrets.<secret_id>`, cv["secrets"], id);
      } else if (isEnvelope(call)) add([...sat, "do", "value"], `${S}with`, call.value, id);
    });
  }
  return places;
}

/** This function gives the reads of a value: each context, with its reference path, and each special function. */
function readsIn(value: unknown, at: readonly Key[], out: Read[] = []): Read[] {
  if (typeof value === "string") {
    if (!value.includes("${{")) return out;
    for (const part of splitText(value) ?? []) {
      if (!("source" in part)) continue;
      const result = parseExpression(part.source);
      if (result.ok) readsIn(result.doc, at, out);
    }
  } else if (Array.isArray(value)) value.forEach((item, index) => readsIn(item, [...at, index], out));
  else if (isRecord(value)) {
    const record = value as Rec;
    if (record["type"] === "ref" && Array.isArray(record["value"])) {
      const path = record["value"] as unknown[];
      if (path[0] === "names" && typeof path[1] === "string") out.push({ at, context: path[1].toLowerCase(), path });
      return out;
    }
    if (record["type"] === "secret") {
      out.push({ at, context: "secrets", path: ["names", "secrets", record["value"]] });
      return out;
    }
    if (isEnvelope(value)) {
      const type = value.type;
      if (Array.isArray(type) && type[0] === "ops" && typeof type[1] === "string" && SPECIAL.has(type[1])) out.push({ at, fn: type[1] });
      readsIn(value.value, [...at, "value"], out);
      return out;
    }
    for (const [key, item] of Object.entries(record)) readsIn(item, [...at, key], out);
  }
  return out;
}

/** The names of the outputs that a script writes to `GITHUB_OUTPUT`. `open` tells that the script can write other names. */
export interface ScriptOutputs {
  readonly names: ReadonlySet<string>;
  readonly open: boolean;
}

/** A line that writes fixed text: `echo`, `printf`, a quoted text in PowerShell, or a PowerShell command that adds content. */
const FIXED_WRITE = /^\s*(?:\{\s*)?(?:echo\b|printf\b|["']|Write-Output\b|Add-Content\b)/i;
/** A name before `=` or `<<` in a line: the name of an output. */
const OUTPUT_NAME = /(?:^|[\s"'(;])([A-Za-z_][A-Za-z0-9_-]*)(?:=|<<)/g;
/** A computed name: a variable before `=` or `<<`. */
const COMPUTED_NAME = /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?(?:=|<<)/;
/** The old command of an output. */
const SET_OUTPUT = /::set-output name=([A-Za-z0-9_-]+)::/g;

/**
 * This function finds the outputs that a script writes to the file `GITHUB_OUTPUT`. The result is `open` for a write
 * with a computed name, a write of a command output or an expression in the script. It is also `open` for a value that is
 * not a text. A program of a script can write to `GITHUB_OUTPUT`, thus a script with no write is also `open`.
 *
 * @param script - The script: a text, or a template of texts and expressions.
 * @returns The names, and `open`.
 */
export function scriptOutputs(script: unknown): ScriptOutputs {
  const names = new Set<string>();
  const parts = isEnvelope(script) && script.type === "template" && Array.isArray(script.value) ? (script.value as unknown[]) : [script];
  if (!parts.every((part) => typeof part === "string" || isEnvelope(part))) return { names, open: true };
  // An expression becomes a variable, thus a computed name is open.
  const text = parts.map((part) => (typeof part === "string" ? part : "$EXPRESSION")).join("");
  let seen = false;
  let open = false;
  for (const line of text.split("\n")) {
    for (const match of line.matchAll(SET_OUTPUT)) {
      names.add(match[1] as string);
      seen = true;
    }
    if (!line.includes("GITHUB_OUTPUT")) continue;
    seen = true;
    const found = [...line.matchAll(OUTPUT_NAME)].map((match) => match[1] as string).filter((name) => name !== "GITHUB_OUTPUT");
    if (!FIXED_WRITE.test(line) || COMPUTED_NAME.test(line) || found.length === 0) open = true;
    for (const name of found) names.add(name);
  }
  return { names, open: open || !seen };
}

/** The fields of the value of a GitHub step. */
const STEP_FIELDS: ReadonlySet<string> = new Set(["outputs", "outcome", "conclusion"]);

/**
 * This function checks the contexts of each expression against the table of contexts of GitHub. It also checks each
 * read of a GitHub step against the value of the step.
 *
 * - A context that the key of an expression does not give is the error `context-unavailable`.
 * - A special function that the key does not give is the error `function-unavailable`.
 * - A field of a GitHub step that is not `outputs`, `outcome` or `conclusion` is the error `step-field`.
 * - An output that a `run` step does not write is the warning `step-output-unknown`. The check knows only fixed writes.
 *
 * @param doc - The workflow document.
 * @returns The problems.
 */
export function githubContextIssues(doc: unknown): WorkflowIssue[] {
  const issues: WorkflowIssue[] = [];
  const stepsOf = new Map<string, Map<string, { kind: string; script: unknown }>>();
  const jobs = isEnvelope(doc) ? rec(rec(doc.value)["jobs"]) : {};
  for (const [id, job] of Object.entries(jobs)) {
    const byId = new Map<string, { kind: string; script: unknown }>();
    const steps = isEnvelope(job) ? rec(job.value)["steps"] : undefined;
    for (const step of Array.isArray(steps) ? steps : []) {
      const s = isEnvelope(step) ? rec(step.value) : {};
      const call = s["do"];
      if (typeof s["id"] !== "string" || !isEnvelope(call)) continue;
      byId.set(s["id"].toLowerCase(), { kind: Array.isArray(call.type) ? call.type.join(".") : String(call.type), script: rec(call.value)["script"] });
    }
    stepsOf.set(id, byId);
  }
  for (const place of contextPlaces(doc)) {
    const row = GITHUB_CONTEXT_TABLE[place.key];
    for (const read of readsIn(place.value, place.at)) {
      if ("fn" in read) {
        if (row !== undefined && !row.functions.includes(read.fn)) {
          const where = read.fn === "hashFiles" ? "the keys of a step" : "the condition if of a job or of a step";
          issues.push({ level: "error", code: "function-unavailable", at: read.at, message: `GitHub gives the function ${read.fn}() only in ${where}. The key ${place.key} cannot call it.` });
        }
        continue;
      }
      if (row !== undefined && !row.contexts.includes(read.context)) {
        issues.push({ level: "error", code: "context-unavailable", at: read.at, message: `GitHub gives no context ${read.context} in ${place.key}. Here an expression can read: ${row.contexts.join(", ")}.` });
        continue;
      }
      const [, name, id, field, output] = read.path;
      if (read.context !== "steps" || place.job === undefined || typeof id !== "string" || typeof field !== "string") continue;
      const step = stepsOf.get(place.job)?.get(id.toLowerCase());
      if (name !== "steps" || step === undefined || !step.kind.startsWith("github.")) continue;
      if (!STEP_FIELDS.has(field.toLowerCase())) {
        issues.push({ level: "error", code: "step-field", at: read.at, message: `A step of GitHub gives outputs, outcome and conclusion. The step ${id} has no field ${field}.` });
        continue;
      }
      if (field.toLowerCase() !== "outputs" || typeof output !== "string" || step.kind !== "github.run") continue;
      const written = scriptOutputs(step.script);
      if (written.open || [...written.names].some((own) => own.toLowerCase() === output.toLowerCase())) continue;
      const list = written.names.size > 0 ? `It writes ${[...written.names].join(", ")}` : "It writes no output";
      issues.push({ level: "warning", code: "step-output-unknown", at: read.at, message: `The script of the step ${id} writes no output ${output} to GITHUB_OUTPUT. ${list}.` });
    }
  }
  return issues;
}

/**
 * This function gives the key of the table of contexts for a JSON path of a workflow, or undefined. The path can name
 * an empty place, for example a condition that a person adds. The longest place that holds the path gives the key.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of an expression.
 * @returns The key, for example `jobs.<job_id>.if`.
 */
export function contextKeyAt(doc: unknown, at: readonly (string | number)[]): string | undefined {
  // A text at an empty place makes the place exist, so the place map finds its key.
  const probe = getIn(doc, at) === undefined ? setIn(doc, at, "") : doc;
  let found: Place | undefined;
  for (const place of contextPlaces(probe)) {
    const holds = place.at.length <= at.length && place.at.every((key, index) => key === at[index]);
    if (holds && (found === undefined || place.at.length > found.at.length)) found = place;
  }
  return found?.key;
}

/**
 * This function gives the values that an expression at a JSON path of a GitHub workflow can read. These are the
 * choices of `refChoices` with the contexts of GitHub. At a key of the table, only the contexts of its row stay.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param catalog - The catalog of procedures, for the output type of each step.
 * @returns The choices, in groups.
 */
export function githubChoicesAt(doc: unknown, at: readonly (string | number)[], catalog?: Catalog): RefChoice[] {
  return inContexts(doc, at, refChoices(doc, at, GITHUB_CONTEXT_CHOICES, catalog));
}

/** This function keeps the choices of the contexts that GitHub gives at a JSON path. A path that is not in the table keeps each choice. */
function inContexts<T extends RefChoice>(doc: unknown, at: readonly (string | number)[], choices: readonly T[]): T[] {
  const key = contextKeyAt(doc, at);
  const row = key === undefined ? undefined : GITHUB_CONTEXT_TABLE[key];
  return row === undefined ? [...choices] : choices.filter((choice) => row.contexts.includes(choice.group));
}

/**
 * This function gives the values of the other jobs for an expression at a JSON path of a GitHub workflow. Each value has
 * the edits that bring it into scope. These are the choices of `outputChoices` in the contexts of the path.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @returns The choices, by job.
 */
export function githubOutputChoicesAt(doc: unknown, at: readonly (string | number)[]): OutputChoice[] {
  return inContexts(doc, at, outputChoices(doc, at));
}
