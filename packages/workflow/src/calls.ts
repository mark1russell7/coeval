import { shortestPath, stronglyConnectedComponents } from "@mark1russell7/collections/graph";
import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { recursionDepthOf, refsIn } from "./check.ts";
import { pathOfWorkflow } from "./procedure.ts";

type Rec = Readonly<Record<string, unknown>>;
const recordOr = (value: unknown): Rec => (isRecord(value) ? value : {});
const listOr = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** One workflow of a set: its id in the store, and its document. */
export interface WorkflowOfSet {
  readonly id: string;
  /** The document `{ type: "workflow", value }`. A value of another form calls nothing, and nothing calls it. */
  readonly doc: unknown;
}

/** The options of `workflowDependents` and `workflowCallCycles`. */
export interface WorkflowCallOptions {
  /** The first segments of the path of each workflow procedure, as in `procedureOfWorkflow`. The default is `["workflow"]`. */
  readonly prefix?: readonly string[];
  /**
   * Only for `workflowCallCycles`. With `true`, the result has only the cycles with no limit: no workflow on such a cycle states a
   * recursion limit (`recursionDepthOf`). A host refuses the save of a workflow on one of them. The default is `false`: each cycle is in the result.
   */
  readonly unlimited?: boolean;
}

/** One workflow that calls a given workflow, as `workflowDependents` gives it. */
export interface WorkflowDependent {
  /** The id of the caller. */
  readonly id: string;
  /** The names of the outputs that the caller reads, sorted, each one time. A name can be absent from the called workflow. */
  readonly outputs: readonly string[];
  /** True: the caller also reads all the outputs as one value, thus each change of an output can change the caller. */
  readonly whole: boolean;
}

/** One group of workflows that call each other, as `workflowCallCycles` gives it. */
export interface WorkflowCallCycle {
  /** The ids of all the workflows of the group, in the order of the set. Each one calls each other one, directly or through others. */
  readonly workflows: readonly string[];
  /** A shortest cycle through the first workflow of the group. It starts and ends with that id: `["a", "b", "a"]`. */
  readonly path: readonly string[];
}

/** The reads of the outputs of one called workflow. */
interface Reads {
  readonly outputs: Set<string>;
  whole: boolean;
}

/** This function gives the text that identifies a procedure path. A segment can hold a dot, thus a join with dots is not safe. */
const keyOf = (path: readonly unknown[]): string => JSON.stringify(path);

/** This function gives the path key of the procedure that a document calls, or undefined when it is not a call. */
const calledBy = (doc: unknown): string | undefined => (isEnvelope(doc) && Array.isArray(doc.type) && doc.type[0] === "procedure" ? keyOf(doc.type.slice(1)) : undefined);

/** This function gives the path key of each call in a value. A literal is data, thus a call in it does not run. */
function callsIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) callsIn(item, out);
  else if (isRecord(value)) {
    if (isEnvelope(value) && value.type === "lit") return out;
    const call = calledBy(value);
    if (call !== undefined) out.push(call);
    for (const item of Object.values(value)) callsIn(item, out);
  }
  return out;
}

/**
 * This function gives each procedure that a workflow calls, by its path key, with the outputs that the workflow reads.
 * Only the field `do` of a step can run a call. The value of a step is the value of its call.
 */
function callsOf(doc: unknown): ReadonlyMap<string, Reads> {
  const calls = new Map<string, Reads>();
  if (!isEnvelope(doc) || doc.type !== "workflow") return calls;
  const readsOf = (call: string): Reads => {
    const known = calls.get(call) ?? { outputs: new Set<string>(), whole: false };
    calls.set(call, known);
    return known;
  };
  /** This function records a read of the value of a call. The rest of the reference starts with the name of the output. */
  const read = (call: string | undefined, rest: readonly unknown[]): void => {
    if (call === undefined) return;
    const [output] = rest;
    if (typeof output === "string") readsOf(call).outputs.add(output);
    else readsOf(call).whole = true;
  };
  for (const job of Object.values(recordOr(recordOr(doc.value)["jobs"]))) {
    const j = isEnvelope(job) ? recordOr(job.value) : {};
    /** The call of each earlier step of the job, by the id of the step. */
    const steps = new Map<string, string | undefined>();
    const readIn = (expr: unknown, pass?: string): void => {
      for (const { path } of refsIn(expr, [])) {
        const [root, name, key, ...rest] = path;
        if (root !== "names") continue;
        if (name === "pass" && key === "value") read(pass, rest);
        else if (name === "steps" && typeof key === "string") read(steps.get(key), rest);
        // A read of the name `steps` with no id takes the value of each earlier step.
        else if (name === "steps") for (const call of steps.values()) read(call, []);
      }
    };
    for (const step of listOr(j["steps"])) {
      const s = isEnvelope(step) ? recordOr(step.value) : {};
      const called = calledBy(s["do"]);
      if (called !== undefined) readsOf(called);
      // A step in the mode `start` gives the id of the run. Thus a read of its value reads no output of the workflow.
      const call = s["mode"] === "start" ? undefined : called;
      // The value of a call in an input goes into the input as one value.
      for (const inner of callsIn(isEnvelope(s["do"]) ? s["do"].value : undefined)) readsOf(inner).whole = true;
      for (const field of ["if", "do", "env"]) readIn(s[field]);
      const repeat = recordOr(s["repeat"]);
      for (const field of ["until", "carry"]) readIn(repeat[field], call);
      if (typeof s["id"] === "string") steps.set(s["id"], call);
    }
    readIn(j["outputs"]);
  }
  return calls;
}

/** This function gives the documents of a set by their ids, in the order of the set. The first one with an id counts. */
function docsOf(workflows: Iterable<WorkflowOfSet>): ReadonlyMap<string, unknown> {
  const docs = new Map<string, unknown>();
  for (const { id, doc } of workflows) if (!docs.has(id)) docs.set(id, doc);
  return docs;
}

/** This function gives the path key of the procedure of a workflow, or undefined when the document is not a workflow. */
const procedureKey = (id: string, doc: unknown, options: WorkflowCallOptions): string | undefined =>
  isEnvelope(doc) && doc.type === "workflow" ? keyOf(pathOfWorkflow(doc, { ...options, id })) : undefined;

/**
 * This function gives the workflows of a set that call one workflow, with the outputs that each caller reads. A host
 * calls it when a person saves a workflow: an output that a caller reads and that is gone breaks the caller.
 *
 * - A call names the path of `procedureOfWorkflow`: the prefix, the workspace and the id.
 * - A read is a reference to a step that makes the call, or to `pass.value` in the repeat rule of that step.
 * - A step in the mode `start` gives the id of the run, thus a read of its value is not a read of an output.
 * - A reference with no output name, and a call in an input of another call, read all the outputs: `whole` is true.
 * - A workflow that calls itself is one of its own callers.
 * - The first workflow with an id counts. Thus a host puts the edited document before the saved ones.
 * - A new workspace gives a new path. To find the callers that a move or a removal breaks, give the set before the change.
 *
 * The function is pure, and it does not throw for a document of another form.
 *
 * @param workflows - The set of workflows.
 * @param id - The id of the called workflow. An id that is not in the set has no callers.
 * @param options - The options. The option `prefix` gives the first segments of the paths.
 * @returns The callers, in the order of the set.
 */
export function workflowDependents(workflows: Iterable<WorkflowOfSet>, id: string, options: WorkflowCallOptions = {}): readonly WorkflowDependent[] {
  const docs = docsOf(workflows);
  const target = procedureKey(id, docs.get(id), options);
  if (target === undefined) return [];
  return [...docs].flatMap(([caller, doc]): WorkflowDependent[] => {
    const reads = callsOf(doc).get(target);
    return reads === undefined ? [] : [{ id: caller, outputs: [...reads.outputs].sort(), whole: reads.whole }];
  });
}

/**
 * This function gives the cycles of calls in a set of workflows. A run of a workflow on a cycle can start itself again.
 *
 * - A group is a strongly connected component of the graph of the calls. Each cycle is in one group, and a workflow that
 *   calls itself is a group too.
 * - A group can hold many cycles, thus it gives one shortest cycle: the one through its first workflow in the set.
 * - To get a cycle through the edited workflow, put it first in the set. The first workflow with an id counts.
 * - A call of a procedure that is not a workflow of the set is not part of a cycle.
 * - The function does not evaluate a condition. A cycle that a condition stops is in the result.
 * - With the option `unlimited`, a workflow that states a recursion limit is on no cycle, because its limit stops each cycle through it.
 *
 * The function is pure, and it does not throw for a document of another form.
 *
 * @param workflows - The set of workflows.
 * @param options - The options. The option `prefix` gives the first segments of the paths.
 * @returns The groups, in the order of their first workflows in the set. An empty list means that no call makes a cycle.
 */
export function workflowCallCycles(workflows: Iterable<WorkflowOfSet>, options: WorkflowCallOptions = {}): readonly WorkflowCallCycle[] {
  const docs = docsOf(workflows);
  const ids = new Map<string, string>();
  for (const [id, doc] of docs) {
    const key = procedureKey(id, doc, options);
    if (key !== undefined) ids.set(key, id);
  }
  const limited = new Set(options.unlimited === true ? [...docs].flatMap(([id, doc]) => (recursionDepthOf(doc) === undefined ? [] : [id])) : []);
  const callees = new Map([...docs].map(([id, doc]) => [id, limited.has(id) ? [] : [...callsOf(doc).keys()].flatMap((key) => ids.get(key) ?? [])]));
  const calleesOf = (id: string): readonly string[] => callees.get(id) ?? [];
  const order = new Map([...docs.keys()].map((id, index) => [id, index]));
  return stronglyConnectedComponents(docs.keys(), calleesOf)
    .flatMap((group): WorkflowCallCycle[] => {
      const first = group[0] as string;
      // The search goes from the first workflow back to it. `undefined` is its second place, because a path to the same node is empty.
      const members = new Set(group);
      const edges = group.flatMap((from) => calleesOf(from).filter((to) => members.has(to)).map((to) => ({ from, to: to === first ? undefined : to, weight: 1 })));
      const found = shortestPath<string | undefined>(edges, first, undefined);
      return found.kind === "path" ? [{ workflows: group, path: found.nodes.map((node) => node ?? first) }] : [];
    })
    .sort((a, b) => (order.get(a.path[0] as string) ?? 0) - (order.get(b.path[0] as string) ?? 0));
}
