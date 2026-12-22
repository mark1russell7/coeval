/**
 * The telemetry of the leases. Each event of a lease that a host looks for gives one point of a counter and one event on a span.
 * That span is the span of the run, or the span of `close`. The attribute names the kind of the event only.
 */

import { countTo } from "./counter.ts";
import type { WorkflowSpan } from "./telemetry.ts";

/** The name of the counter of the events of the leases, and the name of the event on the span. */
export const LEASE_EVENTS = "coeval.workflow.lease.events";

/** The names of the attributes of an event of a lease. */
export const LEASE_ATTRIBUTES = {
  /** The kind of the event, a `LeaseEvent`. */
  event: "coeval.workflow.lease.event",
} as const;

/**
 * The kind of an event of a lease.
 *
 * - `moved`: another runner took the run of this runner.
 * - `landed`: the store wrote an entry, and its reply failed. The runner found the entry in the record and went on.
 * - `released`: `close` released the lease of a run.
 * - `kept`: `close` kept the lease of a run, because a call still ran at the end of its time.
 * - `again`: a recovery tried a run again at the end of its lease or of its wait.
 */
export type LeaseEvent = "moved" | "landed" | "released" | "kept" | "again";

const count = /* @__PURE__ */ countTo({ name: LEASE_EVENTS, unit: "{event}", description: "The events of the leases of the runs, by their kind." });

/** This function observes one event of a lease. */
export function observeLease(event: LeaseEvent, span?: WorkflowSpan): void {
  const point = { [LEASE_ATTRIBUTES.event]: event };
  count(point);
  span?.event(LEASE_EVENTS, point);
}
