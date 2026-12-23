import { Channel } from "@mark1russell7/service/channel";
import type { RunResult, StartRequest, WorkflowRunner } from "./engine.ts";

export { type MissedRule, SCHEDULE_LOOKBACK, type ScheduledWorkflow, type Scheduler, type SchedulerOptions, type TickReport, scheduleEvent, scheduler } from "./schedule.ts";
export { SCHEDULE_ATTRIBUTES, SCHEDULE_FAILURE_EVENT, SCHEDULE_METRICS, SCHEDULE_SPAN, type ScheduleOutcome } from "./schedule-telemetry.ts";

/** The answer of a queue to an offer. */
export type OfferAnswer = { readonly accepted: true; readonly run: string } | { readonly accepted: false; readonly run: string; readonly why: "duplicate" | "full" | "closed" };

/** A queue of runs. The host gives `next` to the `iteration` of a worker loop of `@mark1russell7/service`. */
export interface RunQueue {
  /** This function offers a request. A full queue refuses it at once: the caller keeps the event and offers it again later. */
  readonly offer: (request: StartRequest) => OfferAnswer;
  /** This function waits for one request, and runs it. It rejects when the queue is closed and empty. */
  readonly next: () => Promise<RunResult>;
  /** This function closes the queue. The requests in it stay, and `next` takes them. */
  readonly close: () => void;
  /** The count of the requests that wait. */
  readonly size: () => number;
}

/**
 * This function makes a queue of runs with a bound. The same event gives the same run id, thus a second offer of a run
 * that waits or runs is a duplicate. The store removes a duplicate after the end: `start` gives the recorded end.
 *
 * @param runner - The runner.
 * @param capacity - The most requests that wait.
 * @returns The queue.
 */
export function runQueue(runner: WorkflowRunner, capacity: number): RunQueue {
  if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("The capacity of a run queue must be a whole number of 1 or more.");
  const channel = new Channel<StartRequest>(capacity);
  const live = new Set<string>();
  return {
    offer(request) {
      const run = runner.runIdOf(request);
      if (channel.isClosed) return { accepted: false, run, why: "closed" };
      if (live.has(run)) return { accepted: false, run, why: "duplicate" };
      if (!channel.trySend(request)) return { accepted: false, run, why: "full" };
      live.add(run);
      return { accepted: true, run };
    },
    async next() {
      const request = await channel.receive();
      const run = runner.runIdOf(request);
      try {
        return await runner.start(request);
      } finally {
        live.delete(run);
      }
    },
    close: () => {
      channel.close();
    },
    size: () => channel.size,
  };
}
