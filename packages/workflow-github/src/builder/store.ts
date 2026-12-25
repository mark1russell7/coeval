import type { ProposalDecision } from "@mark1russell7/coeval/versions";
import { getIn } from "@mark1russell7/workflow";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import type { Operation, WorkflowChange } from "@mark1russell7/workflow";
import type { NextFiresPort } from "./NextStarts.tsx";
import type { StarterBlank } from "../starters.ts";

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

/** A starter of a workspace: a workflow with blanks that a person of the workspace saved. It is JSON data. */
export interface SavedStarter {
  readonly id: string;
  readonly title: string;
  /** What the workflow does, and what it needs. It can be empty. */
  readonly summary: string;
  readonly mode: SavedMode;
  readonly workspace: string;
  /** The time of the last save, as an ISO 8601 text. */
  readonly updated: string;
  readonly doc: unknown;
  /** The blanks. The hint of a blank can be empty. */
  readonly blanks: readonly StarterBlank[];
}

/** The store port of the starters of a workspace. The builder keeps no starter of its own. */
export interface StarterStore {
  /** This function gives the starters of the workspace. */
  readonly list: () => Promise<readonly SavedStarter[]>;
  /** This function writes a starter. A save with the id of a saved starter replaces it. */
  readonly save: (starter: SavedStarter) => Promise<void>;
  /** This function removes the starter with this id, for each person of the workspace. */
  readonly remove: (id: string) => Promise<void>;
}

/** The value of an attribute of a span. */
export type SpanValue = string | number | boolean;

/** A span of the tracer port: the part of an OpenTelemetry `Span` that the builder uses. */
export interface BuilderSpan {
  readonly setAttribute: (key: string, value: SpanValue) => unknown;
  /** The code is the code of OpenTelemetry: 1 is OK and 2 is ERROR. */
  readonly setStatus: (status: { readonly code: number; readonly message?: string }) => unknown;
  readonly end: () => void;
}

/**
 * The tracer port of the builder: the part of an OpenTelemetry `Tracer` that the builder uses. A host gives its tracer,
 * for example `trace.getTracer("workflow-builder")`. The builder registers no tracer of its own.
 */
export interface BuilderTracer {
  readonly startSpan: (name: string, options?: { readonly attributes?: Readonly<Record<string, SpanValue>> }) => BuilderSpan;
}

/** The names of the spans of the builder. */
export const BUILDER_SPANS = {
  /** One span for each operation of the builder on the document. */
  edit: "workflow.builder.edit",
  /** One span for each run from the builder. */
  run: "workflow.builder.run",
  /** One span for each request to open another workflow, and one for each answer to the question about the unsaved edits. */
  replace: "workflow.builder.replace",
  /** One span for each save and each remove of a starter of the workspace. */
  starter: "workflow.builder.starter",
  /** One span for each decision of a person about a proposal. */
  proposal: "workflow.builder.proposal",
} as const;

/** A request of the builder to run the open workflow. The host runs it, with the grants of the workspace. */
export interface BuilderRunRequest {
  /** The workflow document, as the builder shows it. */
  readonly doc: unknown;
  /** The workspace of the builder, from the props. */
  readonly workspace: string | undefined;
  /** The host gives each entry of the run record here, as the run makes it. */
  readonly onEntry: (entry: RunEntry) => void;
  /** The signal of the Stop button. */
  readonly signal: AbortSignal;
}

/** The end of a run from the builder. A `RunResult` of the runner has this shape. */
export interface BuilderRunResult {
  readonly run: string;
  readonly status: string;
  readonly why: string;
  readonly entries: readonly RunEntry[];
}

/** The views of the builder: the simple column of blocks, or the full form. The two views edit one document. */
export type BuilderView = "simple" | "full";

/**
 * The change of one edit of the builder: an operation of the table of operations (`op` and its input), `undo`, `redo`,
 * `load` of another workflow, or `keep`. The change is data, so a host can keep it, send it or replay it. A `keep` has
 * the changes of a proposal that the person kept, and `applyWorkflowChanges` of `@mark1russell7/workflow` applies them.
 */
export type BuilderChange = Operation | { readonly op: "undo" } | { readonly op: "redo" } | { readonly op: "load" } | { readonly op: "keep"; readonly proposal: string; readonly changes: readonly WorkflowChange[] };

/** The change of an edit that loads another workflow. It is not an operation of the table, so the builder code reads it from here. */
export const LOAD_CHANGE: BuilderChange = { op: "load" };

/** This function gives the change of an edit that keeps changes of a proposal. It is not an operation of the table. */
export const keepChange = (proposal: string, changes: readonly WorkflowChange[]): BuilderChange => ({ op: "keep", proposal, changes });

/** One edit of the builder: the change and the document after it. */
export interface BuilderEdit {
  readonly change: BuilderChange;
  /** The workflow document after the change. */
  readonly doc: unknown;
}

/**
 * A proposal for the open workflow, for example from an agent. The function `diffWorkflow` of `@mark1russell7/workflow`
 * gives the changes between two documents.
 */
export interface BuilderProposal {
  /** The id of the proposal. The builder shows a proposal again only with a new id. */
  readonly id: string;
  /** The name of the sender, for the title of the card. */
  readonly by?: string;
  /** The words of the sender for the person. */
  readonly note?: string;
  readonly changes: readonly WorkflowChange[];
}

/** The decision of a person about a proposal. The open workflow has the kept changes, and a save writes it. */
export interface BuilderDecision {
  /** The id of the proposal. */
  readonly id: string;
  /** One decision for each change, in the order of the proposal. */
  readonly decisions: readonly ProposalDecision[];
  /** The workflow document after the kept changes. */
  readonly doc: unknown;
}

/** The props of the builder. A host with a store gets the bar of the saved workflows of its workspace. */
export interface WorkflowBuilderProps {
  readonly store?: WorkflowStore;
  /**
   * The store of the starters of the workspace. With it, the gallery shows them before the starters of the builder, and
   * a person can save the open workflow as a starter.
   */
  readonly starters?: StarterStore;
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
  /**
   * The port of the next fire times of a cron line. A schedule shows its next starts, or the reason that it has none. The
   * default is `nextFires` of `@mark1russell7/workflow` with `@mark1russell7/algebra/cron`.
   */
  readonly nextFires?: NextFiresPort;
  /** The first view. The default is `full`. A person changes the view in the bar. */
  readonly view?: BuilderView;
  /** The first document. Without it, the builder starts with a new workflow. A new value after the first render has no effect: a host mounts the builder again to load another document. */
  readonly doc?: unknown;
  /** The id of the first document in the store of the host. The picker leaves out this workflow, because a call of itself is a cycle. */
  readonly workflowId?: string;
  /** This function gets each edit: the change and the new document. It gets no call for the first document. */
  readonly onEdit?: (edit: BuilderEdit) => void;
  /**
   * A proposal for the open workflow. The builder shows each change with a check box, and the person keeps or drops it.
   * The kept changes are one step of undo. A proposal goes away when the person opens another workflow.
   */
  readonly proposal?: BuilderProposal;
  /** This function gets the decision of the person about the proposal. `onEdit` gets the kept changes before it, as one edit. */
  readonly onDecide?: (decision: BuilderDecision) => void;
  /**
   * The run port of the host. Without it, the button Run is off, and the simple view tells why. The host runs the
   * document with the grants of the workspace, and gives each entry of the record to `onEntry`.
   */
  readonly run?: (request: BuilderRunRequest) => Promise<BuilderRunResult>;
  /** The tracer port of the host. The builder makes a span for each edit, each undo, each redo and each run. */
  readonly tracer?: BuilderTracer;
  /**
   * The workspaces that a person can save into. With two or more and `onWorkspace`, the bar of the builder shows a
   * menu of the workspaces in place of the name of the workspace.
   */
  readonly workspaces?: readonly string[];
  /** This function gets the workspace that a person selects in the bar. The host then gives its store and its workspace. */
  readonly onWorkspace?: (workspace: string) => void;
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
