import { isRecord } from "@mark1russell7/coeval";
import { MANIFEST_FORMAT, getIn } from "@mark1russell7/workflow";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import { foldRunRecord, runFold, runGraphOf, type RunGraphNode } from "@mark1russell7/workflow-runner/graph";
import { jobIds } from "../builder/simple.ts";
import { stepProcedure, workflowStepTitle } from "../builder/model.ts";
import { clockText, spanText } from "../builder/RunGraphView.tsx";

/** One procedure of the list that a host gives to the builder: its key, and one line about it. */
export interface ProcedureItem {
  readonly key: string;
  readonly description?: string;
}

/** This function tells if a value is a workflow document: a record with a type and a record as value. */
export function isWorkflowDoc(value: unknown): boolean {
  return isRecord(value) && typeof value["type"] === "string" && isRecord(value["value"]);
}

/** This function tells if a value is an entry of a run record: a record with a text in `type`. */
export function isRunEntry(value: unknown): value is RunEntry {
  return isRecord(value) && typeof value["type"] === "string";
}

/** This function counts the steps of all the jobs of a workflow document. */
export function stepCount(doc: unknown): number {
  let count = 0;
  for (const job of jobIds(doc)) {
    const steps = getIn(doc, ["value", "jobs", job, "value", "steps"]);
    if (Array.isArray(steps)) count += steps.length;
  }
  return count;
}

/**
 * This function gives the manifest of procedures (the format `procedures.manifest/1`) for a list of keys. The builder reads
 * its catalog from a manifest. An entry has the key, the path of its parts, and an empty input.
 */
export function manifestOfProcedures(items: readonly ProcedureItem[]): unknown {
  return {
    format: MANIFEST_FORMAT,
    hash: "given",
    procedures: items.map((item) => ({
      path: item.key.split("."),
      key: item.key,
      ...(item.description === undefined ? {} : { description: item.description }),
      input: { type: "object", properties: {} },
    })),
  };
}

/**
 * This function gives the text of a workflow document, one line each. The lines have its name, then each job with its needs
 * and each step with its procedure. A person who does not see the builder reads these lines.
 */
export function outlineOfWorkflow(doc: unknown): readonly string[] {
  const name = getIn(doc, ["value", "name"]);
  const lines = [`Workflow: ${typeof name === "string" && name !== "" ? name : "no name"}`];
  const ids = jobIds(doc);
  lines.push(ids.length === 0 ? "The workflow has no job." : `${String(ids.length)} ${ids.length === 1 ? "job" : "jobs"}.`);
  for (const job of ids) {
    const needs = getIn(doc, ["value", "jobs", job, "value", "needs"]);
    const after = Array.isArray(needs) && needs.length > 0 ? ` after ${needs.map(String).join(", ")}` : "";
    lines.push(`Job ${job}${after}:`);
    const steps = getIn(doc, ["value", "jobs", job, "value", "steps"]);
    const list = Array.isArray(steps) ? steps : [];
    if (list.length === 0) lines.push("  no step");
    list.forEach((step: unknown, index) => {
      const procedure = stepProcedure(step);
      lines.push(`  ${String(index + 1)}. ${workflowStepTitle(step)}${procedure === undefined ? "" : ` (procedure ${procedure})`}`);
    });
  }
  return lines;
}

/** One row of the table of a run: a job or a step with its state and its time. */
export interface RunRow {
  readonly kind: "job" | "step";
  readonly name: string;
  readonly job: string;
  readonly state: string;
  readonly status: string;
  readonly started: string;
  readonly duration: string;
}

const NO_ROWS: readonly RunRow[] = [];

/** This function gives the rows of the table of a run: each job, and under it each step, from the fold of the entries. */
export function runRows(entries: readonly RunEntry[]): readonly RunRow[] {
  if (entries.length === 0) return NO_ROWS;
  const graph = runGraphOf(foldRunRecord(runFold(), entries));
  const row = (node: RunGraphNode): RunRow => ({
    kind: node.kind === "job" ? "job" : "step",
    name: node.label,
    job: node.job ?? node.id.replace(/^job:/, ""),
    state: node.state,
    status: node.status ?? "",
    started: clockText(node.started),
    duration: spanText(node.started, node.ended),
  });
  const jobs = graph.nodes.filter((node) => node.kind === "job");
  return jobs.flatMap((job) => [row(job), ...graph.nodes.filter((node) => node.kind === "step" && node.job === job.id.slice("job:".length)).map(row)]);
}
