/**
 * The telemetry of the entry `/reactions` (REACT.TELEMETRY). Each run has one span and one point of a histogram, and a
 * failed run also has a log record. Each kept answer adds one to a counter.
 *
 * - The tracer, the meter and the logger come from the global providers of `@opentelemetry/api`. A host starts the
 *   providers, for example with `@mark1russell7/otel-ts`. With no provider, each call does nothing.
 * - The span of a run is a child of the active span of the host, and it is active while the run starts.
 * - The data has the outcome and the code of an error. It has no name of a node, no kind and no ID of an event, no value and
 *   no reason. Thus the data of a person stays out of it.
 */

import { type Counter, type Histogram, type MeterProvider, SeverityNumber, SpanStatusCode, context, logs, metrics, trace } from "@opentelemetry/api";
import type { Result } from "./errors.ts";

/** The name of the tracer, the meter and the logger of the package. */
const SCOPE = "@mark1russell7/coeval";

/** The name of the span of one run of a reaction. */
export const REACTION_SPAN = "coeval.reaction.run";

/** The name of the histogram of the durations of the runs, in seconds. The count of its points gives the rate, and the points with `error.type` give the errors. */
export const REACTION_DURATION = "coeval.reaction.duration";

/** The name of the counter of the reactions that gave a kept answer, because the event came again. */
export const REACTION_REPEATS = "coeval.reaction.repeats";

/** The event name of the log record of a failed run. */
export const REACTION_FAILURE_EVENT = "coeval.reaction.failure";

/** The names of the attributes of the span, the points and the log record. */
export const REACTION_ATTRIBUTES = {
  /** The outcome: `done` for a value, and `error` for an error value or an exception. */
  outcome: "coeval.reaction.outcome",
  /** The code of the error value, for example `#CAP!`, or the class of an exception, as in the semantic conventions of OpenTelemetry. */
  error: "error.type",
} as const;

interface Instruments {
  readonly duration: Histogram;
  readonly repeats: Counter;
}

/** The instruments of each meter provider. A host or a test can replace the global provider. */
const instruments = /* @__PURE__ */ new WeakMap<MeterProvider, Instruments>();

/** This function gives the instruments from the global meter provider. */
function instrumentsNow(): Instruments {
  const provider = metrics.getMeterProvider();
  let found = instruments.get(provider);
  if (found === undefined) {
    const meter = provider.getMeter(SCOPE);
    found = {
      duration: meter.createHistogram(REACTION_DURATION, {
        unit: "s",
        description: "The duration of each run that an event started.",
        advice: { explicitBucketBoundaries: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10, 60] },
      }),
      repeats: meter.createCounter(REACTION_REPEATS, { unit: "{run}", description: "The reactions that gave a kept answer to an event that came again." }),
    };
    instruments.set(provider, found);
  }
  return found;
}

/** This function gives the time in milliseconds from the clock of the host. */
const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

/** This function counts one reaction that gave its kept answer. */
export function countRepeat(): void {
  instrumentsNow().repeats.add(1);
}

/**
 * This function observes one run. The run starts at once, in this call, with the span as the active span.
 *
 * @param start - This function starts the run.
 * @returns The promise of the result. An exception of the run goes to the caller.
 */
export async function observeRun(start: () => Promise<Result>): Promise<Result> {
  const started = now();
  const span = trace.getTracer(SCOPE).startSpan(REACTION_SPAN);
  const active = trace.setSpan(context.active(), span);
  let attributes: Record<string, string> = { [REACTION_ATTRIBUTES.outcome]: "done" };
  const failed = (type: string): void => {
    attributes = { [REACTION_ATTRIBUTES.outcome]: "error", [REACTION_ATTRIBUTES.error]: type };
    span.setStatus({ code: SpanStatusCode.ERROR });
    logs.getLogger(SCOPE).emit({ eventName: REACTION_FAILURE_EVENT, severityNumber: SeverityNumber.ERROR, severityText: "ERROR", body: `A run of a reaction failed: ${type}`, attributes, context: active });
  };
  try {
    const result = await context.with(active, start);
    if (!result.ok) failed(result.error.code);
    return result;
  } catch (error) {
    failed(error instanceof Error ? error.name : "_OTHER");
    throw error;
  } finally {
    span.setAttributes(attributes);
    span.end();
    instrumentsNow().duration.record((now() - started) / 1000, attributes, active);
  }
}
