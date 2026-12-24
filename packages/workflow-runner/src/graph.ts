import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { type WorkflowEdge, type WorkflowGraph, type WorkflowNode, groupsOf, workflowGraph } from "@mark1russell7/workflow";
import { passOfKey } from "./job-groups.ts";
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

/** One pass of a repeated step or of a group of jobs: its state, its status and its time. */
export interface PassRun {
  /** The number of the pass, from 1. */
  readonly pass: number;
  readonly state: RunState;
  /** The final status of the pass. For a job of a group, it is the status of the job in this pass. */
  readonly status?: StepStatus;
  /** The wall time of the start of the first try of the pass, in milliseconds. */
  readonly started?: number;
  readonly ended?: number;
  /** The value of the pass, or the reason of its failure. */
  readonly value?: unknown;
  /** The value of `until` after the pass. `true` ends the loop. A pass that failed has none. */
  readonly until?: boolean;
  /** The wall time of the start of the next pass, when the rule has `every`. */
  readonly due?: number;
}

/** One group of jobs in a run (D361): the jobs, the passes and the state of the group. */
export interface RunGroup {
  readonly id: string;
  readonly name?: string;
  readonly jobs: readonly string[];
  readonly state: RunState;
  /** The passes of the group, from 1. Each one has the result of `until`. */
  readonly passes: readonly PassRun[];
}

/** One run that a step called, from the entry `child` of the record. */
export interface CalledRun {
  /** The id of the called run. */
  readonly run: string;
  /** With `call`, the step waits for the end of the run. With `start`, it does not wait. */
  readonly mode: "call" | "start";
  /** The idempotency key of the call: the same for each try. */
  readonly key: string;
  /** The address of the last effect that made the call. */
  readonly at: string;
  /**
   * The state of the run, from the outcome of the call. The mode `start` gives no state, because the record of the caller
   * does not have the end of that run. A call that a time limit stopped is `failed`, and its run can go on.
   */
  readonly state?: RunState;
  /** The wall time of the entry `child`, in milliseconds. */
  readonly started: number;
  /** The wall time of the outcome of the call, in milliseconds. Only the mode `call` has it. */
  readonly ended?: number;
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
  /** The runs that the step called, in the order of their start. A step with no such call has no field. */
  readonly calls?: readonly CalledRun[];
  /** The output of the step: the value of a success, or the reason of a failure. */
  readonly value?: unknown;
  /**
   * For a repeated step (D254): the number of the last pass that started, from 1. Each pass is a record instance
   * `job/step#n`, and the run of the step holds the tries and the effects of all its passes.
   */
  readonly pass?: number;
  /** For a repeated step: each pass that started, in its order. */
  readonly passes?: readonly PassRun[];
  /** For a step of a job in a group (D361): the pass of the group. Each pass of the group has its own run of the step. */
  readonly groupPass?: number;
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
  /** The facts of each job, by its id. A job of a group also has the facts of each pass, by `job#n`. */
  readonly jobs: Readonly<Record<string, JobFacts>>;
  /** The results of the passes of each group of jobs that ended, by the id of the group. */
  readonly groups?: Readonly<Record<string, readonly PassRun[]>>;
}

/**
 * This function opens a run again in a fold (D323). The run has no end, and each job that a doubt ended has no end. A step
 * with a transition on `settle` opened its own job before.
 */
function reopened(fold: RunFold, runState: string): RunFold {
  const { end: _end, ...rest } = fold;
  // The doubt also stopped each group with no last pass. Its jobs have an end from their last pass, and they go on.
  const groups = groupsOf(fold.start?.doc).filter((group) => fold.groups?.[group.id]?.some((pass) => pass.until === true) !== true);
  const going = new Set(groups.flatMap((group) => group.jobs));
  const opens = (id: string, status: StepStatus | undefined): boolean => status === "in-doubt" || status === "cancelled" || (status === "succeeded" && going.has(id));
  const jobs = Object.fromEntries(Object.entries(fold.jobs).map(([id, facts]) => [id, opens(id, facts.status) ? openJob(facts) : facts]));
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
  /** For a job of a group: the job in each pass of the group that started. */
  readonly passes?: readonly PassRun[];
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
  /** The groups of jobs that repeat. A workflow with no group has none. */
  readonly groups?: readonly RunGroup[];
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
 * A pass of a group adds `#n` to the job: `job#n/step` (D361). Job ids and step ids have no `/`, `[`, `@` or `#`.
 */
const INSTANCE = /^([^/[\]@#]+)(?:#(\d+))?(?:\[([^\]]*)\])?\/([^/@#]+)(?:#(\d+))?$/;

/** The parts of an instance: the instance of its step, the job, the row, the step and the number of a pass. */
interface InstanceParts {
  readonly step: string;
  readonly job: string;
  readonly row?: string;
  readonly id: string;
  readonly pass?: number;
  readonly groupPass?: number;
}

/** This function reads an instance of the record, or gives `undefined` for a text that is not an instance. */
function partsOf(instance: string): InstanceParts | undefined {
  const match = INSTANCE.exec(instance);
  if (match === null) return undefined;
  const [, job = "", groupPass, row, id = "", pass] = match;
  const step = pass === undefined ? instance : instance.slice(0, instance.lastIndexOf("#"));
  return { step, job, id, ...(groupPass === undefined ? {} : { groupPass: Number(groupPass) }), ...(row === undefined ? {} : { row }), ...(pass === undefined ? {} : { pass: Number(pass) }) };
}

/** This function gives the run of the step of an instance, or a new run that has not started. A pass gives the run of its step. */
function runOf(fold: RunFold, parts: InstanceParts): StepRun {
  const known = fold.steps[parts.step];
  if (known !== undefined) return known;
  return { instance: parts.step, job: parts.job, step: parts.id, ...(parts.row === undefined ? {} : { row: parts.row }), ...(parts.groupPass === undefined ? {} : { groupPass: parts.groupPass }), state: "waiting", tries: 0, effects: [] };
}

/** This function changes one pass of a list of passes, or adds it at its place. */
function withPass(passes: readonly PassRun[] | undefined, pass: number, change: Partial<PassRun>): readonly PassRun[] {
  const known = passes?.find((one) => one.pass === pass) ?? { pass, state: "running" };
  return [...(passes ?? []).filter((one) => one.pass !== pass), { ...known, ...change }].sort((a, b) => a.pass - b.pass);
}

function withRun(fold: RunFold, run: StepRun): RunFold {
  return { ...fold, steps: { ...fold.steps, [run.instance]: run } };
}

/** This function changes the called run of a step that agrees with a test. The mode `start` has no state, so its run does not change. */
function withCall(run: StepRun, test: (call: CalledRun) => boolean, change: (call: CalledRun) => CalledRun): StepRun {
  if (run.calls?.some((call) => call.mode === "call" && test(call)) !== true) return run;
  return { ...run, calls: run.calls.map((call) => (call.mode === "call" && test(call) ? change(call) : call)) };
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
        ...(parts.pass === undefined
          ? {}
          : {
              pass: Math.max(run.pass ?? 0, parts.pass),
              passes: withPass(run.passes, parts.pass, { state: stateOfMachine(entry.to), ...(starts ? { started: run.passes?.find((one) => one.pass === parts.pass)?.started ?? entry.time } : {}) }),
            }),
      });
    }
    case "step-end": {
      const parts = partsOf(entry.instance);
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      // The step-end of a pass does not end its step. The entry pass and the step-end of the step tell the rest.
      if (parts.pass !== undefined) {
        const end = { state: stateOfStatus(entry.status), status: entry.status, ended: entry.time, ...(entry.value === undefined ? {} : { value: entry.value }) };
        return withRun(next, { ...run, passes: withPass(run.passes, parts.pass, end) });
      }
      const { due: _due, ...rest } = run;
      return withRun(next, { ...rest, state: stateOfStatus(entry.status), status: entry.status, ended: entry.time, ...(entry.value === undefined ? {} : { value: entry.value }) });
    }
    case "pass": {
      const parts = partsOf(entry.instance);
      const result = { until: entry.until, ...(entry.due === undefined ? {} : { due: entry.due }) };
      // An instance with no step is the id of a group of jobs.
      if (parts === undefined) return { ...next, groups: { ...next.groups, [entry.instance]: withPass(next.groups?.[entry.instance], entry.pass, { ...result, state: "done", ended: entry.time }) } };
      const run = runOf(next, parts);
      const { due: _due, ...rest } = run;
      // The step waits for its next pass until the due time.
      return withRun(next, { ...rest, state: "running", pass: Math.max(run.pass ?? 0, entry.pass), ...(entry.due === undefined ? {} : { due: entry.due }), passes: withPass(run.passes, entry.pass, result) });
    }
    case "effect-start": {
      const parts = partsOf(instanceOfEffect(entry.at));
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      const effect: RunEffect = { at: entry.at, procedure: entry.procedure, try: entry.try, payload: entry.payload, started: entry.time, ...(entry.call === undefined ? {} : { call: entry.call }) };
      // A later try has the same key, and it waits for the same run again.
      const again = withCall(run, (call) => call.key === entry.key, ({ ended: _ended, ...call }) => ({ ...call, at: entry.at, state: "running" }));
      return withRun(next, { ...again, effects: [...run.effects, effect] });
    }
    case "child": {
      const parts = partsOf(instanceOfEffect(entry.at));
      if (parts === undefined) return next;
      const run = runOf(next, parts);
      const call: CalledRun = { run: entry.run, mode: entry.mode, key: entry.key, at: entry.at, ...(entry.mode === "call" ? { state: "running" as const } : {}), started: entry.time };
      // A changed document gives another run for one key. The earlier run has no record, so the new run takes its place.
      return withRun(next, { ...run, calls: [...(run.calls ?? []).filter((one) => one.key !== entry.key), call] });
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
      const ended = entry.again === true ? run : withCall(run, (call) => call.at === entry.at, (call) => ({ ...call, state: entry.outcome.ok ? "done" : "failed", ended: entry.time }));
      return withRun(next, { ...ended, effects });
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

/** The state of some jobs or passes as one: a failure first, then a run, then a success. Parts that did not start give `waiting`. */
function together(states: readonly RunState[]): RunState {
  for (const state of ["failed", "running"] as const) if (states.includes(state)) return state;
  if (states.includes("waiting")) return states.includes("done") ? "running" : "waiting";
  return states.includes("done") ? "done" : "skipped";
}

/** This function gives the job in each pass of its group: its steps give the start, and its entry `job-end` gives the end. */
function jobPasses(fold: RunFold, job: string, runs: readonly StepRun[], ended: boolean): readonly PassRun[] {
  const numbers = new Set(runs.flatMap((run) => (run.groupPass === undefined ? [] : [run.groupPass])));
  for (const key of Object.keys(fold.jobs)) {
    const at = passOfKey(key);
    if (at?.job === job) numbers.add(at.pass);
  }
  return [...numbers]
    .sort((a, b) => a - b)
    .map((pass) => {
      const facts = fold.jobs[`${job}#${String(pass)}`];
      const started = earliest(runs.filter((run) => run.groupPass === pass).map((run) => run.started ?? run.ended));
      return {
        pass,
        state: facts?.status !== undefined ? stateOfStatus(facts.status) : ended ? "failed" : "running",
        ...(facts?.status === undefined ? {} : { status: facts.status }),
        ...(started === undefined ? {} : { started }),
        ...(facts?.ended === undefined ? {} : { ended: facts.ended }),
        ...(facts?.outputs === undefined ? {} : { value: facts.outputs }),
      };
    });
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
  const groupList = groupsOf(start.doc);
  const groupJobs = new Set(groupList.flatMap((group) => group.jobs));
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
    const all = byJob.get(job) ?? [];
    const passes = groupJobs.has(job) ? jobPasses(fold, job, all, ended) : undefined;
    // A node of a group shows the last pass. The list `passes` of the job has each pass, and a run of a step names its pass.
    const last = passes?.at(-1)?.pass;
    const runs = last === undefined ? all : all.filter((stepRun) => stepRun.groupPass === last);
    const closed = facts.status !== undefined || ended;
    const rowCount = facts.rows ?? (last === undefined ? undefined : fold.jobs[`${job}#${String(last)}`]?.rows);
    if (node.kind === "job") {
      const started = earliest(all.map((stepRun) => stepRun.started ?? stepRun.ended));
      const state: RunState = facts.status !== undefined ? stateOfStatus(facts.status) : ended ? (all.length > 0 ? "failed" : "skipped") : all.length > 0 ? "running" : "waiting";
      return {
        ...node,
        state,
        runs: [],
        ...(facts.status === undefined ? {} : { status: facts.status }),
        ...(started === undefined ? {} : { started }),
        ...(facts.ended === undefined ? {} : { ended: facts.ended }),
        ...(facts.outputs === undefined ? {} : { outputs: facts.outputs }),
        ...(rowCount === undefined ? {} : { rows: rowCount }),
        ...(passes === undefined || passes.length === 0 ? {} : { passes }),
      };
    }
    const index = Number(node.id.slice(node.id.lastIndexOf(":") + 1));
    const steps = fieldsOf(jobs[job])["steps"];
    const step = String(fieldsOf(Array.isArray(steps) ? steps[index] : undefined)["id"]);
    const matrix = fieldsOf(jobs[job])["matrix"] !== undefined;
    const shown = stepNode(node, runs.filter((stepRun) => stepRun.step === step), matrix ? rowCount : 1, closed || (last !== undefined && fold.jobs[`${job}#${String(last)}`]?.status !== undefined), ended);
    return last === undefined ? shown : { ...shown, runs: all.filter((stepRun) => stepRun.step === step) };
  });
  const groups = groupList.map((group): RunGroup => {
    const parts = group.jobs.map((job) => nodes.find((node) => node.id === `job:${job}`)).filter((node) => node !== undefined);
    const results = fold.groups?.[group.id] ?? [];
    const numbers = [...new Set(parts.flatMap((node) => (node.passes ?? []).map((one) => one.pass)))].sort((a, b) => a - b);
    const passes = numbers.map((pass): PassRun => {
      const own = parts.flatMap((node) => (node.passes ?? []).filter((one) => one.pass === pass));
      const result = results.find((one) => one.pass === pass);
      const started = earliest(own.map((one) => one.started));
      const states = own.map((one) => one.state);
      // A job of the pass with no entry waits for another job of the pass, or the run ended before it.
      if (result === undefined && own.length < parts.length) states.push(ended ? "failed" : "running");
      const { ended: end, due, until = false } = result ?? {};
      return { pass, state: together(states), ...(started === undefined ? {} : { started }), ...(result === undefined ? {} : { until }), ...(end === undefined ? {} : { ended: end }), ...(due === undefined ? {} : { due }) };
    });
    return { id: group.id, ...(group.name === undefined ? {} : { name: group.name }), jobs: group.jobs, state: together(parts.map((node) => node.state)), passes };
  });
  return { run, nodes, edges: shape.edges, layers: shape.layers, ...(groups.length === 0 ? {} : { groups }), entries: fold.count };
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
