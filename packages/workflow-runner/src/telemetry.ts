/**
 * The telemetry of the runner: the span tree of a run. The run has one span, each job has a span below it, and each step
 * has a span below its job. A pass of a repeated step has a span below the span of the step.
 *
 * - The tracer comes from the global provider of `@opentelemetry/api`. A host starts the provider, for example with `@mark1russell7/otel-ts`.
 *   With no provider, the spans do nothing. This module registers nothing.
 * - The span of a run is a child of the active span at its start.
 * - A run that the runner starts for a step is a junction (`CallTraces`). The trace of the step has a short span `workflow.launch`,
 *   and the called run has a trace of its own. The two spans link to each other.
 * - The host does each call with the span of the step as the active span, so the spans of the call are below the step.
 * - Each error of a step is an event on its span. Its text is the text of the record, after the redaction of the host.
 */

import { type Attributes, type Context, type Span, SpanKind, SpanStatusCode, context, trace } from "@opentelemetry/api";
import { type Junction, captureLink, continueJunction, parseTraceparent, runInJunction } from "@mark1russell7/otel-ts/spans";
import { WORKFLOW_CALL_ATTRIBUTES } from "./call-telemetry.ts";
import { type RunEntry, type RunStatus, type StepStatus, RunnerClosed } from "./record.ts";

/** The name of the tracer of the runner. */
const SCOPE = "@mark1russell7/workflow-runner";

/**
 * The first word of the name of each span. The name of the workflow, the id of the job or the id of the step follows it,
 * for example `workflow.step test`.
 */
export const WORKFLOW_SPANS = { run: "workflow.run", job: "workflow.job", step: "workflow.step", settle: "workflow.settle", close: "workflow.close", launch: "workflow.launch" } as const;

/**
 * The place of a called run in the traces.
 * - `junction`: the called run has a trace of its own. The span `workflow.launch` in the trace of the step and the span of the run link to each other.
 * - `parent`: the called run is in the trace of the step, below the span of the step.
 */
export type CallTrace = "junction" | "parent";

/** The place of a called run in the traces, for each mode of a step that calls a workflow. A mode that is not given is a `junction`. */
export interface CallTraces {
  readonly call?: CallTrace;
  readonly start?: CallTrace;
}

/** The names of the attributes of the spans. The names of `cicd.*` and `error.type` are the names of the semantic conventions of OpenTelemetry. */
export const WORKFLOW_ATTRIBUTES = {
  /** The name of the workflow, from its document. Only the span of the run has it. */
  name: "cicd.pipeline.name",
  /** The run id. Each span of the tree has it. */
  run: "cicd.pipeline.run.id",
  /** The result of the run, as a value of the conventions: `success`, `failure`, `error` or `cancellation`. */
  result: "cicd.pipeline.result",
  /** The id of the job. The span of a job and the spans of its steps have it. */
  job: "cicd.pipeline.task.name",
  /** The result of the job, as a value of the conventions. */
  jobResult: "cicd.pipeline.task.run.result",
  /** The workspace that runs the workflow. */
  workspace: "workflow.workspace",
  /** The id of the document in the store of the host, or the hash of the document. */
  document: "workflow.document.id",
  /** The kind of the trigger, for example `manual` or `call`. */
  trigger: "workflow.trigger.kind",
  /** `true` when the span is of a resume of the run from its record. */
  resumed: "workflow.run.resumed",
  /** The final status of the run, the job or the step, as in the record. */
  status: "workflow.status",
  /** The id of the step in its job. */
  step: "workflow.step.id",
  /** The step instance in the record, for example `build[3fa1c2d4e5b6]/test`. */
  instance: "workflow.step.instance",
  /** The number of the last try of the step, from 1. A step that did not start has no value. */
  tries: "workflow.step.tries",
  /** The number of the pass of a repeated step, from 1. */
  pass: "workflow.step.pass",
  /** The id of the group of a job that repeats with a group. The span of each pass of the job has it. */
  group: "workflow.group.id",
  /** The number of the pass of the group, from 1. */
  groupPass: "workflow.group.pass",
  /** The count of the calls in doubt at a call of `settle`. Only its span has it. */
  doubts: "workflow.settle.doubts",
  /** The count of the runs whose lease `close` released. Only its span has it. */
  released: "workflow.close.released",
  /** The count of the runs whose lease `close` kept. Only its span has it. */
  kept: "workflow.close.kept",
  /** On an error event: the number of the try that gave the error. */
  attempt: "workflow.step.try",
  /** The bytes of the record of the run at its end. Only the span of the run has it. */
  recordBytes: "workflow.record.bytes",
  /** The class of the error: the code of the runner, for example `#CALL!`, or the final status. */
  error: "error.type",
} as const;

/** The name of the event of one error, and the names of its attributes, as in the semantic conventions of OpenTelemetry. */
const ERROR_EVENT = { name: "exception", type: "exception.type", message: "exception.message" } as const;

/** The most characters of the text of an error on a span. */
const ERROR_TEXT = 1000;

/** The result of each final status as a value of the conventions. */
const RESULTS: Readonly<Record<RunStatus | StepStatus, string>> = {
  succeeded: "success",
  skipped: "skip",
  failed: "failure",
  "timed-out": "timeout",
  refused: "error",
  invalid: "error",
  "in-doubt": "error",
  cancelled: "cancellation",
};

/** The statuses that are no error. */
const CALM: ReadonlySet<RunStatus | StepStatus> = new Set(["succeeded", "skipped", "cancelled"]);

/** This function tells if a final status is an error. */
export function isError(status: RunStatus | StepStatus): boolean {
  return !CALM.has(status);
}

/** One open span of the tree. One call of `end` or `fail` ends it. */
export interface WorkflowSpan {
  /** This function runs `fn` with this span as the active span. */
  readonly run: <T>(fn: () => T) => T;
  /** This function starts a span below this span. `result` is the attribute of its result, if the conventions have one. */
  readonly child: (name: string, attributes: Attributes, result?: string) => WorkflowSpan;
  /** This function adds attributes. */
  readonly set: (attributes: Attributes) => void;
  /** This function adds one event that is not an error. */
  readonly event: (name: string, attributes: Attributes) => void;
  /** This function records one error as an event. The span ends as an error only when its final status is an error. */
  readonly error: (type: string, why: string, attempt?: number) => void;
  /** This function ends the span with the final status of the record. */
  readonly end: (status: RunStatus | StepStatus, why?: string) => void;
  /** This function ends the span for a thrown error. */
  readonly fail: (error: unknown) => void;
  /** The W3C `traceparent` of the span, or `undefined` with no trace. */
  readonly traceparent: string | undefined;
}

/** The place of a new span: its parent, the links, and the attribute of its result. */
interface Place {
  readonly parent: Context;
  readonly causes?: readonly (string | undefined)[];
  /** The attribute of the result in the words of the conventions. The conventions have no such attribute for a step. */
  readonly result?: string;
  /** The junction of a called run. The span is then the root of a new trace, and `parent` gives only its context keys and its baggage. */
  readonly junction?: Junction;
}

/**
 * This function starts the root span of a called run with the planned ids of its junction. `continueJunction` ends its span at
 * the end of its work. The runner ends the span of a run itself, thus the work here has no end.
 */
function junctionRoot(name: string, attributes: Attributes, parent: Context, junction: Junction): Span {
  const tracer = trace.getTracer(SCOPE);
  let root = trace.wrapSpanContext({ traceId: "", spanId: "", traceFlags: 0 });
  void context.with(parent, () =>
    continueJunction(name, junction, () => new Promise<never>(() => undefined), {
      attributes,
      kind: SpanKind.CONSUMER,
      // The two sides are this runner, so the sampler can use the planned trace id.
      trust: "all",
      tracer: { startSpan: (...start) => (root = tracer.startSpan(...start)), startActiveSpan: tracer.startActiveSpan.bind(tracer) },
    }),
  );
  return root;
}

function open(name: string, attributes: Attributes, place: Place, text: (why: string) => string): WorkflowSpan {
  const links = (place.causes ?? []).flatMap((cause) => {
    const parsed = cause === undefined ? undefined : parseTraceparent(cause);
    return parsed === undefined ? [] : [{ context: parsed }];
  });
  const span = place.junction === undefined ? trace.getTracer(SCOPE).startSpan(name, { attributes, links }, place.parent) : junctionRoot(name, attributes, place.parent, place.junction);
  const active = trace.setSpan(place.parent, span);
  let last: { readonly type: string; readonly why: string } | undefined;
  const error = (type: string, why: string, attempt?: number): void => {
    last = { type, why: text(why) };
    span.addEvent(ERROR_EVENT.name, { [ERROR_EVENT.type]: type, [ERROR_EVENT.message]: last.why, ...(attempt === undefined ? {} : { [WORKFLOW_ATTRIBUTES.attempt]: attempt }) });
  };
  return {
    run: (fn) => context.with(active, fn),
    child: (childName, childAttributes, result) => open(childName, childAttributes, { parent: active, ...(result === undefined ? {} : { result }) }, text),
    set: (more) => void span.setAttributes(more),
    event: (eventName, eventAttributes) => void span.addEvent(eventName, eventAttributes),
    error,
    end(status, why) {
      span.setAttributes({ [WORKFLOW_ATTRIBUTES.status]: status, ...(place.result === undefined ? {} : { [place.result]: RESULTS[status] }) });
      if (isError(status)) {
        const message = last?.why ?? (why === undefined ? undefined : text(why));
        span.setAttribute(WORKFLOW_ATTRIBUTES.error, last?.type ?? status);
        span.setStatus({ code: SpanStatusCode.ERROR, ...(message === undefined ? {} : { message }) });
      }
      span.end();
    },
    fail(thrown) {
      if (thrown instanceof RunnerClosed) {
        // A close hands the run to the next runner, thus the span ends with no error.
        if (place.result !== undefined) span.setAttribute(place.result, RESULTS.cancelled);
        span.end();
        return;
      }
      const type = thrown instanceof Error ? thrown.name : "_OTHER";
      error(type, thrown instanceof Error ? thrown.message : String(thrown));
      span.setAttributes({ [WORKFLOW_ATTRIBUTES.error]: type, ...(place.result === undefined ? {} : { [place.result]: "error" }) });
      span.setStatus({ code: SpanStatusCode.ERROR, ...(last === undefined ? {} : { message: last.why }) });
      span.end();
    },
    traceparent: captureLink(active),
  };
}

/** This function gives the text of an error for a span: after the redaction of the host, and with a bound on its length. */
function errorText(redact: (value: unknown) => unknown): (why: string) => string {
  return (why) => {
    try {
      return String(redact(why)).slice(0, ERROR_TEXT);
    } catch {
      // A text with no redaction does not go to a span.
      return "The redaction of the text failed.";
    }
  };
}

/** This function gives the active context, for the parent of the span of a run. */
export function activeContext(): Context {
  return context.active();
}

/**
 * This function starts the span of a run.
 *
 * - A new run is a child of the span that was active at the call of `start`. With a junction, it is the root of a new trace.
 * - A resume is in the trace of the first span of the run, from the field `traceparent` of the record. It has a link to
 *   the span that was active at the resume. A record with no trace gives a child of that active span.
 */
export function runSpan(start: RunEntry & { readonly type: "start" }, name: unknown, from: Context, resumed: boolean, redact: (value: unknown) => unknown, junction?: Junction): WorkflowSpan {
  const first = resumed && typeof start.traceparent === "string" ? parseTraceparent(start.traceparent) : undefined;
  const place: Place = {
    parent: first === undefined ? from : trace.setSpanContext(from, first),
    causes: first === undefined ? [] : [captureLink(from)],
    result: WORKFLOW_ATTRIBUTES.result,
    ...(junction === undefined ? {} : { junction }),
  };
  const attributes: Attributes = {
    ...(typeof name === "string" ? { [WORKFLOW_ATTRIBUTES.name]: name } : {}),
    [WORKFLOW_ATTRIBUTES.run]: start.run,
    [WORKFLOW_ATTRIBUTES.workspace]: start.owner,
    [WORKFLOW_ATTRIBUTES.document]: start.document ?? start.docHash,
    [WORKFLOW_ATTRIBUTES.trigger]: start.trigger.kind,
    [WORKFLOW_ATTRIBUTES.resumed]: resumed,
  };
  return open(typeof name === "string" ? `${WORKFLOW_SPANS.run} ${name}` : WORKFLOW_SPANS.run, attributes, place, errorText(redact));
}

/**
 * This function runs the start of a called run in the span `workflow.launch` below the active span of `from`. It gives the junction
 * to `fn` for the span of the run. The span ends when the run has its first entry, thus a run of hours adds one short span
 * to the trace of the step. The span has no name of the called workflow: another workspace can own it.
 */
export function launchSpan<T>(run: string, mode: string, from: Context, fn: (junction: Junction) => Promise<T>): Promise<T> {
  return context.with(from, () =>
    runInJunction(WORKFLOW_SPANS.launch, fn, {
      attributes: { [WORKFLOW_ATTRIBUTES.run]: run, [WORKFLOW_CALL_ATTRIBUTES.mode]: mode },
      kind: SpanKind.PRODUCER,
      tracer: trace.getTracer(SCOPE),
    }),
  );
}

/** This function starts the span of a call of `settle` below the active span. It has a link to the first span of the run. */
export function settleSpan(start: RunEntry & { readonly type: "start" }, name: unknown, from: Context, redact: (value: unknown) => unknown): WorkflowSpan {
  const attributes: Attributes = { [WORKFLOW_ATTRIBUTES.run]: start.run, [WORKFLOW_ATTRIBUTES.workspace]: start.owner, [WORKFLOW_ATTRIBUTES.document]: start.document ?? start.docHash };
  return open(typeof name === "string" ? `${WORKFLOW_SPANS.settle} ${name}` : WORKFLOW_SPANS.settle, attributes, { parent: from, causes: [start.traceparent], result: WORKFLOW_ATTRIBUTES.result }, errorText(redact));
}

/** This function starts the span of a call of `close` below the active span. */
export function closeSpan(): WorkflowSpan {
  return open(WORKFLOW_SPANS.close, {}, { parent: context.active() }, errorText((value) => value));
}

/** This function starts the span of a job below the span of its run. A job of a group has one span for each pass. */
export function jobSpan(parent: WorkflowSpan, run: string, job: string, pass?: { readonly group: string; readonly pass: number }): WorkflowSpan {
  const grouped = pass === undefined ? {} : { [WORKFLOW_ATTRIBUTES.group]: pass.group, [WORKFLOW_ATTRIBUTES.groupPass]: pass.pass };
  return parent.child(`${WORKFLOW_SPANS.job} ${job}`, { [WORKFLOW_ATTRIBUTES.run]: run, [WORKFLOW_ATTRIBUTES.job]: job, ...grouped }, WORKFLOW_ATTRIBUTES.jobResult);
}

/** The facts of a step for its span. */
export interface StepSpanFacts {
  readonly run: string;
  readonly job: string;
  readonly step: string;
  readonly instance: string;
  /** The number of the pass, for the span of one pass of a repeated step. */
  readonly pass?: number;
}

/** This function starts the span of a step below the span of its job. A pass goes below the span of its step. */
export function stepSpan(parent: WorkflowSpan, facts: StepSpanFacts): WorkflowSpan {
  return parent.child(`${WORKFLOW_SPANS.step} ${facts.step}`, {
    [WORKFLOW_ATTRIBUTES.run]: facts.run,
    [WORKFLOW_ATTRIBUTES.job]: facts.job,
    [WORKFLOW_ATTRIBUTES.step]: facts.step,
    [WORKFLOW_ATTRIBUTES.instance]: facts.instance,
    ...(facts.pass === undefined ? {} : { [WORKFLOW_ATTRIBUTES.pass]: facts.pass }),
  });
}

/**
 * This function runs `fn` in a span and ends the span with the status of its result. A throw ends the span and passes through.
 * It is not an async function, because each async layer delays the work of a run against its timers.
 */
export function inSpan<T>(span: WorkflowSpan, fn: () => Promise<T>, endOf: (value: T) => { readonly status: RunStatus | StepStatus; readonly why?: string }): Promise<T> {
  return span.run(fn).then(
    (value) => {
      const { status, why } = endOf(value);
      span.end(status, why);
      return value;
    },
    (error: unknown) => {
      span.fail(error);
      throw error;
    },
  );
}
