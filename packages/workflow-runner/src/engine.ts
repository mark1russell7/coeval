import { transitionOn } from "@mark1russell7/algebra";
import type { Clock } from "@mark1russell7/algebra/clock";
import { readRecord } from "@mark1russell7/optional/read";
import { diagnostics } from "@mark1russell7/otel-ts/log";
import type { Junction } from "@mark1russell7/otel-ts/spans";
import { type Cap, type Effect, type Machine, Failure, context, isEnvelope, isRecord, run } from "@mark1russell7/coeval";
import { canonicalHash } from "@mark1russell7/rigor-generators";
import { backoffDelay } from "@mark1russell7/service/backoff";
import { type FormulaEngine, type ProcedureInfo, checkWorkflow, formulaLanguage, inputProblems, inputTargets, recursionDepthOf, triggersOf, workflowMachine, workspaceDefaultOf } from "@mark1russell7/workflow";
import { RUN_MACHINE, STEP_MACHINE } from "./machines.ts";
import { type GroupRun, type JobEnd, type JobUnit, groupRuns, passKey, passOfKey } from "./job-groups.ts";
import { observeWorkflowCall, type WorkflowCallFacts } from "./call-telemetry.ts";
import { type RunDoubt, doubtsOf, reopening } from "./doubt.ts";
import { type ReconcileMoment, observeReconcile } from "./doubt-telemetry.ts";
import { observeLease } from "./lease-telemetry.ts";
import { type EndEntry, type Outcome, type RefusalCode, type RunEntry, type RunOrigin, type RunStart, type RunStatus, type RunStore, type StepStatus, type TriggerEvent, RecordConflict, RunHeld, RunMoved, RunnerClosed, endOf, isReopen } from "./record.ts";
import { type CallTraces, type WorkflowSpan, WORKFLOW_ATTRIBUTES, activeContext, closeSpan, inSpan, isError, jobSpan, launchSpan, runSpan, settleSpan, stepSpan } from "./telemetry.ts";

/** The facts of one procedure for the runner: the facts of the check, and the removal of a second call. */
export interface RunnerProcedure extends ProcedureInfo {
  /**
   * `true` when the procedure removes a second call with the same key. Then the runner calls again after a crash or a
   * time limit. Without it, an effect with no outcome ends the step as `in-doubt`.
   */
  readonly idempotent?: boolean;
}

/** One call of a procedure, for the host. */
export interface ProcedureCall {
  /** The path of the procedure, for example `["git", "clone"]`. */
  readonly procedure: readonly string[];
  /** The inputs. A secret stays a reference: the host reads its value. */
  readonly inputs: Readonly<Record<string, unknown>>;
  /** The idempotency key: the same for each try and each resume of one effect. */
  readonly key: string;
  /** The number of the try, from 1. */
  readonly try: number;
  /** The number of the call in its try, from 1. Only the answer `not-happened` with `again` gives a second call in one try. */
  readonly call: number;
  /** The workspace that runs the workflow. */
  readonly workspace: string;
  /**
   * The depth of the run in a chain of calls. A host that starts a workflow from this call gives it this depth plus 1.
   * The host takes the depth from this field, not from the inputs of the call.
   */
  readonly depth: number;
  /**
   * The trace of the origin of this call: the origin of the run, and the run at its end. A host starts a workflow
   * from this call, or from a write of this call. Then it gives this list in the field `origin` of the trigger.
   */
  readonly origin: readonly RunOrigin[];
  /** The signal of the time limit of the step. */
  readonly signal: AbortSignal;
}

/** The workflow that a call of a step names, from the port `workflow`. The runner makes the trigger of its run. */
export interface WorkflowOfCall {
  /** The document of the called workflow. */
  readonly doc: unknown;
  /** The workspace that holds the document. */
  readonly owner: string;
  /** The inputs of the called run. The default is the inputs of the call. */
  readonly inputs?: Readonly<Record<string, unknown>>;
  /** The id of the document in the store of the host. */
  readonly document?: string;
  /** The data of the event of the call. A reference of the called workflow reads it as `event.data`. */
  readonly data?: unknown;
}

/**
 * One question to the `reconcile` port: did the call of an open effect happen? The record holds the start of the call
 * and no outcome. The host finds the call by the key, the try and the number `call`, as the `call` port got them.
 */
export interface ReconcileRequest {
  /** The run id. */
  readonly run: string;
  /** The step instance, for example `build[3fa1c2d4e5b6]/test`. */
  readonly step: string;
  /** The address of the effect in the record: the step instance, the try and the address of the kernel. */
  readonly at: string;
  /** The idempotency key of the call. It has no try number. */
  readonly key: string;
  /** The number of the try of the call, from 1. */
  readonly try: number;
  /** The number of the call in its try, from 1. */
  readonly call: number;
  /**
   * The moment of the question. `resume`: a resume found the open call. `limit`: the time limit of the step ended during the call, and
   * the call can still run. `settle`: the host called `settle` for a run in doubt.
   */
  readonly moment: ReconcileMoment;
  /** The path of the procedure, for example `["repo", "write"]`. */
  readonly procedure: readonly string[];
  /** The inputs of the call, as the `call` port got them. At the moment `settle` they come from the record, after the redaction. */
  readonly inputs: Readonly<Record<string, unknown>>;
  /** The workspace that runs the workflow. */
  readonly workspace: string;
  /** The wall time of the start of the call in the record, in milliseconds. */
  readonly started: number;
  /** The signal of the time limit of the step and of the lease of the run. */
  readonly signal: AbortSignal;
}

/**
 * The answer of the `reconcile` port.
 *
 * - `happened`: the call happened, and `outcome` is its outcome. The runner records it and does not call again.
 * - `not-happened`: the call did not happen, and it cannot happen later. The try fails, and the retry rule of the step applies.
 *   With `again: true`, the runner calls again in the same try. The new call has the same key and try, and the next number `call`.
 * - `running`: the call still runs. The runner waits `after` milliseconds and asks again. The default wait grows from 1 second.
 *   Only the time limit of the step or the loss of the lease ends these questions.
 * - `unknown`: the host does not know. The step and the run end as `in-doubt`. A later `settle` can end the doubt.
 *
 * The host finds the call by the key, the try and the number `call`. Each call of an effect has the same key, thus the key alone does not
 * name one call. The host gives
 * `not-happened` only when it can stop a late arrival of the call. It gives `happened` with `ok: true` only with the full
 * value of the call. Each question on one call gets the same answer.
 */
export type ReconcileAnswer =
  | { readonly kind: "happened"; readonly outcome: Outcome }
  | { readonly kind: "not-happened"; readonly why: string; readonly again?: boolean }
  | { readonly kind: "running"; readonly why: string; readonly after?: number }
  | { readonly kind: "unknown"; readonly why: string };

/** One question to the grant check. */
export interface AccessRequest {
  readonly from: string;
  readonly access: "read" | "write";
  readonly target: string;
}

/** The answer of the grant check. */
export interface AccessAnswer {
  readonly ok: boolean;
  readonly why: string;
}

/** The limits of the runner. A document over a limit is `invalid`, and an outcome over its limit fails its step. */
export interface RunnerLimits {
  /** The most rows of one matrix. The default is 256. */
  readonly matrix?: number;
  /** The most tries of one step. The default is 10. */
  readonly tries?: number;
  /** The most bytes of one outcome as JSON. The default is 1000000. */
  readonly outcomeBytes?: number;
  /** The most job instances that run at the same time. The default is 8. */
  readonly jobs?: number;
  /** The time of a lease on a run, in milliseconds. The runner renews it after each third of this time. The default is 60000. */
  readonly lease?: number;
  /** The most depth of a call trigger. A deeper chain of calls is refused. The default is 8. */
  readonly callDepth?: number;
  /**
   * The run budget of a workspace: the most runs that start in one workspace in the time `startWindow`. The runner
   * refuses a run when this number of earlier runs of the workspace started in the window, before its first effect.
   * A refused run does not count. The default is 120.
   */
  readonly starts?: number;
  /** The time of the run budget, in milliseconds. The default is 600000 (10 minutes). */
  readonly startWindow?: number;
  /**
   * The share of one document: the part of the run budget that the runs of one document can use, from 0 to 1. The runner
   * refuses a run of a document that has its share of starts in the window. A manual run gets no check of the share. The default is 0.5.
   */
  readonly share?: number;
  /**
   * The most times that the document of a run is in the trace of its origin. The runner refuses a run with more. The default is 8.
   * A workflow that states a recursion limit gets the lower of the two limits. A limit above `loops` or `callDepth` is a problem of the check.
   */
  readonly loops?: number;
  /** The most runs in the trace of the origin of a run. The runner refuses a run with more. The default is 64. */
  readonly origin?: number;
  /**
   * The most time to an answer of the `reconcile` port, in milliseconds. After a throw, the runner waits and asks again in this time.
   * With no answer in this time, the effect stays in doubt. An answer `running` starts the time again. The default is 30000.
   */
  readonly reconcile?: number;
  /**
   * The grace time after the time limit of a step, in milliseconds. A call without an outcome gets a question to the `reconcile` port in it, and
   * the call itself can still give its outcome. The first of the two ends the doubt. The default is 5000. The value 0 asks nothing.
   */
  readonly reconcileGrace?: number;
  /**
   * The shortest wait that releases the lease of a run, in milliseconds. When each running job of a run waits, and each
   * wait has this time or more left, the runner releases the lease. It takes the lease again at the end of the first wait.
   * The default is the time of the lease.
   */
  readonly releaseWait?: number;
  /**
   * The most passes of all the repeated steps of one run, also across the rows of a matrix (D254). A step with a field
   * `passes` above it is an error of the check. The default is 100.
   */
  readonly repeatPasses?: number;
  /**
   * The most bytes of the record of one run, as the length of the JSON text of its entries (D364). A run at the limit starts no
   * more work, and it ends as `failed` with the two numbers. An effect that started still writes its outcome. Thus the
   * record can pass the limit by the outcomes of the open effects. The default is 100000000.
   */
  readonly recordBytes?: number;
}

/**
 * One warning of the runner. `holder-in-use`: a live lease has the `holder` id of this runner and another nonce. A second
 * live process thus uses the same id, or this process started again before its old lease ended.
 */
export interface RunnerWarning {
  readonly kind: "holder-in-use";
  /** The run id. */
  readonly run: string;
  /** The `holder` id of the runner. */
  readonly holder: string;
  /** The wall time at the end of the lease of the other runner instance, in milliseconds. */
  readonly until: number;
  /** The text of the warning. */
  readonly message: string;
}

/** The run budget of one workspace from the host. A field that is not given, or that is not valid, keeps the value of the limits. */
export interface RunBudget {
  /** The most runs that start in the workspace in the time `startWindow`. */
  readonly starts?: number;
  /** The time of the budget, in milliseconds. */
  readonly startWindow?: number;
  /** The part of the budget that the runs of one document can use, from 0 to 1. */
  readonly share?: number;
}

/** The ports of the runner. The runner names no host: the host gives each port. */
export interface RunnerOptions {
  /** The facts of each procedure, by its path with dots. A call of a procedure that is not here is refused. */
  readonly procedures: Readonly<Record<string, RunnerProcedure>>;
  /** The host does one call. A throw is the failure of the call. */
  readonly call: (call: ProcedureCall) => Promise<unknown>;
  /**
   * The workflow port. The runner asks it for the workflow of a call, when the facts of the procedure have `workflow: true`.
   * Then the runner starts the called run in the same store, and it does not call the port `call`.
   *
   * - A step in the mode `call` waits for the end of the run, and its value is the outputs of the run. The wait is in the
   *   record, and the runner releases the lease. Any runner of the store can go on after the end of the called run.
   * - A step in the mode `start` does not wait. Its value is `{ run }`, the id of the called run.
   *
   * No workflow and a throw fail the try. The runner asks the port one time for each call. It asks again only after a stop
   * that came before the start of the called run. Without the port, the host starts the workflow in its port `call`. Then no
   * step can have the mode `start`.
   */
  readonly workflow?: (call: ProcedureCall) => WorkflowOfCall | undefined | Promise<WorkflowOfCall | undefined>;
  /**
   * The place in the traces of a run that the runner starts through the port `workflow`, for each mode of the step. The default is
   * `junction` for the two modes: a called run can take hours, and it can be of another workspace. Thus it has a trace of its own,
   * with links to the trace of the step in the two directions.
   */
  readonly callTraces?: CallTraces;
  /** The grant check. A throw is a refusal. */
  readonly access: (request: AccessRequest) => AccessAnswer | Promise<AccessAnswer>;
  /**
   * The redaction of the host: it removes the value of each secret from a value. The runner gives it each outcome, each
   * error text, each payload and the trigger event, before the record and before a later step reads them.
   */
  readonly redact: (value: unknown) => unknown;
  /** The store of the records. */
  readonly store: RunStore;
  /**
   * The reconcile port. The runner asks it about an open effect of a procedure that is not idempotent. The moments are a resume
   * after the grant check, the time limit of a step, and a call of `settle`. These give `in-doubt`: no port, an unknown answer, an
   * answer of a wrong shape, and no answer in the limit `reconcile`. After a throw, the runner asks again in that limit.
   * An effect with other inputs than its recorded start gets no question.
   */
  readonly reconcile?: (request: ReconcileRequest) => ReconcileAnswer | Promise<ReconcileAnswer>;
  /** The clock of the time limits and the retry waits. */
  readonly clock: Clock;
  /** The wall time of the record, in milliseconds. The default is `Date.now`. A due time of a retry uses it. */
  readonly wall?: () => number;
  /** The machine of the documents. The default is `workflowMachine()` with the engines of `formulas`. */
  readonly machine?: Machine;
  /**
   * The engines of the formulas in the conditions, the inputs and the outputs, for example `vexFormulas(vex, domains)`
   * (D322). The check before a run reads each program with its engine. A machine of the caller must have `formulaLanguage`
   * with the same engines.
   */
  readonly formulas?: readonly FormulaEngine[];
  /** The namespaces of calls, besides `procedure`. */
  readonly callNamespaces?: readonly string[];
  /** The limits. */
  readonly limits?: RunnerLimits;
  /**
   * The budget port. It gives the run budget of a workspace, so each workspace can have its own numbers. No port, no
   * answer and a throw keep the limits of the runner.
   */
  readonly budget?: (workspace: string) => RunBudget | undefined | Promise<RunBudget | undefined>;
  /**
   * The id of this runner in the leases of the runs. A runner with the same id resumes its runs at once after a restart.
   * Another runner waits for the end of the lease. The default is a new random id. Each runner instance also writes a
   * random nonce in its leases. A live lease of this id with another nonce gives `RunHeld` and a warning.
   */
  readonly holder?: string;
  /**
   * The warning port. The runner calls it when a live lease has the id of this runner and another nonce. A throw of the
   * port changes nothing. The default gives a log record with the severity WARN to the global logger provider.
   */
  readonly warn?: (warning: RunnerWarning) => void;
}

/** A request to start a run. */
export interface StartRequest {
  /** The workflow document. */
  readonly doc: unknown;
  /** The workspace that holds the document, from the store of the host. The field `workspace` of the document must be the same. */
  readonly owner: string;
  /** The event that starts the run. */
  readonly trigger: TriggerEvent;
  /** The inputs of the run. */
  readonly inputs?: Readonly<Record<string, unknown>>;
  /**
   * The id of the document in the store of the host. The share of a document and the trace of an origin use it. With no
   * id, they use the hash of the document. The run id does not use it.
   */
  readonly document?: string;
}

/** The end of a run. */
export interface RunResult {
  readonly run: string;
  readonly status: RunStatus;
  readonly why: string;
  readonly entries: readonly RunEntry[];
  /** The outputs of the workflow, from its field `outputs`, with the names `inputs` and `jobs`. Only a run that succeeded has them. */
  readonly outputs?: Readonly<Record<string, unknown>>;
  /** Only from `settle`: the calls of the run that are still in doubt, with the reason. The run is not open again then. */
  readonly doubts?: readonly (RunDoubt & { readonly why: string })[];
}

/** A request to end the doubt of a run. */
export interface SettleRequest {
  /** The run id. */
  readonly run: string;
  /**
   * The answers of a person or of the host, by the address `at` of the call. `doubtsOf` gives the calls. The runner asks the `reconcile` port
   * about each call with no answer here.
   */
  readonly answers?: readonly { readonly at: string; readonly answer: ReconcileAnswer }[];
  /** The person or the system that gives the answers. The record keeps it in the outcome of each call, after the redaction. */
  readonly by?: string;
}

/** The runner of a workflow. */
export interface WorkflowRunner {
  /** This function gives the run id of a request: the same document, owner and event give the same id. */
  readonly runIdOf: (request: StartRequest) => string;
  /** This function starts a run. A request with a run id that has a record resumes that run. */
  readonly start: (request: StartRequest) => Promise<RunResult>;
  /**
   * This function resumes a run from its record. The record holds the document, thus a changed document makes no change.
   * A live lease of another runner gives the error `RunHeld`.
   */
  readonly resume: (run: string) => Promise<RunResult>;
  /**
   * This function resumes each open run of the store with no live lease of another runner. The store must give `open`.
   * A run that this runner runs at the time is not in the report.
   */
  readonly recover: (options?: RecoverOptions) => Promise<RecoverReport>;
  /**
   * This function ends the doubt of a run that ended as `in-doubt` (D323). It takes the answers of the request, and it asks the
   * `reconcile` port about the other calls. With an answer for each call, the run is open again and goes on from its record.
   * Else the record does not change, and the result has the open calls in `doubts`. An open run resumes, and another end stays.
   * The first answer about a call wins. The host checks that the caller can settle the run.
   */
  readonly settle: (request: SettleRequest) => Promise<RunResult>;
  /**
   * This function closes the runner before a planned stop of its process (D324). From this call, the runner starts no run and no call of a
   * step, and each function that starts work rejects with `RunnerClosed`. The runner waits for the live calls, then it releases the lease of
   * each run. Thus the next runner takes the runs at once. A second call gives the promise of the first one.
   */
  readonly close: (options?: CloseOptions) => Promise<CloseReport>;
}

/** The options of a close. */
export interface CloseOptions {
  /**
   * The most time that the close waits for the live calls, in milliseconds. The default is 20000. A call of an idempotent procedure that still
   * runs then gets the abort signal, and the lease goes. The next runner makes that call again.
   */
  readonly within?: number;
}

/** The report of a close. A run that ended during the close, or that another runner took, is in no list. */
export interface CloseReport {
  /** The runs whose lease the runner released. */
  readonly released: readonly string[];
  /**
   * The runs whose lease the runner keeps until `until`. `calls` gives the addresses of the calls that still run and that a second call can repeat.
   * When these calls end and the process still runs, the runner releases the lease. With no such call, the store refused the release.
   */
  readonly kept: readonly { readonly run: string; readonly until: number; readonly calls: readonly string[] }[];
}

/** The options of a recovery. */
export interface RecoverOptions {
  /** The most runs that resume at the same time. The default is 4. */
  readonly concurrency?: number;
  /**
   * The time in which the recovery tries again, in milliseconds. The recovery then tries a run in `held` again at the end of its lease, and
   * a run in `waiting` at its time `after`. A run whose time comes later is in the report at once. The default is 0: one try for each run.
   */
  readonly within?: number;
}

/**
 * The report of a recovery. It gives the runs that ended and the runs that another runner holds. It also gives the runs
 * that wait with a released lease, and the runs that failed to resume.
 */
export interface RecoverReport {
  readonly resumed: readonly { readonly run: string; readonly status: RunStatus; readonly why: string }[];
  readonly held: readonly { readonly run: string; readonly holder: string; readonly until: number }[];
  /**
   * The runs whose runner released the lease during a long wait. The recovery does not take such a run before `after`:
   * the end of the wait and one lease time. Then the runner of the wait can take it again first.
   * A run that waits for called runs has their ids in `children`. Its wait ends at the end of one of them. When that time is
   * not known, `after` is the time of this recovery. A runner with the holder id of the release takes such a run with no extra lease time.
   */
  readonly waiting: readonly { readonly run: string; readonly holder: string; readonly after: number; readonly children?: readonly string[] }[];
  readonly failed: readonly { readonly run: string; readonly why: string }[];
}

type Rec = Readonly<Record<string, unknown>>;

const fieldsOrEmpty = (value: unknown): Rec => readRecord(value) ?? {};
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const valueOf = (doc: unknown): Rec => (isEnvelope(doc) ? fieldsOrEmpty(doc.value) : {});

/** The error of a step that ends it at once: a refusal or a doubt. No retry and no `continue` changes it. */
class Halt extends Error {
  readonly status: "refused" | "in-doubt";

  constructor(status: "refused" | "in-doubt", why: string) {
    super(why);
    this.status = status;
  }
}

/** The code of the outcome of an effect that the grant check refused. */
const REFUSED = "#GRANT!";

/** The statuses of a job that do not fail its run. */
const RESULTS_GOOD: ReadonlySet<StepStatus> = new Set(["succeeded", "skipped"]);

/** The error of a document part that the runner cannot evaluate. */
class PartError extends Error {
  override readonly name = "PartError";
}

/** The place of a step in the span tree: its job, and the span above it. The span above a pass is the span of its loop. */
interface Place {
  readonly job: string;
  readonly span: WorkflowSpan;
  readonly pass?: number;
}

/** The answer of a recovery to a run with a released lease: the recovery takes it only after `after`. */
class Parked extends Error {
  readonly holder: string;
  readonly after: number;
  readonly children: readonly string[] | undefined;

  constructor(holder: string, after: number, children: readonly string[] | undefined) {
    super("The run waits with a released lease.");
    this.holder = holder;
    this.after = after;
    this.children = children;
  }
}

/** The prior record of a run, as maps for a resume. */
interface Prior {
  readonly ends: ReadonlyMap<string, Outcome>;
  /** The addresses of the calls that did not happen, with a next call in the same try. */
  readonly again: ReadonlySet<string>;
  /** The first refusal or doubt of a step that holds, with its reason. It stops the run also after a resume. */
  readonly halt?: { readonly status: "refused" | "in-doubt"; readonly why: string };
  /** The times between an end in doubt and its `settle`. They do not count for a time limit of a job or a loop. */
  readonly pauses: readonly { readonly from: number; readonly to: number }[];
  readonly starts: ReadonlyMap<string, RunEntry & { readonly type: "effect-start" }>;
  readonly steps: ReadonlyMap<string, RunEntry & { readonly type: "step-end" }>;
  readonly jobs: ReadonlyMap<string, RunEntry & { readonly type: "job-end" }>;
  readonly rows: ReadonlyMap<string, readonly unknown[]>;
  readonly states: ReadonlyMap<string, { readonly state: string; readonly runs: number; readonly due?: number }>;
  /** The recorded start of each job: the wall time of its first entry, the rows of its matrix or a transition of a step. */
  readonly jobStarts: ReadonlyMap<string, number>;
  /** The entries `pass` of each repeated step, by the instance of the step and the number of the pass. */
  readonly passes: ReadonlyMap<string, ReadonlyMap<number, PassEntry>>;
  /** The entry `child` of each call of a workflow, by the idempotency key of the call. */
  readonly children: ReadonlyMap<string, ChildEntry>;
  readonly end?: EndEntry;
}

/** The entry that names the run of a call of a workflow. */
type ChildEntry = RunEntry & { readonly type: "child" };

/** The entry of a lease. */
type LeaseEntry = RunEntry & { readonly type: "lease" };

/** The entry that ends one pass of a repeated step. */
type PassEntry = RunEntry & { readonly type: "pass" };

/** This function gives the job instance of a step instance: `build`, `build[a1b2]` and `build/test#2` all give `build`. A pass of a group stays: `draft#2/write` gives `draft#2`. */
function jobOfInstance(instance: string): string {
  return /^[^/[]*/.exec(instance)?.[0] ?? instance;
}

/** The reason of the end of a step whose record stops after its last transition. */
const LATE_END = "The record ended after the last transition of the step.";

/** This function gives the time in doubt after the time `since`, in milliseconds. */
function pausedAfter(prior: Prior, since: number): number {
  return prior.pauses.reduce((sum, { from, to }) => sum + (from >= since ? Math.max(0, to - from) : 0), 0);
}

function priorOf(entries: readonly RunEntry[]): Prior {
  const ends = new Map<string, Outcome>();
  const again = new Set<string>();
  const halts = new Map<string, "refused" | "in-doubt">();
  const pauses: { from: number; to: number }[] = [];
  const starts = new Map<string, RunEntry & { readonly type: "effect-start" }>();
  const steps = new Map<string, RunEntry & { readonly type: "step-end" }>();
  const jobs = new Map<string, RunEntry & { readonly type: "job-end" }>();
  const rows = new Map<string, readonly unknown[]>();
  const states = new Map<string, { state: string; runs: number; due?: number }>();
  const jobStarts = new Map<string, number>();
  const begin = (job: string, time: number): void => {
    const was = jobStarts.get(job);
    if (was === undefined || time < was) jobStarts.set(job, time);
  };
  const passes = new Map<string, Map<number, PassEntry>>();
  /** The jobs of the groups: each job with a pass in the record. */
  const grouped = new Set<string>();
  /** The ends of these jobs after a doubt. The group stopped by the doubt, so its jobs go on after `settle` (D361). */
  const stopped = new Set<string>();
  const children = new Map<string, ChildEntry>();
  let end: EndEntry | undefined;
  for (const entry of entries) {
    if (entry.type === "rows") begin(entry.job, entry.time);
    else if (entry.type === "transition" && entry.machine === "workflow.step") begin(jobOfInstance(entry.instance), entry.time);
    if (entry.type === "effect-start") starts.set(entry.at, entry);
    else if (entry.type === "effect-end") {
      ends.set(entry.at, entry.outcome);
      if (entry.again === true) again.add(entry.at);
    } else if (entry.type === "child") children.set(entry.key, entry);
    else if (entry.type === "step-end") steps.set(entry.instance, entry);
    else if (entry.type === "job-end") {
      jobs.set(entry.instance, entry);
      const pass = passOfKey(entry.instance);
      if (pass !== undefined) grouped.add(pass.job);
      else if (halts.size > 0 && grouped.has(entry.instance)) stopped.add(entry.instance);
    } else if (entry.type === "rows") rows.set(entry.job, entry.rows);
    else if (entry.type === "pass") passes.set(entry.instance, (passes.get(entry.instance) ?? new Map<number, PassEntry>()).set(entry.pass, entry));
    else if (entry.type === "transition" && entry.machine === "workflow.step") {
      const was = states.get(entry.instance) ?? { state: "pending", runs: 0 };
      const settles = entry.on === "settle";
      states.set(entry.instance, { state: entry.to, runs: was.runs + (entry.to === "running" && !settles ? 1 : 0), ...(entry.due === undefined ? {} : { due: entry.due }) });
      if (entry.to === "refused" || entry.to === "in-doubt") halts.set(entry.instance, entry.to);
      if (settles) {
        // The step goes on in the same try, so its end, the end of its loop and the end of its job hold no more.
        halts.delete(entry.instance);
        steps.delete(entry.instance);
        steps.delete(entry.instance.replace(/#\d+$/, ""));
        jobs.delete(jobOfInstance(entry.instance));
      }
    } else if (entry.type === "end") end = entry;
    else if (isReopen(entry)) {
      for (const [job, was] of jobs) if (was.status === "in-doubt" || was.status === "cancelled" || stopped.has(job)) jobs.delete(job);
      stopped.clear();
      if (end !== undefined) pauses.push({ from: end.time, to: entry.time });
      end = undefined;
    }
  }
  const [first] = halts;
  const why = first === undefined ? undefined : readRecord(steps.get(first[0])?.value)?.["why"];
  const halt = first === undefined ? undefined : { status: first[1], why: typeof why === "string" ? why : LATE_END };
  return { ends, again, starts, steps, jobs, rows, states, jobStarts, passes, children, pauses, ...(halt === undefined ? {} : { halt }), ...(end === undefined ? {} : { end }) };
}

/** The short hash of a matrix row. The address of a row does not change when the order of the rows changes. */
function rowKey(row: unknown): string {
  return canonicalHash(row).slice(0, 12);
}

/** The order of the jobs: each job after its needs. A cycle or a missing need gives `undefined`. */
function jobOrder(jobs: Rec): readonly string[] | undefined {
  const order: string[] = [];
  const state = new Map<string, "open" | "done">();
  const visit = (id: string): boolean => {
    if (state.get(id) === "done") return true;
    if (state.get(id) === "open" || !(id in jobs)) return false;
    state.set(id, "open");
    for (const need of listOf(valueOf(jobs[id])["needs"])) if (typeof need !== "string" || !visit(need)) return false;
    state.set(id, "done");
    order.push(id);
    return true;
  };
  for (const id of Object.keys(jobs)) if (!visit(id)) return undefined;
  return order;
}

/**
 * The problems that make a document `invalid` for the runner, besides the errors of `checkWorkflow`. The check holds the
 * retry rule, with the limit of tries of the runner.
 */
function runnerProblems(doc: unknown, starts: boolean): readonly string[] {
  const problems: string[] = [];
  const jobs = fieldsOrEmpty(valueOf(doc)["jobs"]);
  if (jobOrder(jobs) === undefined) problems.push("The needs of the jobs have a cycle or name no job.");
  for (const [id, job] of Object.entries(jobs)) {
    listOf(valueOf(job)["steps"]).forEach((step, index) => {
      const s = valueOf(step);
      if (typeof s["id"] !== "string") problems.push(`The step ${String(index + 1)} of the job ${id} has no id. The runner addresses each effect by the step id.`);
      if (s["mode"] === "start" && !starts) problems.push(`The step ${String(s["id"] ?? index + 1)} of the job ${id} has the mode start. The host gives no port for the start of a workflow.`);
    });
  }
  return problems;
}

/** This function gives the fields of a trigger that are present among `keys`, for a record with no undefined value. */
function present(trigger: TriggerEvent, keys: readonly ("event" | "type" | "from" | "collection")[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = trigger[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * This function gives the source of a trigger for the run id: the kind and the id of the trigger. It adds the name of an
 * event or the collection of a feed when the trigger has one. Two events with one id and two names thus get two runs. A trigger without
 * these fields keeps the run id of before.
 */
function sourceOf(trigger: TriggerEvent): Record<string, string> {
  return { kind: trigger.kind, id: trigger.id, ...present(trigger, trigger.collection === undefined ? ["event"] : ["event", "from", "collection"]) };
}

/** This function gives the value that an expression reads as `event`: the kind as `name`, the id, the data and the source. */
function eventValueOf(trigger: TriggerEvent): Readonly<Record<string, unknown>> {
  return { name: trigger.kind, id: trigger.id, data: trigger.data ?? null, ...present(trigger, ["event", "type", "from", "collection"]) };
}

/** The answer of `triggerInputs`: the inputs of the workflow from the event, or the reason that the map gives none. */
export type TriggerInputs = { readonly ok: true; readonly inputs: Readonly<Record<string, unknown>> } | { readonly ok: false; readonly why: string };

/**
 * This function gives the inputs of a workflow from an event, by the map `inputs` of the trigger `triggerId` of the document.
 * Each value of the map reads the event as the runner gives it to a run. A host then starts the workflow with these inputs, as a call does.
 * A value of the map has no capability: a call in it gives `#CAP!`.
 *
 * @param doc - The workflow document.
 * @param triggerId - The id of the trigger, as `triggersOf` of the workflow package gives it.
 * @param event - The event of the source.
 * @param options - The machine and the engines of the formulas of the runner. The default is `workflowMachine()`.
 */
export async function triggerInputs(doc: unknown, triggerId: string, event: TriggerEvent, options: { readonly machine?: Machine; readonly formulas?: readonly FormulaEngine[] } = {}): Promise<TriggerInputs> {
  const trigger = triggersOf(doc).find((one) => one.id === triggerId);
  if (trigger === undefined) return { ok: false, why: `The workflow has no trigger ${triggerId}.` };
  const machine = machineOf(options);
  const value = eventValueOf(event);
  const inputs: Record<string, unknown> = {};
  for (const [key, expr] of Object.entries(trigger.inputs)) {
    if (!isEnvelope(expr)) {
      inputs[key] = expr;
      continue;
    }
    const ran = await run(machine, expr, context({ names: {}, event: value }), { perform: () => {
      throw new Failure({ code: "#CAP!", reason: "The map inputs of a trigger cannot call a procedure." });
    } });
    if (!ran.result.ok) return { ok: false, why: `The input ${key} of the trigger ${triggerId}: ${ran.result.error.code} ${ran.result.error.reason}` };
    inputs[key] = ran.result.value;
  }
  return { ok: true, inputs };
}

/** This function gives the machine of a runner: the machine of the caller, or the machine of the workflow with the engines of the formulas. */
function machineOf({ machine, formulas = [] }: Pick<RunnerOptions, "machine" | "formulas">): Machine {
  return machine ?? (formulas.length === 0 ? workflowMachine() : workflowMachine(formulaLanguage(...formulas)));
}

/** The default value of each input of a document that has one. */
function defaultsOf(doc: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, input] of Object.entries(fieldsOrEmpty(valueOf(doc)["inputs"]))) if (isRecord(input) && "default" in input) out[name] = input["default"];
  return out;
}

/**
 * This function gives the number of the starts before the run `run` at the time `time`. A start at an earlier time
 * comes before it. A start at the same time comes before it when it is before the run in the list. The list is in the order of the appends.
 */
function startsBefore(starts: readonly RunStart[], run: string, time: number): number {
  const place = starts.findIndex((start) => start.run === run);
  return starts.filter((start, index) => start.run !== run && (start.time < time || (start.time === time && (place < 0 || index < place)))).length;
}

/** This function reads the trace of the origin of a trigger. A trace of a wrong shape gives the reason of a refusal. */
function originOf(given: unknown): readonly RunOrigin[] | string {
  if (given === undefined) return [];
  if (!Array.isArray(given)) return "The origin of the trigger is not a list.";
  const out: RunOrigin[] = [];
  for (const [index, item] of given.entries()) {
    const one = readRecord(item);
    const run = one?.["run"];
    const workspace = one?.["workspace"];
    const document = one?.["document"];
    if (typeof run !== "string" || typeof workspace !== "string" || typeof document !== "string") {
      return `The item ${String(index)} of the origin of the trigger is not a run. It needs the text fields run, workspace and document.`;
    }
    out.push({ run, workspace, document });
  }
  return out;
}

/** This function gives the ids of some runs of a trace for a message: at most 5, and the count of the others. */
function runsText(runs: readonly RunOrigin[]): string {
  const shown = runs.slice(0, 5).map((one) => one.run).join(", ");
  return runs.length > 5 ? `${shown} and ${String(runs.length - 5)} more` : shown;
}

/** An answer of the reconcile port after its check: an outcome to record, or the reason of a doubt. */
type Answer =
  | { readonly kind: "happened" | "not-happened"; readonly outcome: Outcome; readonly again?: boolean }
  | { readonly kind: "running" | "unknown" | "invalid"; readonly doubt: string; readonly after?: number };

/**
 * This function reads an answer of the reconcile port. It gives the outcome to record, or the reason of a doubt. The
 * outcome gets the redaction and the size limit of a call. An answer of a wrong shape gives a doubt.
 */
function readAnswer(given: unknown, redact: (value: unknown) => unknown, outcomeBytes: number): Answer {
  const answer = readRecord(given);
  const reason = (value: unknown): string => String(redact(typeof value === "string" ? value : ""));
  if (answer?.["kind"] === "running") {
    const after = answer["after"];
    return { kind: "running", doubt: `The host tells that the call still runs: ${reason(answer["why"])}`, ...(typeof after === "number" && Number.isFinite(after) && after > 0 ? { after } : {}) };
  }
  if (answer?.["kind"] === "unknown") return { kind: "unknown", doubt: `The host does not know if the call happened: ${reason(answer["why"])}` };
  if (answer?.["kind"] === "not-happened") return { kind: "not-happened", ...(answer["again"] === true ? { again: true } : {}), outcome: { ok: false, code: "#LOST!", why: `The host tells that the call did not happen: ${reason(answer["why"])}` } };
  const outcome = answer?.["kind"] === "happened" ? readRecord(answer["outcome"]) : undefined;
  if (outcome?.["ok"] === true && "value" in outcome) {
    const value = redact(outcome["value"]) ?? null;
    const bytes = JSON.stringify(value).length;
    return { kind: "happened", outcome: bytes > outcomeBytes ? { ok: false, code: "#SIZE!", why: `The outcome has ${String(bytes)} bytes. The limit is ${String(outcomeBytes)}.` } : { ok: true, value } };
  }
  if (outcome?.["ok"] === false && typeof outcome["code"] === "string" && outcome["code"].startsWith("#") && !RUNNER_CODES.has(outcome["code"])) {
    return { kind: "happened", outcome: { ok: false, code: outcome["code"], why: reason(outcome["why"]) } };
  }
  return { kind: "invalid", doubt: "The reconcile port gave an answer of a wrong shape." };
}

/** The codes that only the runner gives. An answer of the reconcile port with one of them has a wrong shape. */
const RUNNER_CODES: ReadonlySet<string> = new Set(["#GRANT!", "#LOST!", "#SIZE!", "#CAP!", "#INPUT!"]);

/** The count of the bad fields that the reason of an error `#INPUT!` names. */
const INPUT_PROBLEMS_SHOWN = 5;

/** This function waits for a promise, or it throws the reason of the signal at its abort. */
async function untilAbort<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let stop: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = (): void => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (stop !== undefined) signal.removeEventListener("abort", stop);
  }
}

/** The effects of one try of a step at one time. The try waits for called runs when each open effect is such a wait. */
interface OpenEffects {
  /** The count of the effects with no answer. */
  count: number;
  /** The called run of each effect that waits for the end of a run, by the address of the effect. */
  readonly children: Map<string, string>;
  /** The time of the clock at the time limit of the try, or `Infinity`. */
  readonly due: number;
  /** The wait of the try in the waits of the run. */
  mark?: RunWait | undefined;
  /** `true` after the end of the try. */
  done: boolean;
  /** `true` when a close of the runner kept a call of the try from its start. */
  parked?: boolean;
}

/** One wait of a job: the time of the clock at its end, and the called runs that can end it before. */
interface RunWait {
  readonly due: number;
  readonly children?: readonly string[];
}

/** The logger of the warnings of a runner with no port `warn`. Its records go to the global logger provider, in the active context. */
const log = /* @__PURE__ */ diagnostics("@mark1russell7/workflow-runner");

/** This function gives a warning as a log record. The run id is in an attribute, so a query finds the warnings of a run. */
function logWarning(warning: RunnerWarning): void {
  log.warn(warning.message, { "coeval.workflow.warning.kind": warning.kind, "coeval.workflow.run.id": warning.run });
}

/** The end of one try of a step. */
type TryEnd =
  | { readonly kind: "ok"; readonly value: unknown }
  | { readonly kind: "fail" | "expired"; readonly code: string; readonly why: string }
  | { readonly kind: "halt"; readonly code: string; readonly status: "refused" | "in-doubt"; readonly why: string };

/** The question for an open effect, with no moment and no signal, and the name of its procedure. */
interface Question {
  readonly request: Omit<ReconcileRequest, "moment" | "signal">;
  readonly name: string;
}

/** This function gives the address of an effect in its scope, from the kernel. */
function kernelAddress(effect: Effect): string {
  return effect.address ?? `#${String(effect.index)}`;
}

/** This function gives the address of one call in the record. A second call in the same try adds its number, for example `~2`. */
function addressOf(instance: string, attempt: number, effect: Effect, number: number): string {
  return `${instance}@${String(attempt)}/${kernelAddress(effect)}${number === 1 ? "" : `~${String(number)}`}`;
}

/** This function gives the result of a run from its recorded end. */
function resultOf(run: string, end: EndEntry, entries: readonly RunEntry[]): RunResult {
  return { run, status: end.status, why: end.why, entries, ...(end.outputs === undefined ? {} : { outputs: end.outputs }) };
}

/** The default time that a close waits for the live calls, in milliseconds. It is below the usual 30 seconds before a forced stop. */
const CLOSE_WITHIN = 20_000;

/** The most time between two looks at the record of a run with a released lease, in lease times. */
const LOOK_LEASES = 10;

/** This function tells if two entries are the same as JSON. The nonce of each lease keeps the entries of two runners apart. */
function sameEntry(a: RunEntry | undefined, b: RunEntry): boolean {
  return a !== undefined && canonicalHash(JSON.parse(JSON.stringify(a))) === canonicalHash(JSON.parse(JSON.stringify(b)));
}

/** The most times that `settle` reads the record of a run again after a conflict. */
const SETTLE_TRIES = 3;

/** The wait before a second question to the reconcile port: 1 second, then twice the last wait. */
const ASK_AGAIN = { base: 1000, factor: 2 } as const;

/** The mark of a question to the reconcile port with no answer in its time. */
const LATE: unique symbol = Symbol("late");

const DEFAULT_LIMITS: Required<RunnerLimits> = { matrix: 256, tries: 10, outcomeBytes: 1_000_000, jobs: 8, lease: 60_000, callDepth: 8, starts: 120, startWindow: 600_000, share: 0.5, loops: 8, origin: 64, reconcile: 30_000, reconcileGrace: 5000, releaseWait: 60_000, repeatPasses: 100, recordBytes: 100_000_000 };

/** The most bytes of the value `carry` of one pass of a repeated step, as JSON text (D254). */
const CARRY_BYTES = 10_000;

/**
 * This function makes a runner of workflows. The runner records each run in the store, and each record is the log of
 * a resume. It refuses an effect that the grant check does not permit, and it records each answer.
 *
 * @param options - The ports and the limits.
 * @returns The runner.
 */
export function workflowRunner(options: RunnerOptions): WorkflowRunner {
  const machine = machineOf(options);
  const given: Required<RunnerLimits> = { ...DEFAULT_LIMITS, ...options.limits };
  const limits: Required<RunnerLimits> = { ...given, releaseWait: options.limits?.releaseWait ?? given.lease };
  const wall = options.wall ?? Date.now;
  const namespaces = ["procedure", ...(options.callNamespaces ?? [])];
  const callCaps: readonly Cap[] = namespaces.map((namespace) => [namespace]);
  const holder = options.holder ?? `runner-${globalThis.crypto.randomUUID()}`;
  /** The nonce of this runner instance in its leases. A second process with the same `holder` has another nonce. */
  const nonce = globalThis.crypto.randomUUID();
  /** The runs that this runner instance runs at this time. A second resume of one of them gives the same promise. */
  const active = new Map<string, Promise<RunResult>>();
  /** The runs of `active` that do their work, for a close. */
  const working = new Set<Run>();
  /** The recoveries that wait for the end of a lease. A close ends each of these waits. */
  const recoveries = new Set<() => void>();
  /** The report of the close, after its call. */
  let closing: Promise<CloseReport> | undefined;

  /** This function refuses new work after the call of `close`. */
  function refuseClosed(): void {
    if (closing !== undefined) throw new RunnerClosed();
  }

  /** This function gives a warning to the port. A throw of the port changes nothing. */
  function warn(run: string, until: number): void {
    const message = `A live lease of the run ${run} has the holder id ${holder} and another nonce. A second process uses this id, or this process started again before the end of its old lease. This runner does not take the run before ${new Date(until).toISOString()}.`;
    try {
      (options.warn ?? logWarning)({ kind: "holder-in-use", run, holder, until, message });
    } catch {
      // A throw of the warning port changes nothing.
    }
  }

  /** This function reads the record of a run after a failed append. A failure of the read gives `undefined`. */
  async function reread(run: string): Promise<readonly RunEntry[] | undefined> {
    try {
      return await options.store.read(run);
    } catch {
      return undefined;
    }
  }

  /** This function gives the error of a run that moved: the entries from `seq` have a lease of another runner instance. */
  function movedFrom(run: string, seq: number, entries: readonly RunEntry[]): RunMoved | undefined {
    const lease = entries.slice(seq).findLast((entry): entry is LeaseEntry => entry.type === "lease" && entry.nonce !== nonce);
    return lease === undefined ? undefined : new RunMoved(run, seq, entries.length, lease.holder, lease.until);
  }

  /**
   * This function appends one entry of a run that this runner does not hold. The store can write the entry and then fail to answer.
   * Thus the function reads the record after an error, and an entry at its place is a success.
   */
  async function appendSure(run: string, seq: number, entry: RunEntry): Promise<void> {
    try {
      await options.store.append(run, seq, entry);
    } catch (error) {
      if (!sameEntry((await reread(run))?.[seq], entry)) throw error;
      observeLease("landed");
    }
  }

  /** This function gives the run budget of a workspace: the answer of the budget port. Each field that it does not give comes from the limits. */
  async function budgetOf(owner: string): Promise<Required<RunBudget>> {
    let given: RunBudget | undefined;
    try {
      given = await options.budget?.(owner);
    } catch {
      given = undefined;
    }
    const pick = (value: unknown, fallback: number, valid: (value: number) => boolean): number => (typeof value === "number" && Number.isFinite(value) && valid(value) ? value : fallback);
    return {
      starts: pick(given?.starts, limits.starts, (value) => Number.isInteger(value) && value >= 0),
      startWindow: pick(given?.startWindow, limits.startWindow, (value) => value > 0),
      share: pick(given?.share, limits.share, (value) => value > 0 && value <= 1),
    };
  }

  /** The starts of the new runs of this runner, by workspace. The runner reads them when the store gives no function `starts`. */
  const started = new Map<string, RunStart[]>();

  /** This function gives the starts of a workspace at the time `since` or later, with no run that the runner refused. */
  async function startsSince(owner: string, since: number): Promise<readonly RunStart[]> {
    if (options.store.starts !== undefined) return options.store.starts(owner, since);
    const kept = (started.get(owner) ?? []).filter((start) => start.time >= since);
    started.set(owner, kept);
    return kept;
  }

  const runIdOf = (request: StartRequest): string =>
    canonicalHash({ doc: canonicalHash(request.doc), owner: request.owner, trigger: sourceOf(request.trigger) });

  async function start(request: StartRequest): Promise<RunResult> {
    refuseClosed();
    const { run: id, span } = await record(request);
    return resume(id, false, span);
  }

  /**
   * This function writes the first entry of a run that has no record. It gives the run id, and the open span of a new run.
   * The resume that gets the span ends it. A run with a record gets no span here. `called` is the mode of the step that calls the run.
   */
  async function record(request: StartRequest, called?: "call" | "start"): Promise<{ readonly run: string; readonly span?: WorkflowSpan }> {
    // The caller is the parent of the run, so the read comes before the first wait.
    const caller = activeContext();
    const id = runIdOf(request);
    if ((await options.store.read(id)).length > 0) return { run: id };
    const facts: RunEntry & { readonly type: "start" } = {
      type: "start",
      run: id,
      docHash: canonicalHash(request.doc),
      doc: request.doc,
      owner: request.owner,
      workspace: valueOf(request.doc)["workspace"],
      trigger: options.redact(request.trigger) as TriggerEvent,
      inputs: options.redact({ ...defaultsOf(request.doc), ...request.inputs }),
      time: wall(),
      ...(request.document === undefined ? {} : { document: request.document }),
    };
    const opened: { span?: WorkflowSpan } = {};
    // Not an async function: each async layer delays the work of a run against its timers.
    const begin = (junction?: Junction): Promise<void> => {
      const span = runSpan(facts, valueOf(request.doc)["name"], caller, false, options.redact, junction);
      opened.span = span;
      return appendSure(id, 0, { ...facts, ...(span.traceparent === undefined ? {} : { traceparent: span.traceparent }) });
    };
    try {
      if (called === undefined || options.callTraces?.[called] === "parent") await begin();
      else await launchSpan(id, called, caller, begin);
    } catch (error) {
      opened.span?.fail(error);
      throw error;
    }
    started.set(request.owner, [...(started.get(request.owner) ?? []), { run: id, time: facts.time, document: facts.document ?? facts.docHash }]);
    return { run: id, ...opened };
  }

  /** This function tells if the runner itself starts the workflow of a procedure. The record names the run, thus a second call gives the same run. */
  function startsWorkflow(info: RunnerProcedure): boolean {
    return info.workflow === true && options.workflow !== undefined;
  }

  /** This function tells if a second call of a procedure is safe. A call with no outcome of another procedure is in doubt. */
  function repeats(info: RunnerProcedure): boolean {
    return info.idempotent === true || startsWorkflow(info);
  }

  /** This function gives the facts of a procedure by its name with dots. An own key only: a path as `constructor` names no procedure. */
  function factsOf(name: string): RunnerProcedure | undefined {
    return Object.hasOwn(options.procedures, name) ? options.procedures[name] : undefined;
  }

  /** This function asks the grant port. A throw and an answer of a wrong shape are a refusal. */
  async function grantOf(from: string, access: "read" | "write", target: unknown): Promise<AccessAnswer> {
    if (typeof target !== "string" || target === "") return { ok: false, why: "The target workspace is not a text." };
    try {
      const given = await options.access({ from, access, target });
      return isRecord(given) && given["ok"] === true ? { ok: true, why: String(given["why"] ?? "") } : { ok: false, why: String(fieldsOrEmpty(given)["why"] ?? "The grant check gave no grant.") };
    } catch (error) {
      return { ok: false, why: `The grant check failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /**
   * This function asks the reconcile port one time, with its own timer of `left` milliseconds. Thus a port that does not read the signal
   * cannot keep the run. `within` is the whole time for the text of a missing answer.
   */
  async function askHost(request: ReconcileRequest, left: number, within: number, span: WorkflowSpan | undefined): Promise<Answer | { readonly kind: "error" | "none"; readonly doubt: string }> {
    const late = new AbortController();
    let cancel: (() => void) | undefined;
    const timer = new Promise<typeof LATE>((resolve) => {
      cancel = options.clock.after(left, () => {
        late.abort(new Error("The time limit of the reconcile port ended."));
        resolve(LATE);
      });
    });
    const answered = (answer: Answer | { readonly kind: "error" | "none"; readonly doubt: string }): typeof answer => {
      observeReconcile(answer.kind, request.moment, span);
      return answer;
    };
    try {
      const given: unknown = await Promise.race([Promise.resolve(options.reconcile?.({ ...request, signal: AbortSignal.any([request.signal, late.signal]) })), timer]);
      return answered(given === LATE ? { kind: "none", doubt: `The reconcile port gave no answer in ${String(within / 1000)} seconds.` } : readAnswer(given, options.redact, limits.outcomeBytes));
    } catch (error) {
      return answered({ kind: "error", doubt: `The reconcile port failed: ${String(options.redact(error instanceof Error ? error.message : String(error)))}` });
    } finally {
      cancel?.();
    }
  }

  async function settle(request: SettleRequest): Promise<RunResult> {
    refuseClosed();
    const from = activeContext();
    // A run of this process can be at its end in doubt.
    await active.get(request.run)?.catch(() => undefined);
    const first = (await options.store.read(request.run))[0];
    if (first?.type !== "start") throw new Error(`The run ${request.run} has no record.`);
    const span = settleSpan(first, valueOf(first.doc)["name"], from, options.redact);
    return inSpan(span, () => settleRun(first, request, span), (end) => end);
  }

  /** The body of `settle`. The appends go one by one through the fence of the store: after a conflict, the function reads the record again. */
  async function settleRun(start: RunEntry & { readonly type: "start" }, request: SettleRequest, span: WorkflowSpan): Promise<RunResult> {
    const id = start.run;
    const answers = new Map((request.answers ?? []).map(({ at, answer }) => [at, answer]));
    for (let tries = 1; ; tries += 1) {
      const entries = await options.store.read(id);
      const end = endOf(entries);
      if (end === undefined) return resume(id);
      if (end.status !== "in-doubt") return resultOf(id, end, entries);
      const unknown = [...answers.keys()].find((at) => !entries.some((entry) => entry.type === "effect-start" && entry.at === at));
      if (unknown !== undefined) throw new Error(`The run ${id} has no call at the address ${unknown}.`);
      const doubts = doubtsOf(entries, (name) => {
        const info = factsOf(name);
        return info === undefined || !repeats(info);
      });
      span.set({ [WORKFLOW_ATTRIBUTES.doubts]: doubts.length });
      const open: (RunDoubt & { why: string })[] = [];
      const writes: RunEntry[] = [];
      for (const doubt of doubts) {
        const given = await answerOf(start, doubt, answers.get(doubt.at), writes, span);
        if ("doubt" in given) open.push({ ...doubt, why: given.doubt });
        else {
          const again = given.again === true && doubt.call < limits.tries;
          const by = answers.has(doubt.at) && request.by !== undefined ? { by: String(options.redact(request.by)) } : {};
          writes.push({ type: "effect-end", at: doubt.at, outcome: given.outcome, time: wall(), reconciled: true, ...(again ? { again } : {}), ...by });
        }
      }
      if (open.length > 0) return { ...resultOf(id, end, entries), doubts: open };
      let seq = entries.length;
      try {
        for (const entry of [...writes, ...reopening(entries, wall())]) {
          await appendSure(id, seq, entry);
          seq += 1;
        }
      } catch (error) {
        // Another answer came first. Its outcomes are in the record now, and this function looks at the rest.
        if (error instanceof RecordConflict && tries < SETTLE_TRIES) continue;
        throw error;
      }
      return resume(id);
    }
  }

  /**
   * This function gives the answer for a call at `settle`: the given answer, or the answer of the reconcile port. The port gets the
   * question only after the grant check, so a workspace with no grant gets no fact about the call. The grants go to `writes`.
   */
  async function answerOf(start: RunEntry & { readonly type: "start" }, doubt: RunDoubt, given: ReconcileAnswer | undefined, writes: RunEntry[], span: WorkflowSpan): Promise<Answer | { readonly doubt: string }> {
    if (given !== undefined) {
      const answer = readAnswer(given, options.redact, limits.outcomeBytes);
      observeReconcile(answer.kind, "settle", span);
      return answer.kind === "invalid" ? { doubt: "The answer has a wrong shape." } : answer;
    }
    if (options.reconcile === undefined) return { doubt: "The request has no answer about the call, and the host has no reconcile port." };
    const info = factsOf(doubt.procedure);
    if (info === undefined) return { doubt: `No procedure ${doubt.procedure} is known, thus no grant covers it.` };
    const inputs = fieldsOrEmpty(doubt.payload);
    for (const access of ["read", "write"] as const) {
      for (const input of info.workspaces?.[access] ?? []) {
        for (const target of inputTargets(inputs, input, undefined, workspaceDefaultOf(info.workspaces, input, start.owner))) {
          const answer = await grantOf(start.owner, access, target.value);
          if (!answer.ok) return { doubt: `The workspace ${start.owner} cannot ${access} the input ${target.at.join(".")} of ${doubt.procedure}: ${answer.why}` };
          writes.push({ type: "grant", at: doubt.at, from: start.owner, access, target: String(target.value), ok: true, why: answer.why, time: wall() });
        }
      }
    }
    const question: ReconcileRequest = {
      run: start.run,
      step: doubt.step,
      at: doubt.at,
      key: doubt.key,
      try: doubt.try,
      call: doubt.call,
      moment: "settle",
      procedure: doubt.procedure.split("."),
      inputs,
      workspace: start.owner,
      started: doubt.started,
      signal: new AbortController().signal,
    };
    return askHost(question, limits.reconcile, limits.reconcile, span);
  }

  /** This function resumes a run one time. `begun` is the span of a new run. */
  function resume(id: string, recovery = false, begun?: WorkflowSpan): Promise<RunResult> {
    const running = active.get(id);
    // A recovery can take a new run before its start does. Then the span of the start ends with the same result.
    if (running !== undefined) return begun === undefined ? running : inSpan(begun, () => running, (end) => end);
    if (closing !== undefined) return begun === undefined ? Promise.reject(new RunnerClosed()) : inSpan(begun, () => Promise.reject<RunResult>(new RunnerClosed()), (end) => end);
    const promise = resumeOnce(id, recovery, begun).finally(() => active.delete(id));
    active.set(id, promise);
    promise.then(wake).catch(() => undefined);
    return promise;
  }

  /** This function gives the run whose step called the run of a result, or undefined for a run with another trigger. */
  function callerOf(result: RunResult): string | undefined {
    const first = result.entries[0];
    if (first?.type !== "start" || first.trigger.kind !== "call") return undefined;
    const origin = originOf(first.trigger.origin);
    return typeof origin === "string" ? undefined : origin.at(-1)?.run;
  }

  /**
   * This function resumes the caller of a run that ended, when the caller waits for it with a released lease of this
   * holder id. After a restart, the caller has no promise in this process, thus the end of the called run wakes it. A recovery
   * takes the callers of the other holders.
   */
  async function wake(result: RunResult): Promise<void> {
    const caller = callerOf(result);
    if (caller === undefined) return;
    // A caller that this runner runs goes on by itself. A resume that a recovery parks leaves the map, so look again after it.
    await active.get(caller)?.catch(() => undefined);
    const lease = leaseOf(await options.store.read(caller));
    if (lease?.holder === holder && isRelease(lease) && lease.children?.includes(result.run) === true) await resume(caller);
  }

  /** This function gives the last lease of a record with no end. */
  function leaseOf(entries: readonly RunEntry[]): LeaseEntry | undefined {
    if (endOf(entries) !== undefined) return undefined;
    // The end of a run ends its lease. Thus a lease from before a `settle` is not the lease of the open run.
    const last = entries.findLast((entry) => entry.type === "lease" || isReopen(entry));
    return last?.type === "lease" ? last : undefined;
  }

  /** A release ends the lease at once, also for a reader with another wall clock. */
  function isRelease(lease: LeaseEntry): boolean {
    return lease.until <= lease.time;
  }

  /**
   * This function gives the wall time from which a recovery can take a run with a released lease. It is the end of the wait
   * and one lease time, so the runner of the wait can take the run first. The wait for a called run ends at the end of that
   * run. The same holder id needs no extra time there, because the runner of the wait is this runner before its restart.
   */
  async function freeAt(lease: LeaseEntry): Promise<number> {
    if (lease.due === undefined && lease.children === undefined) return 0;
    let free = lease.due === undefined ? Infinity : lease.due + limits.lease;
    for (const child of lease.children ?? []) {
      const entries = await options.store.read(child);
      const end = endOf(entries);
      // A host can remove the record of a run that ended. Then the wait has no end in the store, and the resume decides.
      if (entries.length === 0) return 0;
      if (end !== undefined) free = Math.min(free, lease.holder === holder ? 0 : end.time + limits.lease);
    }
    return free;
  }

  async function resumeOnce(id: string, recovery: boolean, begun?: WorkflowSpan): Promise<RunResult> {
    const caller = activeContext();
    if (begun !== undefined) {
      return inSpan(begun, async () => {
        const ready = await readRun(id, recovery);
        return "end" in ready ? ready.end : new Run(id, ready.first, ready.entries, ready.prior, begun).go();
      }, (end) => end);
    }
    const ready = await readRun(id, recovery);
    // A run that has its end does no work, so it gets no span.
    if ("end" in ready) return ready.end;
    const span = runSpan(ready.first, valueOf(ready.first.doc)["name"], caller, true, options.redact);
    return inSpan(span, () => new Run(id, ready.first, ready.entries, ready.prior, span).go(), (end) => end);
  }

  /** This function reads the record of a run before a resume. It gives the recorded end, or the parts of an open run that this runner can take. */
  async function readRun(id: string, recovery: boolean): Promise<{ readonly end: RunResult } | { readonly first: RunEntry & { readonly type: "start" }; readonly entries: RunEntry[]; readonly prior: Prior }> {
    const entries = [...(await options.store.read(id))];
    const first = entries[0];
    if (first?.type !== "start") throw new Error(`The run ${id} has no record.`);
    const prior = priorOf(entries);
    if (prior.end !== undefined) return { end: resultOf(id, prior.end, entries) };
    // The close came during the read. This runner takes no more runs.
    refuseClosed();
    const lease = leaseOf(entries);
    const released = lease !== undefined && isRelease(lease);
    if (released && recovery) {
      const free = await freeAt(lease);
      if (wall() < free) throw new Parked(lease.holder, Number.isFinite(free) ? free : wall(), lease.children);
    }
    if (lease !== undefined && !released && lease.until > wall()) {
      if (lease.holder !== holder) throw new RunHeld(id, lease.holder, lease.until);
      // The same holder id with another nonce: a second live process uses this id. A lease with no nonce is from an older runner.
      if (lease.nonce !== undefined && lease.nonce !== nonce) {
        warn(id, lease.until);
        throw new RunHeld(id, lease.holder, lease.until);
      }
    }
    return { first, entries, prior };
  }

  async function recover(recoverOptions: RecoverOptions = {}): Promise<RecoverReport> {
    refuseClosed();
    if (options.store.open === undefined) throw new Error("The store gives no list of open runs: it has no function open.");
    const live = new Set(active.keys());
    const last = options.clock.now() + Math.max(0, recoverOptions.within ?? 0);
    const waiting = (await options.store.open()).filter((id) => !live.has(id));
    const resumed: { run: string; status: RunStatus; why: string }[] = [];
    const held: { run: string; holder: string; until: number }[] = [];
    const parked: { run: string; holder: string; after: number; children?: readonly string[] }[] = [];
    const failed: { run: string; why: string }[] = [];
    /** The runs that wait for a second try. `report` puts the run into its list with no more tries. */
    const later = new Map<string, { readonly cancel: () => void; readonly report: () => void }>();
    const width = Math.max(1, Math.floor(recoverOptions.concurrency ?? 4));
    let busy = 0;
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    /** This function tries a run again at the wall time `at`. A time after the limit `within` puts the run into the report. */
    const again = (id: string, at: number, report: () => void): void => {
      // A past time tells that the end of the wait is not known. Then the next look comes after a third of the lease time.
      const delay = at > wall() ? at - wall() : Math.max(1, Math.floor(limits.lease / 3));
      if (closing !== undefined || options.clock.now() + delay > last) return report();
      const cancel = options.clock.after(delay, () => {
        later.delete(id);
        observeLease("again");
        waiting.push(id);
        pump();
      });
      later.set(id, { cancel, report });
    };

    const one = async (id: string): Promise<void> => {
      try {
        const result = await resume(id, true);
        resumed.push({ run: id, status: result.status, why: result.why });
        // The end of a called run can end the wait of its caller. The recovery then takes the caller too.
        const caller = callerOf(result);
        if (caller === undefined || live.has(caller)) return;
        await active.get(caller)?.catch(() => undefined);
        const place = parked.findIndex((parkedRun) => parkedRun.run === caller);
        const soon = later.get(caller);
        soon?.cancel();
        if (later.delete(caller)) waiting.push(caller);
        else if (place >= 0) waiting.push(...parked.splice(place, 1).map((parkedRun) => parkedRun.run));
      } catch (error) {
        // A run that moved during its resume has the lease of the runner that took it.
        if (error instanceof RunHeld || error instanceof RunMoved) again(id, error.until, () => void held.push({ run: id, holder: error.holder, until: error.until }));
        else if (error instanceof Parked) again(id, error.after, () => void parked.push({ run: id, holder: error.holder, after: error.after, ...(error.children === undefined ? {} : { children: error.children }) }));
        // Another runner wrote the record first: it holds the run now.
        else if (error instanceof RecordConflict) again(id, wall(), () => void held.push({ run: id, holder: "another runner", until: wall() }));
        else failed.push({ run: id, why: error instanceof Error ? error.message : String(error) });
      }
    };

    /** This function starts the next resumes, or it ends the recovery when no run is left. */
    const pump = (): void => {
      while (busy < width) {
        const id = waiting.shift();
        if (id === undefined) break;
        busy += 1;
        void one(id).finally(() => {
          busy -= 1;
          pump();
        });
      }
      if (busy === 0 && later.size === 0) finish();
    };
    const stop = (): void => {
      for (const { cancel, report } of later.values()) {
        cancel();
        report();
      }
      later.clear();
      pump();
    };
    recoveries.add(stop);
    pump();
    await finished;
    recoveries.delete(stop);
    return { resumed, held, waiting: parked, failed };
  }

  function close(closeOptions: CloseOptions = {}): Promise<CloseReport> {
    closing ??= closeAll(Math.max(0, closeOptions.within ?? CLOSE_WITHIN));
    return closing;
  }

  async function closeAll(within: number): Promise<CloseReport> {
    const span = closeSpan();
    // The callers of this function set `closing` after its first wait, and each check below needs it.
    await Promise.resolve();
    for (const stop of recoveries) stop();
    let cancel: (() => void) | undefined;
    const late = new Promise<void>((resolve) => {
      cancel = options.clock.after(within, resolve);
    });
    const runs = await Promise.all([...working].map((one) => one.close(late)));
    cancel?.();
    const released = runs.flatMap((one) => (one.end === "released" ? [one.run] : []));
    const kept = runs.flatMap(({ run: id, end, until, calls }) => (end === "kept" ? [{ run: id, until, calls }] : []));
    for (const _ of released) observeLease("released", span);
    for (const _ of kept) observeLease("kept", span);
    span.set({ [WORKFLOW_ATTRIBUTES.released]: released.length, [WORKFLOW_ATTRIBUTES.kept]: kept.length });
    span.end("succeeded");
    return { released, kept };
  }

  /** One run: its writer, its state and its jobs. */
  class Run {
    private tail: Promise<void> = Promise.resolve();
    private runState: string;
    private halt: { readonly status: "refused" | "in-doubt"; readonly why: string } | undefined;
    private failed = false;
    private ended = false;
    private renewal: (() => void) | undefined;
    /** The end of the last lease that this runner wrote. */
    private leaseUntil = 0;
    /** `true` while the runner released the lease during a long wait. */
    private released = false;
    /** The take of the lease at the end of a wait. Each job that wakes waits for it. */
    private retaking: Promise<void> | undefined;
    /** The count of the jobs of the run that run at this time. */
    private tasks = 0;
    /** The waits of the run at this time, at most one for each running job. */
    private readonly waits = new Set<RunWait>();
    /** This signal aborts when the runner loses the lease: each call in flight then stops. */
    private readonly lost = new AbortController();
    /** The entries with a failed append that are not in the record. The store can still write one of them late. */
    private unsure: RunEntry[] = [];
    /** The cancel of the next look at the record during a released wait. */
    private looking: (() => void) | undefined;
    /** The live calls of the host, by address. `true` tells that a second call is safe. */
    private readonly live = new Map<string, boolean>();
    /** `true` after the call of `close`: no new call of the host starts. */
    private closing = false;
    /** `true` after the time of the close: the runner does not wait for a call that a second call can repeat. */
    private overdue = false;
    /** The end of the run for a close, after the release or after the end of the work. */
    private left: "released" | "kept" | "gone" | undefined;
    /** The release of the close. */
    private leaving = false;
    private departed: () => void = () => undefined;
    private readonly departure = new Promise<void>((resolve) => {
      this.departed = resolve;
    });
    private readonly event: unknown;
    private readonly doc: unknown;
    /** The count of the passes of the repeated steps and groups of the run that started, for the limit `repeatPasses`. */
    private passCount: number;
    /** The bytes of the entries of the record, for the limit `recordBytes`. A resume counts the entries that it reads. */
    private bytes: number;
    /** The groups of jobs that repeat, by the id of each of their jobs. */
    private readonly groups: ReadonlyMap<string, GroupRun>;

    private readonly id: string;
    private readonly first: RunEntry & { readonly type: "start" };
    /** The id of the document of the run: the field `document` of the start, or the hash of the document. */
    private readonly document: string;
    private readonly entries: RunEntry[];
    private readonly prior: Prior;
    /** The outcome of each effect in the record, also of the effects of this process. */
    private readonly ends: Map<string, Outcome>;
    /** The addresses of the calls that did not happen, with a next call in the same try. */
    private readonly again: Set<string>;
    /** The write of each outcome of this process. The first outcome of a call wins, and a later one waits for the same write. */
    private readonly outcomes = new Map<string, Promise<void>>();
    /** The question about each open effect of a procedure that is not idempotent, for the time limit of its step. */
    private readonly questions = new Map<string, Question>();
    /** The span of each step instance that runs in this process, for the events of the questions. */
    private readonly spans = new Map<string, WorkflowSpan>();
    /** The grace time of a step waits here for the outcome of the call itself, by the address of the call. */
    private readonly arrivals = new Map<string, () => void>();
    /** The span of the run. The spans of its jobs are below it. */
    private readonly span: WorkflowSpan;

    constructor(id: string, first: RunEntry & { readonly type: "start" }, entries: RunEntry[], prior: Prior, span: WorkflowSpan) {
      this.id = id;
      this.first = first;
      this.document = first.document ?? first.docHash;
      this.entries = entries;
      this.bytes = entries.reduce((sum, entry) => sum + JSON.stringify(entry).length, 0);
      this.prior = prior;
      this.span = span;
      this.doc = first.doc;
      let state = "queued";
      for (const entry of entries) if (entry.type === "transition" && entry.machine === "workflow.run") state = entry.to;
      this.runState = state;
      this.event = eventValueOf(first.trigger);
      this.halt = prior.halt;
      this.ends = new Map(prior.ends);
      this.again = new Set(prior.again);
      // A job id and a step id have no `#`, thus only the instance of a pass has one. A pass of a step has it at its end.
      this.groups = groupRuns(this.doc, entries, (since) => pausedAfter(prior, since));
      this.passCount = [...prior.states.keys()].filter((instance) => /#\d+$/.test(instance)).length + [...new Set(this.groups.values())].reduce((sum, group) => sum + group.recorded, 0);
      // A job that failed before a stop fails the run also after it.
      this.failed = [...prior.jobs.values()].some((end) => !RESULTS_GOOD.has(end.status));
    }

    /**
     * This function looks at the record after a failed append of `entry`. The store can write an entry and then fail to answer (D324). The function
     * returns when the entry is in the record. A lease of another runner gives `RunMoved`, and each other case gives the error of the store.
     */
    private async landed(entry: RunEntry, failure: unknown): Promise<void> {
      for (let error = failure; ; ) {
        const seq = this.entries.length;
        const record = await reread(this.id);
        const moved = record === undefined ? undefined : movedFrom(this.id, seq, record);
        if (moved !== undefined) {
          this.lose(moved);
          throw moved;
        }
        const there = record?.[seq];
        const own = sameEntry(there, entry);
        const earlier = own ? undefined : this.unsure.find((one) => sameEntry(there, one));
        if (!own && earlier === undefined) {
          if (error instanceof RecordConflict) this.lose(error);
          else this.unsure.push(entry);
          throw error;
        }
        observeLease("landed", this.span);
        if (earlier === undefined) return;
        // The store wrote an earlier entry after its error. This entry goes after it.
        this.keep(earlier);
        this.unsure = [];
        try {
          await options.store.append(this.id, this.entries.length, entry);
          return;
        } catch (next) {
          error = next;
        }
      }
    }

    /** This function adds an entry of the store to the entries of this process, and counts its bytes. */
    private keep(entry: RunEntry): void {
      this.entries.push(entry);
      this.bytes += JSON.stringify(entry).length;
    }

    /** This function writes one entry. The appends of one run go in one order, and a conflict stops the run. `then` runs before the next write. */
    private write(entry: RunEntry, then?: () => void): Promise<void> {
      const next = this.tail.then(async () => {
        if (this.ended) throw new Error(`The record of the run ${this.id} has its end.`);
        // A runner that lost the lease writes nothing more.
        if (this.lost.signal.aborted) throw this.lostReason();
        try {
          await options.store.append(this.id, this.entries.length, entry);
        } catch (error) {
          await this.landed(entry, error);
        }
        this.keep(entry);
        this.unsure = [];
        if (entry.type === "end") this.ended = true;
        then?.();
      });
      this.tail = next.catch(() => undefined);
      return next;
    }

    /** This function tells if the record is at the limit `recordBytes`. The run then starts no more work. A record only grows, so a resume gets the same answer. */
    private full(): boolean {
      return this.bytes >= limits.recordBytes;
    }

    /** The reason of a run whose record is at its limit. */
    private fullWhy(): string {
      return `The record of the run has ${String(this.bytes)} bytes. The limit recordBytes is ${String(limits.recordBytes)} bytes, so the run started no more work.`;
    }

    private async move(event: string): Promise<void> {
      const t = transitionOn(RUN_MACHINE, this.runState, event);
      if (t === undefined) throw new Error(`The run machine has no transition on ${event} from ${this.runState}.`);
      await this.write({ type: "transition", machine: "workflow.run", instance: this.id, from: this.runState, on: event, to: t.to, time: wall() });
      this.runState = t.to;
    }

    private async finish(event: string, status: RunStatus, why: string, outputs?: Readonly<Record<string, unknown>>, code?: RefusalCode): Promise<RunResult> {
      await this.move(event);
      // The span of the run gets the code as the class of its error.
      if (code !== undefined) this.span.error(code, why);
      this.span.set({ [WORKFLOW_ATTRIBUTES.recordBytes]: this.bytes });
      await this.write({ type: "end", status, why, ...(code === undefined ? {} : { code }), ...(outputs === undefined ? {} : { outputs }), time: wall() });
      return { run: this.id, status, why, entries: this.entries, ...(outputs === undefined ? {} : { outputs }) };
    }

    /**
     * This function evaluates the outputs of the workflow after each job ended. The names are `inputs` and `jobs`: each job
     * gives its result and its outputs, as the outputs of a called workflow of GitHub. It gives a text when a part fails.
     */
    private async workflowOutputs(done: ReadonlyMap<string, { readonly status: StepStatus; readonly outputs?: unknown }>): Promise<Readonly<Record<string, unknown>> | string> {
      const jobs: Record<string, unknown> = {};
      for (const [id, end] of done) if (passOfKey(id) === undefined) jobs[id] = { result: end.status, outputs: end.outputs ?? {} };
      try {
        return fieldsOrEmpty(options.redact(await this.terms(valueOf(this.doc)["outputs"], { inputs: this.first.inputs, jobs })));
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }

    private async ask(at: string, access: "read" | "write", target: unknown, from = this.first.owner): Promise<AccessAnswer> {
      const answer = await grantOf(from, access, target);
      await this.write({ type: "grant", at, from, access, target: typeof target === "string" ? target : JSON.stringify(target ?? null), ok: answer.ok, why: answer.why, time: wall() });
      return answer;
    }

    /** This function writes a lease entry of this runner until the time `until`. */
    private async take(until: number): Promise<void> {
      await this.write({ type: "lease", holder, until, time: wall(), nonce });
      this.leaseUntil = until;
    }

    /**
     * This function aborts the calls in flight and the waits of a runner that lost the lease. A wait that ends early gives the reason:
     * `RunMoved`, the `RecordConflict` of the store, or `RunnerClosed`.
     */
    private lose(reason: unknown): void {
      this.renewal?.();
      this.renewal = undefined;
      this.looking?.();
      this.looking = undefined;
      if (this.lost.signal.aborted) return;
      if (reason instanceof RunMoved) {
        observeLease("moved", this.span);
        // A second process with the same holder id took the run.
        if (reason.holder === holder) warn(this.id, reason.until);
      }
      this.lost.abort(reason);
    }

    /** This function gives the state of the run to a close. It gives an answer after the release, after the end of the work, or at `late`. */
    async close(late: Promise<void>): Promise<{ readonly run: string; readonly end: "released" | "kept" | "gone"; readonly until: number; readonly calls: readonly string[] }> {
      this.closing = true;
      this.leave();
      await Promise.race([this.departure, late]);
      if (this.left === undefined) {
        this.overdue = true;
        this.leave();
        // A release needs one write only. The store can hang, thus the wait has the limit of one third of the lease time.
        let cancel: (() => void) | undefined;
        if (this.leaving) await Promise.race([this.departure, new Promise<void>((resolve) => void (cancel = options.clock.after(Math.max(1, Math.floor(limits.lease / 3)), resolve)))]);
        cancel?.();
      }
      return { run: this.id, end: this.left ?? "kept", until: this.leaseUntil, calls: [...this.live].flatMap(([at, safe]) => (safe ? [] : [at])) };
    }

    /**
     * This function releases the lease of a run that closes, when no call of the host is live. Each prefix of a record can resume, so the release can
     * come between any two entries. After the release the runner writes nothing more. After the time of the close, it does not wait for a
     * call that a second call can repeat: that call gets the abort signal.
     */
    private leave(): void {
      if (!this.closing || this.leaving || this.left !== undefined) return;
      if (this.live.size > 0 && !(this.overdue && [...this.live.values()].every(Boolean))) return;
      this.leaving = true;
      const time = wall();
      // A plain release has no `due` and no `children`, so the next recovery takes the run at once.
      this.write({ type: "lease", holder, until: time, time, nonce }, () => {
        this.leaseUntil = time;
        this.depart("released");
        this.lose(new RunnerClosed());
      }).catch(() => {
        // The run ended or moved before the release, or the store refused it. After a refusal the old lease ends in its time.
        this.depart(this.ended || this.lost.signal.aborted ? "gone" : "kept");
        this.lose(new RunnerClosed());
      });
    }

    /** This function ends the live call at an address. A close then looks if it can release the lease. */
    private rest(at: string): void {
      this.live.delete(at);
      this.leave();
    }

    private depart(end: "released" | "kept" | "gone"): void {
      this.left ??= end;
      this.departed();
    }

    /** This function waits for the release of a run that closes. It always throws the reason of the loss of the lease. */
    private park(): Promise<never> {
      return untilAbort(this.lost.signal, new Promise<never>(() => undefined));
    }

    /**
     * This function looks at the record during a released wait. A resume of another runner can take the run then, and this runner learns it before the end
     * of the wait. The time to the next look doubles from one lease time to `LOOK_LEASES` lease times, so a long wait has few reads.
     */
    private look(leases = 1): void {
      this.looking = options.clock.after(leases * limits.lease, () => {
        void reread(this.id).then((record) => {
          if (!this.released || this.ended || this.lost.signal.aborted) return;
          const moved = record === undefined ? undefined : movedFrom(this.id, this.entries.length, record);
          if (moved === undefined) this.look(Math.min(leases * 2, LOOK_LEASES));
          else this.lose(moved);
        });
      });
    }

    /** This function renews the lease after each third of its time, until the end or a release. */
    // The fence of the store keeps the record safe: a second writer gets RecordConflict at its next append. The lease only
    // keeps two runners from the same run, and the lost signal stops the calls in flight of a runner that lost it.
    private renew(): void {
      const period = Math.max(1, Math.floor(limits.lease / 3));
      const tick = (): void => {
        if (this.ended || this.lost.signal.aborted || this.released) return;
        this.renewal = options.clock.after(period, tick);
        this.take(wall() + limits.lease).catch(() => {
          if (this.ended) return;
          // A conflict tells that another runner wrote the record, and the append gave its reason to `lose`.
          // A failure of the store keeps the run until its last lease ends.
          if (wall() >= this.leaseUntil) this.lose(new Error(`The lease of the run ${this.id} ended, because the store refused each renewal.`));
        });
      };
      if (!this.lost.signal.aborted) this.renewal = options.clock.after(period, tick);
    }

    /** This function takes the lease of the run at its resume, and starts the renewals. */
    private async lease(): Promise<void> {
      await this.take(wall() + limits.lease);
      this.renew();
    }

    /**
     * This function releases the lease when each running job of the run waits, and each wait has `releaseWait` or more
     * left. The release is one lease entry that ends at once. Then the record does not grow during the wait.
     * The wait for a called run has no end time, so it releases the lease at once. The entry names the called runs.
     */
    private idle(): void {
      if (this.released || this.closing || this.ended || this.lost.signal.aborted || this.tasks === 0 || this.waits.size < this.tasks) return;
      const now = options.clock.now();
      let first = Infinity;
      const children = new Set<string>();
      for (const wait of this.waits) {
        first = Math.min(first, wait.due - now);
        for (const child of wait.children ?? []) children.add(child);
      }
      if (first < limits.releaseWait) return;
      this.released = true;
      this.renewal?.();
      this.renewal = undefined;
      const time = wall();
      this.write({ type: "lease", holder, until: time, time, nonce, ...(first === Infinity ? {} : { due: time + first }), ...(children.size === 0 ? {} : { children: [...children] }) }).then(
        () => {
          this.leaseUntil = time;
          // A wait with no end time has no timer: the end of the called run ends it.
          if (first !== Infinity && this.released && !this.lost.signal.aborted) this.look();
        },
        // The append gave a conflict to `lose`. Another failure of the store changes nothing: the old lease ends in its time.
        () => undefined,
      );
    }

    /**
     * This function takes the lease again at the end of a wait, through the fenced append. Another runner that took the
     * run during the wait wrote the record, thus this runner gets `RunMoved` and stops. Each job that wakes waits
     * for the same take. A failure of the store gets two more tries after a third of the lease time.
     */
    private retake(): Promise<void> {
      if (this.retaking !== undefined) return this.retaking;
      if (!this.released || this.ended || this.lost.signal.aborted) return Promise.resolve();
      const take = async (): Promise<void> => {
        for (let tries = 1; ; tries += 1) {
          try {
            await this.take(wall() + limits.lease);
            break;
          } catch (error) {
            // A conflict tells that another runner took the run during the wait.
            if (error instanceof RecordConflict || tries >= 3) {
              this.lose(error);
              throw error;
            }
            await new Promise<void>((resolve) => options.clock.after(Math.max(1, Math.floor(limits.lease / 3)), resolve));
          }
        }
        this.released = false;
        this.looking?.();
        this.looking = undefined;
        this.renew();
      };
      this.retaking = take().finally(() => {
        this.retaking = undefined;
      });
      return this.retaking;
    }

    /** The reason of the loss of the lease, as an error. */
    private lostReason(): Error {
      const reason: unknown = this.lost.signal.reason;
      return reason instanceof Error ? reason : new Error(String(reason));
    }

    async go(): Promise<RunResult> {
      working.add(this);
      try {
        await this.lease();
        return await this.body();
      } finally {
        this.renewal?.();
        this.looking?.();
        working.delete(this);
        // A release in flight gives its own answer.
        if (!this.leaving) this.depart("gone");
      }
    }

    private async body(): Promise<RunResult> {
      if (this.runState !== "queued" && this.runState !== "running") {
        // A crash after the last transition of the run and before its end: the end follows the transition.
        const status = this.runState as RunStatus;
        const why = "The record ended after the last transition of the run.";
        // The outputs read the inputs and the recorded ends of the jobs only, thus they are the outputs from before the stop.
        const given = status === "succeeded" ? await this.workflowOutputs(this.prior.jobs) : undefined;
        const outputs = typeof given === "string" || given === undefined ? {} : { outputs: given };
        await this.write({ type: "end", status, why, ...outputs, time: wall() });
        return { run: this.id, status, why, entries: this.entries, ...outputs };
      }
      if (this.runState === "queued") {
        const reject = await this.precheck();
        if (reject !== undefined) return reject;
        await this.move("start");
      }
      const jobs = fieldsOrEmpty(valueOf(this.doc)["jobs"]);
      const order = jobOrder(jobs) ?? [];
      const done = new Map<string, JobEnd>();
      const running = new Map<string, Promise<void>>();
      const waiting: JobUnit[] = order.map((id) => {
        const group = this.groups.get(id);
        return group === undefined ? { key: id, job: id } : { key: passKey(id, 1), job: id, group, pass: 1 };
      });
      const run = <T>(key: string, work: Promise<T>, after: (value: T) => void): void => {
        this.tasks += 1;
        const task = work.then((value) => {
          after(value);
          running.delete(key);
          this.tasks -= 1;
        });
        running.set(key, task);
      };
      /** The work after a pass of a group: the next pass, or the end of each job of the group. */
      const turn = (group: GroupRun): void =>
        run(group.group.id, this.turn(group, done), (again) => {
          // The order of the needs stays, thus a pass runs its jobs as the first pass did.
          if (again) waiting.push(...order.filter((id) => group.group.jobs.includes(id)).map((id) => ({ key: passKey(id, group.pass), job: id, group, pass: group.pass })));
        });
      while (waiting.length > 0 || running.size > 0) {
        for (const unit of [...waiting]) {
          if (running.size >= limits.jobs) break;
          const { key, job: id, group } = unit;
          if (!waiting.includes(unit)) continue;
          if (group?.pass === 0) {
            // A group starts as one unit, after all the needs of its jobs.
            if (!group.group.needs.every((need) => done.has(need))) continue;
            if (!this.open(group, done)) {
              waiting.splice(0, waiting.length, ...waiting.filter((one) => one.group !== group));
              turn(group);
              continue;
            }
          }
          const needs = listOf(valueOf(jobs[id])["needs"]) as readonly string[];
          const ends = group === undefined ? done : new Map([...done, ...group.ends]);
          if (!needs.every((need) => ends.has(need))) continue;
          waiting.splice(waiting.indexOf(unit), 1);
          run(key, this.job(unit, jobs[id], needs, ends), (end) => {
            if (group === undefined) return void done.set(id, end);
            group.ends.set(id, end);
            if (group.ends.size === group.group.jobs.length) turn(group);
          });
        }
        if (running.size === 0 && waiting.length > 0) throw new Error(`The jobs ${waiting.map((unit) => unit.key).join(", ")} of the run ${this.id} cannot start.`);
        // A job that ended can leave only long waits: the check of a release comes after the start of the next jobs.
        this.idle();
        if (running.size > 0) await Promise.race(running.values());
      }
      if (this.halt !== undefined) return this.finish(this.halt.status === "refused" ? "refuse" : "doubt", this.halt.status, this.halt.why);
      if (this.failed) {
        if (this.full()) this.span.error("record-bytes", this.fullWhy());
        return this.finish("fail", "failed", this.full() ? this.fullWhy() : "A job failed.");
      }
      const outputs = await this.workflowOutputs(done);
      if (typeof outputs === "string") return this.finish("fail", "failed", `The outputs of the workflow failed: ${outputs}`);
      return this.finish("succeed", "succeeded", "Each job succeeded or was skipped.", outputs);
    }

    /** This function gives the trace of the origin of a call of this run: the origin of the run, and this run. */
    private callOrigin(): readonly RunOrigin[] {
      const origin = originOf(this.first.trigger.origin);
      return [...(typeof origin === "string" ? [] : origin), { run: this.id, workspace: this.first.owner, document: this.document }];
    }

    /** The checks before the first effect: the document, the owner and the trigger. */
    private async precheck(): Promise<RunResult | undefined> {
      const problems = [
        ...checkWorkflow(this.doc, { machine, formulas: options.formulas ?? [], procedures: options.procedures, callNamespaces: options.callNamespaces ?? [], maxTries: limits.tries, maxPasses: limits.repeatPasses, maxRecursion: Math.min(limits.loops, limits.callDepth) })
          .filter((issue) => issue.level === "error")
          .map((issue) => `${issue.code}: ${issue.message}`),
        ...runnerProblems(this.doc, options.workflow !== undefined),
      ];
      if (problems.length > 0) return this.finish("reject", "invalid", problems.join(" "));
      if (this.first.workspace !== this.first.owner) {
        return this.finish("refuse", "refused", `The document names the workspace ${JSON.stringify(this.first.workspace)}, and the workspace ${this.first.owner} holds it.`);
      }
      const unstart = (): void => void started.set(this.first.owner, (started.get(this.first.owner) ?? []).filter((start) => start.run !== this.id));
      const origin = originOf(this.first.trigger.origin);
      if (typeof origin === "string") {
        unstart();
        return this.finish("refuse", "refused", origin);
      }
      if (origin.length > limits.origin) {
        unstart();
        return this.finish("refuse", "refused", `The origin of the run holds ${String(origin.length)} runs. The limit is ${String(limits.origin)}.`);
      }
      const loops = origin.filter((one) => one.workspace === this.first.owner && one.document === this.document);
      if (loops.length > limits.loops) {
        unstart();
        return this.finish(
          "refuse",
          "refused",
          `The document of this run is ${String(loops.length)} times in the origin of the run. The limit is ${String(limits.loops)}. A loop goes through the runs ${runsText(loops)}.`,
        );
      }
      const stated = recursionDepthOf(this.doc);
      if (stated !== undefined && loops.length > stated) {
        unstart();
        return this.finish(
          "refuse",
          "refused",
          `The workflow states the recursion limit ${String(stated)}, and ${String(loops.length)} runs of it are above this run. The recursion goes through the runs ${runsText(loops)}.`,
          undefined,
          "#RECURSION!",
        );
      }
      const budget = await budgetOf(this.first.owner);
      const window = `${String(budget.startWindow / 1000)} seconds`;
      const recent = await startsSince(this.first.owner, this.first.time - budget.startWindow);
      const earlier = startsBefore(recent, this.id, this.first.time);
      if (earlier >= budget.starts) {
        unstart();
        return this.finish(
          "refuse",
          "refused",
          `The run budget of the workspace ${this.first.owner} is ${String(budget.starts)} runs in ${window}, and ${String(earlier)} runs started before this run in that time. A loop through a feed or a wide tree of runs can cause it.`,
        );
      }
      if (this.first.trigger.kind !== "manual") {
        const share = Math.max(1, Math.ceil(budget.starts * budget.share));
        const mine = startsBefore(recent.filter((one) => one.document === this.document), this.id, this.first.time);
        if (mine >= share) {
          unstart();
          return this.finish(
            "refuse",
            "refused",
            `The share of one document is ${String(share)} of the ${String(budget.starts)} runs in ${window}, and ${String(mine)} runs of this document started before this run in that time. A manual run of the document can still start.`,
          );
        }
      }
      const trigger = this.first.trigger;
      const depth = trigger.depth ?? 0;
      if (!Number.isInteger(depth) || depth < 0 || depth > limits.callDepth) {
        return this.finish("refuse", "refused", `The depth of the call trigger is ${String(depth)}. It must be a whole number from 0 to ${String(limits.callDepth)}.`);
      }
      if (trigger.kind === "feed") {
        const answer = await this.ask("trigger", "read", trigger.from);
        if (!answer.ok) return this.finish("refuse", "refused", `The feed cannot read ${String(trigger.from)}: ${answer.why}`);
      }
      if (trigger.kind === "call") {
        const answer = await this.ask("trigger", "write", this.first.owner, typeof trigger.caller === "string" ? trigger.caller : "");
        if (!answer.ok) return this.finish("refuse", "refused", `The caller ${String(trigger.caller)} cannot start a workflow of ${this.first.owner}: ${answer.why}`);
      }
      return undefined;
    }

    /** This function evaluates one part with no capability: a call in it gives `#CAP!`. */
    private async part(doc: unknown, names: Rec): Promise<unknown> {
      if (!isEnvelope(doc)) return doc;
      const ran = await run(machine, doc, context({ names, event: this.event }), { perform: () => {
        throw new Failure({ code: "#CAP!", reason: "Only the field do of a step can call a procedure." });
      } });
      if (!ran.result.ok) throw new PartError(`${ran.result.error.code} ${ran.result.error.reason}`);
      return ran.result.value;
    }

    private async terms(record: unknown, names: Rec): Promise<Record<string, unknown>> {
      const out: Record<string, unknown> = {};
      for (const [key, doc] of Object.entries(fieldsOrEmpty(isEnvelope(record) && record.type === "record" ? record.value : record))) out[key] = await this.part(doc, names);
      return out;
    }

    /**
     * This function starts a group of jobs at its first pass. It gives `false` when no pass starts: a need of the group did not succeed,
     * or the run has no passes left.
     */
    private open(group: GroupRun, done: ReadonlyMap<string, JobEnd>): boolean {
      if (this.halt !== undefined || group.group.needs.some((need) => done.get(need)?.status !== "succeeded")) return false;
      group.begun ??= wall();
      if (!this.countPass(group)) return false;
      group.pass = 1;
      return true;
    }

    /** This function counts the next pass of a group. It gives `false` when the run has no passes left. A pass of the record counts already. */
    private countPass(group: GroupRun): boolean {
      if (group.pass < group.recorded) return true;
      if (this.passCount >= limits.repeatPasses) return false;
      this.passCount += 1;
      return true;
    }

    /**
     * This function ends a pass of a group (D361). It evaluates `until` and `carry` one time, and the entry `pass` with the id of
     * the group keeps them for a resume. It gives `true` after the wait for the next pass. Else each job of the group gets
     * its own end: the end of the last pass, or `failed` with the reason of the group. The jobs after the group read these ends.
     */
    private async turn(run: GroupRun, done: Map<string, JobEnd>): Promise<boolean> {
      const { id, jobs, repeat } = run.group;
      const close = async (endOf: (job: string) => JobEnd): Promise<false> => {
        for (const job of jobs) {
          const recorded = this.prior.jobs.get(job);
          const end = recorded === undefined ? endOf(job) : { status: recorded.status, outputs: recorded.outputs ?? {} };
          if (recorded === undefined) await this.write({ type: "job-end", instance: job, status: end.status, outputs: end.outputs, time: wall() });
          done.set(job, end);
        }
        return false;
      };
      const own = (job: string): JobEnd => run.ends.get(job) ?? { status: "skipped", outputs: {} };
      const fail = (why: string): Promise<false> => {
        this.failed = true;
        this.span.error("group", `The group ${id} failed. ${why}`);
        return close(() => ({ status: "failed", outputs: { error: why } }));
      };
      const spent = `The run has no passes left. The limit repeatPasses is ${String(limits.repeatPasses)} passes for all the loops of one run.`;
      if (this.halt !== undefined) return close((job) => (run.ends.has(job) ? own(job) : { status: "cancelled", outputs: {} }));
      if (run.pass === 0) return run.group.needs.some((need) => done.get(need)?.status !== "succeeded") ? close(own) : fail(spent);
      const n = run.pass;
      const pass = `the pass ${String(n)}`;
      let entry = this.prior.passes.get(id)?.get(n);
      if (entry === undefined) {
        const end = run.end(wall());
        if (run.broken.length > 0) return fail(end !== undefined && wall() >= end ? `The time limit within of the group ended during ${pass}.` : `The job ${run.broken.join(", ")} failed in ${pass}.`);
        const results = Object.fromEntries(jobs.map((job) => [job, { result: own(job).status, outputs: own(job).outputs }]));
        const names = { inputs: this.first.inputs, jobs: results, pass: { number: n, carry: run.carry } };
        let until: boolean;
        let next: unknown = null;
        try {
          until = (await this.part(repeat["until"], names)) === true;
          if (repeat["carry"] !== undefined) next = options.redact(await this.part(repeat["carry"], names)) ?? null;
        } catch (error) {
          if (!(error instanceof PartError)) throw error;
          return fail(`The repeat rule failed after ${pass}: ${error.message}`);
        }
        const bytes = JSON.stringify(next).length;
        if (bytes > CARRY_BYTES) return fail(`The carry of ${pass} has ${String(bytes)} bytes. The limit is ${String(CARRY_BYTES)}.`);
        const every = run.time("every") ?? 0;
        const due = !until && n < run.passes && every > 0 ? wall() + every : undefined;
        entry = { type: "pass", instance: id, pass: n, until, ...(repeat["carry"] === undefined ? {} : { carry: next }), ...(due === undefined ? {} : { due }), time: wall() };
        await this.write(entry);
      }
      if (entry.until) return close(own);
      if (n >= run.passes) return fail(`The last pass ${String(n)} ended, and until is false.`);
      run.carry = entry.carry ?? null;
      const end = run.end(wall());
      const next = `The time limit within of the group ended before the pass ${String(n + 1)}.`;
      if (n >= run.recorded && end !== undefined && Math.max(entry.due ?? 0, wall()) >= end) return fail(next);
      // The durable wait of a retry: a resume waits only the rest of the time.
      if (entry.due !== undefined) await this.wait(entry.due - wall());
      if (n >= run.recorded && end !== undefined && wall() >= end) return fail(next);
      if (!this.countPass(run)) return fail(spent);
      run.pass = n + 1;
      run.ends = new Map();
      return true;
    }

    /** One job in its span. A job with a recorded end does no work, so it gets no span. */
    private job(unit: JobUnit, job: unknown, needs: readonly string[], done: ReadonlyMap<string, JobEnd>): Promise<JobEnd> {
      const recorded = this.prior.jobs.get(unit.key);
      if (recorded !== undefined) return Promise.resolve({ status: recorded.status, outputs: recorded.outputs ?? {} });
      const span = jobSpan(this.span, this.id, unit.job, unit.group === undefined ? undefined : { group: unit.group.group.id, pass: unit.pass ?? 1 });
      return inSpan(span, () => this.jobBody(unit, job, needs, done, span), ({ status }) => ({ status }));
    }

    private async jobBody(unit: JobUnit, job: unknown, needs: readonly string[], done: ReadonlyMap<string, JobEnd>, span: WorkflowSpan): Promise<JobEnd> {
      const id = unit.key;
      const end = async (status: StepStatus, outputs: unknown = {}): Promise<JobEnd> => {
        await this.write({ type: "job-end", instance: id, status, ...(outputs === undefined ? {} : { outputs }), time: wall() });
        return { status, outputs };
      };
      const j = valueOf(job);
      if (this.halt !== undefined) return end("cancelled");
      // A job that started before a stop goes on: its open effects keep their rules.
      if (this.full() && !this.prior.jobStarts.has(id)) {
        this.failed = true;
        return end("cancelled");
      }
      const needNames: Record<string, unknown> = {};
      for (const need of needs) needNames[need] = { result: done.get(need)?.status, outputs: done.get(need)?.outputs ?? {} };
      if (needs.some((need) => done.get(need)?.status !== "succeeded")) return end("skipped");
      const inputs = this.first.inputs;
      try {
        const workflowEnv = await this.terms(valueOf(this.doc)["env"], { inputs });
        // A job of a group reads the number of the pass and the carry of the pass before.
        const base = { inputs, needs: needNames, ...(unit.group === undefined ? {} : { pass: { number: unit.pass ?? 1, carry: unit.group.carry } }) };
        if (j["if"] !== undefined && (await this.part(j["if"], { ...base, env: workflowEnv })) !== true) return end("skipped");
        let rows = this.prior.rows.get(id);
        if (rows === undefined && j["matrix"] !== undefined) {
          const value = await this.part(j["matrix"], base);
          if (!Array.isArray(value)) throw new PartError("The matrix gives no list of rows.");
          if (value.length > limits.matrix) {
            this.failed = true;
            throw new PartError(`The matrix has ${String(value.length)} rows. The limit is ${String(limits.matrix)}.`);
          }
          rows = value;
          await this.write({ type: "rows", job: id, rows: value, time: wall() });
        }
        const seen = new Map<string, number>();
        const instances = rows === undefined ? [{ key: id, row: undefined }] : rows.map((row) => {
          const hash = rowKey(row);
          const count = (seen.get(hash) ?? 0) + 1;
          seen.set(hash, count);
          return { key: `${id}[${hash}${count > 1 ? `~${String(count)}` : ""}]`, row };
        });
        let status: StepStatus = "succeeded";
        let outputs: unknown = {};
        // The time limit of the job counts from its recorded start, also across a resume. Each step of the job ends by it.
        // The record keeps wall times, and the deadline is on the clock of the timers: the rest of the limit joins the two.
        const started = this.prior.jobStarts.get(id) ?? wall();
        const limit = typeof j["timeout"] === "number" ? started + pausedAfter(this.prior, started) + j["timeout"] * 1000 : undefined;
        const ends = [limit, unit.group?.end(wall())].filter((time): time is number => time !== undefined);
        const deadline = ends.length > 0 ? options.clock.now() + Math.max(0, Math.min(...ends) - wall()) : undefined;
        for (const instance of instances) {
          // A row that did not start writes nothing when the record is at its limit. Thus a large matrix adds no entries.
          if (this.full() && ![...this.prior.states.keys()].some((step) => step.startsWith(`${instance.key}/`))) {
            status = "cancelled";
            continue;
          }
          const ended = await this.instance(instance.key, j, { ...base, ...(instance.row === undefined ? {} : { matrix: instance.row }) }, workflowEnv, deadline, { job: unit.job, span });
          if (ended.status !== "succeeded") status = ended.status;
          outputs = ended.outputs;
        }
        if (status !== "succeeded") this.failed = true;
        return end(status, outputs);
      } catch (error) {
        if (!(error instanceof PartError)) throw error;
        this.failed = true;
        span.error(error.name, error.message);
        return end("failed", { error: error.message });
      }
    }

    /** One job instance: its steps in order. */
    private async instance(key: string, j: Rec, base: Rec, workflowEnv: Rec, deadline: number | undefined, place: Place): Promise<{ status: StepStatus; outputs: unknown }> {
      const jobEnv = { ...workflowEnv, ...(await this.terms(j["env"], { ...base, env: workflowEnv })) };
      const steps: Record<string, unknown> = {};
      let failedBefore = false;
      for (const step of listOf(j["steps"])) {
        const s = valueOf(step);
        const instance = `${key}/${String(s["id"])}`;
        const names = { ...base, env: jobEnv, job: { status: failedBefore ? "failure" : "success" }, steps };
        const keep = (value: unknown): void => {
          steps[String(s["id"])] = value;
        };
        const status = s["repeat"] === undefined ? await this.step(instance, s, names, failedBefore, keep, deadline, place) : await this.loop(instance, s, names, failedBefore, keep, deadline, place);
        if (status === "failed" && s["continue"] !== true) failedBefore = true;
        if (status === "timed-out" || status === "cancelled") failedBefore = true;
        if (status === "refused" || status === "in-doubt") return { status, outputs: {} };
      }
      if (failedBefore) return { status: "failed", outputs: {} };
      const outputs = await this.terms(j["outputs"], { ...base, env: jobEnv, steps });
      return { status: "succeeded", outputs: options.redact(outputs) };
    }

    private async stepMove(instance: string, state: { value: string }, event: string, due?: number): Promise<void> {
      const t = transitionOn(STEP_MACHINE, state.value, event);
      if (t === undefined) throw new Error(`The step machine has no transition on ${event} from ${state.value}.`);
      await this.write({ type: "transition", machine: "workflow.step", instance, from: state.value, on: event, to: t.to, time: wall(), ...(due === undefined ? {} : { due }) });
      state.value = t.to;
    }

    private async stepEnd(instance: string, status: StepStatus, value?: unknown): Promise<StepStatus> {
      await this.write({ type: "step-end", instance, status, ...(value === undefined ? {} : { value }), time: wall() });
      return status;
    }

    /** This function writes the end of a step whose record stops after its last transition. The old process did not export its span, so the error goes to this span. */
    private lateEnd(instance: string, status: StepStatus, span: WorkflowSpan): Promise<StepStatus> {
      if (isError(status)) span.error(status, LATE_END);
      return this.stepEnd(instance, status, { why: LATE_END });
    }

    /** One step: its condition, its tries, its time limit, and the grant check at each effect. */
    private step(instance: string, s: Rec, names: Rec, failedBefore: boolean, keep: (value: unknown) => void, deadline: number | undefined, place: Place): Promise<StepStatus> {
      return this.inStep(instance, s, keep, place, (span) => this.stepBody(instance, s, names, failedBefore, keep, deadline, span));
    }

    /** This function runs a step or a loop in its span. A step with a recorded end does no work, so it gets no span. */
    private inStep(instance: string, s: Rec, keep: (value: unknown) => void, place: Place, body: (span: WorkflowSpan) => Promise<StepStatus>): Promise<StepStatus> {
      const recorded = this.prior.steps.get(instance);
      if (recorded !== undefined) {
        if (recorded.status === "succeeded") keep(recorded.value);
        return Promise.resolve(recorded.status);
      }
      const span = stepSpan(place.span, { run: this.id, job: place.job, step: String(s["id"]), instance, ...(place.pass === undefined ? {} : { pass: place.pass }) });
      return inSpan(span, () => body(span), (status) => ({ status }));
    }

    private async stepBody(instance: string, s: Rec, names: Rec, failedBefore: boolean, keep: (value: unknown) => void, deadline: number | undefined, span: WorkflowSpan): Promise<StepStatus> {
      const was = this.prior.states.get(instance);
      const state = { value: was?.state ?? "pending" };
      this.spans.set(instance, span);
      const env = { ...fieldsOrEmpty(names["env"]), ...(await this.terms(s["env"], names)) };
      const scope = { ...names, env };
      // A step in the state running can have an open call, so it goes on after a refusal or a doubt of another step.
      const stopped = this.halt !== undefined && (state.value === "pending" || state.value === "waiting");
      if (stopped || (state.value === "pending" && (this.full() || (deadline !== undefined && options.clock.now() >= deadline)))) {
        await this.stepMove(instance, state, "cancel");
        return this.stepEnd(instance, "cancelled");
      }
      if (state.value !== "pending" && state.value !== "running" && state.value !== "waiting") {
        // A crash after the last transition of the step and before its end: the end follows the transition.
        if (state.value !== "succeeded") return this.lateEnd(instance, state.value as StepStatus, span);
        const outcome = await this.attempt(instance, s, scope, Math.max(was?.runs ?? 1, 1));
        if (outcome.kind !== "ok") throw new Error(`The step ${instance} succeeded in its record, and its replay gives no value.`);
        const value = options.redact(outcome.value);
        keep(value);
        return this.stepEnd(instance, "succeeded", value);
      }
      if (state.value === "pending") {
        const go = s["if"] === undefined ? !failedBefore : (await this.part(s["if"], scope)) === true;
        if (!go) {
          await this.stepMove(instance, state, "skip");
          return this.stepEnd(instance, "skipped");
        }
      }
      const retry = fieldsOrEmpty(s["retry"]);
      const tries = typeof retry["tries"] === "number" ? retry["tries"] : 1;
      let attempt = was?.runs ?? 0;
      if (state.value === "waiting") {
        await this.wait((was?.due ?? wall()) - wall());
        await this.stepMove(instance, state, "due");
        // The next try: the record counts the tries that started before the wait.
        attempt += 1;
      } else if (state.value === "pending") {
        await this.stepMove(instance, state, "run");
        attempt += 1;
      }
      // A resume in the state running continues the same try: its effects replay, and an open effect is in doubt.
      if (attempt === 0) attempt = 1;
      for (;;) {
        span.set({ [WORKFLOW_ATTRIBUTES.tries]: attempt });
        const outcome = await this.attempt(instance, s, scope, attempt, deadline);
        // Each try that gives an error has its event, also when a later try succeeds.
        if (outcome.kind !== "ok") span.error(outcome.code, outcome.why, attempt);
        if (outcome.kind === "ok") {
          await this.stepMove(instance, state, "succeed");
          const value = options.redact(outcome.value);
          keep(value);
          return this.stepEnd(instance, "succeeded", value);
        }
        if (outcome.kind === "halt") {
          this.halt ??= { status: outcome.status, why: outcome.why };
          await this.stepMove(instance, state, outcome.status === "refused" ? "refuse" : "doubt");
          return this.stepEnd(instance, outcome.status, { why: outcome.why });
        }
        if (attempt >= tries || this.halt !== undefined || this.full()) {
          await this.stepMove(instance, state, outcome.kind === "expired" ? "expire" : "fail");
          return this.stepEnd(instance, outcome.kind === "expired" ? "timed-out" : "failed", { why: outcome.why });
        }
        const delay = backoffDelay({ base: 1000 * Number(retry["delay"] ?? 1), factor: Number(retry["factor"] ?? 2), ...(retry["cap"] === undefined ? {} : { cap: 1000 * Number(retry["cap"]) }) }, attempt);
        await this.stepMove(instance, state, "retry", wall() + delay);
        await this.wait(delay);
        await this.stepMove(instance, state, "due");
        attempt += 1;
      }
    }

    /**
     * One repeated step (D254). The runner evaluates the condition `if` one time, before the first pass. Each pass is a step instance
     * `job/step#n` with its own tries, transitions, effects and `step-end`. After each pass that succeeds, the entry `pass`
     * records the result of `until`, the carry and the due time of the next pass. A resume reads these entries and does
     * not evaluate `until` or `carry` again. One `step-end` with the key of the step ends the loop, with the value of the last pass.
     */
    private loop(instance: string, s: Rec, names: Rec, failedBefore: boolean, keep: (value: unknown) => void, deadline: number | undefined, place: Place): Promise<StepStatus> {
      return this.inStep(instance, s, keep, place, (span) => this.loopBody(instance, s, names, failedBefore, keep, deadline, { job: place.job, span }));
    }

    private async loopBody(instance: string, s: Rec, names: Rec, failedBefore: boolean, keep: (value: unknown) => void, deadline: number | undefined, place: Place): Promise<StepStatus> {
      const rule = fieldsOrEmpty(s["repeat"]);
      const passes = typeof rule["passes"] === "number" ? rule["passes"] : Infinity;
      const every = typeof rule["every"] === "number" ? rule["every"] * 1000 : 0;
      const within = typeof rule["within"] === "number" ? rule["within"] * 1000 : undefined;
      const done = this.prior.passes.get(instance) ?? new Map<number, PassEntry>();
      const fail = (why: string): Promise<StepStatus> => {
        place.span.error("repeat", why);
        return this.stepEnd(instance, "failed", { why });
      };
      if (done.size === 0 && !this.prior.states.has(`${instance}#1`)) {
        // The first pass did not start: the condition, the cancel and the skip of the step, as for a step with no repeat.
        const state = { value: this.prior.states.get(instance)?.state ?? "pending" };
        if (state.value !== "pending") return this.lateEnd(instance, state.value as StepStatus, place.span);
        if (this.halt !== undefined || this.full() || (deadline !== undefined && options.clock.now() >= deadline)) {
          await this.stepMove(instance, state, "cancel");
          return this.stepEnd(instance, "cancelled");
        }
        const first = { ...names, pass: { number: 1, carry: null } };
        const env = { ...fieldsOrEmpty(names["env"]), ...(await this.terms(s["env"], first)) };
        // The condition reads the pass of the group of the job, when the job is in one. It reads no pass of the step.
        const go = s["if"] === undefined ? !failedBefore : (await this.part(s["if"], { ...names, env })) === true;
        if (!go) {
          await this.stepMove(instance, state, "skip");
          return this.stepEnd(instance, "skipped");
        }
      }
      // A pass has no condition: the condition of the step ran one time.
      const { if: _if, repeat: _repeat, ...each } = s;
      /** The wall time at the end of the time `within`: it counts from the first transition of the first pass in the record. */
      const withinEnd = (): number | undefined => {
        if (within === undefined) return undefined;
        const begun = this.entries.find((entry) => entry.type === "transition" && entry.instance === `${instance}#1`);
        const from = begun?.time ?? wall();
        return from + pausedAfter(this.prior, from) + within;
      };
      let carry: unknown = null;
      for (let n = 1; ; n += 1) {
        const key = `${instance}#${String(n)}`;
        let entry = done.get(n);
        let value: unknown = this.prior.steps.get(key)?.value ?? null;
        if (entry === undefined) {
          const end = withinEnd();
          if (!this.prior.states.has(key)) {
            // A new pass. A pass that started before this resume counts already.
            if (end !== undefined && wall() >= end) return fail(`The time limit within of the loop ended before the pass ${String(n)}.`);
            if (this.passCount >= limits.repeatPasses) return fail(`The run has no passes left. The limit repeatPasses is ${String(limits.repeatPasses)} passes for all the loops of one run.`);
            this.passCount += 1;
          }
          // The time limit within ends a pass, as the time limit of a job ends a step.
          const limit = end === undefined ? deadline : Math.min(deadline ?? Infinity, options.clock.now() + Math.max(0, end - wall()));
          const status = await this.step(key, each, { ...names, pass: { number: n, carry } }, false, (given) => {
            value = given;
          }, limit, { ...place, pass: n });
          if (status !== "succeeded") {
            if ((status === "timed-out" || status === "cancelled") && end !== undefined && wall() >= end && this.halt === undefined) {
              return fail(`The time limit within of the loop ended during the pass ${String(n)}.`);
            }
            if (status === "failed") return fail(`The pass ${String(n)} failed.`);
            return this.stepEnd(instance, status, { why: `The pass ${String(n)} ended as ${status}.` });
          }
          let until: boolean;
          let next: unknown = null;
          try {
            const scope = { ...names, pass: { number: n, value, carry } };
            const env = { ...fieldsOrEmpty(names["env"]), ...(await this.terms(s["env"], scope)) };
            until = (await this.part(rule["until"], { ...scope, env })) === true;
            if (rule["carry"] !== undefined) next = options.redact(await this.part(rule["carry"], { ...scope, env })) ?? null;
          } catch (error) {
            if (!(error instanceof PartError)) throw error;
            return fail(`The repeat rule failed after the pass ${String(n)}: ${error.message}`);
          }
          const bytes = JSON.stringify(next).length;
          if (bytes > CARRY_BYTES) return fail(`The carry of the pass ${String(n)} has ${String(bytes)} bytes. The limit is ${String(CARRY_BYTES)}.`);
          const due = !until && n < passes && every > 0 ? wall() + every : undefined;
          entry = { type: "pass", instance, pass: n, until, ...(rule["carry"] === undefined ? {} : { carry: next }), ...(due === undefined ? {} : { due }), time: wall() };
          await this.write(entry);
        }
        if (entry.until) {
          keep(value);
          return this.stepEnd(instance, "succeeded", value);
        }
        if (n >= passes) return fail(`The last pass ${String(n)} ended, and until is false.`);
        carry = entry.carry ?? null;
        if (entry.due !== undefined) {
          const end = withinEnd();
          if (end !== undefined && entry.due >= end) return fail(`The time limit within of the loop ends before the pass ${String(n + 1)}.`);
          // The durable wait of a retry: a resume waits only the rest of the time.
          await this.wait(entry.due - wall());
        }
      }
    }

    /**
     * This function waits `ms` milliseconds. A long wait can release the lease, and the end of the wait takes it again.
     * The loss of the lease ends the wait early.
     */
    private async wait(ms: number): Promise<void> {
      if (ms <= 0) return;
      const mark = { due: options.clock.now() + ms };
      let stop: (() => void) | undefined;
      const done = new Promise<void>((resolve) => {
        const cancel = options.clock.after(ms, resolve);
        stop = (): void => {
          cancel();
          resolve();
        };
        if (this.lost.signal.aborted) stop();
        else this.lost.signal.addEventListener("abort", stop, { once: true });
      });
      this.waits.add(mark);
      this.idle();
      try {
        await done;
      } finally {
        this.waits.delete(mark);
        if (stop !== undefined) this.lost.signal.removeEventListener("abort", stop);
      }
      await this.retake();
      // A runner that lost the lease during the wait does not start the next try.
      if (this.lost.signal.aborted) throw this.lostReason();
    }

    /** One try of a step. */
    private async attempt(instance: string, s: Rec, scope: Rec, attempt: number, deadline?: number): Promise<TryEnd> {
      const controller = new AbortController();
      const stop = (): void => controller.abort(this.lost.signal.reason);
      if (this.lost.signal.aborted) stop();
      else this.lost.signal.addEventListener("abort", stop, { once: true });
      const own = typeof s["timeout"] === "number" ? s["timeout"] * 1000 : Infinity;
      const left = deadline === undefined ? Infinity : Math.max(0, deadline - options.clock.now());
      const timeout = Math.min(own, left) === Infinity ? undefined : Math.min(own, left);
      let expired = false;
      const cancel = timeout === undefined ? undefined : options.clock.after(timeout, () => {
        expired = true;
        controller.abort(new Error("The time limit of the step ended."));
      });
      const open = new Set<string>();
      const effects: OpenEffects = { count: 0, children: new Map(), due: timeout === undefined ? Infinity : options.clock.now() + timeout, done: false };
      const mode = s["mode"] === "start" ? "start" : "call";
      let halt: Halt | undefined;
      const perform = async (effect: Effect): Promise<unknown> => {
        effects.count += 1;
        try {
          // Another effect of the try can wait for a called run with a released lease. This effect needs the lease.
          await this.settle(effects);
          return await this.effect(instance, attempt, effect, controller.signal, open, mode, effects);
        } catch (error) {
          if (error instanceof Halt) halt ??= error;
          throw error;
        } finally {
          effects.count -= 1;
          void this.settle(effects).catch(() => undefined);
        }
      };
      try {
        const ran = await run(machine, s["do"], context({ names: scope, event: this.event, caps: callCaps }), { perform, signal: controller.signal });
        // The evaluation can end before its effects, for example at the time limit. The next entry needs the lease.
        effects.done = true;
        // The close kept a call of this try from its start. The try did not fail: the next runner goes on with it.
        if (effects.parked === true) await this.park();
        await this.settle(effects);
        if (halt !== undefined) return { kind: "halt", code: halt.status, status: halt.status, why: halt.message };
        if (expired) {
          const doubts = [...open].filter((at) => !this.idempotent(at));
          const [doubt] = doubts;
          if (doubt !== undefined && options.reconcile !== undefined && limits.reconcileGrace > 0) return await this.grace(instance, attempt, s, scope, doubts);
          if (doubt !== undefined) return { kind: "halt", code: "in-doubt", status: "in-doubt", why: `The time limit ended while the effect ${doubt} ran. Its procedure does not remove a second call.` };
          return { kind: "expired", code: "timed-out", why: "The time limit of the step ended." };
        }
        if (!ran.result.ok) return { kind: "fail", code: ran.result.error.code, why: `${ran.result.error.code} ${String(options.redact(ran.result.error.reason))}` };
        return { kind: "ok", value: ran.result.value };
      } finally {
        cancel?.();
        this.lost.signal.removeEventListener("abort", stop);
        // The try has its end, thus a late answer of a call changes nothing, and a close does not wait for it.
        for (const at of open) this.rest(at);
      }
    }

    /**
     * The grace time of a try whose time limit ended during a call that a second call repeats (D323). The runner asks the reconcile port,
     * and the call itself can still give its outcome: the first of the two wins. With an outcome for each call, the
     * try gives its result from the record and calls nothing more. Else the step is in doubt.
     */
    private async grace(instance: string, attempt: number, s: Rec, scope: Rec, open: readonly string[]): Promise<TryEnd> {
      const doubts = await Promise.all(open.map(async (at): Promise<Halt | undefined> => {
        const question = this.questions.get(at);
        if (question === undefined) return new Halt("in-doubt", `The time limit ended while the effect ${at} ran, and the runner has no question for the host.`);
        const arrived = new Promise<void>((resolve) => {
          if (this.ends.has(at)) resolve();
          else this.arrivals.set(at, resolve);
        });
        const stop = new AbortController();
        const ask: ReconcileRequest = { ...question.request, moment: "limit", signal: AbortSignal.any([this.lost.signal, stop.signal]) };
        try {
          await Promise.race([arrived, this.reconcile(ask, question.name, limits.reconcileGrace)]);
          return undefined;
        } catch (error) {
          if (!(error instanceof Halt)) throw error;
          return this.ends.has(at) ? undefined : error;
        } finally {
          this.arrivals.delete(at);
          stop.abort(new Error("The question to the reconcile port ended."));
        }
      }));
      const doubt = doubts.find((one) => one !== undefined);
      if (doubt !== undefined) return { kind: "halt", code: "in-doubt", status: "in-doubt", why: `The time limit of the step ended. ${doubt.message}` };
      // The replay reads the outcomes of the record. An effect with no outcome did not start before the time limit, or a second call is safe.
      let missing = false;
      let lost = false;
      const perform = (effect: Effect): unknown => {
        let at = addressOf(instance, attempt, effect, 1);
        for (let number = 2; this.again.has(at); number += 1) at = addressOf(instance, attempt, effect, number);
        const ended = this.ends.get(at);
        if (ended?.ok === true) return ended.value;
        if (ended === undefined) missing = true;
        else if (ended.code === "#LOST!") lost = true;
        throw new Failure({ code: (ended?.code ?? "#LOST!") as `#${string}`, reason: ended?.why ?? "The time limit of the step ended before this call." });
      };
      const ran = await run(machine, s["do"], context({ names: scope, event: this.event, caps: callCaps }), { perform });
      if (ran.result.ok && !missing) return { kind: "ok", value: ran.result.value };
      // A call that did not happen before the time limit gives the end of the time limit, as a call that a second call can repeat.
      if (missing || lost || ran.result.ok) return { kind: "expired", code: "timed-out", why: "The time limit of the step ended." };
      return { kind: "fail", code: ran.result.error.code, why: `${ran.result.error.code} ${String(options.redact(ran.result.error.reason))}` };
    }

    private readonly procedureAt = new Map<string, string>();

    private idempotent(at: string): boolean {
      const name = this.procedureAt.get(at);
      const info = name === undefined ? undefined : factsOf(name);
      return info !== undefined && repeats(info);
    }

    /**
     * This function sets the wait of a try: the try waits when each of its open effects waits for a called run. A try that
     * waits can release the lease. A try that does not wait takes it again.
     */
    private async settle(effects: OpenEffects): Promise<void> {
      if (effects.mark !== undefined) this.waits.delete(effects.mark);
      effects.mark = undefined;
      if (!effects.done && effects.children.size > 0 && effects.children.size === effects.count) {
        effects.mark = { due: effects.due, children: [...effects.children.values()] };
        this.waits.add(effects.mark);
        this.idle();
      } else if (this.released) await this.retake();
    }

    /** The called run of each call of a workflow of this process, by the idempotency key of the call. */
    private readonly called = new Map<string, string>();

    /**
     * This function starts the workflow of a call. In the mode `call` it also waits for the end of the run. The entry `child`
     * goes into the record before the start of the run. Thus each resume and each try of the call finds the same run.
     */
    private async child(at: string, name: string, call: ProcedureCall, mode: "call" | "start", effects: OpenEffects): Promise<{ run: string; end?: RunEntry & { readonly type: "end" } }> {
      let id = this.called.get(call.key) ?? this.prior.children.get(call.key)?.run;
      if (id === undefined || (await options.store.read(id)).length === 0) {
        const flow = await untilAbort(call.signal, Promise.resolve(options.workflow?.(call)));
        if (flow === undefined) throw new Error(`The host gives no workflow for the procedure ${name}.`);
        const request: StartRequest = {
          doc: flow.doc,
          owner: flow.owner,
          trigger: { kind: "call", id: call.key, caller: this.first.owner, depth: call.depth + 1, origin: call.origin, ...(flow.data === undefined ? {} : { data: flow.data }) },
          inputs: flow.inputs ?? call.inputs,
          ...(flow.document === undefined ? {} : { document: flow.document }),
        };
        const run = runIdOf(request);
        // A changed document gives another run. That is safe here: the earlier run has no record, thus it did not start.
        if (run !== id) await this.write({ type: "child", at, key: call.key, run, mode, time: wall() });
        id = run;
        call.signal.throwIfAborted();
        try {
          const { run: made, span } = await record(request, mode);
          // The span of a new run ends with this resume. The wait below finds the same promise.
          if (span !== undefined) resume(made, true, span).catch(() => undefined);
        } catch (error) {
          // A conflict tells that another runner wrote the same start.
          if (!(error instanceof RecordConflict)) throw error;
        }
      }
      this.called.set(call.key, id);
      if (mode === "start") {
        // The run goes on by itself. After a stop of this process, a recovery takes it.
        resume(id, true).catch(() => undefined);
        return { run: id };
      }
      effects.children.set(at, id);
      const follow = this.follow(id, call.signal);
      // A failure of the release below leaves the function before the wait reads this promise.
      follow.catch(() => undefined);
      try {
        await this.settle(effects);
        return { run: id, end: await follow };
      } finally {
        effects.children.delete(at);
        await this.settle(effects);
      }
    }

    /**
     * This function gives the end of a called run. This runner runs the called run when no other runner holds it. Else it
     * looks at the record again after each third of the lease time. Only the time limit of the step and the loss of the lease end this wait early.
     */
    private async follow(id: string, signal: AbortSignal): Promise<RunEntry & { readonly type: "end" }> {
      for (;;) {
        try {
          const end = endOf(await options.store.read(id));
          if (end !== undefined) return end;
          await untilAbort(signal, resume(id, true));
          continue;
        } catch {
          // Another runner holds the called run, the called run waits too, or the store failed. Look again later.
          signal.throwIfAborted();
        }
        let cancel: (() => void) | undefined;
        try {
          await untilAbort(signal, new Promise<void>((resolve) => {
            cancel = options.clock.after(Math.max(1, Math.floor(limits.lease / 3)), resolve);
          }));
        } finally {
          cancel?.();
        }
      }
    }

    /**
     * This function asks the reconcile port about an open effect of a procedure that is not idempotent. It records the
     * outcome of the answer and gives it. With no answer, it throws a doubt and records nothing. After a throw of the port it
     * waits and asks again in the time `within`. After an answer `running` it waits and asks again, and the time starts again.
     */
    private async reconcile(request: ReconcileRequest, name: string, within: number): Promise<Outcome> {
      const doubt = (why: string): Halt =>
        new Halt("in-doubt", `The effect ${request.at} started before and has no outcome. The procedure ${name} does not remove a second call.${why === "" ? "" : ` ${why}`}`);
      if (options.reconcile === undefined) throw doubt("");
      let until = options.clock.now() + within;
      let failures = 0;
      for (let waits = 1; ; ) {
        const given = await askHost(request, until - options.clock.now(), within, this.spans.get(request.step));
        const ended = (): boolean => request.signal.aborted;
        let delay: number;
        if (given.kind === "none") throw doubt(given.doubt);
        if (given.kind === "error") {
          failures += 1;
          delay = backoffDelay(ASK_AGAIN, failures);
          if (ended() || options.clock.now() + delay >= until) throw doubt(given.doubt);
        } else if (ended()) throw doubt("The reconcile port answered after the time limit of the step or after the loss of the lease.");
        else if (given.kind === "running") {
          failures = 0;
          // The lease stays during the wait. The default wait keeps a look at the call in each third of the lease time.
          delay = given.after ?? Math.min(backoffDelay(ASK_AGAIN, waits), Math.max(1, Math.floor(limits.lease / 3)));
          waits += 1;
          if (request.moment === "limit") {
            if (options.clock.now() + delay >= until) throw doubt(given.doubt);
          } else until = options.clock.now() + delay + within;
        } else if ("doubt" in given) throw doubt(given.doubt);
        else {
          // The limit of tries also bounds the calls in one try. After the time limit of a step, no second call starts.
          const again = given.again === true && request.moment !== "limit" && request.call < limits.tries;
          await this.outcome({ type: "effect-end", at: request.at, outcome: given.outcome, time: wall(), reconciled: true, ...(again ? { again } : {}) });
          return this.ends.get(request.at) ?? given.outcome;
        }
        let cancel: (() => void) | undefined;
        try {
          await untilAbort(request.signal, new Promise<void>((resolve) => {
            cancel = options.clock.after(delay, resolve);
          }));
        } catch {
          throw doubt(given.doubt);
        } finally {
          cancel?.();
        }
      }
    }

    /**
     * This function records the outcome of an effect. A failure of the store gives a doubt, not a failed try: a retry
     * after it can call the procedure a second time. A call has one outcome in the record: the first one.
     */
    private outcome(entry: RunEntry & { readonly type: "effect-end" }): Promise<void> {
      const known = this.outcomes.get(entry.at);
      if (known !== undefined) return known;
      const writing = this.write(entry).then(
        () => {
          this.ends.set(entry.at, entry.outcome);
          if (entry.again === true) this.again.add(entry.at);
          this.arrivals.get(entry.at)?.();
        },
        (error: unknown) => {
          this.outcomes.delete(entry.at);
          throw new Halt("in-doubt", `The store did not record the outcome of the effect ${entry.at}: ${error instanceof Error ? error.message : String(error)}`);
        },
      );
      this.outcomes.set(entry.at, writing);
      return writing;
    }

    /** One effect: the replay of its record, or the grant check and the live call. */
    private async effect(instance: string, attempt: number, effect: Effect, signal: AbortSignal, open: Set<string>, mode: "call" | "start", effects: OpenEffects, number = 1): Promise<unknown> {
      const at = addressOf(instance, attempt, effect, number);
      const key = `${this.id}/${instance}/${kernelAddress(effect)}`;
      const ended = this.ends.get(at);
      if (ended !== undefined) {
        if (this.again.has(at)) return this.effect(instance, attempt, effect, signal, open, mode, effects, number + 1);
        if (ended.ok) return ended.value;
        // A refused grant with no start is a refusal of the runner. A call that gives this code has a start.
        if (ended.code === REFUSED && !this.prior.starts.has(at)) throw new Halt("refused", ended.why);
        throw new Failure({ code: ended.code as `#${string}`, reason: ended.why });
      }
      const refuse = async (why: string): Promise<never> => {
        // An effect that started before can have happened. A refusal now writes no outcome for it, so the record stays true.
        if (this.prior.starts.has(at)) throw new Halt("refused", `${why} The effect ${at} started before, and its outcome is not known.`);
        await this.write({ type: "effect-end", at, outcome: { ok: false, code: REFUSED, why }, time: wall() });
        throw new Halt("refused", why);
      };
      const namespace = String(effect.path[0]);
      if (!namespaces.includes(namespace)) return refuse(`The effect ${effect.kind} is not a call.`);
      const name = (namespace === "procedure" ? effect.path.slice(1) : effect.path).map(String).join(".");
      this.procedureAt.set(at, name);
      const info = factsOf(name);
      if (info === undefined) return refuse(`No procedure ${name} is known, thus no grant covers it.`);
      if (!isRecord(effect.payload)) return refuse(`The inputs of ${name} are not a record.`);
      const payload = effect.payload;
      for (const access of ["read", "write"] as const) {
        for (const input of info.workspaces?.[access] ?? []) {
          // A nested workspace input (a JSON Pointer) can give many targets: one for each item of a list.
          // A null or missing input with a default workspace (`x-workspace-default`) asks the grant of that default.
          for (const target of inputTargets(payload, input, undefined, workspaceDefaultOf(info.workspaces, input, this.first.owner))) {
            const answer = await this.ask(at, access, target.value);
            const place = target.defaulted === true ? `the default of the input ${target.at.join(".")}` : `the input ${target.at.join(".")}`;
            if (!answer.ok) return refuse(`The workspace ${this.first.owner} cannot ${access} ${JSON.stringify(target.value ?? null)} (${place} of ${name}): ${answer.why}`);
          }
        }
      }
      // The resolved inputs against the input schema of the procedure (D251). A recorded start keeps its old answer.
      if (!this.prior.starts.has(at)) {
        const checked = inputProblems(info, payload);
        if (checked.problems.length > 0) {
          const shown = checked.problems.slice(0, INPUT_PROBLEMS_SHOWN).map((problem) => problem.message);
          const more = checked.problems.length - shown.length;
          const why = `The inputs of ${name} do not fit its input schema. ${shown.join(" ")}${more > 0 ? ` The inputs have ${String(more)} more bad fields.` : ""}`;
          await this.write({ type: "effect-end", at, outcome: { ok: false, code: "#INPUT!", why }, time: wall() });
          throw new Failure({ code: "#INPUT!", reason: why });
        }
      }
      const before = this.prior.starts.get(at);
      const calls = startsWorkflow(info);
      const question: Omit<ReconcileRequest, "moment" | "signal"> = { run: this.id, step: instance, at, key, try: attempt, call: number, procedure: name.split("."), inputs: payload, workspace: this.first.owner, started: before?.time ?? wall() };
      if (before !== undefined && !repeats(info)) {
        // The effect stays open during the question, so a time limit that ends in it gives a doubt, not a retry.
        open.add(at);
        // The inputs of the replay must be the inputs of the recorded start. Else an answer can be about another call.
        const same = before.procedure === name && canonicalHash(before.payload) === canonicalHash(JSON.parse(JSON.stringify(options.redact(payload) ?? null)) as unknown);
        if (!same) throw new Halt("in-doubt", `The effect ${at} started before with other inputs or another procedure. Its outcome is not known, and the runner does not ask the host.`);
        this.questions.set(at, { request: question, name });
        const outcome = await this.reconcile({ ...question, moment: "resume", signal }, name, limits.reconcile);
        open.delete(at);
        if (this.again.has(at)) return this.effect(instance, attempt, effect, signal, open, mode, effects, number + 1);
        if (outcome.ok) return outcome.value;
        throw new Failure({ code: outcome.code as `#${string}`, reason: outcome.why });
      }
      if (this.closing) {
        effects.parked = true;
        return this.park();
      }
      // A called run has its own lease, thus a close does not wait for it. The call is live before its start goes into the record.
      if (!calls) this.live.set(at, repeats(info));
      const started = question.started;
      if (before === undefined) {
        try {
          // No outcome goes into the record: the same record gives the same answer at a resume.
          if (this.full()) throw new Failure({ code: "#SIZE!", reason: this.fullWhy() });
          await this.write({ type: "effect-start", at, key, try: attempt, procedure: name, payload: options.redact(payload), time: started, ...(number === 1 ? {} : { call: number }) });
        } catch (error) {
          this.rest(at);
          throw error;
        }
      }
      if (!repeats(info)) this.questions.set(at, { request: question, name });
      open.add(at);
      let outcome: Outcome;
      let facts: Pick<WorkflowCallFacts, "outcome" | "run"> = { outcome: "error" };
      try {
        const call: ProcedureCall = { procedure: name.split("."), inputs: payload, key, try: attempt, call: number, workspace: this.first.owner, depth: this.first.trigger.depth ?? 0, origin: this.callOrigin(), signal };
        let answer: unknown;
        if (calls) {
          const { run: child, end } = await this.child(at, name, call, mode, effects);
          if (end !== undefined && end.status !== "succeeded") {
            facts = { outcome: end.status, run: child };
            const reason = `The run ${child} of the workflow ${name} ended as ${end.status}. ${end.why}`;
            throw end.code === undefined ? new Error(reason) : new Failure({ code: end.code, reason });
          }
          facts = { outcome: end?.status ?? "started", run: child };
          answer = end === undefined ? { run: child } : (end.outputs ?? {});
        } else {
          // `inStep` made the span of the step active, so a workflow that the host starts in this call is in the trace.
          answer = await options.call(call);
        }
        const value = options.redact(answer);
        const bytes = JSON.stringify(value ?? null).length;
        outcome = bytes > limits.outcomeBytes ? { ok: false, code: "#SIZE!", why: `The outcome has ${String(bytes)} bytes. The limit is ${String(limits.outcomeBytes)}.` } : { ok: true, value: value ?? null };
        if (!outcome.ok) facts = { ...facts, outcome: "error" };
      } catch (error) {
        if (signal.aborted) {
          this.rest(at);
          throw error;
        }
        const code = error instanceof Failure ? error.error.code : "#CALL!";
        const why = error instanceof Failure ? error.error.reason : error instanceof Error ? error.message : String(error);
        outcome = { ok: false, code, why: String(options.redact(why)) };
      }
      const time = wall();
      // The outcome goes into the record before a release of the close: each write goes in order.
      const writing = this.outcome({ type: "effect-end", at, outcome, time });
      this.rest(at);
      await writing;
      // An answer of the reconcile port can come first, after the time limit of the step.
      outcome = this.ends.get(at) ?? outcome;
      if (calls) observeWorkflowCall({ mode, ...facts, started, ended: time });
      open.delete(at);
      if (outcome.ok) return outcome.value;
      throw new Failure({ code: outcome.code as `#${string}`, reason: outcome.why });
    }
  }

  return { runIdOf, start, resume: (run: string) => resume(run), recover, settle, close };
}
