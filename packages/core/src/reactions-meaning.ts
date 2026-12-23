import type { Json } from "./doc.ts";
import type { Thing } from "./deref.ts";
import { type Result, fail } from "./errors.ts";
import { type Effect, type Machine, type Perform, prepare } from "./evaluate.ts";
import type { Random } from "./generate.ts";
import { type AgreeScheduleOptions, type ScheduleAgreementCounts, type ScheduleEngine, type ScheduleEngineStart, type SessionMoment, closuresToo, fromScratch, scheduleSession } from "./meaning.ts";
import type { Reaction, ReactionEvent, ReactionRun } from "./reactions.ts";
import { sameResult } from "./same.ts";

/*
 * One meaning for the reactions across schedules (L3, S3a, D288). The model is a fresh run: a new plan of the document,
 * with the values of a graph from scratch at its root `world`. The session of `agreeSchedule` gives the edits and the
 * changes of data. At some moments, the harness emits an event, a new one or one that the engine knows.
 */

/** The engine of a host that `agreeReactions` examines: the engine of a schedule, with reactions. */
export interface ReactionEngine extends ScheduleEngine {
  /**
   * This function adds a reaction, or gives it new data. It starts no run.
   *
   * @param id - The name of the reaction.
   * @param reaction - The kind of the event and the node.
   */
  react(id: string, reaction: Reaction): void;
  /**
   * This function tells the engine an event. Each event has an `id`.
   *
   * @param event - The event.
   * @returns One answer for each reaction to the kind of the event, in the order of the first `react` of each reaction.
   */
  emit(event: ReactionEvent): Promise<readonly Pick<ReactionRun, "reaction" | "result">[]>;
}

/** What a new engine gets beside its machine. */
export interface ReactionEngineStart extends ScheduleEngineStart {
  /** The host code that does each effect of each run. The harness counts each call. */
  readonly perform: Perform;
}

/** This function makes a new engine with no nodes and no reactions. The harness makes one engine for each run of the harness. */
export type ReactionEngineFactory = (machine: Machine, start: ReactionEngineStart) => ReactionEngine;

/** The options of `agreeReactions`: the options of `agreeSchedule`, and the documents and the events of the runs. */
export interface AgreeReactionsOptions extends AgreeScheduleOptions {
  /**
   * This function gives a document that a reaction runs. The default fits `STD_MACHINE`: a list, a sequence or one
   * effect of the kind `log`, with reads of the nodes and of the event.
   *
   * @param rng - The source of random numbers.
   * @param node - This function gives a reference to a random node.
   * @returns The document.
   */
  readonly react?: (rng: Random, node: () => Json) => unknown;
  /** The kinds of the events. The default is `saved` and `opened`. */
  readonly kinds?: readonly string[];
}

/** What the harness reached. */
export interface ReactionAgreementCounts extends ScheduleAgreementCounts {
  /** The events that the harness emitted. */
  readonly events: number;
  /** The fresh runs that the harness compared. */
  readonly fresh: number;
  /** The answers to an event that came again. */
  readonly repeats: number;
  /** The effects that the fresh runs and the engine did. */
  readonly effects: number;
  /** The runs whose result from scratch is new at each run. The harness does not compare their results. */
  readonly unrepeatableRuns: number;
}

/** The outcome of `agreeReactions`: what the harness reached, or the first disagreement. */
export type ReactionAgreement =
  | { readonly ok: true; readonly counts: ReactionAgreementCounts }
  | {
      readonly ok: false;
      /** The seed of the run of the harness. */
      readonly seed: number;
      /** The index of the command in the run of the harness. */
      readonly step: number;
      /** The event, or `undefined` when a read or a command disagrees. */
      readonly event: ReactionEvent | undefined;
      /** One sentence that tells the difference. */
      readonly reason: string;
      /** The documents of the nodes at the command. */
      readonly docs: ReadonlyMap<string, unknown>;
      /** What the harness reached up to the command. */
      readonly counts: ReactionAgreementCounts;
    };

/** The names of the nodes that only a reaction runs, and the names of the reactions. */
const RUN_NODES: readonly string[] = ["run.1", "run.2", "run.3"];
const REACTIONS: readonly string[] = ["first", "second", "third"];

/** The default documents of the reactions, for `STD_MACHINE`. */
function standardReact(rng: Random, node: () => Json): unknown {
  const log = (): Json => ({ type: "log", value: [rng.chance(0.3) ? { type: "ref", value: ["event", "data"] } : node()] });
  const roll = rng.int(4);
  if (roll === 0) return { type: "seq", value: [log(), log(), { type: "ref", value: ["names", "last"] }] };
  if (roll === 1) return { type: "list", value: [log(), node()] };
  return roll === 2 ? { type: "log", value: [node(), node()] } : log();
}

/** One engine in a session, with the calls of its host code and the model of its reactions. */
interface Watched {
  readonly engine: ReactionEngine;
  readonly effects: Effect[];
  readonly reactions: Map<string, Reaction>;
  /** The answers of the engine, by the event and the reaction. */
  readonly kept: Map<string, Result>;
  readonly events: ReactionEvent[];
}

/**
 * This function examines an engine with reactions against fresh runs (REACT.AGREES, S3a, D288). The session of
 * `agreeSchedule` gives the nodes, the edits, the changes of data and the compared reads. Between them, the harness
 * edits the reactions and emits events.
 *
 * - The first answer of a reaction to an event is the result of a fresh run, and the engine does the same effects.
 * - Each later answer to that event is the first answer, and the engine does no effect for it.
 * - No other command does an effect: an edit, a change of data, a new machine and a read start no run.
 *
 * The runs of one event can go on at the same time, thus the harness does not compare the order of their effects.
 *
 * @param factory - This function makes a new engine for each run of the harness.
 * @param options - The options of `agreeSchedule`, the documents of the reactions and the kinds of the events.
 * @returns What the harness reached, or the first disagreement.
 */
export async function agreeReactions(factory: ReactionEngineFactory, options: AgreeReactionsOptions = {}): Promise<ReactionAgreement> {
  const { react = standardReact, kinds = ["saved", "opened"], ...rest } = options;
  const nodes = rest.nodes ?? ["p", "q", "r", "s", "t"];
  const equal = closuresToo(rest.equal);
  const counts = { events: 0, fresh: 0, repeats: 0, effects: 0, unrepeatableRuns: 0 };
  let now: Watched | undefined;
  const session = scheduleSession(
    (machine, start) => {
      const effects: Effect[] = [];
      const perform: Perform = (effect) => {
        effects.push(effect);
        return effect.payload;
      };
      const engine = factory(machine, { ...start, perform });
      now = { engine, effects, reactions: new Map(), kept: new Map(), events: [] };
      return engine;
    },
    rest,
    8,
  );

  /** This function runs the document of a node with a new plan and the values of a graph from scratch. */
  const freshRun = async (at: SessionMoment, node: string, event: ReactionEvent): Promise<{ readonly result: Result; readonly effects: readonly Effect[] }> => {
    const effects: Effect[] = [];
    if (!at.docs.has(node)) return { result: fail("#N/A", `The schedule has no node ${node}.`), effects };
    const { context } = fromScratch(at.machine, at.docs, at.context, rest.declaredType, at.own);
    const self = at.own?.get(node) as Thing;
    const plan = prepare(at.machine, at.docs.get(node), rest.declaredType === undefined ? {} : { declaredType: rest.declaredType });
    const perform: Perform = (effect) => {
      effects.push(effect);
      return effect.payload;
    };
    return { result: await plan.run({ ...context, ...(self === undefined ? {} : { self }), event: event as Thing }, { perform }), effects };
  };

  const sameEffect = (a: Effect, b: Effect): boolean => a.kind === b.kind && a.address === b.address && sameResult({ ok: true, value: a.payload }, { ok: true, value: b.payload }, equal);

  /** This function takes the wanted effects out of the list of the engine. It gives `false` when one is not there. */
  const take = (from: Effect[], wanted: readonly Effect[], compare: boolean): boolean => {
    for (const want of wanted) {
      const found = from.findIndex((got) => (compare ? sameEffect(got, want) : got.kind === want.kind && got.address === want.address));
      if (found < 0) return false;
      from.splice(found, 1);
    }
    return true;
  };

  /** This function emits one event, and it compares each answer. It gives the reason of a disagreement. */
  const emit = async (at: SessionMoment, watched: Watched, event: ReactionEvent): Promise<string | undefined> => {
    const wanted = [...watched.reactions].filter(([, reaction]) => reaction.on === event.kind);
    // The runs from scratch come first, because an engine keeps its data only up to its next change.
    const fresh = new Map<string, { readonly result: Result; readonly effects: readonly Effect[]; readonly compare: boolean }>();
    for (const [id, reaction] of wanted) {
      if (watched.kept.has(JSON.stringify([event.id, id]))) continue;
      const once = await freshRun(at, reaction.run, event);
      const again = await freshRun(at, reaction.run, event);
      const compare = sameResult(once.result, again.result, equal) && once.effects.length === again.effects.length && once.effects.every((effect, index) => sameEffect(effect, again.effects[index] as Effect));
      fresh.set(id, { ...once, compare });
    }
    counts.events += 1;
    const answers = await watched.engine.emit(event);
    const got = answers.map((answer) => answer.reaction);
    if (got.length !== wanted.length || wanted.some(([id], index) => got[index] !== id)) return `The engine answers with the reactions ${got.join(", ") || "none"}, and the reactions to the event are ${wanted.map(([id]) => id).join(", ") || "none"}.`;
    const done = watched.effects.splice(0);
    for (const { reaction, result } of answers) {
      const key = JSON.stringify([event.id, reaction]);
      const run = fresh.get(reaction);
      if (run === undefined) {
        counts.repeats += 1;
        if (!sameResult(result, watched.kept.get(key) as Result, equal)) return `The reaction ${reaction} gives a second answer to an event that came again.`;
        continue;
      }
      counts.fresh += 1;
      counts.effects += run.effects.length;
      if (!run.compare) counts.unrepeatableRuns += 1;
      else if (!sameResult(result, run.result, equal)) return `The result of the reaction ${reaction} is not the result of a fresh run.`;
      if (!take(done, run.effects, run.compare)) return `The reaction ${reaction} does not do each effect of a fresh run.`;
      watched.kept.set(key, result);
    }
    return done.length === 0 ? undefined : `The engine does ${done.length} effects that no fresh run does.`;
  };

  for (;;) {
    const next = session.next();
    if (next.done === true) {
      const outcome = next.value;
      if (outcome.ok) return { ok: true, counts: { ...outcome.counts, ...counts } };
      return { ok: false, seed: outcome.seed, step: outcome.step, event: undefined, reason: outcome.reason, docs: outcome.docs, counts: { ...outcome.counts, ...counts } };
    }
    const at = next.value;
    const watched = now as Watched;
    const { rng } = at;
    let event: ReactionEvent | undefined;
    // A run that a command starts can do its effect after the command.
    await Promise.resolve();
    let reason = watched.effects.length === 0 ? undefined : "The engine does an effect at a command that is not an event.";
    if (reason === undefined && at.mine) {
      if (watched.reactions.size < REACTIONS.length || rng.chance(0.15)) {
        const id = watched.reactions.size < REACTIONS.length ? (REACTIONS[watched.reactions.size] as string) : rng.pick(REACTIONS);
        const node = rng.chance(0.8) ? rng.pick(RUN_NODES) : rng.pick(nodes);
        const doc = react(rng, () => ({ type: "ref", value: ["world", rng.pick(nodes)] }));
        if (RUN_NODES.includes(node)) {
          at.docs.set(node, doc);
          watched.engine.set(node, doc);
        }
        const reaction = { on: rng.pick(kinds), run: node };
        watched.reactions.set(id, reaction);
        watched.engine.react(id, reaction);
      } else {
        event = watched.events.length > 0 && rng.chance(0.4) ? rng.pick(watched.events) : { kind: rng.pick(kinds), id: `event ${watched.events.length}`, data: rng.int(9) };
        if (!watched.events.includes(event)) watched.events.push(event);
        reason = await emit(at, watched, event);
      }
    }
    if (reason !== undefined) return { ok: false, seed: at.seed, step: at.step, event, reason, docs: new Map(at.docs), counts: { ...at.counts, ...counts } };
  }
}
