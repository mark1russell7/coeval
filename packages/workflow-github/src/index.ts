import { type WorkflowCheckOptions, type WorkflowIssue, checkWorkflow } from "@mark1russell7/workflow";
import { scriptInjections } from "./inject.ts";
import { GITHUB_CALLS, GITHUB_NAMES, githubMachine } from "./language.ts";

export { type ReadTrust, moveToEnv, readTrust, scriptInjections } from "./inject.ts";
export { GITHUB_FUNCTIONS, GITHUB_SYNTAX, parseExpression, printExpression, splitText } from "./expression.ts";
export type { ExpressionIssue, ExpressionResult, TextPart } from "./expression.ts";
export { GITHUB_CALLS, GITHUB_CONTEXT_CHOICES, GITHUB_LANGUAGE, GITHUB_NAMES, GITHUB_OPS, GITHUB_VERSION, githubMachine } from "./language.ts";
export { GITHUB_LAYER, fromGitHub, readText, sameJson, toGitHub, toGitHubObject } from "./yaml.ts";
export type { ImportIssue, ImportOptions, ImportResult, TextValue } from "./yaml.ts";

/**
 * This function checks a workflow from GitHub with the machine of the add-on. The contexts of GitHub are names, an
 * input of a `github` call can hold a secret, and the secrets of the repository need no declaration. A script that
 * reads an untrusted value with `${{ }}` is an error (`scriptInjections`).
 *
 * @param doc - The workflow document.
 * @param options - More options of `checkWorkflow`.
 * @returns The problems.
 */
export function checkGitHub(doc: unknown, options: WorkflowCheckOptions = {}): readonly WorkflowIssue[] {
  const issues = checkWorkflow(doc, {
    machine: githubMachine(),
    openSecrets: true,
    ...options,
    hostNames: [...GITHUB_NAMES, ...(options.hostNames ?? [])],
    callNamespaces: [...GITHUB_CALLS, ...(options.callNamespaces ?? [])],
  });
  return [...issues, ...scriptInjections(doc)];
}
