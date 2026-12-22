/**
 * The shared code of the telemetry of the entries `/query`, `/tune` and `/reactive`. One observed operation has a span, a point of a
 * histogram, and a log record for a thrown error. The package does not export this module, and the main entry does not
 * import it. The tracer, the meter and the logger come from the global providers of `@opentelemetry/api`.
 */

import { context, logs, metrics, SeverityNumber, SpanStatusCode, trace, type Attributes, type Histogram, type MeterProvider } from "@opentelemetry/api";

/** The name of the tracer, the meter and the logger of the package. */
export const SCOPE = "@mark1russell7/coeval";

/** The class of a thrown error, as in the semantic conventions of OpenTelemetry. */
const ERROR_TYPE = "error.type";

/** The names of one observed operation. */
export interface Observed {
  readonly span: string;
  /** The histogram of the durations, in seconds. */
  readonly duration: { readonly name: string; readonly description: string };
  /** The event name of the log record of a thrown error, and the text before the class of the error. */
  readonly failure: { readonly event: string; readonly text: string };
  /** The name of the attribute with the outcome. */
  readonly outcome: string;
  /** The attributes of each span, point and record of the operation. They have few values. */
  readonly attributes?: Attributes;
}

/** The facts of an operation that came to its end. The counts go to the span only. */
export interface ObservedFacts {
  readonly outcome: string;
  /** More attributes of the span and of the point, for example a mode. They have few values. */
  readonly attributes?: Attributes;
  readonly counts: Attributes;
}

/** The histograms of each meter provider, by their names. A host or a test can replace the global provider. */
const histograms = /* @__PURE__ */ new WeakMap<MeterProvider, Map<string, Histogram>>();

/** This function gives a histogram of durations from the global meter provider. */
function durationOf({ name, description }: Observed["duration"]): Histogram {
  const provider = metrics.getMeterProvider();
  let own = histograms.get(provider);
  if (own === undefined) {
    own = new Map();
    histograms.set(provider, own);
  }
  let histogram = own.get(name);
  if (histogram === undefined) {
    histogram = provider.getMeter(SCOPE).createHistogram(name, {
      unit: "s",
      description,
      advice: { explicitBucketBoundaries: [0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1] },
    });
    own.set(name, histogram);
  }
  return histogram;
}

/** This function gives the time in milliseconds from the clock of the host. */
export const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

/** This function gives the class of a thrown value, as `error.type` of the semantic conventions of OpenTelemetry names it. */
export const errorType = (error: unknown): string => (error instanceof Error ? error.name : "_OTHER");

/**
 * This function observes one operation: a span, a point of the histogram, and a log record for a thrown error. The point
 * and the record have the context of the span, so each one has its trace. The error goes to the caller.
 */
export function observe<T>(names: Observed, run: () => T, factsOf: (value: T) => ObservedFacts): T {
  const started = now();
  const span = trace.getTracer(SCOPE).startSpan(names.span);
  const active = trace.setSpan(context.active(), span);
  let point: Attributes = { ...names.attributes };
  try {
    // The span of an operation in the run, for example the expand of a check, is a child of this span.
    const value = context.with(active, run);
    const { outcome, attributes, counts } = factsOf(value);
    point = { ...point, [names.outcome]: outcome, ...attributes };
    span.setAttributes({ ...point, ...counts });
    return value;
  } catch (error) {
    const type = errorType(error);
    point = { ...point, [names.outcome]: "error", [ERROR_TYPE]: type };
    span.setAttributes(point);
    span.setStatus({ code: SpanStatusCode.ERROR });
    logs.getLogger(SCOPE).emit({ eventName: names.failure.event, severityNumber: SeverityNumber.ERROR, severityText: "ERROR", body: `${names.failure.text}: ${type}`, attributes: point, context: active });
    throw error;
  } finally {
    span.end();
    durationOf(names.duration).record((now() - started) / 1000, point, active);
  }
}
