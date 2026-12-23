import { isRecord } from "@mark1russell7/coeval";
import { type Catalog, getIn, groupsOf, type Operation, type OutputChoice, outputChoices, type RefChoice, refChoices, setIn, workflowValueChoices, type ValueType, STARTS_FORMAT, type StartEntry, type Starts, startKeyOf, startsOf, type WorkflowIssue } from "@mark1russell7/workflow";
import { printExpression } from "../index.ts";
import { githubChoicesAt, githubOutputChoicesAt } from "../contexts.ts";
import { GITHUB_CONTEXT_CHOICES } from "../language.ts";

/**
 * The logic of the workflow builder page, with no React. The page shows a workflow as a form of blocks, a diagram of
 * its jobs, its document and its YAML. Each change is an edit of the workflow document, thus the views agree.
 */

export type Key = string | number;
export type Path = readonly Key[];

/** A place for a block in a block: its path from the block, and its name for a screen reader. */
export interface Slot {
  readonly at: Path;
  readonly label: string;
}

/**
 * The view of one expression document as a block. `valueAt` of a literal is the path of its value: the root for a bare
 * value, `["value"]` for a `lit` document.
 */
export type Block =
  | { readonly shape: "text"; readonly value: string; readonly valueAt: Path }
  | { readonly shape: "number"; readonly value: number; readonly valueAt: Path }
  | { readonly shape: "bool"; readonly value: boolean; readonly valueAt: Path }
  | { readonly shape: "empty" }
  | { readonly shape: "ref"; readonly label: string }
  | { readonly shape: "secret"; readonly name: string }
  | { readonly shape: "op"; readonly op: string; readonly label: string; readonly infix: boolean; readonly slots: readonly Slot[] }
  | { readonly shape: "template"; readonly slots: readonly Slot[] }
  | { readonly shape: "code"; readonly text: string };

/** The words of each operation. An infix operation shows its words between its parts. */
const OPS: Readonly<Record<string, { readonly label: string; readonly infix?: true }>> = {
  eq: { label: "equals", infix: true },
  ne: { label: "is not", infix: true },
  lt: { label: "is less than", infix: true },
  le: { label: "is at most", infix: true },
  gt: { label: "is more than", infix: true },
  ge: { label: "is at least", infix: true },
  contains: { label: "contains", infix: true },
  startsWith: { label: "starts with", infix: true },
  endsWith: { label: "ends with", infix: true },
  not: { label: "not" },
  format: { label: "format" },
  join: { label: "join" },
  toJSON: { label: "as JSON" },
  fromJSON: { label: "read JSON" },
  hashFiles: { label: "hash of files" },
  success: { label: "the earlier steps passed" },
  always: { label: "always" },
  failure: { label: "an earlier step failed" },
  cancelled: { label: "the run was cancelled" },
  at: { label: "item of" },
  pluck: { label: "each" },
};


/** This function gives the text of an expression document, or `undefined` when the add-on cannot print it. */
export function expressionText(doc: unknown): string | undefined {
  try {
    return printExpression(doc);
  } catch {
    return undefined;
  }
}

/**
 * This function gives the block of an expression document. A document of an unknown kind gives a `code` block, and a
 * test holds that no expression of the corpus gives one.
 *
 * @param doc - The expression document.
 * @returns The block.
 */
export function blockOf(doc: unknown): Block {
  if (doc === undefined || doc === null) return { shape: "empty" };
  if (typeof doc === "string") return { shape: "text", value: doc, valueAt: [] };
  if (typeof doc === "number") return { shape: "number", value: doc, valueAt: [] };
  if (typeof doc === "boolean") return { shape: "bool", value: doc, valueAt: [] };
  if (isRecord(doc)) {
    const { type, value } = doc;
    if (type === "lit") {
      if (typeof value === "string") return { shape: "text", value, valueAt: ["value"] };
      if (typeof value === "number") return { shape: "number", value, valueAt: ["value"] };
      if (typeof value === "boolean") return { shape: "bool", value, valueAt: ["value"] };
      if (value === null) return { shape: "empty" };
    }
    if (type === "ref" && Array.isArray(value) && value[0] === "names") return { shape: "ref", label: value.slice(1).map(String).join(".") };
    if (type === "secret" && typeof value === "string") return { shape: "secret", name: value };
    if ((type === "and" || type === "or") && Array.isArray(value)) {
      return { shape: "op", op: type, label: type, infix: true, slots: value.map((_, index) => ({ at: ["value", index], label: `part ${String(index + 1)}` })) };
    }
    if (type === "template" && Array.isArray(value)) return { shape: "template", slots: value.map((_, index) => ({ at: ["value", index], label: `piece ${String(index + 1)}` })) };
    if (Array.isArray(type) && type[0] === "ops" && typeof type[1] === "string" && Array.isArray(value)) {
      const words = OPS[type[1]];
      return {
        shape: "op",
        op: type[1],
        label: words?.label ?? type[1],
        infix: words?.infix === true && value.length === 2,
        slots: value.map((_, index) => ({ at: ["value", index], label: `part ${String(index + 1)}` })),
      };
    }
  }
  return { shape: "code", text: expressionText(doc) ?? JSON.stringify(doc) };
}

/** A block of the palette: a new expression document. */
export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  readonly group: "Values" | "Logic" | "Compare" | "Text" | "Status";
  readonly make: () => unknown;
}

const opDoc = (name: string, args: readonly unknown[]): unknown => ({ type: ["ops", name], value: [...args] });

/** The blocks that a person can put in a place. */
export const PALETTE: readonly PaletteItem[] = [
  { id: "text", label: "text", group: "Values", make: () => "" },
  { id: "number", label: "number", group: "Values", make: () => 0 },
  { id: "bool", label: "yes or no", group: "Values", make: () => true },
  { id: "secret", label: "secret", group: "Values", make: () => ({ type: "secret", value: "TOKEN" }) },
  { id: "and", label: "all of", group: "Logic", make: () => ({ type: "and", value: [true, true] }) },
  { id: "or", label: "one of", group: "Logic", make: () => ({ type: "or", value: [true, true] }) },
  { id: "not", label: "not", group: "Logic", make: () => opDoc("not", [true]) },
  { id: "eq", label: "equals", group: "Compare", make: () => opDoc("eq", ["", ""]) },
  { id: "ne", label: "is not", group: "Compare", make: () => opDoc("ne", ["", ""]) },
  { id: "lt", label: "is less than", group: "Compare", make: () => opDoc("lt", [0, 0]) },
  { id: "gt", label: "is more than", group: "Compare", make: () => opDoc("gt", [0, 0]) },
  { id: "contains", label: "contains", group: "Text", make: () => opDoc("contains", ["", ""]) },
  { id: "startsWith", label: "starts with", group: "Text", make: () => opDoc("startsWith", ["", ""]) },
  { id: "endsWith", label: "ends with", group: "Text", make: () => opDoc("endsWith", ["", ""]) },
  { id: "template", label: "text with values", group: "Text", make: () => ({ type: "template", value: ["", ""] }) },
  { id: "format", label: "format", group: "Text", make: () => opDoc("format", ["{0}", ""]) },
  { id: "success", label: "the earlier steps passed", group: "Status", make: () => opDoc("success", []) },
  { id: "always", label: "always", group: "Status", make: () => opDoc("always", []) },
  { id: "failure", label: "an earlier step failed", group: "Status", make: () => opDoc("failure", []) },
  { id: "cancelled", label: "the run was cancelled", group: "Status", make: () => opDoc("cancelled", []) },
];

/** This function gives the problems at a path or under it. */
export function issuesUnder(issues: readonly WorkflowIssue[], at: Path): readonly WorkflowIssue[] {
  return issues.filter((issue) => at.every((key, index) => issue.at[index] === key));
}

/** This function gives the key of a path, for the keys of React and for maps. */
export const pathKey = (at: Path): string => at.map(String).join("/");

/** The GitHub facts of a new job: the runner machine. */
const NEW_JOB_LAYER = { github: { keys: { "runs-on": "ubuntu-latest" } } };

/** This function gives a step that uses an action. */
export const actionStep = (uses: string, inputs?: Readonly<Record<string, unknown>>): unknown => ({
  type: "step",
  value: { do: { type: ["github", "action"], value: inputs === undefined ? { uses } : { uses, with: { ...inputs } } } },
});

/** This function gives a step that runs a script. */
export const runStep = (script: string, name?: string): unknown => ({
  type: "step",
  value: { ...(name === undefined ? {} : { name }), do: { type: ["github", "run"], value: { script } } },
});

/** This function gives a new GitHub job with the given steps. */
export const githubJob = (steps: readonly unknown[]): unknown => ({ type: "job", value: { steps: [...steps], layers: NEW_JOB_LAYER } });

/** This function gives a new workflow: a build on each push, with a manual start. */
export function newWorkflow(): unknown {
  return {
    type: "workflow",
    value: {
      name: "CI",
      workspace: "default",
      triggers: [
        { type: ["trigger", "event"], value: { event: "push" } },
        { type: ["trigger", "manual"], value: {} },
      ],
      jobs: { build: githubJob([actionStep("actions/checkout@v4"), runStep("pnpm install && pnpm test", "Test")]) },
    },
  };
}

/** The triggers that a person can add. */
/**
 * The catalog of starts of a GitHub workflow: the base starts and some events of GitHub, with their types. A start
 * that the catalog does not hold stays valid in the YAML.
 */
export const GITHUB_STARTS: Starts = startsOf({
  format: STARTS_FORMAT,
  events: [
    { event: "push", title: "A push", description: "A push of commits or tags to the repository." },
    { event: "pull_request", title: "A pull request", description: "A change of a pull request.", types: ["opened", "synchronize", "reopened", "closed", "labeled", "ready_for_review"] },
    { event: "release", title: "A release", description: "A change of a release.", types: ["published", "created", "released", "prereleased"] },
    { event: "issues", title: "An issue", description: "A change of an issue.", types: ["opened", "edited", "closed", "reopened", "labeled"] },
    { event: "workflow_run", title: "A run of another workflow", description: "A run of another workflow starts or ends.", types: ["requested", "in_progress", "completed"] },
  ],
});

/** The groups of the start picker, in their order. */
const START_GROUPS: readonly { readonly label: string; readonly kinds: readonly string[] }[] = [
  { label: "A person, a time or a call", kinds: ["manual", "schedule", "call"] },
  { label: "An event of the host", kinds: ["event"] },
  { label: "A record of a workspace", kinds: ["feed"] },
];

/** This function gives the entries of a catalog of starts in the groups of the picker. A group with no entry is not in the list. */
export function startGroups(entries: readonly StartEntry[]): readonly { readonly label: string; readonly entries: readonly StartEntry[] }[] {
  const known = new Set(START_GROUPS.flatMap((group) => group.kinds));
  const groups = [...START_GROUPS, { label: "Other starts", kinds: [] }].map((group) => ({
    label: group.label,
    entries: entries.filter((entry) => (group.kinds.length === 0 ? !known.has(entry.kind) : group.kinds.includes(entry.kind))),
  }));
  return groups.filter((group) => group.entries.length > 0);
}

/** This function gives the entry of the catalog that a trigger uses, or `undefined` when the catalog does not hold it. */
export function startEntryOf(starts: Starts, trigger: unknown): StartEntry | undefined {
  const key = startKeyOf(trigger);
  return key === undefined ? undefined : starts.entries.find((entry) => entry.key === key);
}

/** This function gives a new trigger for a start of the catalog: a copy of its trigger document. */
export function newTrigger(entry: StartEntry): unknown {
  return JSON.parse(JSON.stringify(entry.trigger)) as unknown;
}

/** This function gives the words of a trigger, for example `On a push`. */
export function triggerText(trigger: unknown): string {
  const kind = getIn(trigger, ["type", 1]);
  const value = isRecord(getIn(trigger, ["value"])) ? (getIn(trigger, ["value"]) as Readonly<Record<string, unknown>>) : {};
  const types = Array.isArray(value["types"]) && value["types"].length > 0 ? `: ${value["types"].map(String).join(", ")}` : "";
  if (kind === "manual") return "On a click";
  if (kind === "schedule") return `On a time: ${String(value["cron"])}`;
  if (kind === "call") return "When another workflow calls it";
  if (kind === "event") return `On the event ${String(value["event"]).replaceAll("_", " ")}${types}`;
  if (kind === "feed") return `On a record of ${String(value["collection"])} in the workspace ${String(value["from"])}`;
  return `On ${String(kind)}`;
}

/**
 * The time zones that the browser knows, for the list of a schedule. A browser without `Intl.supportedValuesOf` gives
 * only UTC.
 */
export function timeZones(): readonly string[] {
  const read = (Intl as { readonly supportedValuesOf?: (key: string) => readonly string[] }).supportedValuesOf;
  const zones = typeof read === "function" ? read("timeZone") : [];
  return zones.includes("UTC") ? zones : ["UTC", ...zones];
}

/** This function gives the words of a step: its name, its action or the first line of its script. */
export function workflowStepTitle(step: unknown): string {
  const name = getIn(step, ["value", "name"]);
  if (typeof name === "string" && name !== "") return name;
  const uses = getIn(step, ["value", "do", "value", "uses"]);
  if (typeof uses === "string") return `Use ${uses}`;
  const script = getIn(step, ["value", "do", "value", "script"]);
  if (typeof script === "string") return `Run ${script.split("\n")[0] ?? ""}`;
  const kind = getIn(step, ["value", "do", "type"]);
  if (Array.isArray(kind) && kind[0] === "procedure") return `Call ${kind.slice(1).join(".")}`;
  return Array.isArray(kind) ? kind.join(".") : "A step";
}

/** This function gives the key of the procedure of a step, for example `git.clone`, or `undefined` for another step. */
export function stepProcedure(step: unknown): string | undefined {
  const kind = getIn(step, ["value", "do", "type"]);
  return Array.isArray(kind) && kind[0] === "procedure" && kind.length > 1 ? kind.slice(1).join(".") : undefined;
}

/** A unit of a time limit in the builder. The document holds seconds. */
export interface TimeUnit {
  readonly id: "s" | "min" | "h";
  readonly one: string;
  readonly many: string;
  readonly seconds: number;
}

const SECONDS: TimeUnit = { id: "s", one: "second", many: "seconds", seconds: 1 };

/** The units of a time limit, from the smallest. */
export const TIME_UNITS: readonly TimeUnit[] = [SECONDS, { id: "min", one: "minute", many: "minutes", seconds: 60 }, { id: "h", one: "hour", many: "hours", seconds: 3600 }];

/** This function gives the largest unit that divides a time in seconds, for example minutes for 600. */
export function unitOf(seconds: number): TimeUnit {
  return [...TIME_UNITS].reverse().find((unit) => seconds > 0 && seconds % unit.seconds === 0) ?? SECONDS;
}

/** This function gives the words of a time in seconds, for example `10 minutes` or `90 seconds`. */
export function timeText(seconds: number): string {
  const unit = unitOf(seconds);
  const amount = seconds / unit.seconds;
  return `${String(amount)} ${amount === 1 ? unit.one : unit.many}`;
}

/** A value of an axis of a matrix that the builder edits. */
export type AxisValue = string | number | boolean;

/** One axis of a matrix. `values` is undefined when the axis is an expression, not a list of values. */
export interface MatrixAxis {
  readonly name: string;
  readonly values: readonly AxisValue[] | undefined;
}

const isAxisValue = (value: unknown): value is AxisValue => typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/**
 * This function gives the axes of the matrix of a job, in their order. An axis is a list of values: a JSON list, or a
 * `lit` or `list` document that holds one. Each other axis is an expression.
 */
export function matrixAxes(job: unknown): readonly MatrixAxis[] {
  const axes = getIn(job, ["value", "matrix", "value", "axes"]);
  if (!isRecord(axes)) return [];
  return Object.entries(axes).map(([name, axis]) => {
    const kind = getIn(axis, ["type"]);
    const value = kind === "lit" || kind === "list" ? getIn(axis, ["value"]) : axis;
    return { name, values: Array.isArray(value) && value.every(isAxisValue) ? value : undefined };
  });
}

/**
 * This function gives the count of the runs of a job: the product of the counts of the values of the axes of its
 * matrix. It gives undefined when an axis is an expression or the matrix has `include` or `exclude`. Then only the run
 * knows the count.
 */
export function matrixRuns(job: unknown): number | undefined {
  const matrix = getIn(job, ["value", "matrix"]);
  if (matrix === undefined) return 1;
  if (getIn(matrix, ["type"]) !== "matrix" || getIn(matrix, ["value", "include"]) !== undefined || getIn(matrix, ["value", "exclude"]) !== undefined) return undefined;
  const axes = matrixAxes(job);
  if (axes.some((axis) => axis.values === undefined)) return undefined;
  return axes.reduce((count, axis) => count * (axis.values?.length ?? 0), 1);
}

/**
 * This function reads a typed value of an axis. A JSON number, `true` and `false` become that value, and each other
 * text stays a text. Thus `18` is the number 18, as in the matrix of a YAML file.
 */
export function axisValueOf(text: string): AxisValue {
  const clean = text.trim();
  if (clean === "true") return true;
  if (clean === "false") return false;
  if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(clean)) return Number(clean);
  return clean;
}

/** The retry rule of a new step: three tries, a first wait of 1 second, and each next wait two times longer. */
export const NEW_RETRY = { tries: 3, delay: 1, factor: 2 } as const;

/**
 * This function gives the words of a retry rule. A missing wait is 1 second and a missing factor is 2, as in the
 * runner.
 */
export function retryText(retry: unknown): string {
  const tries = getIn(retry, ["tries"]);
  const delay = getIn(retry, ["delay"]);
  const factor = getIn(retry, ["factor"]);
  const cap = getIn(retry, ["cap"]);
  const first = typeof delay === "number" ? delay : 1;
  const grow = typeof factor === "number" ? factor : 2;
  const parts = [`At most ${typeof tries === "number" ? String(tries) : "?"} tries.`, `The first wait is ${timeText(first)}`];
  parts[1] += grow === 1 ? ", and each next wait is the same" : `, and each next wait is ${String(grow)} times longer`;
  parts[1] += typeof cap === "number" ? `, up to ${timeText(cap)}.` : ".";
  return parts.join(" ");
}

/** The first repeat rule of a step or of a group. Its condition is true, thus the loop ends after one pass until a person writes the condition. */
export const NEW_REPEAT = { until: true, passes: 10 } as const;

/**
 * This function gives the words of a repeat rule (D254): its limits, and the time between two passes.
 *
 * @param repeat - The rule `{ until, passes, every, within, carry }`.
 * @param what - The thing that repeats, for example `The step`.
 * @returns The words, as sentences.
 */
export function repeatText(repeat: unknown, what: string): string {
  const passes = getIn(repeat, ["passes"]);
  const every = getIn(repeat, ["every"]);
  const within = getIn(repeat, ["within"]);
  const parts = [`${what} runs again until the condition is true.`];
  parts.push(typeof passes === "number" ? `It fails when the condition is false after ${String(passes)} ${passes === 1 ? "pass" : "passes"}.` : "It has no limit of passes, thus only the limit of the runner stops it.");
  if (typeof every === "number" && every > 0) parts.push(`The next pass starts ${timeText(every)} after the end of the last one.`);
  if (typeof within === "number") parts.push(`All the passes together have ${timeText(within)}.`);
  return parts.join(" ");
}

/** A group of jobs that repeats, as the builder shows it: its id and its jobs. */
export interface GroupView {
  readonly id: string;
  readonly jobs: readonly string[];
}

/** This function gives the groups of jobs of a workflow document (D361). */
export function jobGroups(doc: unknown): readonly GroupView[] {
  return groupsOf(doc).map(({ id, jobs }) => ({ id, jobs }));
}

/**
 * This function gives the map `groups` of a workflow with one changed group. The jobs `undefined` remove the group. A map
 * with no group is `undefined`, thus the document has no empty field.
 */
export function withGroupJobs(doc: unknown, id: string, jobs: readonly string[] | undefined): Readonly<Record<string, unknown>> | undefined {
  const groups = getIn(doc, ["value", "groups"]);
  const known = groups !== null && typeof groups === "object" && !Array.isArray(groups) ? (groups as Readonly<Record<string, unknown>>) : {};
  const { [id]: was, ...rest } = known;
  if (jobs === undefined) return Object.keys(rest).length === 0 ? undefined : rest;
  const group = was !== null && typeof was === "object" ? was : { repeat: { ...NEW_REPEAT } };
  return { ...known, [id]: { ...group, jobs } };
}

/** The core gives a new general workflow. The builder exports it again, for the callers of this package. */
export { newGeneralWorkflow } from "@mark1russell7/workflow";

/** The two modes of the builder: a general workflow calls procedures, and a GitHub workflow uses actions and scripts. */
export type BuilderMode = "general" | "github";

/**
 * This function reads the mode of a workflow from its document. A step that calls a procedure gives `general`. A step
 * of GitHub (an action, a script or a called workflow) or a job with a GitHub layer gives `github`. A document with no
 * such mark, or with marks of the two modes, gives `undefined`: the builder then keeps the mode of the last load.
 */
export function modeOfDoc(doc: unknown): BuilderMode | undefined {
  const jobs = getIn(doc, ["value", "jobs"]);
  if (!isRecord(jobs)) return undefined;
  let general = false;
  let github = false;
  for (const job of Object.values(jobs)) {
    if (isRecord(getIn(job, ["value", "layers", "github"]))) github = true;
    const steps = getIn(job, ["value", "steps"]);
    if (!Array.isArray(steps)) continue;
    for (const step of steps) {
      const kind = getIn(step, ["value", "do", "type"]);
      const head = Array.isArray(kind) ? kind[0] : undefined;
      if (head === "procedure") general = true;
      else if (head === "github") github = true;
    }
  }
  if (general === github) return undefined;
  return general ? "general" : "github";
}

/** This function sets the value at a path, or removes it when the value is `undefined`. */
export const edit = (doc: unknown, at: Path, value: unknown): unknown => setIn(doc, at, value);

/** This function gives the expression places of a step: its condition, its env and the inputs of its call. */
export function stepPlaces(step: unknown): readonly { readonly at: Path; readonly label: string }[] {
  const out: { at: Path; label: string }[] = [];
  const inputs = getIn(step, ["value", "do", "value", "with"]);
  if (isRecord(inputs)) for (const key of Object.keys(inputs)) out.push({ at: ["value", "do", "value", "with", key], label: key });
  // A call of a procedure: each input of the call is a place.
  const kind = getIn(step, ["value", "do", "type"]);
  const call = getIn(step, ["value", "do", "value"]);
  if (Array.isArray(kind) && kind[0] === "procedure" && isRecord(call)) for (const key of Object.keys(call)) out.push({ at: ["value", "do", "value", key], label: key });
  const env = getIn(step, ["value", "env"]);
  if (isRecord(env)) for (const key of Object.keys(env)) out.push({ at: ["value", "env", key], label: `env ${key}` });
  return out;
}

/** This function collects the expression documents of a workflow: each value of a condition, an env, an input or an output. */
export function expressionsOf(doc: unknown): readonly { readonly at: Path; readonly doc: unknown }[] {
  const out: { at: Path; doc: unknown }[] = [];
  const add = (at: Path) => {
    const value = getIn(doc, at);
    if (value !== undefined) out.push({ at, doc: value });
  };
  const each = (at: Path) => {
    const value = getIn(doc, at);
    if (isRecord(value)) for (const key of Object.keys(value)) add([...at, key]);
  };
  each(["value", "env"]);
  each(["value", "outputs"]);
  const jobs = getIn(doc, ["value", "jobs"]);
  for (const id of isRecord(jobs) ? Object.keys(jobs) : []) {
    const job: Path = ["value", "jobs", id, "value"];
    add([...job, "if"]);
    each([...job, "env"]);
    each([...job, "outputs"]);
    const steps = getIn(doc, [...job, "steps"]);
    (Array.isArray(steps) ? steps : []).forEach((step, index) => {
      add([...job, "steps", index, "value", "if"]);
      for (const place of stepPlaces(step)) add([...job, "steps", index, ...place.at]);
    });
  }
  return out;
}

/**
 * This function gives the names of the host that a workflow of a mode can read. A GitHub workflow reads the contexts of GitHub.
 * A general workflow reads none, because its check refuses each name that is not in its scope.
 */
export function hostChoicesOf(mode: "general" | "github"): readonly RefChoice[] {
  return mode === "github" ? GITHUB_CONTEXT_CHOICES : [];
}

/**
 * This function gives the values of the tray for an expression at a JSON path. A GitHub workflow gets only the
 * contexts that GitHub gives at the key of the path. A general workflow gets the output of each earlier step from the catalog.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param mode - The mode of the builder.
 * @param catalog - The catalog of procedures, for the general mode.
 * @returns The choices, in groups.
 */
export function choicesAt(doc: unknown, at: readonly (string | number)[], mode: "general" | "github", catalog?: Catalog): readonly RefChoice[] {
  return mode === "github" ? githubChoicesAt(doc, at) : refChoices(doc, at, hostChoicesOf(mode), catalog);
}

/** This function gives the values of the other jobs for a position, in scope or not. A GitHub key gives only its own contexts. */
function jobValuesAt(doc: unknown, at: Path, mode: BuilderMode, catalog: Catalog): readonly OutputChoice[] {
  return mode === "github" ? githubOutputChoicesAt(doc, at) : outputChoices(doc, at, catalog);
}

/** This function gives the labels of the values of the jobs with a matrix. Such a value comes from the last row, also when it is in scope. */
export function lastRowLabels(doc: unknown, at: Path, mode: BuilderMode, catalog: Catalog): ReadonlySet<string> {
  return new Set(jobValuesAt(doc, at, mode, catalog).flatMap((choice) => (choice.lastRow === true ? [choice.label] : [])));
}

/** A value of another job or of another workflow that a person takes with one click: its text, its edits and its operation. */
export interface FarPick {
  /** The text of the reference, for example `needs.build.outputs.folder`. */
  readonly label: string;
  readonly type?: ValueType;
  /** The words of the edits that the pick makes before the reference, in their order. */
  readonly edits: readonly string[];
  /** The operation that makes the edits and writes the reference. */
  readonly operation: Operation;
  /** The place of the value after the pick. A new call step before the place moves it down. Without it, the place stays. */
  readonly moved?: Path;
}

/** The values of one source: another job, or another workflow of the workspace. */
export interface FarSource {
  readonly key: string;
  /** The words of the source, for example `The job build`. */
  readonly title: string;
  readonly picks: readonly FarPick[];
}

/** This function gives the words of the edits of a value of another job. */
function editWords(choice: OutputChoice): readonly string[] {
  const edits = choice.edits.map((one) => (one.kind === "need" ? `${one.job} waits for ${one.need}` : `${one.job} gives the output ${one.name} from ${choice.source ?? "its step"}`));
  return choice.lastRow === true ? [...edits, "the value of the last row of the matrix"] : edits;
}

/**
 * This function gives the values that are not in scope at a JSON path, by their source. A person picks the job or the
 * workflow first, then the value. Each pick is one operation: it makes the edits that bring the value into scope, and it
 * writes the reference. A value in scope with no edit is in `choicesAt`, thus it is not in this list.
 *
 * @param doc - The workflow document.
 * @param at - The JSON path of the expression.
 * @param mode - The mode of the builder. A GitHub workflow calls no workflow of the workspace.
 * @param catalog - The catalog of procedures.
 * @param self - The id of the edited workflow in its store. Its own outputs are not a source.
 * @returns The sources: the jobs in the order of the document, then the workflows in the order of the catalog.
 */
export function farSources(doc: unknown, at: Path, mode: BuilderMode, catalog: Catalog, self?: string): readonly FarSource[] {
  const sources = new Map<string, { title: string; picks: FarPick[] }>();
  const add = (key: string, title: string, pick: FarPick): void => {
    const source = sources.get(key) ?? { title, picks: [] };
    source.picks.push(pick);
    sources.set(key, source);
  };
  for (const choice of jobValuesAt(doc, at, mode, catalog)) {
    if (choice.edits.length === 0) continue;
    add(`job:${choice.job}`, `The job ${choice.job}`, {
      label: choice.label,
      ...(choice.type === undefined ? {} : { type: choice.type }),
      edits: editWords(choice),
      operation: { op: "takeOutput", at: [...at], label: choice.label },
    });
  }
  if (mode === "general") {
    for (const choice of workflowValueChoices(doc, at, catalog, self === undefined ? {} : { self })) {
      if (choice.adds === undefined) continue;
      add(`workflow:${choice.procedure}`, `The workflow ${choice.workflow.id}`, {
        label: choice.label,
        ...(choice.type === undefined ? {} : { type: choice.type }),
        edits: [`a new step ${choice.step} calls ${choice.procedure}`],
        operation: { op: "takeWorkflowValue", at: [...at], procedure: choice.procedure, output: choice.output, ...(self === undefined ? {} : { self }) },
        ...(at[4] === "steps" && typeof at[5] === "number" ? { moved: [...at.slice(0, 5), at[5] + 1, ...at.slice(6)] } : {}),
      });
    }
  }
  return [...sources].map(([key, source]) => ({ key, ...source }));
}
