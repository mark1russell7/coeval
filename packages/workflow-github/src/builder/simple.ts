import { isRecord } from "@mark1russell7/coeval";
import { type Catalog, type CatalogEntry, freeId, getIn, procedureStep } from "@mark1russell7/workflow";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import { foldRunRecord, runFold, type RunState } from "@mark1russell7/workflow-runner/graph";
import { actionStep, type BuilderMode, type Path, pathKey, runStep, stepProcedure, workflowStepTitle } from "./model.ts";

/**
 * The simple view of the builder: one job as a column of blocks. Each block is one step, with a title and one main
 * field. The view reads the same workflow document as the full view. It changes the document only through the
 * operations. Thus a switch of the view loses no field.
 */

/** The kind of a block: a prompt to a language model, a tool (any other procedure), a script, an action, or another step. */
export type BlockKind = "prompt" | "tool" | "script" | "action" | "other";

/** The name of the input of a procedure that makes its step a prompt. */
export const PROMPT_FIELD = "prompt";

/** The kinds of block that a person adds in each mode. */
export const NEW_BLOCK_KINDS: Readonly<Record<BuilderMode, readonly BlockKind[]>> = {
  general: ["prompt", "tool"],
  github: ["script", "action"],
};

/** The words of each kind of block. */
export const BLOCK_WORDS: Readonly<Record<BlockKind, { readonly name: string; readonly add: string }>> = {
  prompt: { name: "Prompt", add: "A prompt to a model" },
  tool: { name: "Tool", add: "A tool: a procedure" },
  script: { name: "Script", add: "A script" },
  action: { name: "Action", add: "An action" },
  other: { name: "Step", add: "A step" },
};

/** The main field of a block: the one field that the simple view shows. */
export type MainField =
  | { readonly form: "expression"; readonly at: Path; readonly label: string }
  | { readonly form: "script"; readonly at: Path; readonly label: string }
  | { readonly form: "action"; readonly at: Path; readonly label: string }
  | { readonly form: "procedure"; readonly procedure: string; readonly label: string }
  | { readonly form: "none"; readonly label: string };

/** One block of the column: its step, its kind, its title and its main field. */
export interface SimpleBlock {
  readonly index: number;
  /** The path of the step in the document. */
  readonly at: Path;
  /** The id of the step. The runner names each step by its id. */
  readonly id: string | undefined;
  readonly kind: BlockKind;
  readonly title: string;
  readonly main: MainField;
}

/** This function gives the catalog entry of the procedure of a step, or `undefined`. */
function entryOfStep(step: unknown, catalog: Catalog): CatalogEntry | undefined {
  const key = stepProcedure(step);
  return key === undefined ? undefined : catalog.entries.find((entry) => entry.key === key);
}

/**
 * This function gives the kind of a step. A call of a procedure with the input `prompt` is a prompt: in its inputs, or
 * in the fields of its catalog entry. Each other call is a tool.
 */
export function blockKindOf(step: unknown, catalog: Catalog): BlockKind {
  const kind = getIn(step, ["value", "do", "type"]);
  const head: unknown = Array.isArray(kind) ? kind[0] : undefined;
  const tail: unknown = Array.isArray(kind) ? kind[1] : undefined;
  if (head === "procedure") {
    const inputs = getIn(step, ["value", "do", "value"]);
    if (isRecord(inputs) && PROMPT_FIELD in inputs) return "prompt";
    return entryOfStep(step, catalog)?.fields.some((field) => field.name === PROMPT_FIELD) === true ? "prompt" : "tool";
  }
  if (head === "github" && tail === "run") return "script";
  if (head === "github" && tail === "action") return "action";
  return "other";
}

/** This function gives the main field of a step of a kind. */
function mainOf(step: unknown, kind: BlockKind): MainField {
  const body: Path = ["value", "do", "value"];
  switch (kind) {
    case "prompt":
      return { form: "expression", at: [...body, PROMPT_FIELD], label: "Prompt" };
    case "tool":
      return { form: "procedure", procedure: stepProcedure(step) ?? "", label: "Procedure" };
    case "script":
      return { form: "script", at: [...body, "script"], label: "Script" };
    case "action":
      return { form: "action", at: [...body, "uses"], label: "Action" };
    case "other":
      return { form: "none", label: "Open the full view to change this step." };
  }
}

/** This function gives the ids of the jobs of a document, in their order. */
export function jobIds(doc: unknown): readonly string[] {
  const jobs = getIn(doc, ["value", "jobs"]);
  return isRecord(jobs) ? Object.keys(jobs) : [];
}

/** This function gives the steps of a job, or an empty list. */
function stepsOf(doc: unknown, job: string): readonly unknown[] {
  const steps = getIn(doc, ["value", "jobs", job, "value", "steps"]);
  return Array.isArray(steps) ? steps : [];
}

/** This function gives the column of blocks of one job of a document. */
export function simpleBlocks(doc: unknown, job: string, catalog: Catalog): readonly SimpleBlock[] {
  return stepsOf(doc, job).map((step, index) => {
    const kind = blockKindOf(step, catalog);
    const id = getIn(step, ["value", "id"]);
    return { index, at: ["value", "jobs", job, "value", "steps", index], id: typeof id === "string" ? id : undefined, kind, title: workflowStepTitle(step), main: mainOf(step, kind) };
  });
}

/** This function gives the procedure of a new prompt: `llm.complete` when the catalog has it, else the first entry with a prompt. */
export function promptEntry(catalog: Catalog): CatalogEntry | undefined {
  const prompts = catalog.entries.filter((entry) => entry.fields.some((field) => field.name === PROMPT_FIELD));
  return prompts.find((entry) => entry.key === "llm.complete") ?? prompts[0];
}

/**
 * This function gives a new step of a kind for a job, with a free id, thus the runner can name it. A tool needs its
 * catalog entry. The answer is `undefined` when the catalog has no procedure for the kind.
 */
export function newBlockStep(doc: unknown, job: string, kind: BlockKind, catalog: Catalog, tool?: CatalogEntry): unknown {
  const taken = stepsOf(doc, job).map((step) => String(getIn(step, ["value", "id"]) ?? ""));
  if (kind === "prompt" || kind === "tool") {
    const entry = kind === "prompt" ? promptEntry(catalog) : tool;
    if (entry === undefined) return undefined;
    const step = procedureStep(entry, freeId(taken, kind === "prompt" ? "prompt" : (entry.path[entry.path.length - 1] ?? "step")));
    // A prompt always shows its prompt field, also when the schema does not need it.
    return kind === "prompt" && getIn(step, ["value", "do", "value", PROMPT_FIELD]) === undefined ? setPrompt(step) : step;
  }
  if (kind === "script") return withId(runStep(""), freeId(taken, "script"));
  if (kind === "action") return withId(actionStep(""), freeId(taken, "action"));
  return undefined;
}

const setPrompt = (step: unknown): unknown => {
  const value = getIn(step, ["value"]);
  const call = getIn(step, ["value", "do"]);
  const inputs = getIn(step, ["value", "do", "value"]);
  return { type: "step", value: { ...(isRecord(value) ? value : {}), do: { ...(isRecord(call) ? call : {}), value: { [PROMPT_FIELD]: "", ...(isRecord(inputs) ? inputs : {}) } } } };
};

const withId = (step: unknown, id: string): unknown => {
  const value = getIn(step, ["value"]);
  return { type: "step", value: { id, ...(isRecord(value) ? value : {}) } };
};

/** The parts of a document that the simple view does not show. The full view shows them. */
export interface HiddenParts {
  readonly starts: number;
  readonly inputs: number;
  /** The other jobs: the simple view shows one job at a time. */
  readonly jobs: number;
  /** The steps that the simple view cannot change: their kind is `other`. */
  readonly steps: number;
}

/** This function counts the parts of a document that the simple view of a job does not show. */
export function hiddenParts(doc: unknown, job: string, catalog: Catalog): HiddenParts {
  const triggers = getIn(doc, ["value", "triggers"]);
  const inputs = getIn(doc, ["value", "inputs"]);
  return {
    starts: Array.isArray(triggers) ? triggers.length : 0,
    inputs: isRecord(inputs) ? Object.keys(inputs).length : 0,
    jobs: Math.max(0, jobIds(doc).length - 1),
    steps: simpleBlocks(doc, job, catalog).filter((block) => block.kind === "other").length,
  };
}

/** The output of one block in a run: its state, its final status and its value. */
export interface BlockOutput {
  readonly state: RunState;
  readonly status?: string;
  readonly value?: unknown;
  /** The count of the tries that started. */
  readonly tries: number;
}

/**
 * This function gives the output of each step of a job in a run, by the id of the step. A step of a matrix has one
 * run for each row: the answer keeps the last one.
 */
export function blockOutputs(entries: readonly RunEntry[], job: string): ReadonlyMap<string, BlockOutput> {
  const fold = foldRunRecord(runFold(), entries);
  const out = new Map<string, BlockOutput>();
  for (const run of Object.values(fold.steps)) {
    if (run.job !== job) continue;
    out.set(run.step, { state: run.state, tries: run.tries, ...(run.status === undefined ? {} : { status: run.status }), ...("value" in run ? { value: run.value } : {}) });
  }
  return out;
}

/** The largest count of characters of an output that a block shows. The full value is in the run record. */
export const OUTPUT_CHARS = 600;

/** This function gives the text of an output value for a block: a text as it is, another value as JSON, cut at `OUTPUT_CHARS`. */
export function outputText(value: unknown): string {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > OUTPUT_CHARS ? `${text.slice(0, OUTPUT_CHARS)}…` : text;
}

/** A JSON value as a map of its leaves: the key of each path to a leaf, and the JSON of the leaf. */
function leaves(value: unknown, at: Path, out: Map<string, string>, depth: number): void {
  if (depth > 64) return;
  if (Array.isArray(value)) {
    if (value.length === 0) out.set(pathKey(at), "[]");
    value.forEach((item, index) => leaves(item, [...at, index], out, depth + 1));
    return;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) out.set(pathKey(at), "{}");
    for (const key of keys) leaves(value[key], [...at, key], out, depth + 1);
    return;
  }
  out.set(pathKey(at), JSON.stringify(value) ?? "undefined");
}

/**
 * This function gives the paths of the fields of `before` that `after` lost or changed, out of the paths of the
 * edits. A switch of the view, and an edit of the simple view, must give an empty list. A test holds it.
 *
 * @param before - The document before.
 * @param after - The document after.
 * @param edited - The paths that the edits changed. A field under one of them is not a loss.
 * @returns The key of each lost or changed path, in the order of `before`.
 */
export function lostFields(before: unknown, after: unknown, edited: readonly Path[] = []): readonly string[] {
  const was = new Map<string, string>();
  const now = new Map<string, string>();
  leaves(before, [], was, 0);
  leaves(after, [], now, 0);
  const prefixes = edited.map((path) => pathKey(path));
  const isEdited = (key: string): boolean => prefixes.some((prefix) => key === prefix || key.startsWith(`${prefix}/`) || prefix === "");
  return [...was].filter(([key, value]) => now.get(key) !== value && !isEdited(key)).map(([key]) => key);
}
