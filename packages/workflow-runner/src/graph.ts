import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { type WorkflowEdge, type WorkflowGraph, type WorkflowNode, workflowGraph } from "@mark1russell7/workflow";
import { type Outcome, type RunEntry, type RunStatus, type StepStatus, type TriggerEvent, isReopen } from "./record.ts";

/**
 * The state of a node of a run graph. The field `status` of the node keeps the exact status of the record.
 *
 * `waiting`: the node has not started. `running`: it started and has no end. `done`: it succeeded. `failed`: it failed,
 * timed out, or a refusal or a doubt stopped it. `skipped`: it did not start, or a cancel stopped it.
 */
export type RunState = "waiting" | "running" | "done" | "failed" | "skipped";

/** One call of a procedure in one try of a step: the inputs of the call and its outcome. */
export interface RunEffect {
  /** The address of the effect: the step instance, the try and the address of the kernel. */
  readonly at: string;
  /** The path of the procedure, for example `git.clone`. A refused grant gives no procedure. */
  readonly procedure?: string;
  /** The number of the try, from 1. */
  readonly try?: number;
  /** The inputs of the call, after the redaction of the host. */
  readonly payload?: unknown;
  /** The outcome of the call. An effect with no outcome has not ended. */
  readonly outcome?: Outcome;
  /** The wall time of the start of the call, in milliseconds. */
  readonly started?: number;
  /** The wall time of the outcome, in milliseconds. */
  readonly ended?: number;
  /** `true` when the outcome comes from the `reconcile` port of the host or from `settle`, not from a call. */
  readonly reconciled?: boolean;
  /** `true` when the call did not happen and the runner called again in the same try. */
  readonly again?: boolean;
  /** The number of the call in its try, from 2. The first call has no number. */
  readonly call?: number;
  /** The person or the system that gave the outcome to `settle`. */
  readonly by?: string;
}

/** One run of a step: the step in one job instance. A job with a matrix has one instance for each row. */
export interface StepRun {
  /** The instance of the record, for example `build[3fa1c2d4e5b6]/test`. */
  readonly instance: string;
  /** The id of the job. */
  readonly job: string;
  /** The id of the step. */
  readonly step: string;
  /** The key of the matrix row, or no key for a job with no matrix. */
  readonly row?: string;
  readonly state: RunState;
  /** The final status of the step, from the entry `step-end`. */
  readonly status?: StepStatus;
  /** The wall time of the first try, in milliseconds. */
  readonly started?: number;
  /** The wall time of the entry `step-end`, in milliseconds. */
  readonly ended?: number;
  /** The count of the tries that started. */
  readonly tries: number;
  /** The wall time of the next try, while the step waits for a retry. */
  readonly due?: number;
  /** The calls of the step, in the order of their start. */
  readonly effects: readonly RunEffect[];
  /** The output of the step: the value of a success, or the reason of a failure. */
  readonly value?: unknown;
  /**
   * For a repeated step (D254): the number of the last pass that started, from 1. Each pass is a record instance
   * `job/step#n`, and the run of the step holds the tries and the effects of all its passes.
   */
  readonly pass?: number;
}

/** The end of a job, from the entry `job-end`, and the rows of its matrix. */
export interface JobFacts {
  readonly status?: StepStatus;
  readonly ended?: number;
  readonly outputs?: unknown;
  /** The count of the rows of the matrix, from the entry `rows`. */
  readonly rows?: number;
}

/**
 * The fold of a run record: the facts of each entry so far. `foldRunEntry` adds one entry. The fold is data, and each
 * fold gives a new value, so a view can keep an old fold.
 */
export interface RunFold {
  /** The count of the entries in the fold. */
  readonly count: number;
  /** The first entry of the record: the document, the trigger and the inputs. */
  readonly start?: RunEntry & { readonly type: "start" };
  /** The state of the run machine, from the last transition of the run. */
  readonly runState: string;
  /** The last entry of the record, when the run ended. */
  readonly end?: RunEntry & { readonly type: "end" };
  /** The run of each step instance, by its instance. */
  readonly steps: Readonly<Record<string, StepRun>>;
  /** The facts of each job, by its id. */
  readonly jobs: Readonly<Record<string, JobFacts>>;
}

/**
 * This function opens a run again in a fold (D323). The run has no end, and each job that a doubt ended has no end. A step
 * with a transition on `settle` opened its own job before.
 */
function reopened(fold: RunFold, runState: string): RunFold {
  const { end: _end, ...rest } = fold;
  const jobs = Object.fromEntries(Object.entries(fold.jobs).map(([id, facts]) => [id, facts.status === "in-doubt" || facts.status === "cancelled" ? openJob(facts) : facts]));
  return { ...rest, runState, jobs };
}

/** This function gives the facts of a job with no end. */
function openJob({ status: _status, ended: _ended, outputs: _outputs, ...facts }: JobFacts): JobFacts {
  return facts;
}

/** One node of a run graph: a node of the graph of the document, with its state, its time and its outcome. */
export interface RunGraphNode extends WorkflowNode {
  readonly state: RunState;
  /** The final status of a job or a step. For a step with a matrix: the status of the worst row. */
  readonly status?: StepStatus;
  /** The wall time of the start, in milliseconds. */
  readonly started?: number;
  /** The wall time of the end, in milliseconds. */
  readonly ended?: number;
  /** For a step: its run in each job instance. For a job or a trigger: an empty list. */
  readonly runs: readonly StepRun[];
  /** For a job: its outputs, from the entry `job-end`. */
  readonly outputs?: unknown;
  /** For a job with a matrix: the count of its rows. */
  readonly rows?: number;
}

/** The summary of a run: its state, its status, its time, its trigger and its inputs. */
export interface RunSummary {
  /** The run id, from the first entry. */
  readonly id?: string;
  readonly state: RunState;
  /** The final status, from the entry `end`. */
  readonly status?: RunStatus;
  /** The reason of the end. */
  readonly why?: string;
  readonly started?: number;
  readonly ended?: number;
  readonly trigger?: TriggerEvent;
  readonly inputs?: unknown;
}

/** The graph of a run: the nodes and edges of `workflowGraph` for its document, and the state of each node. */
export interface RunGraph {
  readonly run: RunSummary;
  readonly nodes: readonly RunGraphNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly layers: readonly (readonly string[])[];
  /** The count of the entries that the graph shows. */
  readonly entries: number;
}

/** This function gives the fold of an empty record. */
export function runFold(): RunFold {
  return { count: 0, runState: "queued", steps: {}, jobs: {} };
}

/** The state of the node of a final status of a step or a job. */
function stateOfStatus(status: StepStatus | RunStatus): RunState {
  if (status === "succeeded") return "done";
  if (status === "skipped" || status === "cancelled") return "skipped";
  return "failed";
}

/** The state of the node of a state of the step machine or the run machine. */
function stateOfMachine(state: string): RunState {
  if (state === "pending" || state === "queued") return "waiting";
  if (state === "running" || state === "waiting") return "running";
  return stateOfStatus(state as StepStatus);
}

/**
 * The instance of a step is `job/step` or `job[row]/step`. A pass of a repeated step adds `#n`: `job/step#n` (D254).
 * Job ids and step ids have no `/`, `[`, `@` or `#`.
 */
const INSTANCE = /^([^/[\]@#]+)(?:\[([^\]]*)\])?\/([^/@#]+)(?:#(\d+))?$/;

/** The parts of an instance: the instance of its step, the job, the row, the step and the number of a pass. */
interface InstanceParts {
  readonly step: string;
  readonly job: string;
  readonly row?: string;
  readonly id: string;
  readonly pass?: number;
}

/** This function reads an instance of the record, or gives `undefined` for a text that is not an instance. */
function partsOf(instance: string): InstanceParts | undefined {
  const match = INSTANCE.exec(instance);
  if (match === null) return undefined;
  const [, job = "", row, id = "", pass] = match;
  const step = pass === undefined ? instance : instance.slice(0, instance.lastIndexOf("#"));
  return { step, job, id, ...(row === undefined ? {} : { row }), ...(pass === undefined ? {} : { pass: Number(pass) }) };
}

/** This function gives the run of the step of an instance, or a new run that has not started. A pass gives the run of its step. */
function runOf(fold: RunFold, parts: InstanceParts): StepRun {
  const known = fold.steps[parts.step];
  if (known !== undefined) return known;
  return { instance: parts.step, job: parts.job, step: parts.id, ...(parts.row === undefined ? {} : { row: parts.row }), state: "waiting", tries: 0, effects: [] };
}

function withRun(fold: RunFold, run: StepRun): RunFold {
  return { ...fold, steps: { ...fold.steps, [run.instance]: run } };
}

/** The instance of the address of an effect: the text before its `@`. */
function instanceOfEffect(at: string): string {
  const cut = at.indexOf("@");
  return cut < 0 ? at : at.slice(0, cut);
}

/**
 * This function adds one entry of a run record to a fold. It does not change the fold that it gets.
 *
 * @param fold - The fold of the entries before this entry.
 * @param entry - The next entry of the record.
 * @returns The fold with the entry.
 */
export function foldRunEntry(fold: RunFold, entry: RunEntry): RunFold {
  const next: RunFold = { ...fold, count: fold.count + 1 };
  switch (entry.type) {
    case "start":
      return { ...next, start: entry };
    case "end":
      return { ...next, end: entry };
    case "transition": {
      if (isReopen(entry)) return reopened(next, entry.to);
      if (entry.machine === "workflow.run") return { ...next, runState: entry.to };
      const parts = partsOf(entry.instance);
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      // An answer that settles a doubt goes on with the same try: it is not a new try, and the step and its job have no end.
      const settles = entry.on === "settle";
      const starts = entry.to === "running" && !settles;
      const { due: _due, status, ended, value, ...rest } = run;
      const job = next.jobs[parts.job];
      const place = settles && job !== undefined ? { ...next, jobs: { ...next.jobs, [parts.job]: openJob(job) } } : next;
      const last = settles ? {} : { ...(status === undefined ? {} : { status }), ...(ended === undefined ? {} : { ended }), ...(value === undefined ? {} : { value }) };
      return withRun(place, {
        ...rest,
        ...last,
        // The end of a pass is not the end of its step: the step runs until its own entry step-end.
        state: parts.pass === undefined ? stateOfMachine(entry.to) : "running",
        ...(starts ? { tries: run.tries + 1, started: run.started ?? entry.time } : {}),
        ...(entry.due === undefined ? {} : { due: entry.due }),
        ...(parts.pass === undefined ? {} : { pass: Math.max(run.pass ?? 0, parts.pass) }),
      });
    }
    case "step-end": {
      const parts = partsOf(entry.instance);
      // The step-end of a pass does not end its step. The entry pass and the step-end of the step tell the rest.
      if (parts === undefined || parts.pass !== undefined) return next;
      const run = runOf(next, parts);
      const { due: _due, ...rest } = run;
      return withRun(next, { ...rest, state: stateOfStatus(entry.status), status: entry.status, ended: entry.time, ...(entry.value === undefined ? {} : { value: entry.value }) });
    }
    case "pass": {
      const parts = partsOf(entry.instance);
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      const { due: _due, ...rest } = run;
      // The step waits for its next pass until the due time.
      return withRun(next, { ...rest, state: "running", pass: Math.max(run.pass ?? 0, entry.pass), ...(entry.due === undefined ? {} : { due: entry.due }) });
    }
    case "effect-start": {
      const parts = partsOf(instanceOfEffect(entry.at));
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      const effect: RunEffect = { at: entry.at, procedure: entry.procedure, try: entry.try, payload: entry.payload, started: entry.time, ...(entry.call === undefined ? {} : { call: entry.call }) };
      return withRun(next, { ...run, effects: [...run.effects, effect] });
    }
    case "effect-end": {
      const parts = partsOf(instanceOfEffect(entry.at));
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      const open = run.effects.findLastIndex((effect) => effect.at === entry.at && effect.outcome === undefined);
      const reconciled = { ...(entry.reconciled === true ? { reconciled: true } : {}), ...(entry.again === true ? { again: true } : {}), ...(entry.by === undefined ? {} : { by: entry.by }) };
      const effects =
        open < 0
          ? [...run.effects, { at: entry.at, outcome: entry.outcome, ended: entry.time, ...reconciled }]
          : run.effects.map((effect, index) => (index === open ? { ...effect, outcome: entry.outcome, ended: entry.time, ...reconciled } : effect));
      return withRun(next, { ...run, effects });
    }
    case "job-end":
      return {
        ...next,
        jobs: { ...next.jobs, [entry.instance]: { ...next.jobs[entry.instance], status: entry.status, ended: entry.time, ...(entry.outputs === undefined ? {} : { outputs: entry.outputs }) } },
      };
    case "rows":
      return { ...next, jobs: { ...next.jobs, [entry.job]: { ...next.jobs[entry.job], rows: entry.rows.length } } };
    default:
      // A grant or a lease changes no node: the outcome of an effect holds a refused grant.
      return next;
  }
}

/**
 * This function adds the new entries of a record to a fold. The record is append-only, so its entries from the place
 * `fold.count` are new. A live view gives the whole record each time, and a past run gives it once.
 *
 * @param fold - The fold of the first entries of the record.
 * @param entries - The entries of the record, from its start.
 * @returns The fold of all the entries.
 */
export function foldRunRecord(fold: RunFold, entries: readonly RunEntry[]): RunFold {
  let out = fold;
  for (let index = fold.count; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry !== undefined) out = foldRunEntry(out, entry);
  }
  return out;
}

/** The graph of each document, so a live view computes it once. */
const shapes = new WeakMap<object, WorkflowGraph>();

function shapeOf(start: RunEntry & { readonly type: "start" }): WorkflowGraph {
  const known = shapes.get(start);
  if (known !== undefined) return known;
  const shape = workflowGraph(start.doc);
  shapes.set(start, shape);
  return shape;
}

/** This function gives the fields of a document or a record, or an empty record. */
function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  if (isEnvelope(value)) return isRecord(value.value) ? value.value : {};
  return isRecord(value) ? value : {};
}

/** The worst status of the rows of a step: a failure before a success, and a success before a skip. */
function worst(runs: readonly StepRun[]): StepRun | undefined {
  return runs.find((run) => run.state === "failed") ?? runs.find((run) => run.state === "done") ?? runs[0];
}

function earliest(times: readonly (number | undefined)[]): number | undefined {
  const known = times.filter((time): time is number => time !== undefined);
  return known.length === 0 ? undefined : Math.min(...known);
}

function latest(times: readonly (number | undefined)[]): number | undefined {
  const known = times.filter((time): time is number => time !== undefined);
  return known.length === 0 ? undefined : Math.max(...known);
}

/**
 * This function gives the node of a step from its runs. A step with no run waits, or it is skipped after the end of its
 * job or its run. A step with a run that has no end runs. A step with a matrix runs until each row ends.
 */
function stepNode(node: WorkflowNode, runs: readonly StepRun[], expected: number | undefined, closed: boolean, runEnded: boolean): RunGraphNode {
  const started = earliest(runs.map((run) => run.started));
  const base = { ...node, runs, ...(started === undefined ? {} : { started }) };
  if (runs.length === 0) return { ...base, state: closed ? "skipped" : "waiting" };
  const open = runs.some((run) => run.status === undefined);
  const complete = closed || (expected !== undefined && runs.length >= expected);
  // A run that ended stops each open step: the step has no end, and it shows as failed with no status.
  if (open && runEnded) return { ...base, state: "failed" };
  if (open || !complete) return { ...base, state: "running" };
  const end = worst(runs);
  const ended = latest(runs.map((run) => run.ended));
  return { ...base, state: end?.state ?? "skipped", ...(end?.status === undefined ? {} : { status: end.status }), ...(ended === undefined ? {} : { ended }) };
}

/**
 * This function gives the graph of a run from its fold. The nodes and the edges are the graph of the builder for the
 * document of the run. Thus a view of a run and the builder draw one graph.
 *
 * @param fold - The fold of the record.
 * @returns The graph of the run. A record with no first entry gives no node.
 */
export function runGraphOf(fold: RunFold): RunGraph {
  const start = fold.start;
  const ended = fold.end !== undefined;
  const run: RunSummary = {
    state: fold.end !== undefined ? stateOfStatus(fold.end.status) : stateOfMachine(fold.runState),
    ...(start === undefined ? {} : { id: start.run, started: start.time, trigger: start.trigger, inputs: start.inputs }),
    ...(fold.end === undefined ? {} : { status: fold.end.status, why: fold.end.why, ended: fold.end.time }),
  };
  if (start === undefined) return { run, nodes: [], edges: [], layers: [], entries: fold.count };
  const shape = shapeOf(start);
  const doc = fieldsOf(start.doc);
  const jobs = fieldsOf(doc["jobs"]);
  const triggers = Array.isArray(doc["triggers"]) ? (doc["triggers"] as readonly unknown[]) : [];
  const byJob = new Map<string, StepRun[]>();
  for (const stepRun of Object.values(fold.steps)) byJob.set(stepRun.job, [...(byJob.get(stepRun.job) ?? []), stepRun]);
  const nodes = shape.nodes.map((node): RunGraphNode => {
    if (node.kind === "trigger") {
      const trigger = triggers[Number(node.at[node.at.length - 1])];
      const kind = isEnvelope(trigger) && Array.isArray(trigger.type) ? String(trigger.type[1]) : "";
      return kind === start.trigger.kind ? { ...node, state: "done", started: start.time, ended: start.time, runs: [] } : { ...node, state: "skipped", runs: [] };
    }
    const job = node.kind === "job" ? node.id.slice("job:".length) : (node.job ?? "");
    const facts = fold.jobs[job] ?? {};
    const runs = byJob.get(job) ?? [];
    const closed = facts.status !== undefined || ended;
    if (node.kind === "job") {
      const started = earliest(runs.map((stepRun) => stepRun.started ?? stepRun.ended));
      const state: RunState = facts.status !== undefined ? stateOfStatus(facts.status) : ended ? (runs.length > 0 ? "failed" : "skipped") : runs.length > 0 ? "running" : "waiting";
      return {
        ...node,
        state,
        runs: [],
        ...(facts.status === undefined ? {} : { status: facts.status }),
        ...(started === undefined ? {} : { started }),
        ...(facts.ended === undefined ? {} : { ended: facts.ended }),
        ...(facts.outputs === undefined ? {} : { outputs: facts.outputs }),
        ...(facts.rows === undefined ? {} : { rows: facts.rows }),
      };
    }
    const index = Number(node.id.slice(node.id.lastIndexOf(":") + 1));
    const steps = fieldsOf(jobs[job])["steps"];
    const step = String(fieldsOf(Array.isArray(steps) ? steps[index] : undefined)["id"]);
    const matrix = fieldsOf(jobs[job])["matrix"] !== undefined;
    return stepNode(node, runs.filter((stepRun) => stepRun.step === step), matrix ? facts.rows : 1, closed, ended);
  });
  return { run, nodes, edges: shape.edges, layers: shape.layers, entries: fold.count };
}

/**
 * This function gives the graph of a run from its record. A past run gives its whole record. A replay gives the first
 * entries of the record, and a live view gives the record as it grows. One fold serves the three cases.
 *
 * @param entries - The entries of the record, from its start.
 * @returns The graph of the run.
 */
export function runGraph(entries: readonly RunEntry[]): RunGraph {
  return runGraphOf(foldRunRecord(runFold(), entries));
}
