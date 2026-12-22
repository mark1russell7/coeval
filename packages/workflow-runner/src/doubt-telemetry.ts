/**
 * The telemetry of the answers about calls in doubt. Each question to the `reconcile` port and each answer to `settle` gives one
 * point of a counter and one event on a span. That span is the span of the step, or the span of `settle`.
 *
 * - The attributes name the kind of the answer and its moment only. No signal has an id of a call, an input or the text of an answer.
 */

import { countTo } from "./counter.ts";
import type { WorkflowSpan } from "./telemetry.ts";

/** The name of the counter of the answers about calls in doubt, and the name of the event on the span. */
export const RECONCILE_ANSWERS = "coeval.workflow.reconcile.answers";

/** The names of the attributes of an answer about a call in doubt. */
export const RECONCILE_ATTRIBUTES = {
  /** The kind of the answer, a `ReconcileKind`. */
  answer: "coeval.workflow.reconcile.answer",
  /** The moment of the question, a `ReconcileMoment`. */
  moment: "coeval.workflow.reconcile.moment",
} as const;

/** The kind of one answer. `error`: the port threw. `none`: the port gave no answer in its time. `invalid`: the answer has a wrong shape. */
export type ReconcileKind = "happened" | "not-happened" | "running" | "unknown" | "error" | "none" | "invalid";

/** The moment of a question. `resume`: a resume found the call. `limit`: the time limit of the step ended. `settle`: the host called `settle`. */
export type ReconcileMoment = "resume" | "limit" | "settle";

const count = /* @__PURE__ */ countTo({ name: RECONCILE_ANSWERS, unit: "{answer}", description: "The answers about calls in doubt, by the kind of the answer and the moment of the question." });

/** This function observes one answer about a call in doubt. `span` is the span of the step or of `settle`. */
export function observeReconcile(answer: ReconcileKind, moment: ReconcileMoment, span: WorkflowSpan | undefined): void {
  const point = { [RECONCILE_ATTRIBUTES.answer]: answer, [RECONCILE_ATTRIBUTES.moment]: moment };
  count(point);
  span?.event(RECONCILE_ANSWERS, point);
}
