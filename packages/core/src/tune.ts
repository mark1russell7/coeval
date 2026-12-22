/**
 * The entry `/tune`: a plan that counts its parts at its first evaluations, and then changes to a faster plan (K16, D310).
 *
 * The first plan has a counter on each part. A counter keeps the count of the calls, the count of the errors and the
 * kinds of the values. The plan also compares the value of each name with the first value of that name. After a set
 * count of evaluations, the document compiles a second time, without counters. Each hot name that kept one value goes to
 * the option `fixed` of `prepare`, so the pure parts that read only such names fold (PLAN.FIXED). A folded part compares
 * the value of its names at each evaluation, so another value gives the code without the fold and the same result.
 *
 * The counts stay after the change. `hotParts` names the hot parts from them. With the option `regions`, the faster plan
 * writes generated JavaScript only for the parts that the counts select (`hotRegions`, D380).
 * The main entry does not import this module, so a plan of `prepare` has no counter and no cost.
 */

import { isHostThing } from "./deref.ts";
import {
  type CompiledPart,
  type Context,
  type EvalOptions,
  frozenPlain,
  type Machine,
  type PartWatch,
  type Plan,
  type PlanRunOptions,
  prepare,
  type PrepareOptions,
  prepareWatched,
  type RegionCompiler,
} from "./evaluate.ts";
import type { Result } from "./errors.ts";
import { kitCodeOf } from "./formula.ts";
import type { Key } from "./doc.ts";
import { observeTune } from "./tune-telemetry.ts";

export { TUNE_ATTRIBUTES, TUNE_DURATION, TUNE_FAILURE_EVENT, TUNE_SPAN, type TuneOutcome } from "./tune-telemetry.ts";

/** The kinds of a value in the counts. A `thing` is a host thing, and `other` is each value that is not data. */
export const SHAPES = ["null", "boolean", "number", "text", "list", "record", "thing", "function", "other"] as const;

/** One kind of a value in the counts. */
export type Shape = (typeof SHAPES)[number];

/** The count of evaluations before the change to the faster plan, when the options give none. */
export const TUNE_AFTER = 100;

/**
 * The options of a plan that tunes itself. It always folds, and it has no trace. The faster plan gives the compiler of the
 * option `regions` only the parts that the counts select (`hotRegions`).
 */
export interface TuneOptions extends Omit<PrepareOptions, "trace" | "fold"> {
  /** The count of evaluations with counters: a whole number, 1 or more. The default is `TUNE_AFTER`. */
  readonly after?: number;
}

/**
 * The counts of one part. An empty list of kinds tells that the part gave no value. One kind tells that a compiler can
 * guard the part with one test. A longer list tells that the part needs its general code.
 */
export interface PartCounts {
  readonly place: readonly Key[];
  readonly calls: number;
  /** The count of the calls that gave an error value. */
  readonly errors: number;
  /** The kinds of the inputs: a list for each direct part, in the order of the parts. */
  readonly takes: readonly (readonly Shape[])[];
  /** The kinds of the values that the part gave. */
  readonly gives: readonly Shape[];
}

/** The counts of one name that pure parts read and do not bind. */
export interface NameCounts {
  readonly name: string;
  /** The count of the calls of pure parts that read the name. A part inside another part counts too. */
  readonly calls: number;
  readonly kinds: readonly Shape[];
  /** `true` when each call had the same value. */
  readonly same: boolean;
}

/** The counts of a plan that tunes itself. */
export interface TuneProfile {
  /** The count of the evaluations and runs with counters. */
  readonly evaluations: number;
  /** Each part comes after its own parts, thus the root is the last one. */
  readonly parts: readonly PartCounts[];
  readonly names: readonly NameCounts[];
  /** The names that the faster plan has as fixed names. The list is empty before the change. */
  readonly fixed: readonly string[];
  /** The count of the regions of generated code in the faster plan. It is 0 before the change and without the option `regions`. */
  readonly regions: number;
}

/** A plan that tunes itself. It gives the results of the plan of `prepare` at each evaluation. */
export interface TunedPlan extends Plan {
  /** `counting` before the change to the faster plan, and `tuned` after it. */
  readonly stage: "counting" | "tuned";
  /** This function gives the counts. An evaluation of the faster plan adds nothing to them. */
  profile(): TuneProfile;
}

/** The kinds of values as bits, thus a counter adds a kind with one operation. */
function shapeBit(value: unknown): number {
  let shape: Shape = "other";
  if (value === null) shape = "null";
  else if (typeof value === "string") shape = "text";
  else if (typeof value === "number" || typeof value === "boolean" || typeof value === "function") shape = typeof value as "number" | "boolean" | "function";
  else if (typeof value === "object") {
    try {
      shape = isHostThing(value) ? "thing" : Array.isArray(value) ? "list" : "record";
    } catch {
      // A trap of a proxy can throw. The counts must not change the evaluation.
    }
  }
  return 1 << SHAPES.indexOf(shape);
}

/** This function gives the kinds of a set of bits, in the order of `SHAPES`. */
const shapesOf = (bits: number): readonly Shape[] => SHAPES.filter((_, index) => (bits & (1 << index)) !== 0);

/** The state of one part while the plan counts. */
interface PartState {
  readonly place: readonly Key[];
  calls: number;
  errors: number;
  gives: number;
}

/** The state of one name while the plan counts. `value` is the value of its first call. */
interface NameState {
  readonly name: string;
  calls: number;
  kinds: number;
  same: boolean;
  value: unknown;
}

/**
 * This function adds one call to the state of a name. It reads only an own data field, thus it starts no code of a getter.
 * A name with no such field cannot be a fixed name.
 */
function readName(state: NameState, names: Readonly<Record<string, unknown>>): void {
  state.calls += 1;
  let field: PropertyDescriptor | undefined;
  try {
    field = Object.getOwnPropertyDescriptor(names, state.name);
  } catch {
    field = undefined;
  }
  if (field === undefined || !("value" in field)) {
    state.same = false;
    return;
  }
  state.kinds |= shapeBit(field.value);
  if (state.calls === 1) state.value = field.value;
  else if (state.same && !Object.is(state.value, field.value)) state.same = false;
  // A name with two values cannot be fixed, thus the state does not keep the first one.
  if (!state.same) state.value = undefined;
}

/** The counters of one plan. */
class Counters {
  readonly parts: PartState[] = [];
  readonly names = new Map<string, NameState>();

  readonly watch: PartWatch = (place, free) => {
    const part: PartState = { place, calls: 0, errors: 0, gives: 0 };
    this.parts.push(part);
    const reads = (free ?? []).map((name) => this.name(name));
    return {
      enter: (ctx) => {
        part.calls += 1;
        for (const state of reads) readName(state, ctx.names);
      },
      leave: (result) => {
        if (result.ok) part.gives |= shapeBit(result.value);
        else part.errors += 1;
      },
    };
  };

  private name(name: string): NameState {
    let state = this.names.get(name);
    if (state === undefined) {
      state = { name, calls: 0, kinds: 0, same: true, value: undefined };
      this.names.set(name, state);
    }
    return state;
  }

  /** This function gives the hot names that kept one value, with that value. Only frozen plain data fixes a name (PLAN.FIXED). */
  fixed(least: number): ReadonlyMap<string, unknown> {
    const out = new Map<string, unknown>();
    for (const { name, calls, same, value } of this.names.values()) if (calls >= least && same && frozenPlain(value)) out.set(name, value);
    return out;
  }
}

/** This function gives the indexes of the direct parts of each part. Each part comes after its own parts in the list. */
function partsWithin(places: readonly (readonly Key[])[]): readonly (readonly number[])[] {
  const open: number[] = [];
  return places.map((place, index) => {
    const own: number[] = [];
    for (let last = open.at(-1); last !== undefined && place.every((key, at) => places[last as number]?.[at] === key); last = open.at(-1)) own.unshift(open.pop() as number);
    open.push(index);
    return own;
  });
}

/**
 * This function gives the parts where hot code starts: the places for a compiler of hot regions. A part is in the list when
 * it has `least` calls or more, and more calls than the part around it. Thus the list has the root of a hot document and the body
 * of a hot closure, and not each part inside them.
 *
 * @param profile - The counts of a plan.
 * @param least - The least count of calls of a hot part. The default is the count of the evaluations.
 * @returns The counts of these parts. The part with the most calls is the first one.
 */
export function hotParts(profile: TuneProfile, least: number = Math.max(1, profile.evaluations)): readonly PartCounts[] {
  const { parts } = profile;
  const around = new Map<number, number>();
  for (const [index, own] of partsWithin(parts.map((part) => part.place)).entries()) for (const inner of own) around.set(inner, index);
  const callsAround = (index: number): number => parts[around.get(index) ?? -1]?.calls ?? 0;
  return parts.filter((part, index) => part.calls >= least && part.calls > callsAround(index)).sort((a, b) => b.calls - a.calls);
}

/** The kinds that the quick read of a region gives. A value of each other kind takes the closure of its reference (PLAN.REGION-READ). */
const QUICK_SHAPES: ReadonlySet<Shape> = new Set(["null", "boolean", "number", "text"]);

/** The least share of the evaluations that reach a part in a region. A colder part keeps its closure. */
const REGION_SHARE = 0.1;

/**
 * This function gives a compiler of regions that reads the counts of a plan (TUNE.REGION, D380). A document goes in a
 * region only when these conditions are true. Each other document keeps its closure, thus the results do not change.
 *
 * - The part has `least` calls or more. Thus a branch that no evaluation takes costs no generated code.
 * - A reference gave a value that the quick read of a region knows: `null`, a boolean, a number or a text.
 * - A document with parts has one part or more in the region. A document alone gains nothing from a new function.
 *
 * A host can keep the counts of one plan and give the compiler to `prepare` in another process. A place that the counts do not
 * have goes to the given compiler.
 *
 * @param compiler - The compiler of regions, for example `jsRegions`.
 * @param profile - The counts of a plan of the same document.
 * @param least - The least count of calls of a part in a region. The default is a tenth of the evaluations, and 1 or more.
 * @returns The compiler, for the option `regions` of `prepare`.
 */
export function hotRegions(compiler: RegionCompiler, profile: Pick<TuneProfile, "evaluations" | "parts">, least: number = Math.max(1, profile.evaluations * REGION_SHARE)): RegionCompiler {
  const counts = new Map(profile.parts.map((part) => [JSON.stringify(part.place), part]));
  return {
    ...compiler,
    join: (evaluator, input, parts) => {
      const own = counts.get(JSON.stringify(input.place));
      if (own !== undefined) {
        if (own.calls < least) return undefined;
        if (own.calls > 0 && kitCodeOf(evaluator)?.name === "formula.ref" && !own.gives.some((shape) => QUICK_SHAPES.has(shape))) return undefined;
      }
      if (parts.length > 0 && parts.every((part) => part === undefined)) return undefined;
      return compiler.join(evaluator, input, parts);
    },
  };
}

/** The object of a plan that tunes itself. */
class SelfTuned implements TunedPlan {
  readonly machine: Machine;
  readonly traced = false;
  stage: "counting" | "tuned" = "counting";
  /** The plan with counters, and then the faster plan. */
  private plan: Plan;
  /** The count of evaluations before the change. */
  private left: number;
  private evaluations = 0;
  private fixed: readonly string[] = [];
  private regions = 0;
  private readonly counters = new Counters();
  /** The function that makes the faster plan. The object drops it after the change, thus it does not keep the document. */
  private faster: (() => void) | undefined;

  constructor(machine: Machine, doc: unknown, options: PrepareOptions, after: number) {
    this.machine = machine;
    this.left = after;
    this.plan = prepareWatched(machine, doc, options, this.counters.watch);
    const { regions } = options;
    this.faster = () => {
      const found = this.counters.fixed(after);
      const names = { ...Object.fromEntries(found), ...options.fixed?.names };
      this.plan = prepare(machine, doc, { ...options, fixed: { names }, ...(regions === undefined ? {} : { regions: this.counted(hotRegions(regions, this.profile())) }) });
      this.fixed = [...found.keys()];
      for (const state of this.counters.names.values()) state.value = undefined;
    };
  }

  get root(): CompiledPart {
    return this.plan.root;
  }

  /** This function counts the regions of a compiler. A node that keeps its closure is not a region. */
  private counted(compiler: RegionCompiler): RegionCompiler {
    return {
      ...compiler,
      code: (node, machine) => {
        const code = compiler.code(node, machine);
        if (code !== node.code) this.regions += 1;
        return code;
      },
    };
  }

  /** This function gives the plan of the next evaluations, and it counts them. The change comes before the evaluation. */
  private next(count: number): Plan {
    if (this.faster === undefined) return this.plan;
    if (this.left > 0) {
      this.left -= count;
      this.evaluations += count;
      return this.plan;
    }
    observeTune(this.faster, () => {
      const profile = this.profile();
      return { evaluations: this.evaluations, parts: profile.parts.length, hot: hotParts(profile).length, fixed: this.fixed.length, regions: this.regions };
    });
    this.faster = undefined;
    this.stage = "tuned";
    return this.plan;
  }

  evaluate(context?: Context, options?: EvalOptions): Result {
    return this.next(1).evaluate(context, options);
  }

  evaluateEach(positions: readonly unknown[], context?: Context, options?: EvalOptions): readonly Result[] {
    // The positions after the last counted one get the faster plan in the same call.
    const counted = Math.min(this.left, positions.length);
    if (counted === 0) return positions.length === 0 ? [] : this.next(1).evaluateEach(positions, context, options);
    const first = this.next(counted).evaluateEach(positions.slice(0, counted), context, options);
    if (counted === positions.length) return first;
    return [...first, ...this.next(1).evaluateEach(positions.slice(counted), context, options)];
  }

  run(context?: Context, options?: PlanRunOptions): Promise<Result> {
    return this.next(1).run(context, options);
  }

  profile(): TuneProfile {
    const { parts, names } = this.counters;
    const own = partsWithin(parts.map((part) => part.place));
    return {
      evaluations: this.evaluations,
      parts: parts.map(({ place, calls, errors, gives }, index) => ({ place, calls, errors, takes: (own[index] ?? []).map((inner) => shapesOf(parts[inner]?.gives ?? 0)), gives: shapesOf(gives) })),
      names: [...names.values()].map(({ name, calls, kinds, same }) => ({ name, calls, kinds: shapesOf(kinds), same: same && calls > 0 })),
      fixed: this.fixed,
      regions: this.regions,
    };
  }
}

/**
 * This function compiles a document into a plan that tunes itself. The first evaluations count the parts, and the plan
 * then changes to a faster plan. The results are the results of the plan of `prepare` at each evaluation.
 *
 * Use it for a document that evaluates many times with names that seldom change. A formula with the settings of a
 * host is an example. The document compiles two times. The code of the machine must compile it in the
 * same way each time.
 *
 * @param machine - The world and the code of the evaluators.
 * @param doc - The document, as JSON. It must not change after the call.
 * @param options - The options of `prepare` without `trace` and `fold`, and the count of evaluations before the change.
 * @returns The plan.
 * @throws {RangeError} The option `after` is not a whole number of 1 or more.
 */
export function prepareTuned(machine: Machine, doc: unknown, options: TuneOptions = {}): TunedPlan {
  const { after = TUNE_AFTER, ...rest } = options;
  if (!Number.isInteger(after) || after < 1) throw new RangeError(`The option after must be a whole number of 1 or more. It is ${String(after)}.`);
  return new SelfTuned(machine, doc, rest, after);
}
