import { nextFire, parseCron, type Cron } from "@mark1russell7/algebra/cron";
import type { Machine } from "@mark1russell7/coeval";
import { canonicalHash } from "@mark1russell7/rigor-generators";
import { schedulesOf, type CronHome, type WorkflowSchedule } from "@mark1russell7/workflow";
import { triggerInputs, type StartRequest } from "./engine.ts";
import type { TriggerEvent } from "./record.ts";
import { observeSchedule, observeScheduleFailure } from "./schedule-telemetry.ts";
import type { OfferAnswer } from "./service.ts";

/** One workflow that the scheduler reads for its schedules. */
export interface ScheduledWorkflow {
  /** The workflow document. */
  readonly doc: unknown;
  /** The workspace that holds the document. */
  readonly owner: string;
  /** The id of the document in the store of the host. The run gets it as the field `document`. */
  readonly document?: string;
  /**
   * The instant after which the due times count, in milliseconds: the last due time that started a run, or the time of the save.
   * A host that keeps it gets the due times of the time when no process ran. With no value, the first tick is the start.
   */
  readonly since?: number;
}

/**
 * The rule for the due times that passed with no run, for example while the host was down.
 *
 * - `newest`: only the newest due time starts a run. The data of its event has the count of the others.
 * - `all`: each due time starts a run, the oldest first.
 */
export type MissedRule = "newest" | "all";

/** The ports and the options of a scheduler. */
export interface SchedulerOptions<C = Cron> {
  /** The cron functions. The default is `parseCron` and `nextFire` of `@mark1russell7/algebra/cron`, thus a host gives no fire time. */
  readonly cron?: CronHome<C>;
  /** This function gives the workflows of the host. Each tick calls it, thus a changed document applies at the next tick. */
  readonly workflows: () => readonly ScheduledWorkflow[] | Promise<readonly ScheduledWorkflow[]>;
  /** This function takes one run, as `offer` of `runQueue` does. An answer `full` or `closed` keeps the due time for the next tick. */
  readonly offer: (request: StartRequest) => OfferAnswer | Promise<OfferAnswer>;
  /** The rule for missed due times. The default is `newest`. */
  readonly missed?: MissedRule;
  /** The longest time back for a missed due time, in milliseconds. The default is 7 days. */
  readonly lookback?: number;
  /** The wall time in milliseconds. The default is `Date.now`. */
  readonly wall?: () => number;
  /** The machine that reads the inputs of a trigger. The default is the machine of the runner. */
  readonly machine?: Machine;
}

/** The counts of one tick. */
export interface TickReport {
  /** The runs that the port took. */
  readonly accepted: readonly string[];
  /** The runs that the port had already. */
  readonly duplicate: readonly string[];
  /** The count of the due times that wait for the next tick. */
  readonly deferred: number;
  /** The schedules and the due times that start no run, with the reason. */
  readonly problems: readonly { readonly owner: string; readonly trigger: string; readonly why: string }[];
}

/** The scheduler of the runner. */
export interface Scheduler {
  /** This function offers the run of each due time that came. A tick that comes while another tick runs gives the same promise. */
  readonly tick: () => Promise<TickReport>;
  /** This function is one round of `loop` of `@mark1russell7/service/loop`. It rejects when a port rejects. */
  readonly round: () => Promise<void>;
  /** This function gives the next due time of all the schedules of the last tick, or `undefined`. */
  readonly next: () => number | undefined;
}

/** The longest time back for a missed due time: 7 days. */
export const SCHEDULE_LOOKBACK: number = 7 * 86_400_000;

/** The home of the cron functions. It knows the names of the fields, the macros and the rules of a clock change. */
const CRON_HOME: CronHome<Cron> = { parseCron, nextFire };

/** This function gives the event of a due time. Its id makes the run id, thus one due time of one trigger has one run. */
export function scheduleEvent(schedule: WorkflowSchedule, due: number, missed: number): TriggerEvent {
  const at = new Date(due).toISOString();
  return { kind: "schedule", id: `${schedule.trigger.id}@${at}`, data: { due: at, cron: schedule.text, zone: schedule.zone, missed } };
}

/**
 * This function makes the scheduler of a runner. It offers the run of each due time at least one time. A second offer has the
 * run id of the first, thus each due time has exactly one run.
 *
 * - The scheduler keeps a mark for each schedule: the last due time that the port took. A due time after the mark is due.
 * - The mark moves only after the port took the run. A full queue thus loses no due time.
 * - The marks are in memory. After a restart, the field `since` of the host gives the start.
 * - A schedule with an error starts no run and does not stop the other schedules.
 *
 * @param options - The ports and the options.
 */
export function scheduler<C = Cron>(options: SchedulerOptions<C>): Scheduler {
  // Without the port, no value has the type C of the host, thus the parsed lines of the home take its place.
  const cron = options.cron ?? (CRON_HOME as unknown as CronHome<C>);
  const wall = options.wall ?? Date.now;
  const lookback = options.lookback ?? SCHEDULE_LOOKBACK;
  if (!(lookback > 0)) throw new RangeError("The lookback of a scheduler must be more than 0 milliseconds.");
  const rule = options.missed ?? "newest";
  const given = options.machine === undefined ? {} : { machine: options.machine };
  /** The last due time that the port took, by schedule. */
  let marks = new Map<string, number>();
  /** The schedules with an error that the log has already. A bad cron line gives one record, not one for each tick. */
  let told = new Set<string>();
  let upcoming: number | undefined;
  let running: Promise<TickReport> | undefined;

  /** This function gives the due times after `mark` up to `now`, in order. */
  function dueTimes(schedule: WorkflowSchedule<C>, mark: number, now: number): number[] {
    const times: number[] = [];
    let at = Math.max(mark, now - lookback);
    for (;;) {
      const next = cron.nextFire(schedule.cron, at, { zone: schedule.zone });
      if (next === undefined || !(next > at)) return times;
      if (next > now) {
        upcoming = Math.min(upcoming ?? next, next);
        return times;
      }
      times.push(next);
      at = next;
    }
  }

  async function once(): Promise<TickReport> {
    const now = wall();
    const workflows = await options.workflows();
    const accepted: string[] = [];
    const duplicate: string[] = [];
    const problems: { owner: string; trigger: string; why: string }[] = [];
    let deferred = 0;
    upcoming = undefined;
    const nextMarks = new Map<string, number>();
    const nextTold = new Set<string>();
    for (const workflow of workflows) {
      const { doc, owner, document } = workflow;
      const read = schedulesOf(doc, cron);
      // The document has no id: its hash names it, thus a changed document starts again from `since`.
      const name = read.schedules.length + read.problems.length === 0 ? "" : (document ?? canonicalHash(doc));
      for (const { trigger, why } of read.problems) {
        problems.push({ owner, trigger: trigger.id, why });
        const key = JSON.stringify([owner, name, trigger.id, why]);
        nextTold.add(key);
        if (!told.has(key)) observeScheduleFailure(`A schedule starts no run. ${why}`, "refused");
      }
      for (const schedule of read.schedules) {
        const key = JSON.stringify([owner, name, schedule.trigger.id, schedule.text, schedule.zone]);
        // The first tick with no `since` takes a due time of this instant, and none before it.
        let mark = marks.get(key) ?? workflow.since ?? now - 1;
        const due = dueTimes(schedule, mark, now);
        const plan = rule === "all" ? due.map((at) => ({ at, missed: 0 })) : due.slice(-1).map((at) => ({ at, missed: due.length - 1 }));
        for (const { at, missed } of plan) {
          const event = scheduleEvent(schedule, at, missed);
          const outcome = await observeSchedule({ at, now, zone: schedule.zone, missed }, async () => {
            const inputs = await triggerInputs(doc, schedule.trigger.id, event, given);
            if (!inputs.ok) {
              problems.push({ owner, trigger: schedule.trigger.id, why: inputs.why });
              return { outcome: "error" as const, why: inputs.why };
            }
            const answer = await options.offer({ doc, owner, trigger: event, inputs: inputs.inputs, ...(document === undefined ? {} : { document }) });
            if (answer.accepted) accepted.push(answer.run);
            else if (answer.why === "duplicate") duplicate.push(answer.run);
            else return { outcome: "deferred" as const, run: answer.run };
            return { outcome: answer.accepted ? ("accepted" as const) : ("duplicate" as const), run: answer.run };
          });
          if (outcome === "deferred") {
            deferred += 1;
            break;
          }
          mark = at;
        }
        nextMarks.set(key, mark);
        // A throw of a port in a later schedule keeps this mark.
        marks.set(key, mark);
      }
    }
    // Only the schedules of this tick stay, thus a removed workflow leaves no mark.
    marks = nextMarks;
    told = nextTold;
    return { accepted, duplicate, deferred, problems };
  }

  const tick = (): Promise<TickReport> =>
    (running ??= once().finally(() => {
      running = undefined;
    }));
  return {
    tick,
    round: async () => {
      await tick();
    },
    next: () => upcoming,
  };
}
