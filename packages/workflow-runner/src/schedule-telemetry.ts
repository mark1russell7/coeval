/**
 * The telemetry of the scheduler. Each due time that the scheduler offers gives one span and one point of a histogram.
 *
 * - The tracer, the meter and the logger come from the global providers of `@opentelemetry/api`. This module registers nothing.
 * - A tick with no due time gives no signal, thus an idle host makes no noise.
 * - The run id is on the span only. No signal has the name of a workspace, an input or the text of a document.
 */

import { SeverityNumber, SpanStatusCode, context, logs, metrics, trace, type Context, type Counter, type Histogram, type MeterProvider } from "@opentelemetry/api";

/** The name of the tracer, the meter and the logger of the runner. */
const SCOPE = "@mark1russell7/workflow-runner";

/** The name of the span of one due time of a schedule. */
export const SCHEDULE_SPAN = "coeval.workflow.schedule";

/** The names of the metrics of the scheduler. */
export const SCHEDULE_METRICS = {
  /** The histogram of the time from the due time to the offer, in seconds. The count of its points gives the rate. */
  lateness: "coeval.workflow.schedule.lateness",
  /** The counter of the due times that the rule for missed due times skips. */
  missed: "coeval.workflow.schedule.missed",
} as const;

/** The event name of the log record of a schedule or a due time that starts no run. */
export const SCHEDULE_FAILURE_EVENT = "coeval.workflow.schedule.failure";

/** The names of the attributes of the scheduler. */
export const SCHEDULE_ATTRIBUTES = {
  /** The outcome, a `ScheduleOutcome`. */
  outcome: "coeval.workflow.schedule.outcome",
  /** The due time as an ISO 8601 text. Only the span has it. */
  due: "coeval.workflow.schedule.due",
  /** The time zone of the schedule. Only the span has it. */
  zone: "coeval.workflow.schedule.zone",
  /** The count of the due times before this one that started no run. Only the span has it. */
  missed: "coeval.workflow.schedule.missed_count",
  /** The id of the run. Only the span has it. */
  run: "coeval.workflow.run.id",
} as const;

/**
 * The outcome of one due time.
 *
 * - `accepted`: the port took the run. `duplicate`: the port has the run already.
 * - `deferred`: the port took nothing, and the next tick offers the due time again.
 * - `error`: the inputs of the trigger have an error, thus the due time starts no run.
 */
export type ScheduleOutcome = "accepted" | "duplicate" | "deferred" | "error";

/** The facts of one due time that the scheduler handled. */
export interface ScheduleFacts {
  readonly outcome: ScheduleOutcome;
  readonly due: number;
  readonly now: number;
  readonly zone: string;
  readonly missed: number;
  readonly run?: string | undefined;
}

interface Instruments {
  readonly lateness: Histogram;
  readonly missed: Counter;
}

/** The instruments of each meter provider. A host or a test can replace the global provider. */
const made = /* @__PURE__ */ new WeakMap<MeterProvider, Instruments>();

/** This function gives the instruments of the scheduler from the global meter provider. */
function instruments(): Instruments {
  const provider = metrics.getMeterProvider();
  let found = made.get(provider);
  if (found === undefined) {
    const meter = provider.getMeter(SCOPE);
    found = {
      lateness: meter.createHistogram(SCHEDULE_METRICS.lateness, {
        unit: "s",
        description: "The time from the due time of a schedule to the offer of its run. The attribute of the outcome gives the errors.",
        advice: { explicitBucketBoundaries: [1, 5, 15, 30, 60, 300, 3600, 21_600, 86_400] },
      }),
      missed: meter.createCounter(SCHEDULE_METRICS.missed, { unit: "{time}", description: "The due times that the rule for missed due times skips." }),
    };
    made.set(provider, found);
  }
  return found;
}

/** This function gives a log record of a schedule or a due time that starts no run. The text has no input and no name of a workspace. */
export function observeScheduleFailure(body: string, outcome: "refused" | "error", active: Context = context.active()): void {
  logs.getLogger(SCOPE).emit({
    eventName: SCHEDULE_FAILURE_EVENT,
    severityNumber: SeverityNumber.ERROR,
    severityText: "ERROR",
    body,
    attributes: { [SCHEDULE_ATTRIBUTES.outcome]: outcome },
    context: active,
  });
}

/** This function does the work of one due time in its span, and observes the outcome. An error of `work` goes to the caller. */
export async function observeSchedule(due: { readonly at: number; readonly now: number; readonly zone: string; readonly missed: number }, work: () => Promise<{ readonly outcome: ScheduleOutcome; readonly run?: string; readonly why?: string }>): Promise<ScheduleOutcome> {
  const span = trace.getTracer(SCOPE).startSpan(SCHEDULE_SPAN, {
    attributes: { [SCHEDULE_ATTRIBUTES.due]: new Date(due.at).toISOString(), [SCHEDULE_ATTRIBUTES.zone]: due.zone, [SCHEDULE_ATTRIBUTES.missed]: due.missed },
  });
  const active = trace.setSpan(context.active(), span);
  let outcome: ScheduleOutcome = "error";
  try {
    const done = await context.with(active, work);
    outcome = done.outcome;
    if (done.run !== undefined) span.setAttribute(SCHEDULE_ATTRIBUTES.run, done.run);
    if (outcome === "error") observeScheduleFailure(done.why ?? "A due time of a schedule started no run.", "error", active);
    return outcome;
  } finally {
    const point = { [SCHEDULE_ATTRIBUTES.outcome]: outcome };
    span.setAttributes(point);
    if (outcome === "error") span.setStatus({ code: SpanStatusCode.ERROR });
    span.end();
    instruments().lateness.record(Math.max(0, due.now - due.at) / 1000, point, active);
    // A due time that comes again keeps its missed times, thus only its last offer counts them.
    if (due.missed > 0 && outcome !== "deferred") instruments().missed.add(due.missed);
  }
}
