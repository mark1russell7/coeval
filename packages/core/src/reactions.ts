import type { Thing } from "./deref.ts";
import type { Result } from "./errors.ts";
import type { Perform, StopSignal } from "./evaluate.ts";
import type { NodeRunOptions } from "./schedule.ts";
import { countRepeat, observeRun } from "./reactions-telemetry.ts";

/*
 * The reaction kit (L3, D288). A schedule never starts a run (SCHED.RUN). The kit connects the events of a host to the
 * runs: an event starts one run of the document of each node that reacts to its kind. A change of data starts no run
 * and repeats no run. An event that comes again gets the kept answers.
 */

export { REACTION_ATTRIBUTES, REACTION_DURATION, REACTION_FAILURE_EVENT, REACTION_REPEATS, REACTION_SPAN } from "./reactions-telemetry.ts";
export {
  type AgreeReactionsOptions,
  type ReactionAgreement,
  type ReactionAgreementCounts,
  type ReactionEngine,
  type ReactionEngineFactory,
  type ReactionEngineStart,
  agreeReactions,
} from "./reactions-meaning.ts";

/** One event of the host. The whole event is the root `event` of each run that it starts (REACT.EVENT). */
export interface ReactionEvent {
  /** The kind of the event, for example `order.saved`. The kit compares it with the field `on` of each reaction. */
  readonly kind: string;
  /**
   * The name of this event among the events of its kind. Two events with the same kind and the same `id` are one event
   * (REACT.ONCE). An event without an `id` is a new event at each call of `emit`.
   */
  readonly id?: string;
  /** The data of the event. A document reads it with a path, for example `["event", "data", "total"]`. */
  readonly data?: unknown;
}

/** One reaction, as data: the kind of the event, and the node whose document runs. */
export interface Reaction {
  /** The kind of the events that start the run. */
  readonly on: string;
  /** The name of the node of the schedule. */
  readonly run: string;
}

/** The answer of one reaction to one event. */
export interface ReactionRun {
  /** The name of the reaction. */
  readonly reaction: string;
  /** The node whose document ran. */
  readonly node: string;
  /** The result of the run. */
  readonly result: Result;
  /** `true` when an earlier call of `emit` with this event started the run (REACT.ONCE). */
  readonly repeated: boolean;
}

/** The part of a schedule that the kit uses. `schedule` has this interface. */
export interface ReactionTarget {
  /**
   * This function starts a run of the document of a node.
   *
   * @param id - The name of the node.
   * @param options - The event, the host code that does the effects, and a signal to stop the run.
   * @returns The result, when the run ends.
   */
  run(id: string, options: NodeRunOptions): Promise<Result>;
}

/** The options of one call of `emit`. */
export interface EmitOptions {
  /** The host code that does each effect. The default is `perform` of `reactions`. */
  readonly perform?: Perform;
  /** A signal that stops each run that this call starts. */
  readonly signal?: StopSignal;
}

/** The options of `reactions`. */
export interface ReactionsOptions {
  /** The host code that does each effect of each run. Without it, an effect gives its payload, as in `run`. */
  readonly perform?: Perform;
  /**
   * The largest number of events whose answers the kit keeps. After it, the kit forgets the oldest event whose runs
   * ended (REACT.KEEP). An event that the kit forgot starts its runs again. The default has no limit.
   */
  readonly keep?: number;
}

/** The work of a reaction kit since its start. */
export interface ReactionCounts {
  /** The calls of `emit`. */
  readonly events: number;
  /** The runs that the kit started. */
  readonly runs: number;
  /** The kept answers that the kit gave. */
  readonly repeats: number;
}

/** The reactions of a schedule (D288). */
export interface Reactions {
  /** The work of the kit since its start. */
  readonly counts: ReactionCounts;
  /**
   * This function adds a reaction, or gives a reaction new data. It starts no run. A new reaction runs for an
   * earlier event only when that event comes again. An edit keeps the answers of the reaction, thus it repeats no run
   * (REACT.EDIT).
   *
   * @param id - The name of the reaction.
   * @param reaction - The kind of the event and the node.
   */
  set(id: string, reaction: Reaction): void;
  /**
   * This function removes a reaction and its kept answers. A run in progress goes on.
   *
   * @param id - The name of the reaction.
   * @returns `true` when the kit had the reaction.
   */
  remove(id: string): boolean;
  /**
   * This function tells the kit an event. It starts a run for each reaction to the kind of the event, in the order of
   * the first `set` of each reaction. The part of each run before its first wait happens in this call (RUN.EAGER).
   * The runs do not wait for each other.
   *
   * An event with an `id` starts each reaction at most one time (REACT.ONCE). A second call gives the kept answer, also
   * while the run is in progress, after a change of data and after a failed run. Use `forget` to run it again.
   *
   * @param event - The event.
   * @param options - The host code for the effects and a signal, for the runs that this call starts.
   * @returns One answer for each reaction, in the order of the reactions, when the runs end.
   */
  emit(event: ReactionEvent, options?: EmitOptions): Promise<readonly ReactionRun[]>;
  /**
   * This function forgets the answers to an event. The same event then starts its runs again, for example after a
   * failure that the host repaired.
   *
   * @param event - The kind and the `id` of the event.
   * @returns `true` when the kit had an answer to the event.
   */
  forget(event: { readonly kind: string; readonly id: string }): boolean;
}

/** The kept runs of one event, by the name of the reaction. */
interface Kept {
  readonly runs: Map<string, { readonly node: string; readonly result: Promise<Result> }>;
  /** The count of the runs in progress. */
  open: number;
}

/**
 * This function makes the reaction kit of a schedule (L3, D288).
 *
 * - An event starts one run of the document of each node that reacts to its kind (REACT.EVENT).
 * - Only `emit` starts a run. A change of data, an edit and a demand start none (REACT.DATA).
 * - An event with an `id` starts each reaction at most one time, and an event that comes again gets the kept answers
 *   (REACT.ONCE).
 *
 * The kit keeps the answers in memory. A host that must know its events after a restart keeps them in its own store.
 *
 * @param target - The schedule, or another object that runs a node.
 * @param options - The host code for the effects, and the largest number of events with kept answers.
 * @returns The reaction kit.
 */
export function reactions(target: ReactionTarget, options: ReactionsOptions = {}): Reactions {
  const list = new Map<string, Reaction>();
  // The kept runs of each event, in the order of the first `emit` of each event.
  const kept = new Map<string, Kept>();
  const limit = options.keep ?? Number.POSITIVE_INFINITY;
  if (Number.isNaN(limit) || limit < 0) throw new RangeError("The option keep must be zero or more.");
  let events = 0;
  let runs = 0;
  let repeats = 0;

  const keyOf = (kind: string, id: string): string => JSON.stringify([kind, id]);

  /** This function forgets the oldest events with no run in progress, down to the limit. */
  const trim = (): void => {
    if (kept.size <= limit) return;
    for (const [key, each] of kept) {
      if (kept.size <= limit) return;
      if (each.open === 0) kept.delete(key);
    }
  };

  /** This function starts one run. The kept entry exists before the run starts, thus an effect that emits the same event starts no second run. */
  const start = (reaction: string, node: string, event: ReactionEvent, given: EmitOptions, keep: Kept | undefined): Promise<Result> => {
    runs += 1;
    const perform = given.perform ?? options.perform;
    const go = (): Promise<Result> =>
      observeRun(() =>
        target.run(node, {
          event: event as Thing,
          ...(perform === undefined ? {} : { perform }),
          ...(given.signal === undefined ? {} : { signal: given.signal }),
        }),
      );
    if (keep === undefined) return go();
    let settle: (value: Promise<Result>) => void = () => undefined;
    const result = new Promise<Result>((resolve) => {
      settle = resolve;
    });
    keep.runs.set(reaction, { node, result });
    keep.open += 1;
    const ended = (): void => {
      keep.open -= 1;
      trim();
    };
    result.then(ended, ended);
    settle(go());
    return result;
  };

  return {
    get counts() {
      return { events, runs, repeats };
    },
    set(id, reaction) {
      list.set(id, { on: reaction.on, run: reaction.run });
    },
    remove(id) {
      if (!list.delete(id)) return false;
      for (const each of kept.values()) each.runs.delete(id);
      return true;
    },
    async emit(event, given = {}) {
      events += 1;
      const key = event.id === undefined ? undefined : keyOf(event.kind, event.id);
      let keep: Kept | undefined;
      if (key !== undefined) {
        keep = kept.get(key);
        if (keep === undefined) kept.set(key, (keep = { runs: new Map(), open: 0 }));
      }
      const answers: { readonly reaction: string; readonly node: string; readonly result: Promise<Result>; readonly repeated: boolean }[] = [];
      // An effect can change the reactions during this loop, thus the loop walks a copy.
      for (const [id, reaction] of [...list]) {
        if (reaction.on !== event.kind) continue;
        const before = keep?.runs.get(id);
        if (before !== undefined) {
          repeats += 1;
          countRepeat();
          answers.push({ reaction: id, node: before.node, result: before.result, repeated: true });
          continue;
        }
        answers.push({ reaction: id, node: reaction.run, result: start(id, reaction.run, event, given, keep), repeated: false });
      }
      // An event without a reaction has no answer to keep.
      if (key !== undefined && keep?.runs.size === 0) kept.delete(key);
      trim();
      return Promise.all(answers.map(async (answer): Promise<ReactionRun> => ({ ...answer, result: await answer.result })));
    },
    forget: (event) => kept.delete(keyOf(event.kind, event.id)),
  };
}
