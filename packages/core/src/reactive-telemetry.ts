/**
 * The telemetry of the entry `/reactive`: one span, one point of a histogram and, for a fault, one log record for each demand with work.
 *
 * - A demand of a clean node does no work, thus it has no span and no point.
 * - The span has the strategy, the outcome and the counts of the work. It has no name of a node, no value and no message of an error.
 * - This module registers nothing. With no provider of the host, each call does nothing.
 */

import { type Attributes, type Histogram, type MeterProvider, SeverityNumber, SpanStatusCode, context, logs, metrics, trace } from "@opentelemetry/api";
import { SCOPE, errorType, now } from "./telemetry.ts";

/** The strategy of a reactive schedule: marks and a demand, or a push by height. */
export type ReactiveStrategy = "push-pull" | "push-height";

/** The operations with telemetry. The name of the span of each one is `coeval.schedule.<operation>`. */
export type ReactiveOperation = "read" | "flush";

/** The names of the attributes of the spans, the points and the log records. */
export const SCHEDULE_ATTRIBUTES = {
  /** The strategy, a `ReactiveStrategy`. */
  strategy: "coeval.schedule.strategy",
  /** The operation, a `ReactiveOperation`. */
  operation: "coeval.schedule.operation",
  /** The outcome: `done`, or `error` when the code of the host or of the library threw. */
  outcome: "coeval.schedule.outcome",
  /** The count of the evaluations of the operation. */
  evaluations: "coeval.schedule.evaluations",
  /** The count of the nodes that kept their result without an evaluation: the early cutoff. */
  reuses: "coeval.schedule.reuses",
  /** The class of a thrown error, as in the semantic conventions of OpenTelemetry. */
  error: "error.type",
} as const;

/** The name of the histogram of the durations of the operations, in seconds. The count of its points gives the rate. */
export const SCHEDULE_DURATION = "coeval.schedule.duration";

/** The event name of the log record of an operation that threw. */
export const SCHEDULE_FAILURE_EVENT = "coeval.schedule.failure";

/** The event name of the log record of an operation in which an evaluation used the whole stack of the host. */
export const SCHEDULE_OVERFLOW_EVENT = "coeval.schedule.overflow";

/** The histogram of each meter provider. A host or a test can replace the global provider. */
const histograms = /* @__PURE__ */ new WeakMap<MeterProvider, Histogram>();

/** This function gives the histogram of the durations from the global meter provider. */
function duration(): Histogram {
  const provider = metrics.getMeterProvider();
  let histogram = histograms.get(provider);
  if (histogram === undefined) {
    histogram = provider.getMeter(SCOPE).createHistogram(SCHEDULE_DURATION, {
      unit: "s",
      description: "The duration of each operation of a reactive schedule that had work. The points with error.type give the errors.",
      advice: { explicitBucketBoundaries: [0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1] },
    });
    histograms.set(provider, histogram);
  }
  return histogram;
}

/** The work of a schedule at one time. The telemetry reports the difference between two times. */
interface Work {
  readonly evaluations: number;
  readonly reuses: number;
  readonly overflows: number;
}

/**
 * This function observes one operation of a reactive schedule. The points and the records have the context of the span,
 * so each one has its trace. An error goes to the caller.
 */
export function observeSchedule<T>(strategy: ReactiveStrategy, operation: ReactiveOperation, work: () => Work, run: () => T): T {
  const started = now();
  const before = work();
  const span = trace.getTracer(SCOPE).startSpan(`coeval.schedule.${operation}`);
  const active = trace.setSpan(context.active(), span);
  let point: Attributes = { [SCHEDULE_ATTRIBUTES.strategy]: strategy, [SCHEDULE_ATTRIBUTES.operation]: operation, [SCHEDULE_ATTRIBUTES.outcome]: "done" };
  try {
    return context.with(active, run);
  } catch (error) {
    const type = errorType(error);
    point = { ...point, [SCHEDULE_ATTRIBUTES.outcome]: "error", [SCHEDULE_ATTRIBUTES.error]: type };
    span.setStatus({ code: SpanStatusCode.ERROR });
    logs.getLogger(SCOPE).emit({
      eventName: SCHEDULE_FAILURE_EVENT,
      severityNumber: SeverityNumber.ERROR,
      severityText: "ERROR",
      body: `The operation ${operation} of a schedule failed: ${type}`,
      attributes: point,
      context: active,
    });
    throw error;
  } finally {
    const after = work();
    if (after.overflows > before.overflows) {
      logs.getLogger(SCOPE).emit({
        eventName: SCHEDULE_OVERFLOW_EVENT,
        severityNumber: SeverityNumber.WARN,
        severityText: "WARN",
        body: `An evaluation in the operation ${operation} of a schedule used the whole stack of the host.`,
        attributes: point,
        context: active,
      });
    }
    span.setAttributes({
      ...point,
      [SCHEDULE_ATTRIBUTES.evaluations]: after.evaluations - before.evaluations,
      [SCHEDULE_ATTRIBUTES.reuses]: after.reuses - before.reuses,
    });
    span.end();
    duration().record((now() - started) / 1000, point, active);
  }
}
