/**
 * The telemetry of the entry `/tune`. Each change of a plan to its faster plan has one span and one point of a histogram.
 * A thrown error also has a log record. An evaluation has no signal of its own, because it can take less time than a span.
 * The signals have counts only, and no name, no value and no place of a document. Thus the data of a person stays out of them.
 */

import { observe } from "./telemetry.ts";

/** The name of the span of one change to a faster plan. */
export const TUNE_SPAN = "coeval.tune";

/** The name of the histogram of the durations of the changes, in seconds. The count of its points gives the rate. */
export const TUNE_DURATION = "coeval.tune.duration";

/** The event name of the log record of a change that threw. */
export const TUNE_FAILURE_EVENT = "coeval.tune.failure";

/** The names of the attributes. */
export const TUNE_ATTRIBUTES = {
  /** The outcome, a `TuneOutcome`. */
  outcome: "coeval.tune.outcome",
  /** The count of the evaluations with counters. */
  evaluations: "coeval.tune.evaluations",
  /** The count of the parts of the document. */
  parts: "coeval.tune.parts",
  /** The count of the parts where hot code starts. */
  hot: "coeval.tune.hot",
  /** The count of the names that the faster plan has as fixed names. */
  fixed: "coeval.tune.fixed",
  /** The count of the regions of generated code in the faster plan. */
  regions: "coeval.tune.regions",
} as const;

/** The outcome: the plan has fixed names, it only lost its counters, or the change threw. */
export type TuneOutcome = "fixed" | "plain" | "error";

/** The counts of a change. */
interface TuneFacts {
  readonly evaluations: number;
  readonly parts: number;
  readonly hot: number;
  readonly fixed: number;
  readonly regions: number;
}

/** This function observes one change of a plan to its faster plan. */
export function observeTune(run: () => void, factsOf: () => TuneFacts): void {
  const names = {
    span: TUNE_SPAN,
    duration: { name: TUNE_DURATION, description: "The duration of each change of a plan to its faster plan. The points with error.type give the errors." },
    failure: { event: TUNE_FAILURE_EVENT, text: "The change of a plan to its faster plan failed" },
    outcome: TUNE_ATTRIBUTES.outcome,
  };
  observe(names, run, () => {
    const { evaluations, parts, hot, fixed, regions } = factsOf();
    const outcome: TuneOutcome = fixed > 0 ? "fixed" : "plain";
    return { outcome, counts: { [TUNE_ATTRIBUTES.evaluations]: evaluations, [TUNE_ATTRIBUTES.parts]: parts, [TUNE_ATTRIBUTES.hot]: hot, [TUNE_ATTRIBUTES.fixed]: fixed, [TUNE_ATTRIBUTES.regions]: regions } };
  });
}
