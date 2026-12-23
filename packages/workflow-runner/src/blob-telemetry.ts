/**
 * The telemetry of the sweep of the blobs. Each sweep gives one span and one point of a histogram.
 *
 * - The tracer, the meter and the logger come from the global providers of `@opentelemetry/api`. This module registers nothing.
 * - The signals have counts only. No signal has a run id, the id of a blob or a value.
 */

import { SeverityNumber, SpanStatusCode, context, logs, metrics, trace, type Context, type Counter, type Histogram, type MeterProvider } from "@opentelemetry/api";

/** The name of the tracer, the meter and the logger of the runner. */
const SCOPE = "@mark1russell7/workflow-runner";

/** The name of the span of one sweep. */
export const BLOB_SWEEP_SPAN = "coeval.workflow.blobs.sweep";

/** The names of the metrics of the sweep. */
export const BLOB_SWEEP_METRICS = {
  /** The histogram of the time of a sweep, in seconds. The attribute of the outcome gives the errors. */
  duration: "coeval.workflow.blobs.sweep.duration",
  /** The counter of the blobs that the sweeps removed. */
  removed: "coeval.workflow.blobs.removed",
} as const;

/** The event name of the log record of a sweep with an error, or with blobs that are missing. */
export const BLOB_SWEEP_FAILURE_EVENT = "coeval.workflow.blobs.sweep.failure";

/** The names of the attributes of the sweep. */
export const BLOB_SWEEP_ATTRIBUTES = {
  /** The outcome: `ok`, `missing` or `error`. */
  outcome: "coeval.workflow.blobs.sweep.outcome",
  /** The count of the blobs in the store. Only the span has the counts. */
  blobs: "coeval.workflow.blobs.count",
  /** The count of the blobs that no record names and that stay for the grace time. */
  waiting: "coeval.workflow.blobs.waiting_count",
  /** The count of the removed blobs. */
  removed: "coeval.workflow.blobs.removed_count",
  /** The count of the bytes of the removed blobs. */
  bytes: "coeval.workflow.blobs.removed_bytes",
  /** The count of the blobs that the sweep put back. */
  restored: "coeval.workflow.blobs.restored_count",
  /** The count of the blobs that a record names and the store does not have. */
  missing: "coeval.workflow.blobs.missing_count",
} as const;

/** The outcome of one sweep. `missing` tells that a record names a blob that the store does not have. */
export type BlobSweepOutcome = "ok" | "missing" | "error";

/** The part of the report of a sweep that the telemetry reads. */
interface SweepFacts {
  readonly state: { readonly orphans: Readonly<Record<string, number>> };
  readonly blobs: number;
  readonly bytes: number;
  readonly removed: readonly string[];
  readonly restored: readonly string[];
  readonly missing: readonly string[];
}

interface Instruments {
  readonly duration: Histogram;
  readonly removed: Counter;
}

/** The instruments of each meter provider. A host or a test can replace the global provider. */
const made = /* @__PURE__ */ new WeakMap<MeterProvider, Instruments>();

/** This function gives the instruments of the sweep from the global meter provider. */
function instruments(): Instruments {
  const provider = metrics.getMeterProvider();
  let found = made.get(provider);
  if (found === undefined) {
    const meter = provider.getMeter(SCOPE);
    found = {
      duration: meter.createHistogram(BLOB_SWEEP_METRICS.duration, {
        unit: "s",
        description: "The time of one sweep of the blobs that no run record names. The attribute of the outcome gives the errors.",
        advice: { explicitBucketBoundaries: [0.01, 0.1, 1, 10, 60, 600, 3600] },
      }),
      removed: meter.createCounter(BLOB_SWEEP_METRICS.removed, { unit: "{blob}", description: "The blobs that the sweeps removed." }),
    };
    made.set(provider, found);
  }
  return found;
}

function failure(body: string, outcome: BlobSweepOutcome, active: Context): void {
  logs.getLogger(SCOPE).emit({
    eventName: BLOB_SWEEP_FAILURE_EVENT,
    severityNumber: SeverityNumber.ERROR,
    severityText: "ERROR",
    body,
    attributes: { [BLOB_SWEEP_ATTRIBUTES.outcome]: outcome },
    context: active,
  });
}

/** This function does the work of one sweep in its span, and observes the report. An error of `work` goes to the caller. */
export async function observeBlobSweep<Report extends SweepFacts>(work: () => Promise<Report>): Promise<Report> {
  const begun = performance.now();
  const span = trace.getTracer(SCOPE).startSpan(BLOB_SWEEP_SPAN);
  const active = trace.setSpan(context.active(), span);
  let outcome: BlobSweepOutcome = "error";
  try {
    const report = await context.with(active, work);
    outcome = report.missing.length > 0 ? "missing" : "ok";
    span.setAttributes({
      [BLOB_SWEEP_ATTRIBUTES.blobs]: report.blobs,
      [BLOB_SWEEP_ATTRIBUTES.waiting]: Object.keys(report.state.orphans).length,
      [BLOB_SWEEP_ATTRIBUTES.removed]: report.removed.length,
      [BLOB_SWEEP_ATTRIBUTES.bytes]: report.bytes,
      [BLOB_SWEEP_ATTRIBUTES.restored]: report.restored.length,
      [BLOB_SWEEP_ATTRIBUTES.missing]: report.missing.length,
    });
    if (report.removed.length > 0) instruments().removed.add(report.removed.length, {}, active);
    if (outcome === "missing") failure(`The blob store does not have ${String(report.missing.length)} blobs that the run records name.`, outcome, active);
    return report;
  } catch (error) {
    // The text of the error is not in a signal: it can have a key of the store.
    failure("A sweep of the blobs of the run records stopped with an error.", "error", active);
    throw error;
  } finally {
    const point = { [BLOB_SWEEP_ATTRIBUTES.outcome]: outcome };
    span.setAttributes(point);
    if (outcome !== "ok") span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
    instruments().duration.record((performance.now() - begun) / 1000, point, active);
  }
}
