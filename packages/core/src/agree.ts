import { type Key, docEquals, equalWith } from "./doc.ts";
import { type Context, isHostThing } from "./deref.ts";
import { type EvalError, type Result, describe, isStackOverflow, thrown } from "./errors.ts";
import { type CheckOptions, typeCheck } from "./static.ts";
import { isPrecise, member, typeText } from "./types.ts";
import { boundariesOf } from "./typing.ts";
import { type Effect, type Machine, type Perform, type Read, type TraceNode, JOURNAL, capText, evaluate, makeContext, prepare, run, sharedCopy } from "./evaluate.ts";
import { type FormulaProfile, Held, isClosure } from "./formula.ts";
import { type Definitions, reference, referenceRun } from "./reference.ts";
import { jsRegions } from "./regions.ts";
import { stepper } from "./stepper.ts";
import { type ReplaySettle, recorder, relay, replayer } from "./replay.ts";

/**
 * A tier that `agree` compares with the plan.
 *
 * - `reference`: the reference interpreter, which compiles nothing.
 * - `traced`: the traced evaluation, `evaluate`.
 * - `again`: a second evaluation of the same plan.
 * - `folds`: a second plan with the other choice of folds (PLAN.FOLD). It has no folds when the plan has them, and
 *   it has folds when the option `observe` stops the folds of the plan.
 * - `fixed`: a plan that declares each name of plain data fixed (PLAN.FIXED). It evaluates with a frozen copy of
 *   each such name, and then with the context of `agree`. `agreeRun` does not have this tier.
 * - `regions`: a plan with the regions of generated JavaScript of `jsRegions` (PLAN.REGION).
 * - `each`: the list evaluation of the same plan, `evaluateEach`, with the root `self` of the context as its positions
 *   (PLAN.EACH-AGREES). Without a mock and without the option `observe`, the list has the position two times, thus the
 *   two positions can share one runtime. `agreeRun` does not have this tier.
 * - `other`: the second tier of a language, from the option `other`.
 */
export type Tier = "reference" | "traced" | "again" | "folds" | "fixed" | "regions" | "each" | "stepper" | "other";

/** What a second tier gives: its result, and its effects when it records them. */
export interface TierResult {
  readonly result: Result;
  readonly effects?: readonly Effect[];
}

/** What `agree` gives the second tier of a language beside the document and the context. */
export interface TierInput {
  /** The mock of the host, when `agree` has one (AGREE.MOCK). The tier answers each effect with it. */
  readonly perform?: Perform;
  /** The verb of `agree`, when its options name one (VERB.AGREE). A tier that does not serve the verb fails. */
  readonly verb?: string;
}

/** The options of `agree`. */
export interface AgreeOptions {
  /** The type of a bare root value. */
  readonly declaredType?: string;
  /**
   * The verb of each tier, as in `prepare`. The default is `eval`. The plan, the reference, the traced evaluation and a
   * second evaluation each ask the ladder for this verb (VERB.AGREE). The second tier of a language gets it in its
   * input.
   */
  readonly verb?: string;
  /** The definitional code of the compiled evaluators of the machine, for the reference. */
  readonly definitions?: Definitions;
  /**
   * The tiers to compare with the plan. The default is each tier other than `stepper`.
   */
  readonly tiers?: readonly Exclude<Tier, "other">[];
  /** The profile of the formula kit, for the tier `stepper`. */
  readonly profile?: FormulaProfile;
  /**
   * This function gives the result of the second tier of a language, for example a compiler to loops.
   *
   * @param doc - The document.
   * @param context - The context.
   * @param input - The mock of the host and the verb, when `agree` has them.
   * @returns The result, or the result with the effects.
   */
  readonly other?: (doc: unknown, context: Context, input: TierInput) => Result | TierResult;
  /**
   * The mock of the host (RUN.MOCK, AGREE.MOCK). Each tier gets it, thus the tiers agree on documents with effects. A
   * mock must give the same answer to the same effect, because each tier asks it again.
   */
  readonly perform?: Perform;
  /**
   * This function compares two values that the rules of `sameValue` do not know, for example two dates.
   *
   * @param a - The value of the plan.
   * @param b - The value of the other tier.
   * @returns `true` or `false`, or `undefined` to use the rules of `sameValue`.
   */
  readonly equal?: (a: unknown, b: unknown) => boolean | undefined;
  /** `true`: two errors must also have the same reason, and each error must have a place. */
  readonly strict?: boolean;
  /**
   * `true`: each tier must compare (AGREE.COMPLETE). A tier that compares nothing is then a disagreement. This occurs
   * when the plan or the tier fills the stack of the host. It also occurs when `agreeRun` does not have a tier of the
   * option `tiers`. The default is `false`, and the outcome then lists such tiers in `waived` and `skipped`.
   */
  readonly complete?: boolean;
  /**
   * This function gives what the host saw since its last call, for example the calls of an operation. `agree` uses
   * it before the plan and after each tier, and compares the results. Thus a tier that evaluates a part that the plan
   * does not evaluate fails. A fold moves the calls of a part to the compilation, thus with this option the plan has
   * no folds. The tier `folds` then has folds, and `agree` does not compare its calls.
   *
   * @returns What the host saw.
   */
  readonly observe?: () => unknown;
}

/** The tiers that `agree` compares when its options name none. */
const DEFAULT_TIERS: readonly Exclude<Tier, "other">[] = /* @__PURE__ */ Object.freeze(["reference", "traced", "again", "folds", "fixed", "regions", "each"]);

/** The tiers that `agreeRun` has. A run has no tier with fixed names (PLAN.FIXED) and no list of positions (PLAN.EACH), and the stepper does no runs. */
const RUN_TIERS: readonly Exclude<Tier, "other">[] = /* @__PURE__ */ Object.freeze(["reference", "traced", "again", "folds", "regions"]);

/** What each tier did (AGREE.COMPLETE). Each tier of the options is in one of the lists, in the order of the options. */
export interface TierReport {
  /** The tiers that gave the result of the plan. */
  readonly compared: readonly Tier[];
  /** The tiers that compared nothing, because the plan or the tier filled the stack of the host (VALUE.DEPTH). */
  readonly waived: readonly Tier[];
  /** The tiers that `agreeRun` does not have. It is empty in `agree`. */
  readonly skipped: readonly Tier[];
}

/** The outcome of `agree`: the result of the plan, or the first tier that disagrees with it. */
export type Agreement =
  | (TierReport & {
      readonly ok: true;
      readonly result: Result;
      readonly effects: readonly Effect[];
      /**
       * The free reads of the plan that `agreeRun` compared with the reference run (RUN.AGREES-READS). It is absent
       * when no read compared, for example in `agree`.
       */
      readonly reads?: readonly Read[];
    })
  | {
      readonly ok: false;
      readonly tier: Tier;
      /** The result of the plan. */
      readonly plan: Result;
      /** The result of the tier that disagrees. */
      readonly other: Result;
      /** One sentence that tells the difference. */
      readonly reason: string;
    };

/**
 * This function tells if two values are the same for `agree`. Lists and plain records compare item by item and field
 * by field, and the order of the fields does not matter. Each other leaf compares with `Object.is`, thus `-0` is not
 * `0`, and `NaN` is `NaN`. The identity of a list or of a plain record is not compared.
 *
 * Two closures of `fn` are the same when they have the same parameters. Two `Held` values are the same when their
 * errors have the same code and place. Each other object is the same only as itself, unless the rule of the caller
 * tells otherwise.
 *
 * `docEquals` and `sameResult` use the same walk (D20). `docEquals` has no rules for closures, for `Held` values and
 * for a rule of the caller. `sameResult` is for an early cutoff, thus a closure is the same there only as itself, and
 * two errors also need the same reason.
 *
 * @param a - The first value.
 * @param b - The second value.
 * @param equal - The rule of the caller for other values. It answers first, and `undefined` gives the rules above.
 * @returns `true` when the values are the same.
 */
export function sameValue(a: unknown, b: unknown, equal?: (a: unknown, b: unknown) => boolean | undefined): boolean {
  return equalWith(a, b, equal === undefined ? sameInTiers : (x, y) => equal(x, y) ?? sameInTiers(x, y));
}

/** The rules of `sameValue` for the values that two tiers make again: closures and held errors. */
function sameInTiers(x: unknown, y: unknown): boolean | undefined {
  if (isClosure(x) || isClosure(y)) return isClosure(x) && isClosure(y) && docEquals(closureParams(x), closureParams(y));
  if (x instanceof Held || y instanceof Held) return x instanceof Held && y instanceof Held && errorDiffers(x.error, y.error, false) === undefined;
  return undefined;
}

const CLOSURE = /* @__PURE__ */ Symbol.for("coeval.closure");

/** This function gives the parameters of a closure of `fn`, or `undefined` for another function. */
export function closureParams(fn: object): unknown {
  return (fn as { readonly [CLOSURE]?: { readonly params: readonly string[] } })[CLOSURE]?.params;
}

function codeAndPlace(error: EvalError): string {
  return error.place === undefined ? error.code : `${error.code} at [${error.place.join(", ")}]`;
}

/** This function gives the difference of two errors, or `undefined` when they agree. */
function errorDiffers(a: EvalError, b: EvalError, strict: boolean): string | undefined {
  if (a.code !== b.code) return `The plan gives ${codeAndPlace(a)}, and the tier gives ${codeAndPlace(b)}.`;
  if (strict && (a.place === undefined || b.place === undefined)) return `An error ${a.code} has no place.`;
  if (a.place !== undefined && b.place !== undefined && !docEquals(a.place as readonly Key[], b.place as readonly Key[])) {
    return `The error ${a.code} has the place [${a.place.join(", ")}] in the plan, and [${b.place.join(", ")}] in the tier.`;
  }
  if (strict && a.reason !== b.reason) return `The error ${a.code} has another reason in the tier: "${b.reason}" for "${a.reason}".`;
  return undefined;
}

const NOTHING = "The plan or the tier fills the stack of the host, thus the tier compares nothing.";

/** A host stack overflow is the one permitted difference (VALUE.DEPTH): the tiers use different numbers of frames. */
function overflowed(result: Result): boolean {
  return !result.ok && result.error.code === "#DEPTH!" && isStackOverflow(result.error.cause);
}

/** This function gives the difference of two results, or `undefined` when they agree. */
function resultDiffers(a: Result, b: Result, options: AgreeOptions): string | undefined {
  if (a.ok && b.ok) return sameValue(a.value, b.value, options.equal) ? undefined : "The plan and the tier give different values.";
  if (!a.ok && !b.ok) return errorDiffers(a.error, b.error, options.strict === true);
  return a.ok ? `The plan gives a value, and the tier gives ${codeAndPlace((b as { readonly error: EvalError }).error)}.` : `The plan gives ${codeAndPlace(a.error)}, and the tier gives a value.`;
}

/**
 * This function gives the difference of two lists of effects, or `undefined` when they agree (EFFECT.ORDER). When both
 * tiers record the address or the outcome of an effect, these must agree too (AGREE.MOCK).
 */
function effectsDiffer(a: readonly Effect[], b: readonly Effect[], options: AgreeOptions): string | undefined {
  if (a.length !== b.length) return `The plan causes ${a.length} effects, and the tier causes ${b.length}.`;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] as Effect;
    const y = b[index] as Effect;
    if (capText(x.path) !== capText(y.path) || !docEquals(x.place as readonly Key[], y.place as readonly Key[]) || !sameValue(x.payload, y.payload, options.equal)) {
      return `The effect ${index} differs: ${x.kind} at [${x.place.join(", ")}] in the plan, and ${y.kind} at [${y.place.join(", ")}] in the tier.`;
    }
    if (x.address !== undefined && y.address !== undefined && x.address !== y.address) {
      return `The effect ${index} has the address ${x.address} in the plan, and ${y.address} in the tier.`;
    }
    const why = x.outcome !== undefined && y.outcome !== undefined ? resultDiffers(x.outcome, y.outcome, options) : undefined;
    if (why !== undefined) return `The outcome of the effect ${index} differs. ${why}`;
  }
  return undefined;
}

/**
 * This function compares the plan with the tier `fixed` (PLAN.FIXED). The tier declares each name of plain data fixed,
 * with a frozen copy of its value. It evaluates with these copies, thus the folds with fixed names give the result.
 * Then it evaluates with the context of `agree`, thus the code without the fold gives the result. A fold moves the
 * calls of the host to the compilation, thus only the result and the effects compare. An answer without a reason tells
 * that an evaluation compared nothing.
 */
function fixedDiffers(
  machine: Machine,
  doc: unknown,
  context: Context,
  result: Result,
  effects: readonly Effect[],
  given: { readonly declaredType?: string; readonly verb?: string; readonly perform?: Perform },
  options: AgreeOptions,
): { readonly other: Result; readonly reason?: string } | undefined {
  const { perform, ...declared } = given;
  const held = fixedContext(context);
  const plan = prepare(machine, doc, { ...declared, fixed: { names: held.fixed } });
  let waived: { readonly other: Result } | undefined;
  for (const each of [held.context, context]) {
    const tierEffects: Effect[] = [];
    const other = plan.evaluate(each, { effects: tierEffects, ...(perform === undefined ? {} : { perform }) });
    options.observe?.();
    if (overflowed(result) || overflowed(other)) {
      waived = { other };
      continue;
    }
    const reason = resultDiffers(result, other, options) ?? effectsDiffer(effects, tierEffects, options);
    if (reason !== undefined) return { other, reason };
  }
  return waived;
}

/**
 * This function gives the context of the tier `fixed`. Each name of plain data gets a deeply frozen copy of its value,
 * and the record of the fixed names holds the same copy. Each other name keeps its value.
 */
function fixedContext(context: Context): { readonly context: Context; readonly fixed: Readonly<Record<string, unknown>> } {
  const given = context.names;
  const names = Object.create(Object.getPrototypeOf(given) as object | null) as Record<string, unknown>;
  const fixed = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(given)) {
    let field = Object.getOwnPropertyDescriptor(given, key) as PropertyDescriptor;
    if (typeof key === "string" && "value" in field) {
      const copy = sharedCopy(field.value);
      if (copy !== undefined || field.value === undefined) {
        Object.defineProperty(fixed, key, { value: copy, enumerable: true });
        field = { ...field, value: copy };
      }
    }
    Object.defineProperty(names, key, field);
  }
  return { context: { ...context, names }, fixed };
}

/**
 * This function evaluates a document with a plan and with other tiers, and compares the results (PLAN.AGREES). Two
 * results agree when they have the same value by `sameValue`, or errors with the same code, and the same place when
 * both have one. The effects must have the same kinds, places and payloads, in the same order. A language gives its
 * own tier with the option `other`. Each tier gets the mock of the option `perform` (AGREE.MOCK). The outcome names the
 * tiers that compared and the tiers that did not (AGREE.COMPLETE).
 *
 * @param machine - The world and the code of the evaluators.
 * @param doc - The document.
 * @param context - The names and the capabilities at the root.
 * @param options - The tiers, the definitions for the reference, the rules of the comparison, the second tier and the mock.
 * @returns The result of the plan, or the first tier that disagrees and the reason.
 */
export function agree(machine: Machine, doc: unknown, context: Context = makeContext(), options: AgreeOptions = {}): Agreement {
  const declared = {
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.verb === undefined ? {} : { verb: options.verb }),
  };
  const mock = options.perform === undefined ? {} : { perform: options.perform };
  const tierInput: TierInput = { ...mock, ...(options.verb === undefined ? {} : { verb: options.verb }) };
  const observe = options.observe;
  observe?.();
  // A fold moves host calls to the compilation, thus a plan whose calls the host compares has no folds (PLAN.FOLD).
  const folds = observe === undefined;
  const plan = prepare(machine, doc, { ...declared, fold: folds });
  const effects: Effect[] = [];
  const result = plan.evaluate(context, { effects, ...mock });
  const saw = observe?.();

  const compared: Tier[] = [];
  const waived: Tier[] = [];
  /** This function keeps a tier that compared nothing. With the option `complete`, it gives a disagreement. */
  const waive = (tier: Tier, other: Result): Agreement | undefined => {
    waived.push(tier);
    return options.complete === true ? { ok: false, tier, plan: result, other, reason: NOTHING } : undefined;
  };
  const compare = (tier: Tier, other: Result, otherEffects: readonly Effect[] | undefined, calls: boolean): Agreement | undefined => {
    // Each tier takes its own calls from the host, also when nothing compares. Thus the next tier does not get them.
    const sees = observe?.();
    if (overflowed(result) || overflowed(other)) return waive(tier, other);
    const why =
      resultDiffers(result, other, options) ??
      (otherEffects === undefined ? undefined : effectsDiffer(effects, otherEffects, options)) ??
      (observe !== undefined && calls && !sameValue(saw, sees, options.equal) ? "The host saw other calls in the tier." : undefined);
    if (why !== undefined) return { ok: false, tier, plan: result, other, reason: why };
    compared.push(tier);
    return undefined;
  };

  for (const tier of options.tiers ?? DEFAULT_TIERS) {
    let other: Result;
    let otherEffects: Effect[] = [];
    if (tier === "reference") {
      other = reference(machine, doc, context, { ...declared, ...mock, effects: otherEffects, ...(options.definitions === undefined ? {} : { definitions: options.definitions }) });
    } else if (tier === "stepper") {
      other = stepper(machine, doc, context, { ...declared, ...mock, effects: otherEffects, ...(options.profile === undefined ? {} : { profile: options.profile }), ...(options.definitions === undefined ? {} : { definitions: options.definitions }) });
    } else if (tier === "regions") {
      const regions = prepare(machine, doc, { ...declared, fold: folds, regions: jsRegions });
      // The compilation can call the operations of a profile that is a function, and an evaluation does not.
      observe?.();
      other = regions.evaluate(context, { effects: otherEffects, ...mock });
    } else if (tier === "traced") {
      const traced = evaluate(machine, doc, context, { ...declared, ...mock });
      other = traced.result;
      otherEffects = [...traced.effects];
    } else if (tier === "fixed") {
      const why = fixedDiffers(machine, doc, context, result, effects, { ...declared, ...mock }, options);
      if (why?.reason !== undefined) return { ok: false, tier, plan: result, other: why.other, reason: why.reason };
      if (why === undefined) compared.push(tier);
      const refused = why === undefined ? undefined : waive(tier, why.other);
      if (refused !== undefined) return refused;
      continue;
    } else if (tier === "each" && observe === undefined && options.perform === undefined) {
      // Two positions without lists can share one runtime. Thus this tier compares only the results.
      const [first, second] = plan.evaluateEach([context.self, context.self], context) as readonly [Result, Result];
      const each = [first, second].find((one) => overflowed(one) || resultDiffers(result, one, options) !== undefined) ?? second;
      const outcome = compare(tier, each, undefined, false);
      if (outcome !== undefined) return outcome;
      continue;
    } else if (tier === "each") {
      other = plan.evaluateEach([context.self], context, { effects: otherEffects, ...mock })[0] as Result;
    } else if (tier === "folds") {
      other = prepare(machine, doc, { ...declared, fold: !folds }).evaluate(context, { effects: otherEffects, ...mock });
    } else {
      other = plan.evaluate(context, { effects: otherEffects, ...mock });
    }
    // The folds of the tier folds call the host when it compiles. Thus only the result and the effects compare.
    const outcome = compare(tier, other, otherEffects, tier !== "folds");
    if (outcome !== undefined) return outcome;
  }

  if (options.other !== undefined) {
    let given: Result | TierResult;
    try {
      given = options.other(doc, context, tierInput);
    } catch (error) {
      given = thrown(error, "the tier");
    }
    const other = "result" in given ? given.result : given;
    const outcome = compare("other", other, "result" in given ? given.effects : undefined, true);
    if (outcome !== undefined) return outcome;
  }
  return { ok: true, result, effects, compared, waived, skipped: [] };
}

/** The options of `agreeRun`: the options of `agree` without the second tier of a language. */
export interface AgreeRunOptions extends Omit<AgreeOptions, "other" | "perform"> {
  /**
   * The host of the run of the plan (RUN.AGREES). A recorder wraps it, and each other tier replays the log of that run.
   * Thus the host does each effect one time. Without it, an effect gives its payload.
   */
  readonly perform?: Perform;
}

/** The function `perform` of one run, with the effects that it got and the waits of `all` that settled. */
interface Watched {
  readonly perform: Perform;
  readonly effects: Effect[];
  readonly settles: ReplaySettle[];
}

/**
 * This function wraps the function `perform` of a run. The wrapper keeps each effect and each wait of `all` that
 * settles. It gives each effect to the inner function, and each call of its journal to the inner journal.
 */
function watched(perform: Perform): Watched {
  const effects: Effect[] = [];
  const settles: ReplaySettle[] = [];
  const journal = relay(perform, (all, item) => {
    settles.push({ all, item });
  });
  const host = (effect: Effect): unknown => {
    effects.push(effect);
    return perform(effect);
  };
  return { perform: Object.assign(host, { [JOURNAL]: journal }), effects, settles };
}

function settleText(settle: ReplaySettle | undefined): string {
  return settle === undefined ? "no item" : `the item ${settle.item} of ${settle.all}`;
}

/** This function gives the first difference of two orders of the waits of `all`, or `undefined` when they agree. */
function settlesDiffer(a: readonly ReplaySettle[], b: readonly ReplaySettle[]): string | undefined {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];
    if (x?.all !== y?.all || x?.item !== y?.item) return `The wait ${index} settles ${settleText(x)} in the plan, and ${settleText(y)} in the tier.`;
  }
  return undefined;
}

/** The roots beside `self` that a value without static reads keeps whole (READS.KEPT). */
const KEPT_ROOTS: readonly string[] = /* @__PURE__ */ Object.freeze(["names", "world", "event", "caps"]);

/**
 * This function tells if the plan does not know the reads of a run. A value without static reads keeps each root
 * (READS.KEPT), thus the list holds a kept read of each whole root.
 */
function readsUnknown(reads: readonly Read[]): boolean {
  return KEPT_ROOTS.every((root) => reads.some((read) => read.kept === true && read.path.length === 1 && read.path[0] === root));
}

/**
 * This function gives the reads that `agreeRun` compares: the free reads of the resolutions (RUN.AGREES-READS). A
 * kept read is the bound of the plan for the later reads of a value, and the reference has no such bound.
 */
function resolutions(reads: readonly Read[]): readonly Read[] {
  return reads.filter((read) => read.free && read.kept !== true);
}

/** This function gives the text of a value of a trace. It does not throw for a bigint or a record with a cycle. */
function valueText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? describe(value);
  } catch {
    return describe(value);
  }
}

function pathText(path: readonly unknown[] | undefined): string {
  if (path === undefined) return "no read";
  try {
    return JSON.stringify(path);
  } catch {
    return path.map(String).join(", ");
  }
}

/**
 * This function gives the rule of a comparison of reads. The rule of the caller answers first. Each tier makes its
 * own nodes of a tree and its own adopted things. Thus two host things are the same when they have the same label,
 * and they are nodes or have the same JSON object.
 */
function sameThing(equal: AgreeOptions["equal"]): (a: unknown, b: unknown) => boolean | undefined {
  return (a, b) => {
    const told = equal?.(a, b);
    if (told !== undefined) return told;
    if (!isHostThing(a) || !isHostThing(b)) return undefined;
    if (a.label !== b.label) return false;
    if (a.label.startsWith("node ")) return true;
    try {
      return Object.is(a.toJson(), b.toJson());
    } catch {
      return false;
    }
  };
}

/** This function gives the difference of what two reads reached, or `undefined` when they agree. */
function reachedDiffers(a: Result, b: Result, equal: (a: unknown, b: unknown) => boolean | undefined, strict: boolean): string | undefined {
  if (a.ok && b.ok) return sameValue(a.value, b.value, equal) ? undefined : "The read reaches another value in the tier.";
  if (!a.ok && !b.ok) {
    if (a.error.code !== b.error.code) return `The read gives ${a.error.code} in the plan, and ${b.error.code} in the tier.`;
    return strict && a.error.reason !== b.error.reason ? `The read gives ${a.error.code} with another reason in the tier: "${b.error.reason}" for "${a.error.reason}".` : undefined;
  }
  if (!b.ok) return `The read reaches a value in the plan, and ${b.error.code} in the tier.`;
  return `The read gives ${(a as { readonly error: EvalError }).error.code} in the plan, and a value in the tier.`;
}

/**
 * This function gives the first difference of the reads of the plan and of a tier, or `undefined` when they agree
 * (RUN.AGREES-READS). Only the free reads of the resolutions compare, in their order. When the plan does not know its
 * reads, the function compares nothing.
 */
function readsDiffer(plan: readonly Read[], tier: readonly Read[], options: AgreeOptions): string | undefined {
  if (readsUnknown(plan)) return undefined;
  const a = resolutions(plan);
  const b = resolutions(tier);
  const equal = sameThing(options.equal);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];
    if (x === undefined || y === undefined || !sameValue(x.path, y.path, equal)) {
      return `The free read ${index} is ${pathText(x?.path)} in the plan, and ${pathText(y?.path)} in the tier.`;
    }
    const why = reachedDiffers(x.reached, y.reached, equal, options.strict === true);
    if (why !== undefined) return `The free read ${index} of ${pathText(x.path)} differs. ${why}`;
  }
  return undefined;
}

/**
 * This function compares the run of a document in a plan with its run in other tiers (RUN.AGREES). First the plan
 * starts the run with a recorder around the host. Then each tier replays the log of that run. These tiers are the
 * reference run, the traced run, a second run of the plan and the plan with the other choice of folds.
 *
 * The rules of `agree` compare the results and the effects, with their addresses and outcomes. A tier must also
 * settle the waits of each `all` in the order of the plan, thus a replay keeps the order of the waits.
 *
 * The reference run must also give the free reads of the plan, in their order (RUN.AGREES-READS). Another replay of
 * the plan records these reads. A kept read does not compare. When the plan keeps each root, its reads are not known,
 * and no read compares. The outcome names the tiers that compared and the tiers that did not (AGREE.COMPLETE).
 *
 * One replayer of the log serves each tier and the replay for the reads (RUN.AGREES-ONE-REPLAYER). The replayer keeps
 * no state of a run (RUN.REPLAY-RUNS), thus each tier replays the same log as with a replayer of its own.
 *
 * @param machine - The world, the evaluators and the runners.
 * @param doc - The document.
 * @param context - The names and the capabilities at the root.
 * @param options - The tiers, the definitions for the reference, the rules of the comparison and the host.
 * @returns The result of the plan, or the first tier that disagrees and the reason.
 */
export async function agreeRun(machine: Machine, doc: unknown, context: Context = makeContext(), options: AgreeRunOptions = {}): Promise<Agreement> {
  const declared = {
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.verb === undefined ? {} : { verb: options.verb }),
  };
  const observe = options.observe;
  observe?.();
  // A fold moves host calls to the compilation, thus a plan whose calls the host compares has no folds (PLAN.FOLD).
  const folds = observe === undefined;
  const plan = prepare(machine, doc, { ...declared, fold: folds });
  const recording = recorder(options.perform);
  const first = watched(recording.perform);
  const result = await plan.run(context, { perform: first.perform });
  const saw = observe?.();
  const log = recording.log();
  // The reads of the plan come from another replay, thus the run of the plan above keeps its folds (PLAN.FOLD).
  let planReads: readonly Read[] | undefined;
  let compared: readonly Read[] | undefined;
  // The kernel tells the journal the count of the waits that settled, thus one replayer serves each tier (RUN.AGREES-ONE-REPLAYER).
  const replay = replayer(log);
  const comparedTiers: Tier[] = [];
  const waived: Tier[] = [];
  const skipped: Tier[] = [];

  for (const tier of options.tiers ?? RUN_TIERS) {
    if (!RUN_TIERS.includes(tier)) {
      if (options.complete === true) return { ok: false, tier, plan: result, other: result, reason: `A run does not have the tier ${tier}.` };
      skipped.push(tier);
      continue;
    }
    const tierReplay = watched(replay);
    const host = { perform: tierReplay.perform };
    let other: Result;
    let tierReads: Read[] | undefined;
    if (tier === "reference") {
      tierReads = [];
      other = await referenceRun(machine, doc, context, { ...declared, ...host, reads: tierReads, ...(options.definitions === undefined ? {} : { definitions: options.definitions }) });
    } else if (tier === "traced") {
      other = (await run(machine, doc, context, { ...declared, ...host })).result;
    } else if (tier === "regions") {
      const regions = prepare(machine, doc, { ...declared, fold: folds, regions: jsRegions });
      observe?.();
      other = await regions.run(context, host);
    } else if (tier === "folds") {
      other = await prepare(machine, doc, { ...declared, fold: !folds }).run(context, host);
    } else {
      other = await plan.run(context, host);
    }
    // The folds of the tier folds call the host when it compiles. Thus only its result, effects and waits compare.
    const compareCalls = observe !== undefined && tier !== "folds";
    const calls = observe?.();
    if (overflowed(result) || overflowed(other)) {
      if (options.complete === true) return { ok: false, tier, plan: result, other, reason: NOTHING };
      waived.push(tier);
      continue;
    }
    let why =
      resultDiffers(result, other, options) ??
      effectsDiffer(first.effects, tierReplay.effects, options) ??
      settlesDiffer(first.settles, tierReplay.settles) ??
      (compareCalls && !sameValue(saw, calls, options.equal) ? "The host saw other calls in the tier." : undefined);
    if (why === undefined && tierReads !== undefined) {
      if (planReads === undefined) {
        const reads: Read[] = [];
        await plan.run(context, { perform: replay, reads });
        // The calls of this replay are not a tier, thus the next tier compares only its own calls.
        observe?.();
        planReads = reads;
      }
      why = readsDiffer(planReads, tierReads, options);
      if (why === undefined && !readsUnknown(planReads)) compared = resolutions(planReads);
    }
    if (why !== undefined) return { ok: false, tier, plan: result, other, reason: why };
    comparedTiers.push(tier);
  }
  return { ok: true, result, effects: first.effects, compared: comparedTiers, waived, skipped, ...(compared === undefined ? {} : { reads: compared }) };
}

/** The result of `agreeTypes`: the agreement of a check of types and a traced evaluation (STATIC.TYPES-AGREE). */
export type TypeAgreement =
  | {
      readonly ok: true;
      /** `false` when the document has an issue, or a value breaks a position of an imprecise type. The rule then tells nothing. */
      readonly checked: boolean;
      /** The number of the values of the trace that the rule examined. */
      readonly values: number;
    }
  | {
      readonly ok: false;
      /** `value`: a value is not in the type of its place. `argument`: it is not in the type that its position needs. `error`: a type error of the kernel. */
      readonly clause: "value" | "argument" | "error";
      /** The keys of the place, as texts. */
      readonly place: readonly string[];
      readonly reason: string;
    };

/** The options of `agreeTypes`: the options of `check`, and `guards`. */
export interface AgreeTypesOptions extends CheckOptions {
  /** `true`: the evaluation tests each boundary (PLAN.GUARD). The rule then holds for each context. The default is `false`. */
  readonly guards?: boolean;
}

/** The type errors of the kernel, by the evaluator that gives them (STATIC.TYPES-AGREE). */
const TYPE_ERRORS: Readonly<Record<string, string>> = {
  "formula.op": "#NAME?",
  "formula.if": "#VALUE!",
  "formula.and": "#VALUE!",
  "formula.or": "#VALUE!",
};

/**
 * This function examines the agreement rule for types (STATIC.TYPES-AGREE, D148). A document with no issue evaluates
 * with a trace. Each value of the trace is a member of the type of its place. A value of a precise type is also a member
 * of the type that its position needs. No document with precise parts gives a type error of the kernel.
 *
 * A language imports this function for its own property tests, with `agree`. A failure tells that a signature, a type
 * rule, a cover or a root type does not hold. A value that breaks a position of an imprecise type ends the promise, and
 * the result then has `checked: false` (TYPE.GRADUAL).
 *
 * @param machine - The world and the code of the evaluators, with their type rules.
 * @param doc - The document.
 * @param context - The context. Its roots are members of the root types.
 * @param options - The options of `check`, with the root types, and `guards`.
 * @returns The agreement, or the first place that breaks it.
 */
export function agreeTypes(machine: Machine, doc: unknown, context: Context = makeContext(), options: AgreeTypesOptions = {}): TypeAgreement {
  const typing = typeCheck(machine, doc, options);
  if (typing.issues.length > 0) return { ok: true, checked: false, values: 0 };
  const keyOf = (path: readonly unknown[]): string => JSON.stringify(path.map(String));
  const places = new Map(typing.places.map((item) => [keyOf(item.place), item]));
  const domains = machine.domains;
  const guards = options.guards === true ? boundariesOf(typing, domains) : undefined;
  const given = { ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }), ...(guards === undefined ? {} : { guards }) };
  const stack: TraceNode[] = [evaluate(machine, doc, context, given).trace];
  const nodes: TraceNode[] = [];
  while (stack.length > 0) {
    const node = stack.pop() as TraceNode;
    nodes.push(node);
    stack.push(...node.children);
  }
  // A value that breaks a position of an imprecise type leaves the promise of each later type (K28).
  for (const node of nodes) {
    const place = places.get(keyOf(node.path));
    if (place?.expected === undefined || !node.result.ok || isPrecise(place.type, domains)) continue;
    if (!member(node.result.value, place.expected, domains)) return { ok: true, checked: false, values: 0 };
  }
  // The walk goes from the end, thus a part comes before the kind that reads it, and a finding names the origin.
  let values = 0;
  for (const node of nodes.reverse()) {
    const place = places.get(keyOf(node.path));
    if (place === undefined) continue;
    const at = node.path.map(String);
    if (!node.result.ok) {
      const parts = node.children.map((child) => places.get(keyOf(child.path)));
      const decided = node.children.every((child) => child.result.ok) && parts.every((part) => part?.expected !== undefined && isPrecise(part.type, domains));
      const code = TYPE_ERRORS[node.answer.evaluator ?? ""];
      if (decided && node.result.error.code === code) return { ok: false, clause: "error", place: at, reason: `The document gives ${code}, but it checks with no issue.` };
      continue;
    }
    const value = node.result.value;
    values += 1;
    if (!member(value, place.type, domains)) return { ok: false, clause: "value", place: at, reason: `The value ${valueText(value)} is not a member of ${typeText(place.type)}.` };
    if (place.expected !== undefined && !member(value, place.expected, domains)) {
      return { ok: false, clause: "argument", place: at, reason: `The value ${valueText(value)} is not a member of the needed type ${typeText(place.expected)}.` };
    }
  }
  return { ok: true, checked: true, values };
}
