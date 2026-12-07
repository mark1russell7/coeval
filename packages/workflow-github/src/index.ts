import { type WorkflowCheckOptions, type WorkflowIssue, checkWorkflow } from "@mark1russell7/workflow";
import { githubContextIssues } from "./contexts.ts";
import { scriptInjections } from "./inject.ts";
import { GITHUB_CALLS, GITHUB_NAMES, githubMachine } from "./language.ts";

export { type ContextRule, type ScriptOutputs, GITHUB_CONTEXT_TABLE, contextKeyAt, githubChoicesAt, githubContextIssues, scriptOutputs } from "./contexts.ts";
export { type ReadTrust, moveToEnv, readTrust, scriptInjections } from "./inject.ts";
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
  return [...issues, ...contexts, ...scriptInjections(doc)];
}
