import { triggersOf, type WorkflowTrigger } from "./check.ts";

/** The time zone of a schedule with no field `zone`. */
export const SCHEDULE_ZONE = "UTC";

/** The answer of the cron reader of a host: the schedule, or the reason that the text is not a cron line. */
export type CronRead<C> = { readonly ok: true; readonly cron: C } | { readonly ok: false; readonly why: string };

/**
 * The cron functions of a host. The module `@mark1russell7/algebra/cron` fits this type as it is. This package parses no
 * cron line, thus the rules of a clock change stay in one home.
 *
 * @typeParam C - The parsed schedule. This package gives it back to `nextFire` and does not read it.
 */
export interface CronHome<C = unknown> {
  /** This function reads a cron line. It does not throw. */
  readonly parseCron: (text: string) => CronRead<C>;
  /** This function gives the first fire time after an instant, in milliseconds, or `undefined` when there is none. */
  readonly nextFire: (cron: C, after: number, options?: { readonly zone?: string | undefined }) => number | undefined;
}

/** One schedule trigger of a workflow, with its parsed cron line. */
export interface WorkflowSchedule<C = unknown> {
  readonly trigger: WorkflowTrigger;
  /** The cron line as the document has it. */
  readonly text: string;
  readonly zone: string;
  readonly cron: C;
}

/** One schedule trigger that the clock cannot start, with the reason. */
export interface ScheduleProblem {
  readonly trigger: WorkflowTrigger;
  readonly why: string;
}

/** The next fire times of a cron line, or the reason that there is none. */
export type NextFires = { readonly ok: true; readonly times: readonly number[] } | { readonly ok: false; readonly why: string };

/** This function tells if the platform knows a time zone by its IANA name. */
function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** This function gives the time zone of a value: the text without its outer spaces, or `UTC` for an empty or absent value. */
function zoneOf(value: unknown): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : SCHEDULE_ZONE;
}

/**
 * This function gives the next fire times of a cron line. A builder shows them below the line, thus a person sees when
 * the workflow starts. It does not throw.
 *
 * @param home - The cron functions of the host.
 * @param text - The cron line, for example `0 6 * * 1`.
 * @param zone - The IANA name of the time zone. An empty or absent zone is `UTC`.
 * @param after - The instant before the first time, in milliseconds.
 * @param count - The most times.
 */
export function nextFires<C>(home: CronHome<C>, text: string, zone: string | undefined, after: number, count: number): NextFires {
  const place = zoneOf(zone);
  if (!knownZone(place)) return { ok: false, why: `The time zone ${JSON.stringify(place)} is not known. Use an IANA name, for example Europe/Zurich.` };
  const read = home.parseCron(text);
  if (!read.ok) return read;
  const times: number[] = [];
  let at = after;
  while (times.length < count) {
    const next = home.nextFire(read.cron, at, { zone: place });
    // A home that gives no later time ends the list. Else a wrong home makes a loop with no end.
    if (next === undefined || !(next > at)) break;
    times.push(next);
    at = next;
  }
  return times.length === 0 && count > 0 ? { ok: false, why: "No date matches this cron line." } : { ok: true, times };
}

/**
 * This function gives the schedule triggers of a workflow document, with their parsed cron lines. A trigger with a bad
 * line, an unknown zone or no date goes to `problems`, thus one bad schedule does not stop the others.
 */
export function schedulesOf<C>(doc: unknown, home: CronHome<C>): { readonly schedules: readonly WorkflowSchedule<C>[]; readonly problems: readonly ScheduleProblem[] } {
  const schedules: WorkflowSchedule<C>[] = [];
  const problems: ScheduleProblem[] = [];
  for (const trigger of triggersOf(doc)) {
    if (trigger.kind !== "trigger.schedule") continue;
    const text = trigger.data["cron"];
    if (typeof text !== "string") {
      problems.push({ trigger, why: "The schedule has no cron line." });
      continue;
    }
    const zone = zoneOf(trigger.data["zone"]);
    const read = home.parseCron(text);
    if (!read.ok) problems.push({ trigger, why: read.why });
    else if (!knownZone(zone)) problems.push({ trigger, why: `The time zone ${JSON.stringify(zone)} is not known.` });
    else schedules.push({ trigger, text, zone, cron: read.cron });
  }
  return { schedules, problems };
}
