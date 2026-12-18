/**
 * The telemetry of a step that calls a workflow. Each call that ended gives one span and one point of a histogram. A call
 * that gave no value also gives a log record.
 *
 * - The tracer, the meter and the logger come from the global providers of `@opentelemetry/api`. With no provider, each
 *   one does nothing. This module registers nothing.
 * - The wait of a call can go through a restart. Thus the span starts at the time of the call in the record, and the
 *   runner that records the outcome makes the whole span.
 * - The span has the id of the called run. The points and the log records have no id. No signal has an input, an output,
 *   a name of a workspace or the text of an error.
 */

import { SeverityNumber, SpanStatusCode, context, logs, metrics, trace, type Histogram, type MeterProvider } from "@opentelemetry/api";
import type { RunStatus } from "./record.ts";

/** The name of the tracer, the meter and the logger of the runner. */
const SCOPE = "@mark1russell7/workflow-runner";

/** The name of the span of one call of a workflow by a step. */
export const WORKFLOW_CALL_SPAN = "coeval.workflow.call";

/** The name of the histogram of the time from the call to its outcome, in seconds. The count of its points gives the rate. */
export const WORKFLOW_CALL_DURATION = "coeval.workflow.call.duration";

/** The event name of the log record of a call of a workflow that gave no value. */
export const WORKFLOW_CALL_FAILURE_EVENT = "coeval.workflow.call.failure";

/** The names of the attributes of a call of a workflow. */
export const WORKFLOW_CALL_ATTRIBUTES = {
  /** The mode of the step: `call` or `start`. */
  mode: "coeval.workflow.call.mode",
  /** The outcome, a `WorkflowCallOutcome`. */
  outcome: "coeval.workflow.call.outcome",
  /** The id of the called run. Only the span has it. */
  run: "coeval.workflow.run.id",
} as const;

/**
 * The outcome of a call of a workflow.
 * - A final status of a run: the step waited, and the called run ended with this status.
 * - `started`: the step did not wait, and the run started.
 * - `error`: the runner did not start the workflow, or the outcome was too large.
 */
export type WorkflowCallOutcome = RunStatus | "started" | "error";

/** The facts of a call of a workflow that has its outcome. */
export interface WorkflowCallFacts {
  readonly mode: "call" | "start";
  readonly outcome: WorkflowCallOutcome;
  readonly run?: string;
  /** The wall time of the call in the record, in milliseconds. */
  readonly started: number;
  /** The wall time of the outcome, in milliseconds. */
  readonly ended: number;
}

/** The histogram of each meter provider. A host or a test can replace the global provider. */
const histograms = /* @__PURE__ */ new WeakMap<MeterProvider, Histogram>();

/** This function gives the histogram of the calls from the global meter provider. */
function callDuration(): Histogram {
  const provider = metrics.getMeterProvider();
  let histogram = histograms.get(provider);
  if (histogram === undefined) {
    histogram = provider.getMeter(SCOPE).createHistogram(WORKFLOW_CALL_DURATION, {
      unit: "s",
      description: "The time from the call of a workflow by a step to the outcome of the call. The attribute of the outcome gives the errors.",
      advice: { explicitBucketBoundaries: [0.01, 0.1, 1, 10, 60, 600, 3600, 21_600, 86_400] },
    });
    histograms.set(provider, histogram);
  }
  return histogram;
}

/** This function observes one call of a workflow that has its outcome in the record. */
export function observeWorkflowCall(facts: WorkflowCallFacts): void {
  const point = { [WORKFLOW_CALL_ATTRIBUTES.mode]: facts.mode, [WORKFLOW_CALL_ATTRIBUTES.outcome]: facts.outcome };
  const ended = Math.max(facts.started, facts.ended);
  const span = trace.getTracer(SCOPE).startSpan(WORKFLOW_CALL_SPAN, {
    startTime: facts.started,
    attributes: { ...point, ...(facts.run === undefined ? {} : { [WORKFLOW_CALL_ATTRIBUTES.run]: facts.run }) },
  });
  const active = trace.setSpan(context.active(), span);
  if (facts.outcome !== "succeeded" && facts.outcome !== "started") {
    span.setStatus({ code: SpanStatusCode.ERROR });
    logs.getLogger(SCOPE).emit({
      eventName: WORKFLOW_CALL_FAILURE_EVENT,
      severityNumber: SeverityNumber.ERROR,
      severityText: "ERROR",
      body: `A call of a workflow gave no value. Its outcome is ${facts.outcome}.`,
      attributes: point,
      context: active,
    });
  }
  span.end(ended);
  callDuration().record((ended - facts.started) / 1000, point, active);
}
