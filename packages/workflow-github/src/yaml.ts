import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { Document, isAlias, isCollection, isScalar, isSeq, parseDocument, visit } from "yaml";
import { parseExpression, printExpression, splitText } from "./expression.ts";

/** The name of the format of the layer of the add-on. */
export const GITHUB_LAYER = "github/1";

/** A problem of an import, at the path of its value in the YAML. */
export interface ImportIssue {
  readonly level: "error" | "warning";
  readonly at: readonly (string | number)[];
  readonly message: string;
}

/** The result of `fromGitHub`: the workflow document, and the problems of the import. */
export interface ImportResult {
  /** `false` when the text is not a workflow. Then the document is absent. */
  readonly ok: boolean;
  readonly doc?: { readonly type: "workflow"; readonly value: Record<string, unknown> };
  readonly issues: readonly ImportIssue[];
}

/** The options of `fromGitHub`. */
export interface ImportOptions {
  /** The name of the file. A workflow without a name gets it. */
  readonly file?: string;
  /** The id of the workspace of the workflow. The default is `default`. */
  readonly workspace?: string;
}

type Rec = Record<string, unknown>;
type Path = readonly (string | number)[];

/** The kernel test of a record, with a type that the import can change. */
const isPlain = (value: unknown): value is Rec => isRecord(value);

const defined = (record: Rec): Rec => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
const nonEmpty = (record: Rec): Rec | undefined => (Object.keys(record).length > 0 ? record : undefined);

/** This function tells if two JSON values are equal. The order of the keys of a record does not count. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  if (isPlain(a) && isPlain(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
  }
  return Number.isNaN(a) && Number.isNaN(b);
}

// === Texts with expressions ===

/** The import state: the problems and the source texts of the expressions. */
interface In {
  readonly issues: ImportIssue[];
  /** The source text of each value with an expression, by the canonical JSON of its document, in the order of the file. */
  readonly texts: Record<string, string[]>;
}

/** The value of a text of GitHub: a text, or the document of its expressions, and the problems of the read. */
export interface TextValue {
  readonly value: unknown;
  readonly problems: readonly string[];
}

/**
 * This function reads a text value of GitHub. A text without `${{` stays a text, unless it is a condition. A text that
 * is one expression gives its document. Another text with expressions gives a `template`. A text with a bad expression
 * stays a text, with a problem.
 *
 * @param text - The text.
 * @param condition - `true` for the text of `if`, which is an expression without `${{ }}`.
 * @returns The value and the problems.
 */
export function readText(text: string, condition = false): TextValue {
  const problems: string[] = [];
  const value = textValueOf(text, condition, problems);
  return { value: value === undefined ? text : value, problems };
}

/** This function gives the document of a text, or `undefined` when the text stays a text. */
function textValueOf(text: string, condition: boolean, problems: string[]): unknown {
  const parts = splitText(text);
  if (parts === undefined) {
    problems.push("An expression has no end }}. The value stays a text.");
    return undefined;
  }
  const read = (source: string, offset: number): unknown => {
    const result = parseExpression(source);
    if (result.ok) return result.doc;
    problems.push(`At ${offset + result.issue.offset}: ${result.issue.message} The value stays a text.`);
    return undefined;
  };
  let doc: unknown;
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only !== undefined && "source" in only) doc = read(only.source, only.offset);
  else if (parts.every((part) => "text" in part)) {
    if (!condition) return undefined;
    doc = read(text, 0);
  } else {
    const value: unknown[] = [];
    for (const part of parts) {
      if ("text" in part) value.push(part.text);
      else {
        const expr = read(part.source, part.offset);
        if (expr === undefined) return undefined;
        value.push(expr);
      }
    }
    doc = { type: "template", value };
  }
  return doc;
}

/** This function reads a YAML text value of a file, and keeps its source text for the export. */
function textDoc(state: In, text: string, condition: boolean, at: Path): unknown {
  const problems: string[] = [];
  const doc = textValueOf(text, condition, problems);
  for (const message of problems) state.issues.push({ level: "warning", at, message });
  if (doc === undefined) return text;
  (state.texts[JSON.stringify(doc)] ??= []).push(text);
  return doc;
}

const termOf = (state: In, value: unknown, at: Path, condition = false): unknown => (typeof value === "string" ? textDoc(state, value, condition, at) : value);
const termsOf = (state: In, record: Rec, at: Path): Rec => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, termOf(state, value, [...at, key])]));

/** The export state: the source texts, and the number of the texts that the export used for each document. */
interface Out {
  readonly texts: Readonly<Record<string, readonly string[]>>;
  readonly used: Record<string, number>;
}

/** This function writes a document as a YAML value: the source text when the document did not change, else new text. */
function plainOf(state: Out, value: unknown, condition = false): unknown {
  if (!isEnvelope(value)) return value;
  const key = JSON.stringify(value);
  const texts = state.texts[key];
  if (texts !== undefined && texts.length > 0) {
    const index = state.used[key] ?? 0;
    state.used[key] = index + 1;
    return texts[Math.min(index, texts.length - 1)];
  }
  if (value.type === "template" && Array.isArray(value.value)) {
    return value.value.map((part) => (typeof part === "string" ? part : `\${{ ${printExpression(part)} }}`)).join("");
  }
  const text = printExpression(value);
  return condition && !text.startsWith("!") ? text : `\${{ ${text} }}`;
}

const plainsOf = (state: Out, record: unknown): Rec | undefined =>
  isPlain(record) ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key, plainOf(state, value)])) : undefined;

// === Minutes ===

/** This function gives the seconds of a count of minutes when the conversion back is exact. */
function secondsOf(minutes: unknown): number | undefined {
  return typeof minutes === "number" && Number.isFinite(minutes) && (minutes * 60) / 60 === minutes ? minutes * 60 : undefined;
}

// === Import ===

function layerOf(record: Rec): Rec | undefined {
  const github = nonEmpty(defined(record));
  return github === undefined ? undefined : { github };
}

function stepOf(state: In, step: unknown, at: Path): unknown {
  if (!isPlain(step)) {
    state.issues.push({ level: "warning", at, message: "A step is not a map. The layer keeps it." });
    return { type: "step", value: { do: { type: ["github", "run"], value: {} }, layers: { github: { raw: step } } } };
  }
  const { id, name, if: condition, uses, with: inputs, run, shell, "working-directory": cwd, env, "continue-on-error": goOn, "timeout-minutes": minutes, ...rest } = step;
  const gh: Rec = {};
  let call: unknown;
  if (uses !== undefined) {
    if (shell !== undefined) rest["shell"] = shell;
    if (cwd !== undefined) rest["working-directory"] = cwd;
    if (run !== undefined) rest["run"] = run;
    if (typeof uses !== "string") gh["uses"] = uses;
    if (inputs !== undefined && !isPlain(inputs)) gh["with"] = inputs;
    call = {
      type: ["github", "action"],
      value: defined({ uses: typeof uses === "string" ? uses : undefined, with: isPlain(inputs) ? termsOf(state, inputs, [...at, "with"]) : undefined }),
    };
  } else {
    if (inputs !== undefined) rest["with"] = inputs;
    if (run === undefined) gh["noRun"] = true;
    call = {
      type: ["github", "run"],
      value: defined({
        script: run === undefined ? undefined : termOf(state, run, [...at, "run"]),
        shell: shell === undefined ? undefined : termOf(state, shell, [...at, "shell"]),
        cwd: cwd === undefined ? undefined : termOf(state, cwd, [...at, "working-directory"]),
      }),
    };
  }
  if (id !== undefined && typeof id !== "string") gh["id"] = id;
  if (name !== undefined && typeof name !== "string") gh["name"] = name;
  if (env !== undefined && !isPlain(env)) gh["env"] = env;
  if (goOn !== undefined && typeof goOn !== "boolean") gh["continue"] = goOn;
  const timeout = secondsOf(minutes);
  if (minutes !== undefined && timeout === undefined) gh["timeout"] = minutes;
  gh["keys"] = nonEmpty(rest);
  return {
    type: "step",
    value: defined({
      id: typeof id === "string" ? id : undefined,
      name: typeof name === "string" ? name : undefined,
      if: condition === undefined ? undefined : termOf(state, condition, [...at, "if"], true),
      do: call,
      env: isPlain(env) ? termsOf(state, env, [...at, "env"]) : undefined,
      continue: typeof goOn === "boolean" ? goOn : undefined,
      timeout,
      layers: layerOf(gh),
    }),
  };
}

function matrixOf(state: In, matrix: unknown, parallel: unknown, at: Path): { doc: unknown; parallelUsed: boolean } {
  if (!isPlain(matrix)) return { doc: termOf(state, matrix, at), parallelUsed: false };
  const { include, exclude, ...axes } = matrix;
  const whole = typeof parallel === "number" && Number.isInteger(parallel) && parallel >= 1;
  return {
    doc: {
      type: "matrix",
      value: defined({
        axes: termsOf(state, axes, at),
        include: include === undefined ? undefined : termOf(state, include, [...at, "include"]),
        exclude: exclude === undefined ? undefined : termOf(state, exclude, [...at, "exclude"]),
        parallel: whole ? parallel : undefined,
      }),
    },
    parallelUsed: whole,
  };
}

function jobOf(state: In, job: unknown, at: Path): unknown {
  if (!isPlain(job)) {
    state.issues.push({ level: "warning", at, message: "A job is not a map. The layer keeps it." });
    return { type: "job", value: { steps: [], layers: { github: { raw: job } } } };
  }
  const { name, needs, if: condition, env, outputs, "timeout-minutes": minutes, strategy, steps, uses, with: inputs, secrets, ...rest } = job;
  const gh: Rec = {};
  let stepDocs: unknown[];
  if (Array.isArray(steps)) {
    if (uses !== undefined) rest["uses"] = uses;
    if (inputs !== undefined) rest["with"] = inputs;
    if (secrets !== undefined) rest["secrets"] = secrets;
    stepDocs = steps.map((step, index) => stepOf(state, step, [...at, "steps", index]));
  } else if (typeof uses === "string") {
    gh["reusable"] = true;
    if (steps !== undefined) gh["steps"] = steps;
    if (inputs !== undefined && !isPlain(inputs)) gh["with"] = inputs;
    if (secrets !== undefined && secrets !== "inherit" && !isPlain(secrets)) gh["secrets"] = secrets;
    const call = {
      type: ["github", "workflow"],
      value: defined({
        uses,
        with: isPlain(inputs) ? termsOf(state, inputs, [...at, "with"]) : undefined,
        secrets: isPlain(secrets) ? termsOf(state, secrets, [...at, "secrets"]) : undefined,
        inherit: secrets === "inherit" ? true : undefined,
      }),
    };
    stepDocs = [{ type: "step", value: { do: call } }];
  } else {
    if (uses !== undefined) rest["uses"] = uses;
    if (inputs !== undefined) rest["with"] = inputs;
    if (secrets !== undefined) rest["secrets"] = secrets;
    if (steps !== undefined) gh["steps"] = steps;
    gh["noSteps"] = true;
    stepDocs = [];
  }
  let needList: string[] | undefined;
  if (typeof needs === "string") {
    needList = [needs];
    gh["needsText"] = true;
  } else if (Array.isArray(needs) && needs.every((need) => typeof need === "string")) needList = needs as string[];
  else if (needs !== undefined) gh["needs"] = needs;
  let matrix: unknown;
  if (strategy !== undefined) {
    if (isPlain(strategy)) {
      const { matrix: m, "max-parallel": parallel, ...others } = strategy;
      const strategyRest: Rec = { ...others };
      if (m !== undefined) {
        const read = matrixOf(state, m, parallel, [...at, "strategy", "matrix"]);
        matrix = read.doc;
        if (!read.parallelUsed && parallel !== undefined) strategyRest["max-parallel"] = parallel;
      } else if (parallel !== undefined) strategyRest["max-parallel"] = parallel;
      gh["strategy"] = strategyRest;
    } else gh["strategyRaw"] = strategy;
  }
  if (name !== undefined && typeof name !== "string") gh["name"] = name;
  if (env !== undefined && !isPlain(env)) gh["env"] = env;
  if (outputs !== undefined && !isPlain(outputs)) gh["outputs"] = outputs;
  const timeout = secondsOf(minutes);
  if (minutes !== undefined && timeout === undefined) gh["timeout"] = minutes;
  gh["keys"] = nonEmpty(rest);
  return {
    type: "job",
    value: defined({
      name: typeof name === "string" ? name : undefined,
      needs: needList,
      if: condition === undefined ? undefined : termOf(state, condition, [...at, "if"], true),
      matrix,
      env: isPlain(env) ? termsOf(state, env, [...at, "env"]) : undefined,
      steps: stepDocs,
      outputs: isPlain(outputs) ? termsOf(state, outputs, [...at, "outputs"]) : undefined,
      timeout,
      layers: layerOf(gh),
    }),
  };
}

const TRIGGER_KIND: Readonly<Record<string, string>> = { workflow_dispatch: "manual", workflow_call: "call", schedule: "schedule" };

interface Triggers {
  readonly triggers: unknown[];
  readonly inputs: Rec;
  secrets?: Rec;
  outputs?: Rec;
}

function addInputs(found: Triggers, kind: string, inputs: Rec, layer: Rec): void {
  for (const [name, def] of Object.entries(inputs)) {
    const known = found.inputs[name];
    if (known === undefined) found.inputs[name] = { ...(isPlain(def) ? def : { value: def }), on: [kind] };
    else if (isPlain(known) && isPlain(def) && sameJson({ ...known, on: undefined }, { ...def, on: undefined }) && Array.isArray(known["on"])) known["on"].push(kind);
    else ((layer["inputs"] ??= {}) as Rec)[name] = def;
  }
}

function triggersOf(state: In, on: unknown, gh: Rec): Triggers {
  const found: Triggers = { triggers: [], inputs: {} };
  let entries: [string, unknown][];
  if (typeof on === "string") {
    gh["on"] = "text";
    entries = [[on, undefined]];
  } else if (Array.isArray(on)) {
    gh["on"] = "list";
    entries = on.map((event) => [String(event), undefined]);
  } else if (isPlain(on)) entries = Object.entries(on);
  else {
    gh["on"] = on === undefined ? "none" : "raw";
    if (on !== undefined) gh["onRaw"] = on;
    entries = [];
  }
  for (const [event, config] of entries) {
    const at = ["on", event];
    const layer: Rec = { event };
    const kind = TRIGGER_KIND[event] ?? "event";
    if (kind === "schedule" && Array.isArray(config) && config.every((item) => isPlain(item) && typeof item["cron"] === "string")) {
      config.forEach((item, index) => {
        const { cron, ...more } = item as Rec;
        found.triggers.push({ type: ["trigger", "schedule"], value: defined({ cron, layers: layerOf({ event, index, keys: nonEmpty(more) }) }) });
      });
      if (config.length === 0) found.triggers.push({ type: ["trigger", "event"], value: { event, layers: { github: { event, config } } } });
      continue;
    }
    const value: Rec = {};
    if (config === null) layer["config"] = null;
    else if (isPlain(config)) {
      const rest: Rec = { ...config };
      if ((kind === "manual" || kind === "call") && isPlain(rest["inputs"]) && Object.keys(rest["inputs"]).length > 0) {
        addInputs(found, kind, rest["inputs"], layer);
        delete rest["inputs"];
      }
      if (kind === "call" && isPlain(rest["secrets"])) {
        found.secrets = rest["secrets"];
        delete rest["secrets"];
      }
      if (kind === "call" && isPlain(rest["outputs"]) && Object.values(rest["outputs"]).every((def) => isPlain(def) && "value" in def)) {
        const outputs: Rec = {};
        const meta: Rec = {};
        for (const [name, def] of Object.entries(rest["outputs"] as Record<string, Rec>)) {
          const { value: expr, ...more } = def;
          outputs[name] = termOf(state, expr, [...at, "outputs", name, "value"]);
          meta[name] = more;
        }
        found.outputs = outputs;
        layer["outputs"] = meta;
        delete rest["outputs"];
      }
      if (kind === "event" && Array.isArray(rest["types"]) && rest["types"].every((type) => typeof type === "string")) {
        value["types"] = rest["types"];
        delete rest["types"];
      }
      layer["config"] = rest;
    } else if (config !== undefined) layer["raw"] = config;
    if (kind === "event") value["event"] = event;
    found.triggers.push({ type: ["trigger", kind], value: { ...value, layers: { github: layer } } });
  }
  return found;
}

/**
 * This function reads the YAML of a GitHub workflow into a workflow document. It does not throw.
 *
 * - The parser is the `yaml` package. A text with anchors or aliases is refused.
 * - Each expression becomes a document, and the layer keeps its source text.
 * - Each key that the core does not model stays in the layer `github` of its workflow, job, step or trigger.
 * - The layer of the workflow keeps the source text, thus `toGitHub` changes only the edited values.
 *
 * @param text - The YAML text.
 * @param options - The name of the file and the workspace.
 * @returns The document and the problems.
 */
export function fromGitHub(text: string, options: ImportOptions = {}): ImportResult {
  const issues: ImportIssue[] = [];
  const parsed = parseDocument(text, { prettyErrors: false });
  for (const error of parsed.errors) issues.push({ level: "error", at: [], message: error.message });
  if (parsed.errors.length > 0) return { ok: false, issues };
  let shared = false;
  visit(parsed, (_key, node) => {
    if (isAlias(node) || (typeof node === "object" && node !== null && "anchor" in node && typeof node.anchor === "string" && node.anchor !== "")) {
      shared = true;
      return visit.BREAK;
    }
    return undefined;
  });
  if (shared) return { ok: false, issues: [{ level: "error", at: [], message: "The workflow has YAML anchors or aliases. Version 1 of the add-on does not read them." }] };
  const source = parsed.toJS() as unknown;
  if (!isPlain(source)) return { ok: false, issues: [{ level: "error", at: [], message: "A workflow is a map at the top." }] };
  const state: In = { issues, texts: {} };
  const { name, on, env, jobs, ...rest } = source;
  const gh: Rec = { format: GITHUB_LAYER };
  if (name === undefined) gh["unnamed"] = true;
  else if (typeof name !== "string") gh["name"] = name;
  const found = triggersOf(state, on, gh);
  const jobDocs: Rec = {};
  if (isPlain(jobs)) for (const [id, job] of Object.entries(jobs)) jobDocs[id] = jobOf(state, job, ["jobs", id]);
  else if (jobs !== undefined) gh["jobs"] = jobs;
  else gh["noJobs"] = true;
  if (env !== undefined && !isPlain(env)) gh["env"] = env;
  gh["keys"] = nonEmpty(rest);
  gh["texts"] = state.texts;
  gh["source"] = text;
  const value = defined({
    name: typeof name === "string" ? name : (options.file ?? "workflow"),
    workspace: options.workspace ?? "default",
    triggers: found.triggers,
    inputs: nonEmpty(found.inputs),
    secrets: found.secrets,
    env: isPlain(env) ? termsOf(state, env, ["env"]) : undefined,
    jobs: jobDocs,
    outputs: found.outputs,
    layers: { github: defined(gh) },
  });
  return { ok: true, doc: { type: "workflow", value }, issues };
}

// === Export ===

const githubOf = (value: unknown): Rec => {
  const layers = isPlain(value) ? value["layers"] : undefined;
  const github = isPlain(layers) ? layers["github"] : undefined;
  return isPlain(github) ? github : {};
};
const valueOf = (doc: unknown): Rec => (isEnvelope(doc) && isPlain(doc.value) ? doc.value : {});

function stepOut(state: Out, step: unknown): unknown {
  const value = valueOf(step);
  const gh = githubOf(value);
  if ("raw" in gh) return gh["raw"];
  const call = valueOf(value["do"]);
  const kind = isEnvelope(value["do"]) && Array.isArray(value["do"].type) ? value["do"].type[1] : undefined;
  const out: Rec = {};
  if (value["id"] !== undefined || gh["id"] !== undefined) out["id"] = value["id"] ?? gh["id"];
  if (value["name"] !== undefined || gh["name"] !== undefined) out["name"] = value["name"] ?? gh["name"];
  if (value["if"] !== undefined) out["if"] = plainOf(state, value["if"], true);
  if (kind === "action") {
    out["uses"] = call["uses"] ?? gh["uses"];
    const inputs = plainsOf(state, call["with"]) ?? gh["with"];
    if (inputs !== undefined) out["with"] = inputs;
  } else {
    if (call["script"] !== undefined) out["run"] = plainOf(state, call["script"]);
    if (call["shell"] !== undefined) out["shell"] = plainOf(state, call["shell"]);
    if (call["cwd"] !== undefined) out["working-directory"] = plainOf(state, call["cwd"]);
  }
  const env = plainsOf(state, value["env"]) ?? gh["env"];
  if (env !== undefined) out["env"] = env;
  if (value["continue"] !== undefined || gh["continue"] !== undefined) out["continue-on-error"] = value["continue"] ?? gh["continue"];
  if (typeof value["timeout"] === "number") out["timeout-minutes"] = value["timeout"] / 60;
  else if (gh["timeout"] !== undefined) out["timeout-minutes"] = gh["timeout"];
  return { ...out, ...(isPlain(gh["keys"]) ? gh["keys"] : {}) };
}

function matrixOut(state: Out, matrix: unknown): { matrix: unknown; parallel?: unknown } {
  if (!isEnvelope(matrix) || matrix.type !== "matrix") return { matrix: plainOf(state, matrix) };
  const value = valueOf(matrix);
  const out: Rec = { ...(plainsOf(state, value["axes"]) ?? {}) };
  if (value["include"] !== undefined) out["include"] = plainOf(state, value["include"]);
  if (value["exclude"] !== undefined) out["exclude"] = plainOf(state, value["exclude"]);
  return value["parallel"] === undefined ? { matrix: out } : { matrix: out, parallel: value["parallel"] };
}

function jobOut(state: Out, job: unknown): unknown {
  const value = valueOf(job);
  const gh = githubOf(value);
  if ("raw" in gh) return gh["raw"];
  const out: Rec = {};
  if (value["name"] !== undefined || gh["name"] !== undefined) out["name"] = value["name"] ?? gh["name"];
  if (Array.isArray(value["needs"])) out["needs"] = gh["needsText"] === true && value["needs"].length === 1 ? value["needs"][0] : value["needs"];
  else if (gh["needs"] !== undefined) out["needs"] = gh["needs"];
  if (value["if"] !== undefined) out["if"] = plainOf(state, value["if"], true);
  if (value["matrix"] !== undefined || isPlain(gh["strategy"])) {
    const strategy: Rec = { ...(isPlain(gh["strategy"]) ? gh["strategy"] : {}) };
    if (value["matrix"] !== undefined) {
      const read = matrixOut(state, value["matrix"]);
      strategy["matrix"] = read.matrix;
      if (read.parallel !== undefined) strategy["max-parallel"] = read.parallel;
    }
    out["strategy"] = strategy;
  } else if (gh["strategyRaw"] !== undefined) out["strategy"] = gh["strategyRaw"];
  const env = plainsOf(state, value["env"]) ?? gh["env"];
  if (env !== undefined) out["env"] = env;
  const steps = Array.isArray(value["steps"]) ? value["steps"] : [];
  if (gh["reusable"] === true && steps.length === 1) {
    const call = valueOf(valueOf(steps[0])["do"]);
    out["uses"] = call["uses"];
    const inputs = plainsOf(state, call["with"]) ?? gh["with"];
    if (inputs !== undefined) out["with"] = inputs;
    if (call["inherit"] === true) out["secrets"] = "inherit";
    else if (call["secrets"] !== undefined) out["secrets"] = plainsOf(state, call["secrets"]);
    else if (gh["secrets"] !== undefined) out["secrets"] = gh["secrets"];
    if (gh["steps"] !== undefined) out["steps"] = gh["steps"];
  } else if (gh["noSteps"] === true && steps.length === 0) {
    if (gh["steps"] !== undefined) out["steps"] = gh["steps"];
  } else out["steps"] = steps.map((step) => stepOut(state, step));
  const outputs = plainsOf(state, value["outputs"]) ?? gh["outputs"];
  if (outputs !== undefined) out["outputs"] = outputs;
  if (typeof value["timeout"] === "number") out["timeout-minutes"] = value["timeout"] / 60;
  else if (gh["timeout"] !== undefined) out["timeout-minutes"] = gh["timeout"];
  return { ...out, ...(isPlain(gh["keys"]) ? gh["keys"] : {}) };
}

const EVENT_OF: Readonly<Record<string, string>> = { manual: "workflow_dispatch", call: "workflow_call", schedule: "schedule" };

function onOut(state: Out, workflow: Rec, gh: Rec): unknown {
  if (gh["on"] === "raw") return gh["onRaw"];
  const triggers = Array.isArray(workflow["triggers"]) ? workflow["triggers"] : [];
  const on: Rec = {};
  const inputs = isPlain(workflow["inputs"]) ? workflow["inputs"] : {};
  for (const trigger of triggers) {
    if (!isEnvelope(trigger) || !Array.isArray(trigger.type)) continue;
    const kind = String(trigger.type[1]);
    const value = valueOf(trigger);
    const layer = githubOf(value);
    const event = typeof layer["event"] === "string" ? layer["event"] : kind === "event" ? String(value["event"]) : (EVENT_OF[kind] ?? kind);
    if (kind === "schedule") {
      const list = Array.isArray(on[event]) ? (on[event] as unknown[]) : [];
      list.push({ cron: value["cron"], ...(isPlain(layer["keys"]) ? layer["keys"] : {}) });
      on[event] = list;
      continue;
    }
    if ("raw" in layer) {
      on[event] = layer["raw"];
      continue;
    }
    const config: Rec = isPlain(layer["config"]) ? { ...layer["config"] } : {};
    if (Array.isArray(value["types"])) config["types"] = value["types"];
    if (kind === "manual" || kind === "call") {
      const own: Rec = {};
      for (const [name, def] of Object.entries(inputs)) {
        if (!isPlain(def)) continue;
        const { on: takers, ...rest } = def;
        if (takers === undefined || (Array.isArray(takers) && takers.includes(kind))) own[name] = "value" in rest && Object.keys(rest).length === 1 ? rest["value"] : rest;
      }
      Object.assign(own, isPlain(layer["inputs"]) ? layer["inputs"] : {});
      if (Object.keys(own).length > 0) config["inputs"] = own;
    }
    if (kind === "call") {
      if (workflow["secrets"] !== undefined) config["secrets"] = workflow["secrets"];
      if (isPlain(workflow["outputs"])) {
        const meta = isPlain(layer["outputs"]) ? layer["outputs"] : {};
        config["outputs"] = Object.fromEntries(
          Object.entries(workflow["outputs"]).map(([name, expr]) => [name, { ...(isPlain(meta[name]) ? meta[name] : {}), value: plainOf(state, expr) }]),
        );
      }
    }
    on[event] = layer["config"] === null && Object.keys(config).length === 0 ? null : layer["config"] === undefined && Object.keys(config).length === 0 ? null : config;
  }
  if (gh["on"] === "text" || gh["on"] === "list") {
    const events = Object.keys(on);
    if (events.every((event) => on[event] === null)) return gh["on"] === "text" && events.length === 1 ? events[0] : events;
  }
  return on;
}

/**
 * This function writes a workflow document as the plain value of a GitHub workflow: the value that the YAML of the
 * file gives. Each expression gives its source text when its document did not change.
 *
 * @param doc - The workflow document.
 * @returns The value.
 */
export function toGitHubObject(doc: unknown): Rec {
  const workflow = valueOf(doc);
  const gh = githubOf(workflow);
  const state: Out = { texts: isPlain(gh["texts"]) ? (gh["texts"] as Record<string, string[]>) : {}, used: {} };
  const out: Rec = {};
  if (gh["unnamed"] !== true) out["name"] = gh["name"] ?? workflow["name"];
  if (gh["on"] !== "none") out["on"] = onOut(state, workflow, gh);
  Object.assign(out, isPlain(gh["keys"]) ? gh["keys"] : {});
  const env = plainsOf(state, workflow["env"]) ?? gh["env"];
  if (env !== undefined) out["env"] = env;
  if (gh["noJobs"] !== true) {
    out["jobs"] = isPlain(workflow["jobs"]) ? Object.fromEntries(Object.entries(workflow["jobs"]).map(([id, job]) => [id, jobOut(state, job)])) : gh["jobs"];
  }
  return out;
}

/** This function changes the YAML tree at a path from the value `before` to the value `after`, and keeps the rest. */
function patch(tree: Document, path: Path, before: unknown, after: unknown): void {
  if (sameJson(before, after)) return;
  if (isPlain(before) && isPlain(after)) {
    for (const key of Object.keys(before)) if (!Object.hasOwn(after, key)) tree.deleteIn([...path, key]);
    for (const [key, value] of Object.entries(after)) {
      if (Object.hasOwn(before, key)) patch(tree, [...path, key], before[key], value);
      else tree.setIn([...path, key], tree.createNode(value));
    }
    return;
  }
  const node = path.length === 0 ? tree.contents : tree.getIn(path, true);
  if (Array.isArray(before) && Array.isArray(after) && isSeq(node)) {
    let head = 0;
    while (head < before.length && head < after.length && sameJson(before[head], after[head])) head++;
    let tail = 0;
    while (tail < before.length - head && tail < after.length - head && sameJson(before[before.length - 1 - tail], after[after.length - 1 - tail])) tail++;
    const removed = before.length - head - tail;
    const added = after.length - head - tail;
    if (removed === added) {
      for (let index = head; index < head + added; index++) patch(tree, [...path, index], before[index], after[index]);
      return;
    }
    node.items.splice(head, removed, ...after.slice(head, head + added).map((item) => tree.createNode(item)));
    return;
  }
  if (isScalar(node) && !isPlain(after) && !Array.isArray(after)) {
    node.value = after;
    return;
  }
  if (path.length === 0) tree.contents = tree.createNode(after);
  else tree.setIn(path, tree.createNode(after));
}

/**
 * This function prints a new null that is the value of a key in a block map as an empty value (`workflow_dispatch:`).
 * Each other new null stays `null`, because an empty item of a flow list (`[a, ]`) reads back with no item. A parsed
 * null keeps its source text.
 */
function emptyNulls(tree: Document): string {
  visit(tree, {
    Pair(_key, pair, path) {
      if (!isScalar(pair.value) || pair.value.value !== null || typeof pair.value.source === "string") return;
      // a collection in a flow collection prints in the flow form too
      if (path.some((node) => isCollection(node) && node.flow === true)) return;
      pair.value.source = "";
    },
  });
  return tree.toString({ lineWidth: 0 });
}

/**
 * This function writes a workflow document as the YAML of a GitHub workflow.
 *
 * - A document from `fromGitHub` keeps its source text in its layer. When the document did not change, the result is
 *   that text, byte for byte.
 * - After an edit, the export changes only the edited values of the source tree. The comments and the forms of the
 *   other values stay.
 * - A document with no source text gives new YAML.
 *
 * @param doc - The workflow document.
 * @returns The YAML text.
 */
export function toGitHub(doc: unknown): string {
  const gh = githubOf(valueOf(doc));
  const after = toGitHubObject(doc);
  if (typeof gh["source"] === "string") {
    const tree = parseDocument(gh["source"]);
    const before = tree.toJS() as unknown;
    if (sameJson(before, after)) return gh["source"];
    patch(tree, [], before, after);
    return emptyNulls(tree);
  }
  return emptyNulls(new Document(after));
}
