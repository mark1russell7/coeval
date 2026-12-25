/**
 * The calls between the runs of a host, for a view: the runs that a run called, and the runs above it (D397).
 *
 * - A step can call a workflow. The trigger id of the called run is the key of the call. The entry `effect-start` of the
 *   calling run has the same key, so the two records name one call. The entry `child` has the key and the run id.
 * - A host keeps one small document for each run (`RunHead`), so a list of runs needs no record. The document of a called
 *   run has the field `parent`, which `runParentOf` gives.
 * - `calledRunFacts` gives the name and the state of each run to the graph of its caller.
 * - `callsOutsideGraph` gives the calls that the graph does not show, and `callStackOf` gives the runs above a run.
 * - Each function is pure. The entry `/views` has no import of the engine, so a page can use it.
 */
import { readArray, readText, textOf } from "@mark1russell7/optional/read";
import type { RunState } from "./graph.ts";
import type { RunEntry, RunStatus } from "./record.ts";

/** The parent of a child run, as the document of the child run keeps it. */
export interface RunParent {
  /** The id of the run that called this run. */
  readonly run: string;
  /** The key of the call. It is the trigger id of the child run. */
  readonly key: string;
  /** The step instance of the call, for example `build/test`. A parent record that does not read gives no step. */
  readonly step?: string;
  /** The id of the trace of the call. The parent run and the child run have the same trace. */
  readonly trace?: string;
}

/** The fields of the document of a run that the views read. A host keeps such a document next to the record. */
export interface RunHead {
  readonly id: string;
  readonly workflow?: unknown;
  readonly status?: unknown;
  readonly trigger?: unknown;
  readonly triggerId?: unknown;
  readonly parent?: unknown;
}

/** One call of a workflow by a step of a run. */
export interface RunCall {
  readonly key: string;
  readonly step: string;
  /** The path of the called procedure, for example `wf.team.report`. */
  readonly procedure: string;
  /** The child run. It is absent when the host has no document of it: a refused call, or a run that the host removed. */
  readonly run?: string;
  readonly workflow: string;
  readonly status?: string;
  /** `start` for a step that does not wait for the end of the child run. A step that waits has no mode here. */
  readonly mode?: "start";
}

/** One run on the call stack, the oldest first. */
export interface StackRun {
  readonly run: string;
  readonly workflow: string;
  /** The step of this run that called the next run of the stack. */
  readonly step?: string;
  /** `true` when the host has the document of the run, so the view can open it. */
  readonly known: boolean;
}

/** The name and the state of a run, for the graph of its caller. The graph shows them on the node of the call step. */
export interface CalledRunFacts {
  readonly name: string;
  readonly state: RunState;
}

/** The state in the graph of each final status of a run. A run with no final status is in progress. */
const END_STATES: Readonly<Record<RunStatus, RunState>> = { succeeded: "done", cancelled: "skipped", failed: "failed", refused: "failed", invalid: "failed", "in-doubt": "failed" };

/** The options of the functions that find the calls of a run. */
export interface RunCallOptions {
  /**
   * This function gives the id of the workflow that a call starts, or `undefined` for a call of another procedure. The host
   * knows the paths of its workflow procedures. Without it, only a call with an entry `child` counts, and the path of
   * the procedure is the id.
   */
  readonly called?: (procedure: string, payload: unknown) => string | undefined;
}

/** This function gives the step instance of the address of a call: the text before its `@`. */
export function stepOfAddress(at: string): string {
  const cut = at.indexOf("@");
  return cut < 0 ? at : at.slice(0, cut);
}

/** This function gives the step instance of the call with a key, or `undefined` when the record has no such call. */
export function stepOfCall(entries: readonly RunEntry[], key: string): string | undefined {
  const call = entries.find((entry) => entry.type === "effect-start" && entry.key === key);
  return call?.type === "effect-start" ? stepOfAddress(call.at) : undefined;
}

/**
 * This function gives the parent of a run from its start entry, or `undefined` for a run that no step started.
 *
 * @param start - The start entry of the child run.
 * @param read - The read of the record of the parent run. A read that throws gives a parent with no step.
 * @param trace - The id of the active trace.
 */
export function runParentOf(start: Extract<RunEntry, { type: "start" }>, read: (run: string) => readonly RunEntry[], trace?: string): RunParent | undefined {
  const { trigger } = start;
  const parent = trigger.kind === "call" ? trigger.origin?.at(-1) : undefined;
  if (parent === undefined) return undefined;
  let step: string | undefined;
  try {
    step = stepOfCall(read(parent.run), trigger.id);
  } catch {
    // The record of the parent does not read. The called run still names its parent.
  }
  return { run: parent.run, key: trigger.id, ...(step === undefined ? {} : { step }), ...(trace === undefined ? {} : { trace }) };
}

/** This function gives the name of a run for a person: the name of its workflow, or a short id. */
const nameOf = (run: string, head: RunHead | undefined): string => readText(head?.workflow) ?? run.slice(0, 12);

/**
 * This function gives the calls of workflows in the record of a run, in the order of their start. Two tries of one call have one key, so they give one call.
 *
 * @param entries - The entries of the record of the run.
 * @param heads - The documents of the runs that the reader can read.
 * @param options - The rule of the host for the calls of a workflow.
 */
export function callsOfRun(entries: readonly RunEntry[], heads: readonly RunHead[], options: RunCallOptions = {}): readonly RunCall[] {
  const children = new Map(heads.flatMap((head) => (head.trigger === "call" && typeof head.triggerId === "string" ? [[head.triggerId, head] as const] : [])));
  const modes = new Map(entries.flatMap((entry) => (entry.type === "child" ? [[entry.key, entry.mode] as const] : [])));
  const called = (entry: RunEntry & { readonly type: "effect-start" }): string | undefined => (options.called === undefined ? (modes.has(entry.key) ? entry.procedure : undefined) : options.called(entry.procedure, entry.payload));
  const calls = new Map<string, RunCall>();
  for (const entry of entries) {
    if (entry.type !== "effect-start" || calls.has(entry.key)) continue;
    const id = called(entry);
    if (id === undefined) continue;
    const child = children.get(entry.key);
    const status = readText(child?.status);
    const workflow = child === undefined ? id : nameOf(child.id, child);
    calls.set(entry.key, { key: entry.key, step: stepOfAddress(entry.at), procedure: entry.procedure, workflow, ...(child === undefined ? {} : { run: child.id }), ...(status === undefined ? {} : { status }), ...(modes.get(entry.key) === "start" ? { mode: "start" as const } : {}) });
  }
  return [...calls.values()];
}

/**
 * This function gives the calls of a run that its graph does not show as a node with a run to open:
 *
 * - a call with no entry `child` in the record, for example a call of a procedure of the host that starts a run
 * - a call whose run has no document.
 */
export function callsOutsideGraph(entries: readonly RunEntry[], heads: readonly RunHead[], options: RunCallOptions = {}): readonly RunCall[] {
  const shown = new Set(entries.flatMap((entry) => (entry.type === "child" ? [entry.key] : [])));
  return callsOfRun(entries, heads, options).filter((call) => call.run === undefined || !shown.has(call.key));
}

/** This function gives the name and the state of each run by its id, for the call steps of the run graph. */
export function calledRunFacts(heads: readonly RunHead[]): Readonly<Record<string, CalledRunFacts>> {
  const states = new Map<string, RunState>(Object.entries(END_STATES));
  return Object.fromEntries(heads.map((head) => [head.id, { name: nameOf(head.id, head), state: states.get(readText(head.status) ?? "") ?? "running" }]));
}

/**
 * This function gives the runs above a run, the oldest first. The trigger of the run has the trace of its origin.
 * A run that a person, a schedule or a source started has an empty stack.
 */
export function callStackOf(entries: readonly RunEntry[], heads: readonly RunHead[]): readonly StackRun[] {
  const start = entries[0];
  if (start?.type !== "start") return [];
  const byId = new Map(heads.map((head) => [head.id, head]));
  const above = readArray(start.trigger.origin, (one) => textOf(one, "run")) ?? [];
  const path = [...above, start.run];
  return above.map((run, index) => {
    const head = byId.get(run);
    // The run below this one names its step. The last one of the path is the shown run.
    const step = textOf(byId.get(path[index + 1] ?? "")?.parent, "step");
    return { run, workflow: nameOf(run, head), known: head !== undefined, ...(step === undefined ? {} : { step }) };
  });
}
