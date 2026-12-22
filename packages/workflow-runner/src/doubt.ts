import { type RunEntry, endOf, isReopen } from "./record.ts";

/** One call in doubt: the record holds its start and no outcome, and its step ended as `in-doubt`. */
export interface RunDoubt {
  /** The address of the effect. An answer for `settle` names it. */
  readonly at: string;
  /** The step instance, for example `build[3fa1c2d4e5b6]/test`. */
  readonly step: string;
  /** The idempotency key of the call. */
  readonly key: string;
  /** The number of the try of the step, from 1. */
  readonly try: number;
  /** The number of the call in its try, from 1. */
  readonly call: number;
  /** The path of the procedure with dots. */
  readonly procedure: string;
  /** The inputs of the call, after the redaction of the host. */
  readonly payload: unknown;
  /** The wall time of the start of the call, in milliseconds. */
  readonly started: number;
}

/** The last state of each step instance, and the place of the transition that gave it. */
function stepStates(entries: readonly RunEntry[]): ReadonlyMap<string, { readonly state: string; readonly index: number }> {
  const states = new Map<string, { readonly state: string; readonly index: number }>();
  for (const [index, entry] of entries.entries()) if (entry.type === "transition" && entry.machine === "workflow.step") states.set(entry.instance, { state: entry.to, index });
  return states;
}

/**
 * This function gives the calls in doubt of a run that ended as `in-doubt`, in the order of their starts. A view shows
 * them to a person, and the answers go to `settle` of the runner. Another run gives an empty list.
 *
 * @param entries - The entries of the record, from its start.
 * @param needsAnswer - It tells if a call of a procedure needs an answer. A call of a procedure that removes a second call needs none. The default gives each call.
 */
export function doubtsOf(entries: readonly RunEntry[], needsAnswer: (procedure: string) => boolean = () => true): readonly RunDoubt[] {
  if (endOf(entries)?.status !== "in-doubt") return [];
  const states = stepStates(entries);
  const ended = new Set(entries.flatMap((entry) => (entry.type === "effect-end" ? [entry.at] : [])));
  const doubts = entries.flatMap((entry): readonly RunDoubt[] => {
    if (entry.type !== "effect-start" || ended.has(entry.at) || !needsAnswer(entry.procedure)) return [];
    const step = entry.at.slice(0, entry.at.indexOf("@"));
    // A stop during an earlier `settle` can leave the step in the state running before the run is open again.
    const state = states.get(step)?.state;
    if (state !== "in-doubt" && state !== "running") return [];
    return [{ at: entry.at, step, key: entry.key, try: entry.try, call: entry.call ?? 1, procedure: entry.procedure, payload: entry.payload, started: entry.time }];
  });
  // Only the last try of a step is in doubt. An open call of an earlier try had a second call after it.
  return doubts.filter((one) => !doubts.some((other) => other.step === one.step && other.try > one.try));
}

/**
 * This function gives the entries that open a run again after the answers. Each step in doubt goes on in the same try, and
 * each step that the doubt cancelled can start. The transition of the run is last: the run is open from that one entry on. A stop
 * before it leaves the run in doubt, and the next `settle` goes on from there.
 */
export function reopening(entries: readonly RunEntry[], time: number): readonly RunEntry[] {
  const first = entries[0];
  if (first?.type !== "start") return [];
  const from = entries.findLastIndex(isReopen) + 1;
  const doubt = entries.findIndex((entry, index) => index >= from && entry.type === "transition" && entry.machine === "workflow.step" && entry.to === "in-doubt");
  const steps = [...stepStates(entries)].flatMap(([instance, { state, index }]): readonly RunEntry[] => {
    if (state === "in-doubt") return [{ type: "transition", machine: "workflow.step", instance, from: state, on: "settle", to: "running", time }];
    // A step with a cancel before the doubt has another cause, for example the time limit of its job.
    if (state === "cancelled" && doubt >= 0 && index > doubt) return [{ type: "transition", machine: "workflow.step", instance, from: state, on: "settle", to: "pending", time }];
    return [];
  });
  return [...steps, { type: "transition", machine: "workflow.run", instance: first.run, from: "in-doubt", on: "settle", to: "running", time }];
}
