import {
  type Evaluator,
  type FormulaProfile,
  type Language,
  type Machine,
  type Namespace,
  type OpFn,
  type PartShape as Shape,
  type Signature,
  defineLanguage,
  fail,
  isRecord,
} from "@mark1russell7/coeval";
import { type RefChoice, WORKFLOW_OPS, isSecretRef, workflowMachineWith } from "@mark1russell7/workflow";

/** The version of the GitHub add-on language. */
export const GITHUB_VERSION = "0.1.0";

const text: Shape = { shape: "text" };
const term: Shape = { shape: "term", of: "lit" };
const terms: Shape = { shape: "map", item: term };

/** This function stops an operation that only a GitHub runner can evaluate. */
const hostOnly = (name: string): OpFn => () => {
  throw new TypeError(`${name} reads the state of a GitHub run. Only GitHub evaluates it.`);
};

/**
 * The operations of GitHub beside the operations of the workflow language. They are an index into a value, the filter `.*`
 * and the functions that read the state of a run on GitHub.
 */
const OPS: Readonly<Record<string, OpFn>> = {
  at: ((...args: unknown[]) => {
    const [value, key] = args;
    if (isSecretRef(value)) throw new TypeError("The operation at cannot read a secret.");
    if (Array.isArray(value) && typeof key === "number") return value[key] ?? null;
    if (isRecord(value) && (typeof key === "string" || typeof key === "number")) {
      // GitHub reads the keys of an object without case.
      const name = String(key).toLowerCase();
      const found = Object.keys(value).find((own) => own.toLowerCase() === name);
      return found === undefined ? null : value[found];
    }
    return null;
  }) as OpFn,
  pluck: ((...args: unknown[]) => {
    const [value, ...path] = args;
    const items = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
    return items.map((item) => path.reduce<unknown>((at, key) => (isRecord(at) ? (at[String(key)] ?? null) : null), item));
  }) as OpFn,
  hashFiles: hostOnly("hashFiles"),
  success: hostOnly("success"),
  always: hostOnly("always"),
  cancelled: hostOnly("cancelled"),
  failure: hostOnly("failure"),
};

const SIGS: Readonly<Record<string, Signature>> = {
  at: { params: ["unknown", "unknown"], to: "unknown" },
  pluck: { params: ["unknown"], rest: "unknown", to: "unknown" },
  hashFiles: { params: [], rest: "text", to: "text" },
  success: { params: [], to: "bool" },
  always: { params: [], to: "bool" },
  cancelled: { params: [], to: "bool" },
  failure: { params: [], to: "bool" },
  format: { params: ["text"], rest: "unknown", to: "text" },
};

/** The formula profile of GitHub: the operations of the workflow language and the operations of GitHub. */
export const GITHUB_OPS: FormulaProfile = {
  ops: { ...WORKFLOW_OPS.ops, ...OPS },
  ...(WORKFLOW_OPS.lazy === undefined ? {} : { lazy: WORKFLOW_OPS.lazy }),
  sigs: { ...WORKFLOW_OPS.sigs, ...SIGS },
  pure: WORKFLOW_OPS.pure === true ? true : [...(WORKFLOW_OPS.pure ?? []), "at", "pluck"],
};

/**
 * The namespace `github`: the calls that only GitHub runs. The runner of the core runs only procedure calls, thus an
 * evaluation of these kinds stops with `#CALC!`.
 */
const GITHUB: Namespace = {
  kinds: {
    action: {
      verbs: { eval: "github.host" },
      parts: { shape: "record", fields: { uses: text, with: terms }, required: ["uses"], closed: true },
      summary: "A step that runs an action of GitHub, with its inputs.",
    },
    run: {
      verbs: { eval: "github.host" },
      parts: { shape: "record", fields: { script: term, shell: term, cwd: term }, closed: true },
      summary: "A step that runs a script in the shell of a GitHub runner.",
    },
    workflow: {
      verbs: { eval: "github.host" },
      parts: { shape: "record", fields: { uses: text, with: terms, secrets: terms, inherit: { shape: "none" } }, required: ["uses"], closed: true },
      summary: "A job that calls a reusable workflow of GitHub, with its inputs and secrets.",
    },
  },
};

const EVALUATORS: Readonly<Record<string, Evaluator>> = {
  "github.host": () => fail("#CALC!", "Only GitHub runs this step."),
};

/** The GitHub add-on language: the namespace `github`. */
export const GITHUB_LANGUAGE: Language = defineLanguage({
  name: "workflow-github",
  version: GITHUB_VERSION,
  world: { kinds: { github: GITHUB } },
  code: { evaluators: EVALUATORS },
});

/**
 * This function gives the machine of a GitHub workflow: the workflow language with the GitHub profile and the
 * namespace `github`.
 *
 * @param more - The languages of other add-ons, in order.
 * @returns The machine.
 */
export function githubMachine(...more: readonly Language[]): Machine {
  return workflowMachineWith(GITHUB_OPS, GITHUB_LANGUAGE, ...more);
}

/** The contexts of GitHub that an expression can read, beside the names of the workflow language. */
export const GITHUB_NAMES: readonly string[] = ["github", "vars", "runner", "strategy"];

/** The call namespaces of GitHub: an input of such a call can hold a secret. */
export const GITHUB_CALLS: readonly string[] = ["github"];

/** The values of the GitHub contexts that a builder offers at each position, as reference documents. */
export const GITHUB_CONTEXT_CHOICES: readonly RefChoice[] = [
  ["github", "event_name"],
  ["github", "ref"],
  ["github", "ref_name"],
  ["github", "sha"],
  ["github", "actor"],
  ["github", "repository"],
  ["github", "run_id"],
  ["github", "event", "pull_request", "number"],
  ["github", "workspace"],
  ["runner", "os"],
  ["runner", "temp"],
].map((path) => ({ group: String(path[0]), label: path.join("."), doc: { type: "ref", value: ["names", ...path] } }));
