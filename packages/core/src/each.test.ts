import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Code,
  type Context,
  type Effect,
  type EvalOptions,
  type Machine,
  type Plan,
  type Read,
  type Result,
  type Runtime,
  STD_MACHINE,
  agree,
  context,
  formulaMachine,
  ok,
  prepare,
} from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

const ref = (...path: unknown[]): unknown => ({ type: "ref", value: path });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });
const fn = (params: readonly string[], body: unknown): unknown => ({ type: "fn", value: { params, body } });
const call = (target: unknown, ...args: unknown[]): unknown => ({ type: "call", value: { fn: target, args } });

const OPS = { add: (a: number, b: number) => a + b, div: (a: number, b: number) => (b === 0 ? undefined : a / b) };
const profile = { ops: OPS, check: (value: unknown, name: string) => (value === undefined ? ({ ok: false, error: { code: "#DIV/0!", reason: `The operation ${name} divides by 0.` } } as unknown as Result) : undefined) };

/** This function gives the column with one `evaluate` for each position: the definition of `evaluateEach`. */
const oneByOne = (plan: Plan, positions: readonly unknown[], base: Context, options?: EvalOptions): Result[] => positions.map((self) => plan.evaluate({ ...base, self }, options));

describe("one plan at many positions", () => {
  it("[PLAN.EACH] a sheet column evaluates in each row with one compilation, and a row that fails does not stop the others", () => {
    const base = formulaMachine(profile);
    let compiles = 0;
    let calls = 0;
    const machine: Machine = {
      ...base,
      evaluators: {
        ...base.evaluators,
        "test.tax": { compile: (): Code => ((compiles += 1), (ctx) => ((calls += 1), ok((ctx.self as { readonly n: number }).n))) },
      },
    };
    const plan = prepare(machine, op("div", op("add", ref("self", "price"), ref("names", "fee")), { type: "lit", value: 0, own: { eval: "test.tax" } }));
    const rows = [{ price: 9, n: 2 }, { price: 1, n: 0 }, { n: 1 }, { price: 3, n: 4 }];
    const column = plan.evaluateEach(rows, context({ names: { fee: 1 } }));
    expect(column).toMatchObject([ok(5), { ok: false, error: { code: "#DIV/0!" } }, { ok: false }, ok(1)]);
    expect(column).toEqual(oneByOne(plan, rows, context({ names: { fee: 1 } })));
    expect(compiles).toBe(1);
    // The row 2 stops at its first term in each of the two columns.
    expect(calls).toBe(6);
    expect(plan.evaluateEach([])).toEqual([]);
  });

  it("[PLAN.EACH] generated columns give the results of one evaluate for each row, with each context of a host", async () => {
    const term = fc.letrec<{ readonly term: unknown }>((tie) => ({
      term: fc.oneof(
        { maxDepth: 3, withCrossShrink: true },
        fc.oneof(fc.integer({ min: -3, max: 3 }), fc.constantFrom(ref("self", "a"), ref("self", "b"), ref("self", "b", "c"), ref("names", "n"), ref("names", "none"), ref("self"), ref("caps"))),
        fc.tuple(fc.constantFrom("add", "div", "absent"), tie("term"), tie("term")).map(([name, a, b]) => op(name, a, b)),
        fc.tuple(tie("term"), tie("term")).map(([bound, body]) => ({ type: "let", value: { bind: { n: bound }, body } })),
        fc.tuple(tie("term"), tie("term")).map(([a, body]) => call(fn(["n"], body), a)),
      ),
    })).term;
    const row = fc.oneof(fc.record({ a: fc.integer(), b: fc.oneof(fc.integer(), fc.record({ c: fc.integer() })) }), fc.integer(), fc.constant(null));
    // An extra field of the host goes to each position, thus the root is not always the plain one.
    const base = fc.record({ n: fc.integer(), extra: fc.boolean(), caps: fc.constantFrom<readonly string[]>([], ["log"]) }).map(({ n, extra, caps }) => ({ ...context({ names: { n }, caps }), ...(extra ? { extra: n } : {}) }));
    const machine = formulaMachine(profile);
    await fc.assert(
      fc.property(term, fc.array(row, { maxLength: 5 }), base, (doc, rows, ctx) => {
        const plan = prepare(machine, doc);
        expect(plan.evaluateEach(rows, ctx)).toEqual(oneByOne(plan, rows, ctx));
      }),
      { numRuns: scaled(150), seed: seedAt(309) },
    );
  });

  it("[PLAN.EACH-OPTIONS] the positions add to the lists of effects and of reads in order, and the mock answers each one", () => {
    const plan = prepare(STD_MACHINE, { type: "log", value: [ref("self", "n")] });
    const rows = [{ n: 1 }, { n: 2 }, { n: 3 }];
    const base = context({ caps: ["log"] });
    const lists = (evaluate: (options: EvalOptions) => readonly Result[]): unknown => {
      const effects: Effect[] = [];
      const reads: Read[] = [];
      const results = evaluate({ effects, reads, perform: (effect) => [effect.address, effect.payload] });
      return { results, effects: effects.map(({ index, address, payload, outcome }) => ({ index, address, payload, outcome })), reads };
    };
    const each = lists((options) => plan.evaluateEach(rows, base, options)) as { readonly results: unknown; readonly reads: readonly unknown[]; readonly effects: readonly unknown[] };
    expect(each).toEqual(lists((options) => oneByOne(plan, rows, base, options)));
    expect(each.effects).toHaveLength(3);
    expect(each.reads.length).toBeGreaterThanOrEqual(3);
    // Without lists, each effect gives its payload, and each position keeps its capabilities.
    expect(plan.evaluateEach(rows, base)).toEqual([ok(1), ok(2), ok(3)]);
    expect(plan.evaluateEach(rows, context())).toMatchObject([{ error: { code: "#CAP!" } }, { error: { code: "#CAP!" } }, { error: { code: "#CAP!" } }]);
  });

  it("[PLAN.EACH-RUNTIME] positions share one runtime only when a plan keeps nothing of it, thus each position has its own work limit and its own closures", () => {
    const base = formulaMachine({ ops: OPS });
    const runtimes = (keeps: boolean): number => {
      const seen = new Set<Runtime>();
      const compile = (): Code => (_ctx, rt) => (seen.add(rt), ok(1));
      const machine: Machine = { ...base, evaluators: { ...base.evaluators, "test.seen": keeps ? { compile, keeps } : { compile } } };
      prepare(machine, { type: "lit", value: 0, own: { eval: "test.seen" } }).evaluateEach([1, 2, 3]);
      return seen.size;
    };
    expect(runtimes(false)).toBe(1);
    expect(runtimes(true)).toBe(3);
    // Each position applies two closures. A count over the list would stop the second position.
    const twice = call(fn(["x"], op("add", ref("names", "x"), call(fn(["y"], ref("names", "y")), ref("self")))), 1);
    expect(prepare({ ...base, maxWork: 2 }, twice).evaluateEach([1, 2, 3])).toEqual([ok(2), ok(3), ok(4)]);
    expect(prepare({ ...base, maxWork: 1 }, twice).evaluateEach([1, 2])).toMatchObject([{ error: { code: "#WORK!" } }, { error: { code: "#WORK!" } }]);
    // A compiled evaluator without the field `keeps` that counts work also gets a new count at each position.
    const spending: Machine = { ...base, maxWork: 3, evaluators: { ...base.evaluators, "test.spend": { compile: (): Code => (_ctx, rt) => (rt.spend?.(2), ok(1)) } } };
    expect(prepare(spending, { type: "lit", value: 0, own: { eval: "test.spend" } }).evaluateEach([1, 2, 3])).toEqual([ok(1), ok(1), ok(1)]);
    // A closure of a position reads that position after the end of the list.
    const closures = prepare(base, fn(["x"], op("add", ref("names", "x"), ref("self")))).evaluateEach([10, 20]) as readonly { readonly value: (x: number) => number }[];
    expect(closures.map((result) => result.value(1))).toEqual([11, 21]);
  });

  it("[PLAN.EACH-AGREES] agree compares the list evaluation with the plan, and it finds a runtime that two positions must not share", () => {
    const base = formulaMachine({ ops: OPS });
    // The code breaks its contract: it keeps a count for each runtime and does not declare `keeps`.
    const counts = new WeakMap<Runtime, number>();
    const compile = (): Code => (_ctx, rt) => {
      counts.set(rt, (counts.get(rt) ?? 0) + 1);
      return ok(counts.get(rt));
    };
    const machineOf = (keeps: boolean): Machine => ({ ...base, evaluators: { ...base.evaluators, "test.count": keeps ? { compile, keeps } : { compile } } });
    const definitions = { evaluators: { "test.count": () => ok(1) } };
    const doc = { type: "lit", value: 0, own: { eval: "test.count" } };
    expect(agree(machineOf(false), doc, context(), { definitions })).toMatchObject({ ok: false, tier: "each", other: ok(2) });
    expect(agree(machineOf(true), doc, context(), { definitions })).toMatchObject({ ok: true });
    // With a mock, the tier has one position, and its effects compare.
    const log = { type: "log", value: ["a"] };
    expect(agree(STD_MACHINE, log, context({ caps: ["log"] }), { tiers: ["each"], perform: () => 1 })).toMatchObject({ ok: true, effects: [{ kind: "log" }] });
  });
});
