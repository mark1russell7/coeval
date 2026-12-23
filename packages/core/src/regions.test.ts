import { describe, expect, it } from "vitest";
import {
  type CompiledEvaluator,
  type Context,
  type FormulaProfile,
  type Machine,
  type PrepareOptions,
  type Read,
  type Result,
  THING,
  agree,
  boundariesOf,
  context,
  fail,
  formulaEvaluators,
  formulaMachine,
  generate,
  jsRegions,
  jsTruthy,
  ok,
  prepare,
  typeCheck,
} from "./index.ts";
import { floorOf, scaled, seedAt } from "./corpus.test-support.ts";
import { type MakeFunction, regionsWith } from "./regions.ts";

/* The regions of generated JavaScript (PLAN.REGION, D316). */

const ref = (...path: readonly unknown[]): unknown => ({ type: "ref", value: ["names", ...path] });
const op = (name: string, ...args: readonly unknown[]): unknown => ({ type: ["ops", name], value: args });
const when = (test: unknown, then: unknown, other?: unknown): unknown => ({ type: "if", value: { test, then, ...(other === undefined ? {} : { else: other }) } });
const and = (...terms: readonly unknown[]): unknown => ({ type: "and", value: terms });
const or = (...terms: readonly unknown[]): unknown => ({ type: "or", value: terms });

/** The calls that the operations of the tests got, in order. */
const calls: string[] = [];
const logged = <A extends readonly unknown[]>(name: string, fn: (...args: A) => unknown): ((...args: A) => unknown) => (...args) => {
  calls.push(`${name}(${args.map(String).join(", ")})`);
  return fn(...args);
};
const OPS = {
  add: logged("add", (a: number, b: number) => a + b),
  neg: logged("neg", (a: number) => -a),
  gt: logged("gt", (a: number, b: number) => a > b),
  sum: logged("sum", (...all: readonly number[]) => all.reduce((x, y) => x + y, 0)),
  boom: logged("boom", () => {
    throw new Error("it broke");
  }),
};

const make: MakeFunction = (params, body) => new Function(...params, body) as ReturnType<MakeFunction>;

/** This function gives a compiler of regions that keeps the text of each region. */
function spied(): { readonly regions: NonNullable<PrepareOptions["regions"]>; readonly texts: string[] } {
  const texts: string[] = [];
  return {
    texts,
    regions: regionsWith((params, body) => {
      texts.push(body);
      return make(params, body);
    }),
  };
}

/** This function compares the closures and the regions of a document: the result, the calls of the host and the reads. It gives the texts of the regions. */
function same(machine: Machine, doc: unknown, ctx: Context, options: PrepareOptions = {}): { readonly result: Result; readonly texts: readonly string[] } {
  const { regions, texts } = spied();
  const plan = prepare(machine, doc, { declaredType: "lit", ...options });
  const joined = prepare(machine, doc, { declaredType: "lit", ...options, regions });
  calls.length = 0;
  const result = plan.evaluate(ctx);
  const expected = calls.splice(0);
  expect(joined.evaluate(ctx)).toEqual(result);
  expect(calls.splice(0)).toEqual(expected);
  const [reads, other]: [Read[], Read[]] = [[], []];
  plan.evaluate(ctx, { reads });
  joined.evaluate(ctx, { reads: other });
  expect(other).toEqual(reads);
  calls.length = 0;
  return { result, texts };
}

const machine = formulaMachine({ ops: OPS });
const NAMES = { a: 3, b: 4, yes: true, no: false, text: "t", row: { x: 5, cells: [1, { y: 2 }] } };

describe("the regions of a plan", () => {
  it("[PLAN.REGION] formula documents that are next to each other go in one function, and the result stays the same", () => {
    const doc = {
      type: "record",
      value: {
        sum: op("add", op("neg", ref("a")), op("sum", ref("a"), ref("b"), ref("row", "x"))),
        list: { type: "list", value: [ref("row", "cells", 1, "y"), when(op("gt", ref("a"), 1), "more", "less")] },
        both: and(ref("yes"), or(ref("no"), op("gt", ref("b"), 9))),
        ["__proto__"]: ref("a"),
        bare: when(ref("no"), 1),
      },
    };
    const { result, texts } = same(machine, doc, context({ names: NAMES }));
    expect(result).toEqual({ ok: true, value: { sum: 9, list: [2, "more"], both: false, ["__proto__"]: 3, bare: null } });
    expect(texts).toHaveLength(1);
  });

  it("[PLAN.REGION] a document that binds names, a lazy operation and a host kind call the region of each part", () => {
    const profile: FormulaProfile = { ops: OPS, lazy: { first: (args) => (args[0] as () => Result)() } };
    const wide = formulaMachine(profile, { evaluators: { "test.twice": ({ parts }) => ok(parts.map((part) => part.evaluate())) }, world: { kinds: { twice: { verbs: { eval: "test.twice" }, parts: { shape: "list", of: "lit" } } } } });
    const sum = op("add", ref("a"), ref("b"));
    const documents: readonly (readonly [string, unknown])[] = [
      ["let", { type: "let", value: { bind: { a: op("neg", ref("b")) }, body: sum } }],
      ["call", { type: "call", value: { fn: { type: "fn", value: { params: ["b"], body: sum } }, args: [op("neg", ref("a"))] } }],
      ["lazy", op("first", sum, op("boom", ref("a")))],
      ["host kind", { type: "twice", value: [sum, op("neg", ref("a"))] }],
    ];
    for (const [name, doc] of documents) {
      const { result, texts } = same(wide, doc, context({ names: NAMES }));
      expect(result.ok, name).toBe(true);
      expect(texts.length, name).toBeGreaterThan(0);
    }
  });

  it("[PLAN.REGION] a plan without the option, a plan with a trace and one document alone make no function", () => {
    const { regions, texts } = spied();
    prepare(machine, op("add", ref("a"), 1), { trace: true, regions });
    prepare(machine, ref("a"), { regions });
    // A closed pure document folds, thus nothing stays for a region.
    prepare(formulaMachine({ ops: OPS, pure: true }), op("add", op("neg", 1), 2), { regions });
    expect(texts).toEqual([]);
    prepare(machine, op("add", ref("a"), 1), { regions });
    expect(texts).toHaveLength(1);
  });

  it("[PLAN.REGION] a copy of an evaluator of the kit keeps its closure, thus a wrapper of the host stays in the plan", () => {
    const real = formulaEvaluators({ ops: OPS })["formula.op"] as CompiledEvaluator;
    let wrapped = 0;
    const wrapper: CompiledEvaluator = {
      ...real,
      compile: (input) => {
        const code = real.compile(input);
        return (ctx, rt) => {
          wrapped += 1;
          return code(ctx, rt);
        };
      },
    };
    const host = formulaMachine({ ops: OPS }, { evaluators: { "formula.op": wrapper }, replaces: [["evaluators", "formula.op"]] });
    prepare(host, when(ref("yes"), op("add", ref("a"), op("neg", ref("b")))), { regions: jsRegions }).evaluate(context({ names: NAMES }));
    expect(wrapped).toBe(2);
  });

  it("[PLAN.REGION] the boundaries of a plan and the capability rules of a kind stay on their parts", () => {
    const typed = formulaMachine({ ops: OPS, sigs: { neg: { params: ["number"], to: "number" } } });
    const doc = op("neg", { type: "ref", value: ["self", "x"] });
    const typing = typeCheck(typed, doc, { rootTypes: { self: { record: { x: "number" }, closed: true } } });
    const guards = boundariesOf(typing, typed.domains);
    expect(guards.length).toBeGreaterThan(0);
    for (const x of [3, "text"]) same(typed, doc, context({ self: { x } }), { guards });
    expect(same(typed, doc, context({ self: { x: "text" } }), { guards }).result).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
    const gated = formulaMachine({ ops: OPS }, { world: { kinds: { quiet: { verbs: { eval: "formula.list" }, parts: { shape: "list", of: "lit" }, caps: [{ rule: "mask" }] } } } });
    const caps = { type: "quiet", value: [{ type: "list", value: [{ type: "ref", value: ["caps"] }, ref("a")] }] };
    expect(same(gated, caps, context({ names: NAMES, caps: ["log"] })).result).toEqual({ ok: true, value: [[[], 3]] });
  });
});

describe("the errors and the order of a region", () => {
  it("[PLAN.REGION-ERROR] each failure has the code, the reason and the place of its closure, and the later parts do not evaluate", () => {
    const strange: FormulaProfile = {
      ops: OPS,
      truthy: (value) => {
        if (value === "throw") throw new Error("no truth");
        return typeof value === "boolean" ? value : undefined;
      },
      missing: (value) => {
        if (value === "bad") throw new Error("no test");
        return value === undefined;
      },
      check: (value) => {
        if (value === 13) throw new Error("no check");
        return value === 7 ? fail("#NUM!", "Seven.") : value === 8 ? ok("eight") : undefined;
      },
    };
    const names = { ...NAMES, gone: undefined, bad: "bad", throw: "throw", object: { gone: undefined } };
    const later = op("neg", ref("b"));
    const documents: readonly unknown[] = [
      op("add", op("boom", ref("a")), later),
      op("add", ref("absent"), later),
      op("add", ref("row", "absent"), later),
      op("add", ref("a", "deep"), later),
      op("add", ref("row", "cells", 7), later),
      when(ref("a"), later, later),
      and(ref("yes"), ref("a"), later),
      or(ref("no"), ref("a"), later),
      when(ref("throw"), later),
      and(ref("throw"), later),
      or(ref("throw"), later),
      op("add", ref("gone"), later),
      op("add", ref("object", "gone"), later),
      op("add", ref("bad"), later),
      op("neg", op("add", ref("a"), 4)),
      op("neg", op("add", ref("a"), 5)),
      op("neg", op("add", ref("a"), 10)),
      op("absent", later),
      { type: "list", value: [ref("a"), op("boom"), later] },
      { type: "record", value: { x: ref("a"), y: op("boom"), z: later } },
      { type: "let", value: { bind: { held: op("boom") }, body: op("add", ref("a"), ref("held")) } },
    ];
    for (const profile of [strange, { ops: OPS }] as const) {
      const host = formulaMachine(profile);
      let failures = 0;
      for (const doc of documents) {
        const { result, texts } = same(host, doc, context({ names }));
        if (!result.ok) {
          failures += 1;
          expect(result.error.place, JSON.stringify(doc)).toBeDefined();
        }
        expect(texts.length, JSON.stringify(doc)).toBeGreaterThan(0);
      }
      expect(failures).toBeGreaterThan(9);
    }
  });

  it("[PLAN.REGION-ERROR] a region evaluates only the branch that the test selects, and the terms up to the one that decides", () => {
    const cases: readonly (readonly [unknown, readonly string[]])[] = [
      [when(op("gt", ref("a"), 1), op("neg", ref("a")), op("boom")), ["gt(3, 1)", "neg(3)"]],
      [when(op("gt", ref("a"), 9), op("boom"), op("neg", ref("b"))), ["gt(3, 9)", "neg(4)"]],
      [and(op("gt", ref("a"), 9), op("boom")), ["gt(3, 9)"]],
      [or(op("gt", ref("a"), 1), op("boom")), ["gt(3, 1)"]],
    ];
    for (const [doc, expected] of cases) {
      const plan = prepare(machine, doc, { regions: jsRegions });
      calls.length = 0;
      expect(plan.evaluate(context({ names: NAMES })).ok).toBe(true);
      expect(calls.splice(0)).toEqual(expected);
    }
  });

  it("[PLAN.REGION-ERROR] a profile with truth values of its own, with logic values, combine and omit gives the same results", () => {
    const profiles: readonly FormulaProfile[] = [
      { ops: OPS, truthy: jsTruthy, logic: "value", otherwise: undefined },
      { ops: OPS, combine: (errors) => ({ code: "#CALC!", reason: errors.map((error) => error.code).join(" ") }) },
      { ops: OPS, omit: (error) => error.code === "#NAME?" },
      { ops: (name) => (name === "add" ? OPS.add : undefined) },
      {
        ops: () => {
          throw new Error("The table has no trap.");
        },
      },
    ];
    const terms = [ref("a"), ref("text"), ref("no"), ref("absent"), op("add", ref("a"), 1), op("boom", ref("a"))];
    for (const profile of profiles) {
      const host = formulaMachine(profile);
      for (const x of terms) {
        for (const y of terms) {
          for (const doc of [and(x, y), or(x, y), when(x, y), when(x, y, x), op("add", x, y), { type: "list", value: [x, y] }, { type: "record", value: { x, y } }]) same(host, doc, context({ names: NAMES }));
        }
      }
    }
    for (const empty of [and(), or()]) same(machine, { type: "list", value: [empty, ref("a")] }, context({ names: NAMES }));
  });
});

describe("the quick read of a region", () => {
  it("[PLAN.REGION-READ] a host thing, a reference in the data, an envelope, a function and unusual names go to the closure", () => {
    const thing = { [THING]: true, label: "thing", deref: (key: string | number) => (key === "x" ? 6 : undefined), toJson: () => ({ x: 6 }), resolve: (keys: readonly unknown[]) => (keys[0] === "x" ? { thing: 6 } : undefined) };
    const values: readonly unknown[] = [
      thing,
      { x: { type: "ref", value: ["names", "a"] } },
      { type: "ref", value: ["names", "row"] },
      { type: "lit", value: { x: 1 } },
      { type: 3, x: 1 },
      { x: () => 1 },
      { x: { deep: 1 } },
      { x: null },
      { x: undefined },
      [1, 2],
      Object.assign([1, 2], { x: 9 }),
      Object.assign(Object.create({ x: 1 }) as object, { z: 1 }),
      "text",
      null,
      undefined,
    ];
    const show = formulaMachine({ ops: { show: (x: unknown) => typeof x } });
    for (const value of values) {
      for (const path of [["v"], ["v", "x"], ["v", 0], ["v", 5], ["v", "length"], ["v", "__proto__"], ["toString"]]) {
        const doc = { type: "list", value: [op("show", ref(...path)), ref(...path)] };
        for (const names of [{ ...NAMES, v: value }, { ...NAMES, v: value, type: "ref" }, { ...NAMES, v: value, type: "lit", value: 1 }]) {
          for (const host of [show, { ...show, plain: true }, { ...show, roots: ["self"] as const }]) same(host, doc, context({ names }));
        }
      }
    }
    const names = { ...thing, deref: () => 8, resolve: () => ({ thing: 8 }) } as unknown as Readonly<Record<string, unknown>>;
    same(show, op("show", ref("x")), context({ names }));
  });

  it("[PLAN.REGION-READ] a path from another root, an odd step and an adopted value go to the closure", () => {
    const show = formulaMachine({ ops: { show: (x: unknown) => String(x) } });
    const adopting: Machine = { ...show, adopt: (value) => (value === 3 ? 30 : value) };
    const ctx = context({ names: NAMES, self: { a: 1 }, event: { a: 2 } });
    for (const path of [["self", "a"], ["event", "a"], ["names"], ["names", 0], ["names", "row", "cells", -1], ["names", "row", "cells", 0.5], ["names", "row", "cells", "0"], []]) {
      for (const host of [show, adopting]) same(host, op("show", { type: "ref", value: path }), ctx);
    }
    expect(prepare(adopting, op("show", ref("a")), { regions: jsRegions }).evaluate(ctx)).toEqual(ok("30"));
  });
});

describe("the text of a region", () => {
  it("[PLAN.REGION-TEXT] no text of a document goes in the code: the names, the keys and the values are arguments", () => {
    const evil = ['"; globalThis.hacked = 1; //', "`${globalThis.hacked = 1}`", "*/ hacked /*", "\u2028hacked = 1", "}}; hacked; {{", "k1", "at", "names"];
    const { regions, texts } = spied();
    const host = formulaMachine({ ops: Object.fromEntries(evil.map((name) => [name, (...args: unknown[]) => args.length])) });
    for (const text of evil) {
      const names = { [text]: { [text]: text } };
      const doc = { type: "record", value: { [text]: op(text, ref(text, text), text), value: when(op(text), text) } };
      const plan = prepare(host, doc, { declaredType: "lit", regions });
      const result = plan.evaluate(context({ names }));
      expect(result).toEqual(prepare(host, doc, { declaredType: "lit" }).evaluate(context({ names })));
    }
    expect(texts).toHaveLength(evil.length);
    // The same shape gives the same text, thus no text depends on the texts of its document.
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).not.toMatch(/hacked/);
    expect((globalThis as { readonly hacked?: unknown }).hacked).toBeUndefined();
  });

  it("[PLAN.REGION-TEXT] each number keeps its value, also -0, a negative number and a large number", () => {
    const host = formulaMachine({ ops: { show: (x: unknown) => (Object.is(x, -0) ? "-0" : String(x)) } });
    for (const value of [0, -0, -1, 1e21, -1e-7, 0.1, Number.MAX_VALUE, Number.MIN_VALUE]) {
      const { result, texts } = same(host, { type: "list", value: [op("show", value), value, ref("a")] }, context({ names: NAMES }), { fold: false });
      expect(result).toEqual(ok([Object.is(value, -0) ? "-0" : String(value), value, 3]));
      expect(texts).toHaveLength(1);
    }
  });

  it("[PLAN.REGION-SIZE] a large document gives functions of a limited size, and a document with many parts keeps its closure", () => {
    const chain = Array.from({ length: 900 }, (_, n) => ref(n % 2 === 0 ? "a" : "b")).reduce((sum: unknown, each) => op("add", sum, each));
    const { result, texts } = same(machine, chain, context({ names: NAMES }));
    expect(result).toEqual(ok(3150));
    expect(texts.length).toBeGreaterThanOrEqual(1799 / 256);
    expect(texts.length).toBeLessThan(40);
    // One reference has at most 12 lines, and an operation has 3.
    for (const text of texts) expect(text.split("\n").length).toBeLessThan(256 * 12);
    const many = op("sum", ...Array.from({ length: 200 }, () => op("neg", ref("a"))));
    expect(same(machine, many, context({ names: NAMES })).texts).toHaveLength(200);
  });
});

describe("a host that refuses generated code", () => {
  it("[PLAN.REGION-REFUSED] the closures serve the plan, and the compiler asks the host one time", () => {
    let asked = 0;
    const regions = regionsWith(() => {
      asked += 1;
      throw new EvalError("Code generation from strings disallowed for this context");
    });
    const doc = { type: "let", value: { bind: { c: op("neg", ref("a")) }, body: op("add", ref("c"), op("neg", ref("b"))) } };
    const ctx = context({ names: NAMES });
    expect(prepare(machine, doc, { regions }).evaluate(ctx)).toEqual(ok(-7));
    expect(prepare(machine, doc, { regions }).evaluate(ctx)).toEqual(ok(-7));
    expect(asked).toBe(1);
  });
});

describe("the tier of the regions", () => {
  const profile: FormulaProfile = { ops: OPS };
  const host = formulaMachine(profile);
  const types = [["lit"], ["ref"], ["if"], ["and"], ["or"], ["list"], ["record"], ["let"], ...Object.keys(OPS).map((name) => ["ops", name])];
  const docOf = (seed: number): unknown => generate(host.world, { seed, declaredType: "lit", names: Object.keys(NAMES), types });
  const ctx = context({ names: NAMES });

  /** This function counts the documents on which a compiler of regions disagrees with the plan. */
  const disagreements = (maker: MakeFunction, count: number): number => {
    const regions = regionsWith(maker);
    let found = 0;
    for (let index = 0; index < count; index += 1) {
      const outcome = agree(host, docOf(seedAt(0, index)), ctx, {
        tiers: [],
        strict: true,
        declaredType: "lit",
        observe: () => calls.splice(0),
        other: (doc, at) => prepare(host, doc, { declaredType: "lit", fold: false, regions }).evaluate(at),
      });
      if (!outcome.ok) found += 1;
    }
    return found;
  };

  it("[AGREE.REGIONS] agree compares the regions with the plan, and it finds a wrong region", () => {
    let texts = 0;
    expect(
      disagreements((params, body) => {
        texts += 1;
        return make(params, body);
      }, scaled(600)),
    ).toBe(0);
    expect(texts).toBeGreaterThan(floorOf(200));
    // Each mutant changes one statement of the text of a region.
    const mutants: Readonly<Record<string, (body: string) => string>> = {
      "the place of an error": (body) => body.replace(/at = \d+;/g, "at = 0;"),
      "the branch of an if": (body) => body.replace(/^if \((v\d+)\) \{$/gm, "if (!$1) {"),
      "the end of a list of terms": (body) => body.replace(/ break b\d+; \}$/gm, " }"),
      "the failure of a part": (body) => body.replace(/^if \(!(r\d+)\.ok\) return \1;$/gm, ""),
      "the test of a truth value": (body) => body.replace(/^if \(typeof v\d+ !== "boolean"\) return .*$/gm, ""),
      "the own keys of the names": (body) => body.replace(/hasOwn\(names, (k\d+)\)/g, "$1 in names"),
    };
    for (const [name, mutant] of Object.entries(mutants)) {
      if (name === "the own keys of the names") {
        const wrong = prepare(host, op("neg", ref("toString")), { regions: regionsWith((params, body) => make(params, mutant(body).replace(/typeof o\d+ !== "function"/g, "true"))) });
        expect(wrong.evaluate(ctx), name).not.toEqual(prepare(host, op("neg", ref("toString"))).evaluate(ctx));
      } else expect(disagreements((params, body) => make(params, mutant(body)), 600), name).toBeGreaterThan(0);
    }
  });

  it("[AGREE.REGIONS] a run of a plan with regions gives the result of the plan", async () => {
    for (let index = 0; index < scaled(100); index += 1) {
      const doc = docOf(seedAt(0, index));
      expect(await prepare(host, doc, { declaredType: "lit", regions: jsRegions }).run(ctx)).toEqual(await prepare(host, doc, { declaredType: "lit" }).run(ctx));
    }
  });
});
