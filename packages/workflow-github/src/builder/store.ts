import { getIn } from "@mark1russell7/workflow";

/** The mode of a saved workflow: a general workflow calls procedures, a GitHub workflow uses actions and scripts. */
export type SavedMode = "general" | "github";

/** A saved workflow: its id, its name, its mode, its workspace, the time of its last save and its document. */
export interface SavedWorkflow {
  readonly id: string;
  readonly name: string;
  readonly mode: SavedMode;
  readonly workspace: string;
  readonly updated: string;
  readonly doc: unknown;
}

/**
 * The store port of the builder. A host gives it, for example a page that keeps the workflows of a workspace in its
 * database. The builder keeps no workflow of its own.
 */
export interface WorkflowStore {
  /** This function gives the saved workflows of the workspace. */
  readonly list: () => Promise<readonly SavedWorkflow[]>;
  /** This function writes a workflow. A save with the id of a saved workflow replaces it. */
  readonly save: (workflow: SavedWorkflow) => Promise<void>;
  /** This function removes the workflow with this id. */
  readonly remove: (id: string) => Promise<void>;
}

/** The props of the builder. A host with a store gets the bar of the saved workflows of its workspace. */
export interface WorkflowBuilderProps {
  readonly store?: WorkflowStore;
  readonly workspace?: string;
  /**
   * The catalog of starts of the workspace, of the format `workflow.starts/1`: its events and its feeds. Without it,
   * the builder shows a sample catalog.
   */
  readonly starts?: unknown;
  /**
   * The catalog of procedures of the host: a manifest of the format `procedures.manifest/1`. It goes before
   * `manifestUrl`. Without the two, the builder shows a sample catalog.
   */
  readonly manifest?: unknown;
  /** The address of the manifest of the host. The builder loads it when it starts, thus a person types no address. */
  readonly manifestUrl?: string;
  /**
   * The hosts that run procedures for the workspace. A step that calls a procedure of another host gets a warning.
   * Without it, the check does not compare hosts.
   */
  readonly hosts?: readonly string[];
}

/** The forms of known secret values: tokens of GitHub, npm, Slack, OpenAI and Anthropic, and keys of AWS and of private key files. */
const SECRET_FORMS: readonly (readonly [string, RegExp])[] = [
  ["a GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{30,}/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["an API key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/],
  ["an AWS key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/**
 * This function finds a secret value in a document. A workflow holds the names of its secrets only, and the runner
 * gets each value from the host. The answer is the place and the kind of each value that looks like a secret.
 */
export function secretValuesIn(doc: unknown): readonly { readonly at: string; readonly kind: string }[] {
  const found: { at: string; kind: string }[] = [];
  const walk = (value: unknown, at: string, depth: number): void => {
    if (depth > 64) return;
    if (typeof value === "string") {
      for (const [kind, form] of SECRET_FORMS) if (form.test(value)) found.push({ at: at === "" ? "/" : at, kind });
      return;
    }
    if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${at}/${String(index)}`, depth + 1));
    else if (typeof value === "object" && value !== null) for (const [key, item] of Object.entries(value)) walk(item, `${at}/${key}`, depth + 1);
  };
  walk(doc, "", 0);
  return found;
}

/** This function gives a new id for a saved workflow, from its name and the time. */
export function savedId(name: string, now: Date): string {
  // One split on runs of other characters: linear in the length of the name, with no trim pattern that backtracks.
  const base = name.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "").join("-").slice(0, 40) || "workflow";
  return `${base}-${now.getTime().toString(36)}`;
}

/** This function gives the name of a workflow document, or a default name. */
export function nameOf(doc: unknown): string {
  const name = getIn(doc, ["value", "name"]);
  return typeof name === "string" && name.trim() !== "" ? name.trim() : "My workflow";
}
