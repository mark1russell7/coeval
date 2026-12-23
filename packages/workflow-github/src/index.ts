import { isRecord } from "@mark1russell7/coeval";
import { type WorkflowCheckOptions, type WorkflowIssue, checkWorkflow, getIn } from "@mark1russell7/workflow";
import { githubContextIssues } from "./contexts.ts";
import { scriptInjections } from "./inject.ts";
import { GITHUB_CALLS, GITHUB_NAMES, githubMachine } from "./language.ts";

export { type ContextRule, type ScriptOutputs, GITHUB_CONTEXT_TABLE, contextKeyAt, githubChoicesAt, githubContextIssues, githubOutputChoicesAt, scriptOutputs } from "./contexts.ts";
export { type ReadTrust, moveToEnv, readTrust, scriptInjections } from "./inject.ts";
export { GITHUB_OPERATIONS } from "./operations.ts";
export { GITHUB_FUNCTIONS, GITHUB_SYNTAX, parseExpression, printExpression, splitText } from "./expression.ts";
export type { ExpressionIssue, ExpressionResult, TextPart } from "./expression.ts";
export { GITHUB_CALLS, GITHUB_CONTEXT_CHOICES, GITHUB_LANGUAGE, GITHUB_NAMES, GITHUB_OPS, GITHUB_VERSION, githubMachine } from "./language.ts";
export { GITHUB_LAYER, fromGitHub, readText, sameJson, toGitHub, toGitHubObject } from "./yaml.ts";
export type { ImportIssue, ImportOptions, ImportResult, TextValue } from "./yaml.ts";

/** The codes of the core check that already tell about a name or a secret at a path. */
const NAME_CODES: ReadonlySet<string> = new Set(["ref-name", "ref-step", "secret-place", "secret-ref"]);

/**
 * This function checks a workflow from GitHub with the machine of the add-on. The contexts of GitHub are names, an
 * input of a `github` call can hold a secret, and the secrets of the repository need no declaration. GitHub reads the
 * keys of an object without case.
 *
 * - A script that reads an untrusted value with `${{ }}` is an error (`scriptInjections`).
 * - A context or a special function that GitHub does not give at a key is an error (`githubContextIssues`).
 * - A read of a GitHub step that the step does not give is an error or a warning (`githubContextIssues`).
 * - A step with a repeat rule and a group of jobs that repeats are errors (`github-repeat`), because GitHub Actions has no loop.
 *
 * @param doc - The workflow document.
 * @param options - More options of `checkWorkflow`.
 * @returns The problems.
 */
export function checkGitHub(doc: unknown, options: WorkflowCheckOptions = {}): readonly WorkflowIssue[] {
  const issues = checkWorkflow(doc, {
    machine: githubMachine(),
    openSecrets: true,
    caseless: true,
    ...options,
    hostNames: [...GITHUB_NAMES, ...(options.hostNames ?? [])],
    callNamespaces: [...GITHUB_CALLS, ...(options.callNamespaces ?? [])],
  });
  // The core check already tells about a name at these paths. One problem at a path is enough.
  const told = new Set(issues.filter((issue) => NAME_CODES.has(issue.code)).map((issue) => JSON.stringify(issue.at)));
  const contexts = githubContextIssues(doc).filter((issue) => !told.has(JSON.stringify(issue.at)));
  return [...issues, ...contexts, ...scriptInjections(doc), ...procedureSteps(doc), ...repeatSteps(doc), ...repeatGroups(doc)];
}

/**
 * This function finds each step with a repeat rule (D254). GitHub Actions has no loop, thus such a step is an error of
 * the code `github-repeat` in a GitHub workflow.
 */
function repeatSteps(doc: unknown): readonly WorkflowIssue[] {
  const jobs = getIn(doc, ["value", "jobs"]);
  if (!isRecord(jobs)) return [];
  return Object.entries(jobs).flatMap(([id, job]) => {
    const steps = getIn(job, ["value", "steps"]);
    return (Array.isArray(steps) ? steps : []).flatMap((step: unknown, index) => {
      if (getIn(step, ["value", "repeat"]) === undefined) return [];
      const at = ["value", "jobs", id, "value", "steps", index, "value", "repeat"];
      return [{ level: "error" as const, code: "github-repeat", at, message: "GitHub Actions has no loop, thus a step of a GitHub workflow cannot repeat. Remove the repeat rule." }];
    });
  });
}

/** This function finds each group of jobs that repeats (D361). GitHub Actions has no such group, thus it is an error of the code `github-repeat`. */
function repeatGroups(doc: unknown): readonly WorkflowIssue[] {
  const groups = getIn(doc, ["value", "groups"]);
  if (!isRecord(groups)) return [];
  return Object.keys(groups).map((id) => ({ level: "error" as const, code: "github-repeat", at: ["value", "groups", id], message: `GitHub Actions has no loop, thus the jobs of the group ${id} cannot repeat. Remove the group.` }));
}

/**
 * This function finds each step that calls a procedure of a catalog. GitHub Actions runs actions, scripts and called
 * workflows only, thus such a step is an error of the code `step-call` in a GitHub workflow.
 */
function procedureSteps(doc: unknown): readonly WorkflowIssue[] {
  const jobs = getIn(doc, ["value", "jobs"]);
  if (!isRecord(jobs)) return [];
  return Object.entries(jobs).flatMap(([id, job]) => {
    const steps = getIn(job, ["value", "steps"]);
    return (Array.isArray(steps) ? steps : []).flatMap((step: unknown, index) => {
      const kind = getIn(step, ["value", "do", "type"]);
      if (!Array.isArray(kind) || kind[0] !== "procedure") return [];
      const at = ["value", "jobs", id, "value", "steps", index, "value", "do"];
      return [{ level: "error" as const, code: "step-call", at, message: `The step calls the procedure ${kind.slice(1).join(".")}. A GitHub workflow uses actions, scripts and called workflows only.` }];
    });
  });
}
