// A plan that counts its parts at its first evaluations, and then changes to a faster plan (K16, D310).
import { context as otelContext, ROOT_CONTEXT, trace, type Context as OtelContext, type ContextManager } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Context, type Effect, type Machine, type Read, type RegionCompiler, type Result, STD_MACHINE, context, formulaMachine, generate, isHostThing, jsRegions, ok, prepare, THING } from "./index.ts";
import { makeFunction, regionsWith } from "./regions.ts";
import { hotParts, hotRegions, type NameCounts, prepareTuned, TUNE_AFTER, TUNE_ATTRIBUTES, TUNE_DURATION, TUNE_SPAN, type TuneProfile } from "./tune.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

const ref = (...path: unknown[]): unknown => ({ type: "ref", value: path });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });
const fn = (params: readonly string[], body: unknown): unknown => ({ type: "fn", value: { params, body } });
const call = (target: unknown, ...args: unknown[]): unknown => ({ type: "call", value: { fn: target, args } });

const OPS = { add: (a: number, b: number) => a + b, mul: (a: number, b: number) => a * b, size: (a: unknown) => (Array.isArray(a) ? a.length : 0) };

/** A formula machine that counts the calls of its operation `mul`. */
function counting(): { readonly machine: Machine; readonly calls: () => number } {
  let calls = 0;
  const machine = formulaMachine({ ops: { ...OPS, mul: (a: number, b: number) => ((calls += 1), a * b) }, pure: true });
  return { machine, calls: () => calls };
}

const nameOf = (profile: TuneProfile, name: string): NameCounts | undefined => profile.names.find((each) => each.name === name);

/** The price of a row plus a product of two settings of the host. */
const PRICE = op("add", ref("self", "price"), op("mul", ref("names", "rate"), ref("names", "tax")));
const at = (price: unknown, names: Readonly<Record<string, unknown>>): Context => context({ self: { price }, names });

describe("a plan that tunes itself", () => {
  it("[TUNE.COUNT] each part counts its calls, its errors, and the kinds of its inputs and of its values", () => {
    const plan = prepareTuned(formulaMachine({ ops: OPS, pure: true }), PRICE, { after: 10 });
    expect(plan.profile()).toMatchObject({ evaluations: 0, fixed: [] });
    expect(plan.profile().parts.every((part) => part.calls === 0 && part.gives.length === 0)).toBe(true);
    // The fold of a closed part evaluates it one time in the compilation, and the counts do not have that call.
    const closed = prepareTuned(formulaMachine({ ops: OPS, pure: true }), op("mul", 2, 3));
    expect(closed.profile().parts.map((part) => part.calls)).toEqual([0, 0, 0]);
    expect([closed.evaluate(), closed.profile().parts.at(-1)?.calls]).toEqual([ok(6), 1]);
    plan.evaluate(at(1, { rate: 2, tax: 3 }));
    plan.evaluate(at("a", { rate: 2, tax: 4 }));
    plan.evaluate(at(1, { rate: 2 }));
    const profile = plan.profile();
    expect(plan.stage).toBe("counting");
    expect(profile.evaluations).toBe(3);
    // The root is the last part, and each part comes after its own parts.
    expect(profile.parts.at(-1)).toMatchObject({ place: [], calls: 3, errors: 1, takes: [["number", "text"], ["number"]], gives: ["number", "text"] });
    expect(profile.parts.filter((part) => part.errors > 0)).toHaveLength(3);
    expect(nameOf(profile, "rate")).toEqual({ name: "rate", calls: 6, kinds: ["number"], same: true });
    expect(nameOf(profile, "tax")).toMatchObject({ same: false });
  });

  it("[TUNE.COUNT] the kinds tell a list, a record, a host thing, a closure and a null apart, and a run counts too", async () => {
    const values: readonly [unknown, string][] = [[null, "null"], [true, "boolean"], [[1], "list"], [{ a: 1 }, "record"], [() => 1, "function"], [{ [THING]: true, resolve: () => ok(1) }, "thing"], [undefined, "other"], [1n, "other"]];
    expect(values.filter(([value]) => isHostThing(value))).toHaveLength(1);
    for (const [value, kind] of values) {
      const plan = prepareTuned(formulaMachine({ ops: OPS }), ref("names", "x"), { after: 5 });
      plan.evaluate(context({ names: { x: value } }));
      await plan.run(context({ names: { x: value } }));
      expect(nameOf(plan.profile(), "x")).toMatchObject({ calls: 2, kinds: [kind], same: true });
      expect(plan.profile()).toMatchObject({ evaluations: 2, parts: [{ place: [], calls: 2 }] });
    }
    // The counts start no code of a getter, and a proxy that throws does not stop an evaluation.
    let starts = 0;
    const getter = Object.defineProperty({}, "x", { enumerable: true, get: () => (starts += 1) }) as Record<string, unknown>;
    const machine = formulaMachine({ ops: OPS });
    const plain = prepare(machine, ref("names", "x"));
    plain.evaluate({ ...context(), names: getter });
    const each = starts;
    const plan = prepareTuned(machine, ref("names", "x"), { after: 5 });
    plan.evaluate({ ...context(), names: getter });
    expect(starts).toBe(2 * each);
    expect(nameOf(plan.profile(), "x")).toMatchObject({ same: false, kinds: [] });
  });

  it("[TUNE.HOT] the hot parts are the places where hot code starts, and the part with the most calls is the first one", () => {
    // The closure of the names calls its body 5 times in each evaluation. The branch of `if` is cold.
    const body = op("add", ref("names", "n"), 1);
    const doc = { type: "let", value: { bind: { f: fn(["n"], body) }, body: op("add", call(ref("names", "f"), 1), call(ref("names", "f"), call(ref("names", "f"), 2))) } };
    const plan = prepareTuned(formulaMachine({ ops: OPS }), doc, { after: 50 });
    for (let index = 0; index < 4; index += 1) expect(plan.evaluate()).toEqual(ok(6));
    const profile = plan.profile();
    const hot = hotParts(profile);
    expect(hot.map((part) => part.calls)).toEqual([12, 4]);
    expect(hot[0]?.place.at(-1)).toBe("body");
    expect(hot[0]).toMatchObject({ takes: [["number"], ["number"]], gives: ["number"] });
    expect(hot[1]?.place).toEqual([]);
    expect(hotParts(profile, 5).map((part) => part.calls)).toEqual([12]);
    expect(hotParts(profile, 13)).toEqual([]);
    expect(hotParts(prepareTuned(STD_MACHINE, 1).profile())).toEqual([]);
  });

  it("[TUNE.CHANGE] a hot name with one value becomes a fixed name, thus its pure part does no more work", () => {
    const { machine, calls } = counting();
    const plan = prepareTuned(machine, PRICE, { after: 3 });
    const names = { rate: 2, tax: 3 };
    for (let index = 0; index < 3; index += 1) expect(plan.evaluate(at(index, names))).toEqual(ok(index + 6));
    expect([plan.stage, calls()]).toEqual(["counting", 3]);
    expect(plan.evaluate(at(9, names))).toEqual(ok(15));
    expect(plan.stage).toBe("tuned");
    expect(plan.profile()).toMatchObject({ evaluations: 3, fixed: ["rate", "tax"] });
    const after = calls();
    for (let index = 0; index < 50; index += 1) expect(plan.evaluate(at(index, names))).toEqual(ok(index + 6));
    expect(calls()).toBe(after);
    // Another value, another kind and a missing name get the general code, and the counts stay.
    expect(plan.evaluate(at(1, { rate: 2, tax: 5 }))).toEqual(ok(11));
    expect(plan.evaluate(at(1, { rate: 2 }))).toMatchObject({ ok: false, error: { code: "#NAME?" } });
    expect(plan.evaluate(at(1, names))).toEqual(ok(7));
    expect(plan.profile().evaluations).toBe(3);
  });

  it("[TUNE.CHANGE] a name with two values, a cold name, a value that can change and the fixed names of the host keep their meaning", () => {
    const { machine } = counting();
    const fixedAfter = (doc: unknown, contexts: readonly Context[], options = {}): readonly string[] => {
      const plan = prepareTuned(machine, doc, { after: contexts.length, ...options });
      for (const each of [...contexts, contexts[0] as Context]) expect(plan.evaluate(each)).toEqual(prepare(machine, doc).evaluate(each));
      expect(plan.stage).toBe("tuned");
      return plan.profile().fixed;
    };
    expect(fixedAfter(PRICE, [at(1, { rate: 2, tax: 3 }), at(1, { rate: 2, tax: 4 })])).toEqual(["rate"]);
    // No evaluation reads the name of the cold branch, thus it stays free.
    const branch = { type: "if", value: { test: ref("self", "price"), then: ref("names", "warm"), else: ref("names", "cold") } };
    expect(fixedAfter(branch, [at(true, { warm: 1, cold: 2 })])).toEqual(["warm"]);
    const list = [1, 2];
    const plan = prepareTuned(machine, op("size", ref("names", "list")), { after: 1 });
    plan.evaluate(context({ names: { list } }));
    expect(plan.evaluate(context({ names: { list } }))).toEqual(ok(2));
    list.push(3);
    expect(plan.evaluate(context({ names: { list } }))).toEqual(ok(3));
    expect(plan.profile().fixed).toEqual([]);
    expect(fixedAfter(PRICE, [at(1, { rate: 2, tax: 3 })], { fixed: { names: { rate: 7 } } })).toEqual(["rate", "tax"]);
  });

  it("[TUNE.CHANGE] a list of positions changes the plan in its middle, and the positions after the change get the faster plan", () => {
    const { machine, calls } = counting();
    const plan = prepareTuned(machine, PRICE, { after: 4 });
    const rows = Array.from({ length: 40 }, (_, price) => ({ price }));
    const sheet = context({ names: { rate: 2, tax: 3 } });
    expect(plan.evaluateEach([], sheet)).toEqual([]);
    expect(plan.evaluateEach(rows.slice(0, 3), sheet)).toEqual([ok(6), ok(7), ok(8)]);
    expect(plan.evaluateEach(rows, sheet)).toEqual(prepare(formulaMachine({ ops: OPS }), PRICE).evaluateEach(rows, sheet));
    expect(plan.profile()).toMatchObject({ evaluations: 4, fixed: ["rate", "tax"] });
    // Four counted positions, and one fold in the second compilation.
    expect(calls()).toBeLessThanOrEqual(6);
    expect(plan.evaluateEach([], sheet)).toEqual([]);
  });

  it("[TUNE.SAME] the counting plan and the faster plan give the results of prepare on generated documents, with contexts whose types change between evaluations", async () => {
    const term = fc.letrec<{ readonly term: unknown }>((tie) => ({
      term: fc.oneof(
        { maxDepth: 4, withCrossShrink: true },
        fc.oneof(fc.integer({ min: -3, max: 3 }), fc.constantFrom(ref("self", "a"), ref("names", "n"), ref("names", "m"), ref("names", "m", "c"), ref("names", "none"), ref("self"), ref("caps"))),
        fc.tuple(fc.constantFrom("add", "mul", "absent"), tie("term"), tie("term")).map(([name, a, b]) => op(name, a, b)),
        fc.tuple(tie("term"), tie("term")).map(([bound, body]) => ({ type: "let", value: { bind: { n: bound }, body } })),
        fc.tuple(tie("term"), tie("term")).map(([a, body]) => call(fn(["n"], body), a)),
      ),
    })).term;
    const value = fc.oneof(fc.integer({ min: 0, max: 2 }), fc.constantFrom("a", -0, Number.NaN, null, Object.freeze({ c: 1 }), Object.freeze({ c: "b" })), fc.record({ c: fc.integer() }));
    const one = fc.record({ a: value, n: value, m: value }).map(({ a, n, m }) => context({ self: { a }, names: { n, m } }));
    // The first contexts are one context again and again, thus names become fixed. The contexts after them are free.
    const contexts = fc.tuple(one, fc.array(one, { minLength: 1, maxLength: 5 })).map(([first, others]) => [first, first, first, ...others, first]);
    const machine = formulaMachine({ ops: OPS, pure: true });
    let fixed = 0;
    let regions = 0;
    await fc.assert(
      fc.property(term, contexts, (doc, list) => {
        const plan = prepareTuned(machine, doc, { after: 2 });
        const generated = prepareTuned(machine, doc, { after: 2, regions: jsRegions });
        const reference = prepare(machine, doc, { fold: false });
        for (const each of list) {
          expect(plan.evaluate(each)).toEqual(reference.evaluate(each));
          expect(generated.evaluate(each)).toEqual(reference.evaluate(each));
        }
        regions += generated.profile().regions;
        const reads = (evaluate: (options: { readonly reads: Read[] }) => Result): readonly Read[] => {
          const out: Read[] = [];
          evaluate({ reads: out });
          return out;
        };
        const last = list.at(-1) as Context;
        expect(reads((options) => plan.evaluate(last, options))).toEqual(reads((options) => prepare(machine, doc).evaluate(last, options)));
        fixed += plan.profile().fixed.length;
      }),
      { numRuns: scaled(200), seed: seedAt(310) },
    );
    expect(fixed).toBeGreaterThan(50);
    expect(regions).toBeGreaterThan(20);
  });

  /** A compiler of regions that keeps the text of each function that it makes. */
  const kept = (): { readonly regions: RegionCompiler; readonly texts: string[] } => {
    const texts: string[] = [];
    return { regions: regionsWith((params, body) => (texts.push(body), makeFunction(params, body))), texts };
  };

  /** This function gives the count of the references with a quick read in the text of a region. */
  const quickReads = (text: string): number => text.split("break b").length - 1;

  /** A branch that adds one to a name, and a branch that multiplies three times. */
  const BRANCH = { type: "if", value: { test: ref("names", "warm"), then: op("add", ref("names", "n"), 1), else: op("mul", ref("names", "n"), op("mul", ref("names", "n"), ref("names", "n"))) } };
  const branchAt = (warm: boolean, n: unknown): Context => context({ names: { warm, n } });

  it("[TUNE.REGION] generated code has the hot parts only, and a branch that no evaluation took keeps its closures", () => {
    const machine = formulaMachine({ ops: OPS, pure: true });
    const all = kept();
    prepare(machine, BRANCH, { regions: all.regions });
    const hot = kept();
    const plan = prepareTuned(machine, BRANCH, { after: 20, regions: hot.regions });
    for (let n = 0; n < 20; n += 1) expect(plan.evaluate(branchAt(true, n))).toEqual(ok(n + 1));
    expect([hot.texts.length, plan.profile().regions]).toEqual([0, 0]);
    expect(plan.evaluate(branchAt(true, 4))).toEqual(ok(5));
    expect([all.texts.length, hot.texts.length, plan.profile().regions]).toEqual([1, 1, 1]);
    // The cold branch has two operations and three reads. The region of the counts has one call of its closure instead.
    expect(hot.texts[0]?.length).toBeLessThan((all.texts[0]?.length ?? 0) * 0.6);
    expect(plan.evaluate(branchAt(false, 3))).toEqual(ok(27));
    expect(plan.evaluate(branchAt(false, undefined))).toEqual(prepare(machine, BRANCH).evaluate(branchAt(false, undefined)));
    // One evaluation of ten is the least share, and one of twenty is below it.
    for (const [cold, reads] of [[2, 5], [1, 2]] as const) {
      const own = kept();
      const mixed = prepareTuned(machine, BRANCH, { after: 20, regions: own.regions });
      for (let n = 0; n < 21; n += 1) mixed.evaluate(branchAt(n >= cold, n));
      expect(own.texts.map(quickReads)).toEqual([reads]);
    }
  });

  it("[TUNE.REGION] a reference that gave no primitive value keeps its closure, and a plan with no hot part of two documents has no region", () => {
    const machine = formulaMachine({ ops: OPS, pure: true });
    const doc = op("add", op("size", ref("names", "list")), ref("names", "n"));
    const own = kept();
    const plan = prepareTuned(machine, doc, { after: 3, regions: own.regions });
    for (let n = 0; n < 4; n += 1) expect(plan.evaluate(context({ names: { list: [n], n } }))).toEqual(ok(n + 1));
    // The quick read has a block for each reference. Only the number has one.
    expect(own.texts.map(quickReads)).toEqual([1]);
    expect(plan.evaluate(context({ names: { list: 7, n: 2 } }))).toEqual(ok(2));
    const alone = prepareTuned(machine, op("size", ref("names", "list")), { after: 1, regions: own.regions });
    for (let n = 0; n < 2; n += 1) alone.evaluate(context({ names: { list: [n, n] } }));
    expect([alone.stage, alone.profile().regions]).toEqual(["tuned", 0]);
  });

  it("[TUNE.REGION] a host gives the counts of one plan to prepare, and a place without counts goes to the compiler", () => {
    const machine = formulaMachine({ ops: OPS, pure: true });
    const plan = prepareTuned(machine, BRANCH, { after: 50 });
    for (let n = 0; n < 10; n += 1) plan.evaluate(branchAt(true, n));
    // The counts are JSON, thus a host can store them.
    const stored = JSON.parse(JSON.stringify(plan.profile())) as TuneProfile;
    const textsOf = (regions: (own: RegionCompiler) => RegionCompiler): readonly string[] => {
      const own = kept();
      const made = prepare(machine, BRANCH, { regions: regions(own.regions) });
      expect([made.evaluate(branchAt(true, 1)), made.evaluate(branchAt(false, 2))]).toEqual([ok(2), ok(8)]);
      return own.texts;
    };
    const all = textsOf((own) => own);
    expect(textsOf((own) => hotRegions(own, stored))[0]?.length).toBeLessThan(all[0]?.length ?? 0);
    expect(textsOf((own) => hotRegions(own, stored, 0))).toEqual(all);
    expect(textsOf((own) => hotRegions(own, stored, 11))).toEqual([]);
    expect(textsOf((own) => hotRegions(own, { evaluations: 10, parts: [] }))).toEqual(all);
  });

  it("[TUNE.REGION] a host that refuses generated code gets the closures, and the plan has no region", () => {
    const refuses = regionsWith(() => {
      throw new EvalError("refused");
    });
    const plan = prepareTuned(formulaMachine({ ops: OPS, pure: true }), PRICE, { after: 2, regions: refuses });
    for (let index = 0; index < 5; index += 1) expect(plan.evaluate(at(index, { rate: index, tax: 3 }))).toEqual(ok(index * 4));
    expect(plan.profile()).toMatchObject({ regions: 0 });
  });

  it("[TUNE.SAME] the standard machine gives the same results and effects on generated documents, before and after the change", () => {
    const base = context({ self: { n: 1 }, names: { x: 2 }, caps: ["log"] });
    const other = context({ self: { n: "a" }, names: { x: Object.freeze([1]) }, caps: [] });
    for (let index = 0; index < scaled(400); index += 1) {
      const seed = seedAt(0, index);
      const doc = generate(STD_MACHINE.world, { seed });
      const plan = prepareTuned(STD_MACHINE, doc, { after: 1 });
      const plain = prepare(STD_MACHINE, doc);
      for (const each of [base, base, other, base]) {
        const lists: readonly [Effect[], Effect[]] = [[], []];
        const [tuned, want] = [plan.evaluate(each, { effects: lists[0] }), plain.evaluate(each, { effects: lists[1] })];
        // A closure is a new function at each evaluation.
        const text = (result: unknown): string => JSON.stringify(result, (_key, value: unknown) => (typeof value === "function" ? "function" : typeof value === "bigint" ? String(value) : value)) ?? "none";
        expect(text([tuned, lists[0]]), `seed ${String(seed)}`).toBe(text([want, lists[1]]));
      }
      expect(plan.stage).toBe("tuned");
    }
  });

  it("[TUNE.CHANGE] the option after is a whole number of 1 or more, and the default is TUNE_AFTER", () => {
    for (const after of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => prepareTuned(STD_MACHINE, 1, { after })).toThrow(RangeError);
    const plan = prepareTuned(STD_MACHINE, 1);
    for (let index = 0; index < TUNE_AFTER; index += 1) plan.evaluate();
    expect(plan.stage).toBe("counting");
    plan.evaluate();
    expect([plan.stage, plan.root.code !== undefined, plan.traced, plan.machine === STD_MACHINE]).toEqual(["tuned", true, false, true]);
  });
});

/** A context manager for synchronous code only. */
class SyncContext implements ContextManager {
  private now: OtelContext = ROOT_CONTEXT;
  active(): OtelContext {
    return this.now;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(next: OtelContext, run: F, thisArg?: ThisParameterType<F>, ...args: A): ReturnType<F> {
    const before = this.now;
    this.now = next;
    try {
      return run.call(thisArg, ...args);
    } finally {
      this.now = before;
    }
  }
  bind<T>(_context: OtelContext, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    return this;
  }
}

describe("the telemetry of a plan that tunes itself", () => {
  const capture = captureTelemetry();
  let unregister: () => void;
  beforeAll(() => {
    unregister = capture.register();
    otelContext.setGlobalContextManager(new SyncContext());
  });
  beforeEach(() => capture.reset());
  afterAll(async () => {
    unregister();
    otelContext.disable();
    await capture.shutdown();
  });

  it("[TUNE.TELEMETRY] one change has one span under the span of the host and one point of the histogram, and no name or value of the document", async () => {
    const plan = prepareTuned(formulaMachine({ ops: OPS }), op("add", ref("self", "secretPrice"), op("mul", ref("names", "secretRate"), 2)), { after: 2 });
    const each = context({ self: { secretPrice: 1 }, names: { secretRate: 3 } });
    const parent = trace.getTracer("host").startSpan("host");
    otelContext.with(trace.setSpan(otelContext.active(), parent), () => {
      for (let index = 0; index < 6; index += 1) plan.evaluate(each);
    });
    parent.end();
    const spans = (await capture.spans()).filter((span) => span.name === TUNE_SPAN);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.attributes).toEqual({ [TUNE_ATTRIBUTES.outcome]: "fixed", [TUNE_ATTRIBUTES.evaluations]: 2, [TUNE_ATTRIBUTES.parts]: 5, [TUNE_ATTRIBUTES.hot]: 1, [TUNE_ATTRIBUTES.fixed]: 1, [TUNE_ATTRIBUTES.regions]: 0 });
    expect(spans[0]?.spanContext().traceId).toBe(parent.spanContext().traceId);
    const points = (await capture.metricPoints()).filter((point) => point.name === TUNE_DURATION);
    expect(points.map((point) => point.attributes)).toEqual([{ [TUNE_ATTRIBUTES.outcome]: "fixed" }]);
    expect(await capture.logRecords()).toEqual([]);
    expect(JSON.stringify([spans[0]?.attributes, points])).not.toContain("secret");
  });

  it("[TUNE.TELEMETRY] a change with no fixed name has the outcome plain", async () => {
    const plan = prepareTuned(STD_MACHINE, ref("self"), { after: 1 });
    plan.evaluate();
    plan.evaluate();
    expect((await capture.spans()).map((span) => span.attributes[TUNE_ATTRIBUTES.outcome])).toEqual(["plain"]);
  });
});
