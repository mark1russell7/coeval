import { describe, expect, it } from "vitest";
import {
  type CompileInput,
  type Context,
  type Domain,
  type EvalInput,
  type FormulaProfile,
  type Machine,
  WORK_LIMIT,
  agree,
  decodeValue,
  formulaDefinitions,
  formulaMachine,
  jsRegions,
  makeContext,
  ok,
  prepare,
} from "./index.ts";
import { type PartWatch, compileLimit, prepareWithin } from "./evaluate.ts";

/*
 * A document that holds one object at more than one place (D345). Each level of a chain holds the level under it two
 * times, thus a walk of each way takes 2^n steps. The tests count the steps, thus they do not read a clock.
 */

let decodes = 0;
const DOMAINS: Readonly<Record<string, Domain>> = {
  date: {
    is: (value) => value instanceof Date,
    codec: {
      encode: (value) => (value as Date).toISOString(),
      decode: (data) => {
        decodes += 1;
        return new Date(data as string);
      },
    },
  },
};
const PROFILE: FormulaProfile = {
  ops: {
    add: (a: number, b: number) => a + b,
    bad: () => {
      throw new TypeError("The operator refuses each value.");
    },
  },
  pure: true,
};
const machine = formulaMachine(PROFILE, { domains: DOMAINS });
const definitions = formulaDefinitions(PROFILE);
const list = (...items: readonly unknown[]): unknown => ({ type: "list", value: items });
const add = (...items: readonly unknown[]): unknown => ({ type: ["ops", "add"], value: items });
const ref = (...path: readonly unknown[]): unknown => ({ type: "ref", value: path });
const date = (): unknown => ({ type: ["ext", "domain"], value: { domain: "date", data: "2026-12-22T00:00:00.000Z" } });

/** This function gives a chain of levels. Each level holds the level under it two times, as one object. */
function chain(levels: number, leaf: unknown, level: (below: unknown) => unknown = (below) => list(below, below)): unknown {
  let doc = leaf;
  for (let index = 0; index < levels; index += 1) doc = level(doc);
  return doc;
}

/** This function gives a machine that counts the compilations of the operators and of the lists. */
function counting(): { readonly machine: Machine; readonly count: () => number } {
  let compiled = 0;
  const evaluators = Object.fromEntries(
    Object.entries(machine.evaluators).map(([name, evaluator]) => [
      name,
      typeof evaluator === "function"
        ? evaluator
        : {
            ...evaluator,
            compile: (input: Parameters<typeof evaluator.compile>[0]) => {
              compiled += 1;
              return evaluator.compile(input);
            },
          },
    ]),
  );
  return { machine: { ...machine, evaluators }, count: () => compiled };
}

/** This function gives the count of the distinct objects of a value of lists, and the leaf of its first items. */
function shape(result: unknown): { readonly objects: number; readonly leaf: unknown } {
  const value = (result as { readonly value: unknown }).value;
  const seen = new Set<unknown>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item !== "object" || item === null || seen.has(item)) continue;
    seen.add(item);
    if (Array.isArray(item)) stack.push(...(item as unknown[]));
  }
  let leaf = value;
  while (Array.isArray(leaf)) leaf = leaf[0];
  return { objects: seen.size, leaf };
}

const errorOf = (result: { readonly ok: boolean }): unknown => (result as { readonly error?: { readonly code: string } }).error?.code;

describe("a document that holds one object at more than one place", () => {
  it("[PLAN.SHARED-PART] prepare compiles a shared closed part two times at most, and the result stays the same", () => {
    const { machine: counted, count } = counting();
    const doc = chain(200, add(1, 2), (below) => list(below, below));
    const plan = prepare(counted, doc);
    // Without the shared code, 200 levels never end. Each level and the operator compile one or two times.
    expect(count()).toBeLessThanOrEqual(2 * 201 + 4);
    // Two objects for each level at most, thus the value takes linear memory too.
    const { objects, leaf } = shape(plan.evaluate());
    expect(objects).toBeLessThanOrEqual(2 * 200);
    expect(leaf).toBe(3);
    // A document with a separate object at each place gives the same result.
    const small = chain(5, add(1, 2));
    expect(prepare(machine, small).evaluate()).toEqual(prepare(machine, JSON.parse(JSON.stringify(small))).evaluate());
    expect(agree(machine, small, makeContext(), { definitions })).toMatchObject({ ok: true });
  });

  it("[PLAN.SHARED-PART] a part whose error or value shows its place keeps its own code at each place", () => {
    const bad = { type: ["ops", "bad"], value: [1] };
    const wide = list(1, list(bad), list(bad), list(bad));
    // The error has the place of the part that failed first. The other places answer with their own place.
    for (const doc of [wide, list(list(1), bad)]) {
      expect(prepare(machine, doc).evaluate()).toEqual(prepare(machine, JSON.parse(JSON.stringify(doc))).evaluate());
      expect(errorOf(prepare(machine, doc).evaluate())).toBeDefined();
    }
    // An evaluator of a host can give its place as a value.
    const placing: Machine = {
      ...machine,
      evaluators: { ...machine.evaluators, "place.of": { compile: (input: CompileInput) => () => ok(input.place.join("/")) }, "place.fn": ({ place }: EvalInput) => ok(place.join("/")) },
      world: { ...machine.world, kinds: { ...machine.world.kinds, here: { verbs: { eval: "place.of" }, pure: true, parts: { shape: "list" } }, there: { verbs: { eval: "place.fn" }, pure: true, parts: { shape: "list" } } } },
    } as unknown as Machine;
    for (const type of ["here", "there"]) {
      const here = { type, value: [1] };
      expect(prepare(placing, list(here, here, list(here), here)).evaluate()).toEqual(ok(["0", "1", ["2/0"], "3"]));
      // A document without parts can also show its place in the value of the shared part around it.
      const leaf = list({ type, value: [] });
      expect(prepare(placing, list(leaf, leaf, list(leaf), leaf)).evaluate()).toEqual(ok([["0/0"], ["1/0"], [["2/0/0"]], ["3/0"]]));
    }
  });

  it("[PLAN.SHARED-PART] [PLAN.REGION] a plan with regions shares a closed part, and each error keeps its own place", () => {
    // Each level of the chain gives one constant, thus 200 levels end.
    const long = prepare(machine, chain(200, add(1, 2)), { regions: jsRegions }).evaluate();
    expect(shape(long).leaf).toBe(3);
    // The operation `why` gives the place of the error of its argument as a value.
    const profile: FormulaProfile = {
      ...PROFILE,
      lazy: {
        why: ([arg]) => {
          const result = (arg as () => ReturnType<typeof ok>)();
          return result.ok ? result : ok((result.error as { readonly place?: readonly unknown[] }).place?.join("/"));
        },
      },
    };
    const telling = formulaMachine(profile);
    // The argument reads a name of the part, thus it does not fold and it becomes a region.
    const why = { type: "let", value: { bind: { x: 1 }, body: { type: ["ops", "why"], value: [add(1, { type: ["ops", "bad"], value: [ref("names", "x")] })] } } };
    const doc = list(why, why, list(why), why);
    const apart = prepare(telling, JSON.parse(JSON.stringify(doc))).evaluate();
    expect(new Set((apart as { readonly value: readonly unknown[] }).value.map(String)).size).toBe(4);
    expect(prepare(telling, doc, { regions: jsRegions }).evaluate()).toEqual(apart);
    expect(prepare(telling, doc).evaluate()).toEqual(apart);
  });

  it("[PLAN.SHARED-PART] the limit of the depth reads the levels under a shared part", () => {
    const shallow = formulaMachine(PROFILE, { maxDepth: 5 });
    const part = list(list(list(1)));
    // The part passes at the depth 1 and at the depth 2. At the depth 3 its last level is past the limit.
    expect(prepare(shallow, list(part, part, list(part))).evaluate().ok).toBe(true);
    const deep = list(part, part, part, list(list(part)));
    expect(errorOf(prepare(shallow, deep).evaluate())).toBe("#DEPTH!");
    expect(prepare(shallow, deep).evaluate()).toEqual(prepare(shallow, JSON.parse(JSON.stringify(deep))).evaluate());
  });

  // A maxWork under the default does not make the limit of the compilation smaller.
  const limited = formulaMachine(PROFILE, { maxWork: 1 });
  const ctx: Context = makeContext({ x: 1 });

  it("[PLAN.SHARED-WORK] a shared part that is not closed counts each compilation again, and past the limit the plan gives #WORK!", () => {
    // A reference reads the context, thus no part of the chain is closed. It is the leaf that compiles fastest.
    const open = (levels: number): unknown => chain(levels, ref("names", "x"));
    expect(prepare(limited, open(10)).evaluate(ctx).ok).toBe(true);
    // In a chain of five levels, the four objects under the root give 1, 3, 7 and 15 compilations again.
    const few = (maxAgain: number): unknown => errorOf(prepareWithin(limited, open(5), {}, maxAgain).evaluate(ctx));
    expect(few(26)).toBeUndefined();
    expect(few(25)).toBe("#WORK!");
    // Without the limit, 60 levels never end.
    expect(errorOf(prepareWithin(limited, open(60), {}, 1000).evaluate(ctx))).toBe("#WORK!");
  });

  it("[PLAN.SHARED-WORK] the limit of the compilation is maxWork, and the usual limit when maxWork is smaller or absent", () => {
    expect(compileLimit(limited)).toBe(WORK_LIMIT);
    expect(compileLimit(machine)).toBe(WORK_LIMIT);
    expect(compileLimit({ ...machine, maxWork: WORK_LIMIT + 1 })).toBe(WORK_LIMIT + 1);
  });

  it("[PLAN.SHARED-WORK] a trace has a node for each place, thus it shares no code, and past the limit it gives #WORK!", () => {
    const traced = (levels: number, maxAgain: number): unknown => errorOf(prepareWithin(limited, chain(levels, 1), { trace: true }, maxAgain).evaluate(ctx));
    expect(traced(5, 26)).toBeUndefined();
    expect(traced(5, 25)).toBe("#WORK!");
    // Without the limit, 60 levels never end.
    expect(traced(60, 1000)).toBe("#WORK!");
  });

  it("[TUNE.SAME] a counting plan counts each place apart, and past the limit it has no counters and the same result", () => {
    const places = (levels: number, maxAgain: number): { readonly places: Set<string>; readonly result: unknown; readonly calls: number } => {
      const seen = new Set<string>();
      let calls = 0;
      const watch: PartWatch = (place) => {
        seen.add(place.join("."));
        return { enter: () => void (calls += 1), leave: () => undefined };
      };
      const result = prepareWithin(limited, chain(levels, 1), {}, maxAgain, watch).evaluate(ctx);
      return { places: seen, result, calls };
    };
    const few = places(5, 26);
    // A tree of five levels has 63 places, and each one has its own counter.
    expect(few.places.size).toBe(63);
    expect(few.calls).toBeGreaterThan(0);
    expect(few.result).toEqual(prepare(limited, chain(5, 1)).evaluate(ctx));
    const past = places(5, 25);
    expect(past.calls).toBe(0);
    expect(past.result).toEqual(few.result);
  });

  it("[PLAN.FAIL-PART] a shared part whose second compilation throws fails at its place, and the parts after it still share code", () => {
    const { machine: counted, count } = counting();
    let armed = false;
    const once = {
      get type(): string {
        if (armed) throw new RangeError("Maximum call stack size exceeded");
        return "list";
      },
      value: [1],
    };
    const arm = {
      get type(): string {
        armed = true;
        return "lit";
      },
      value: 1,
    };
    const part = list(2);
    const plan = prepare(counted, list(once, arm, once, part, part, part, part));
    // The root, the first compilation of the object that throws later, the literal and two compilations of the shared part, each with its item.
    expect(count()).toBeLessThanOrEqual(8);
    expect(plan.evaluate()).toMatchObject({ ok: false, error: { code: "#DEPTH!", place: [2] } });
  });

  it("[EXT.SHARED] decodeValue decodes a shared part one time, also when its value is not plain data", () => {
    decodes = 0;
    const doc = chain(60, date());
    const result = decodeValue(machine, doc);
    // The compilation of a domain and its fold decode one time each, and the object compiles two times.
    expect(decodes).toBeLessThanOrEqual(4);
    const { objects, leaf } = shape(result);
    expect(objects).toBeLessThanOrEqual(2 * 60 + 4);
    expect(leaf).toEqual(new Date("2026-12-22T00:00:00.000Z"));
    // Two objects give two values, and each call gives new values.
    const [a, b] = (decodeValue(machine, list(date(), date())) as { readonly value: readonly unknown[] }).value;
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    const one = date();
    const [first] = (decodeValue(machine, list(one)) as { readonly value: readonly unknown[] }).value;
    const [second] = (decodeValue(machine, list(one)) as { readonly value: readonly unknown[] }).value;
    expect(first).not.toBe(second);
  });
});
