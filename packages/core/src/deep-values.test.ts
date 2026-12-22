import { describe, expect, it } from "vitest";
import {
  MergeError,
  type Configuration,
  type Evaluator,
  type FormulaProfile,
  type Json,
  type Kind,
  type Machine,
  type Part,
  type Random,
  type WorldPart,
  STD_CAPS,
  STD_DEFINITIONS,
  STD_MACHINE,
  agree,
  argsKey,
  context,
  decodeConfiguration,
  decodeValue,
  defineLanguage,
  documentKey,
  encodeConfiguration,
  encodeValue,
  evaluate,
  formulaMachine,
  makeContext,
  mergeMachines,
  ok,
  prepare,
  random,
  reference,
  stepper,
  stepperNext,
  stepperStart,
} from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/*
 * No walk of a host value uses the stack of the host for the depth of the value (D315). Each public entry that walks a
 * value gets one of 100,000 levels, and small random values give the answer of a recursive walk.
 */

const LEVELS = 100_000;

/** This function puts a value under a count of lists and records. The source of random numbers selects each level. */
function bury(leaf: unknown, levels: number, source: Random): unknown {
  let here = leaf;
  for (let level = 0; level < levels; level += 1) here = source.chance(0.5) ? [here] : { a: here };
  return here;
}

/** This function gives the one item of a list, or the field `a` of a record. */
const under = (value: unknown): unknown => (Array.isArray(value) ? (value as readonly unknown[])[0] : (value as { readonly a?: unknown }).a);

/** This function compares the levels of two deep values, and gives the two leaves. A recursive matcher overflows. */
function leaves(one: unknown, two: unknown, levels: number): readonly [unknown, unknown] {
  let [a, b] = [one, two];
  for (let level = 0; level < levels; level += 1) {
    if (Array.isArray(a) !== Array.isArray(b) || typeof a !== "object" || typeof b !== "object") throw new Error(`The level ${level} differs.`);
    [a, b] = [under(a), under(b)];
  }
  return [a, b];
}

/** This function gives a small random value. The function `leaf` makes its leaves, and containers can be shared. */
function small(source: Random, leaf: () => unknown, depth = 4, made: unknown[] = []): unknown {
  if (made.length > 0 && source.chance(0.15)) return source.pick(made);
  if (depth === 0 || source.chance(0.3)) return leaf();
  const size = source.int(4);
  const out: unknown = source.chance(0.5)
    ? Array.from({ length: size }, () => small(source, leaf, depth - 1, made))
    : Object.fromEntries(Array.from({ length: size }, () => [source.pick(["b", "a", "__proto__", "2", "type", "value"]), small(source, leaf, depth - 1, made)]));
  made.push(out);
  return out;
}

const SEEDS = Array.from({ length: scaled(200) }, (_item, index) => seedAt(1, index));

/** The recursive walk that is the oracle of the small values: it gives a new value with each leaf changed. */
function mapped(value: unknown, leaf: (item: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => mapped(item, leaf));
  if (typeof value !== "object" || value === null) return leaf(value);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) Object.defineProperty(out, key, { value: mapped((value as Record<string, unknown>)[key], leaf), enumerable: true, configurable: true, writable: true });
  return out;
}

describe("encodeValue", () => {
  it("[EXT.DEEP] a JSON value of 100,000 levels encodes as itself", () => {
    const value = bury(1, LEVELS, random(1));
    const doc = encodeValue(STD_MACHINE, value);
    expect(leaves(doc, value, LEVELS)).toEqual([1, 1]);
  });

  it("[EXT.DEEP] a value of 100,000 levels with a leaf that is not JSON gives one term for each level", () => {
    let doc = encodeValue(STD_MACHINE, bury(Number.NaN, LEVELS, random(2))) as { readonly type: string; readonly value: unknown };
    let terms = 0;
    while (doc.type === "list" || doc.type === "record") {
      doc = under(doc.value) as typeof doc;
      terms += 1;
    }
    expect([terms, doc]).toEqual([LEVELS, encodeValue(STD_MACHINE, Number.NaN)]);
  });

  it("[EXT.DEEP] a value of 100,000 levels goes through its document and back, also with a leaf that is not JSON", () => {
    const machine = formulaMachine({});
    const value = bury(1, LEVELS, random(3));
    const back = decodeValue(machine, encodeValue(machine, value));
    expect(leaves(back.ok ? back.value : undefined, value, LEVELS)).toEqual([1, 1]);
    const odd = bury(Number.NaN, LEVELS, random(3));
    const again = decodeValue(machine, encodeValue(machine, odd));
    expect(leaves(again.ok ? again.value : undefined, odd, LEVELS)).toEqual([Number.NaN, Number.NaN]);
  });

  it("[EXT.DEEP] a cycle under 100,000 levels throws the error of a cycle", () => {
    const ring: unknown[] = [];
    ring.push(bury(ring, LEVELS, random(3)));
    let caught: unknown;
    try {
      encodeValue(STD_MACHINE, ring);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TypeError);
  });
});

describe("defineLanguage", () => {
  const worldOf = (value: unknown): WorldPart => ({ defaults: value }) as never;

  it("[LANG.DEEP] a data half of 100,000 levels gets its text and a frozen copy", () => {
    const value = bury("leaf", LEVELS, random(4));
    const language = defineLanguage({ name: "deep", version: "1.0.0", world: worldOf(value) });
    const copy = (language.world as { readonly defaults: unknown }).defaults;
    let here = copy;
    let frozen = 0;
    for (let level = 0; level < LEVELS; level += 1) {
      frozen += Object.isFrozen(here) ? 1 : 0;
      here = under(here);
    }
    expect(frozen).toBe(LEVELS);
    expect(leaves(copy, value, LEVELS)).toEqual(["leaf", "leaf"]);
    expect(language.data.startsWith('{"requires":{},"world":{"defaults":')).toBe(true);
  });

  it("[LANG.DEEP] a cycle, a hole of a list and a value that is not JSON give an error with the path", () => {
    const ring: Record<string, unknown> = {};
    ring["b"] = [1, ring];
    // eslint-disable-next-line no-sparse-arrays
    for (const [value, path] of [[ring, ["world", "defaults", "b", 1]], [{ a: [1, , 2] }, ["world", "defaults", "a", 1]], [{ a: { b: () => 1 } }, ["world", "defaults", "a", "b"]]] as const) {
      expect(() => defineLanguage({ name: "bad", version: "1.0.0", world: worldOf(value) })).toThrow(`The value at ${JSON.stringify(path)} is not.`);
    }
  });

  it("[LANG.DEEP] the text of a small random value is the text of a recursive walk", () => {
    const text = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(text).join(",")}]`;
      if (typeof value !== "object" || value === null) return JSON.stringify(value);
      const fields = value as Record<string, unknown>;
      return `{${Object.keys(fields).sort().map((key) => `${JSON.stringify(key)}:${text(fields[key])}`).join(",")}}`;
    };
    for (const seed of SEEDS) {
      const source = random(seed);
      const value = { v: small(source, () => source.pick([1, -2.5, "x\"", null, true])) };
      expect(defineLanguage({ name: "small", version: "1.0.0", world: worldOf(value) }).data, `seed ${seed}`).toBe(`{"requires":{},"world":{"defaults":${text(value)}}}`);
    }
  });
});

describe("the JSON of a tree", () => {
  const kind = (type: string, of: string): Kind => ({
    verbs: { eval: type },
    parts: { shape: "record", fields: {}, rest: { shape: "term", of } },
    caps: [{ rule: "mask" }],
    pure: true,
    ...(type === "tree.node" ? { lazy: [{}], reads: ["self"] } : {}),
  });
  const under100k: Evaluator = ({ parts }) => {
    const part = (parts[0] as Part).evaluate();
    return part.ok ? ok(bury(part.value, LEVELS, random(5))) : part;
  };
  const machine: Machine = {
    ...STD_MACHINE,
    maxWork: 10_000_000,
    world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, node: kind("tree.node", "number"), deep: { verbs: { eval: "deep" }, parts: { shape: "list" }, pure: true } } },
    evaluators: { ...STD_MACHINE.evaluators, deep: under100k },
  };
  const at = (names: Record<string, unknown> = {}) => makeContext(names, STD_CAPS);
  const tiers = (doc: Json, names?: Record<string, unknown>) => [
    ["evaluate", evaluate(machine, doc, at(names)).result],
    ["prepare", prepare(machine, doc).evaluate(at(names))],
    ["reference", reference(machine, doc, at(names), { definitions: STD_DEFINITIONS })],
  ] as const;

  it("[TREE.DEEP] an attribute with a value of 100,000 levels gives its JSON in each tier", () => {
    const value = bury(7, LEVELS, random(6));
    for (const [tier, result] of tiers({ type: "node", value: { v: { type: "ref", value: ["names", "v"] } } }, { v: value })) {
      expect(result.ok, tier).toBe(true);
      expect(leaves(result.ok ? (result.value as { readonly v: unknown }).v : undefined, value, LEVELS), tier).toEqual([7, 7]);
    }
  });

  it("[TREE.DEEP] a node under 100,000 levels gives its JSON at its place in each tier", () => {
    const shape = bury(0, LEVELS, random(5));
    for (const [tier, result] of tiers({ type: "node", value: { v: { type: "deep", value: [{ type: "node", value: { x: 3 } }] } } })) {
      expect(result.ok, tier).toBe(true);
      expect(leaves(result.ok ? (result.value as { readonly v: unknown }).v : undefined, shape, LEVELS)[0], tier).toEqual({ x: 3 });
    }
  });

  it("[TREE.DEEP] the JSON of a small random value with nodes is the value of a recursive walk, and the tiers agree", () => {
    for (const seed of SEEDS) {
      const source = random(seed);
      const value = small(source, () => source.pick([1, "x", null]));
      const doc: Json = { type: "node", value: { v: { type: "ref", value: ["names", "v"] }, w: { type: "list", value: [{ type: "node", value: { x: seed } }] } } };
      const outcome = agree(machine, doc, at({ v: value }), { strict: true });
      expect(outcome.ok, `seed ${seed}`).toBe(true);
      if (outcome.ok) expect(outcome.result, `seed ${seed}`).toEqual(ok({ v: mapped(value, (item) => item), w: [{ x: seed }] }));
    }
  });
});

describe("the key of a value", () => {
  it("[TREE.DEEP] a value of 100,000 levels has a key, and a cycle under it has none", () => {
    const value = bury("leaf", LEVELS, random(8));
    for (const key of [argsKey, documentKey]) expect(key(value)?.replaceAll(/[[\]{}]|"a":/g, "")).toBe('"leaf"');
    const ring: unknown[] = [];
    ring.push(bury(ring, LEVELS, random(8)));
    expect([argsKey(ring), documentKey(ring)]).toEqual([undefined, undefined]);
  });

  it("[TREE.DEEP] the key of a small random value is the text of a recursive walk", () => {
    const text = (value: unknown, sorted: boolean): string => {
      if (Array.isArray(value)) return `[${value.map((item) => text(item, sorted)).join(",")}]`;
      if (typeof value !== "object" || value === null) return Object.is(value, -0) ? "-0" : JSON.stringify(value);
      const fields = value as Record<string, unknown>;
      const keys = sorted ? Object.keys(fields).sort() : Object.keys(fields);
      return `{${keys.map((key) => `${JSON.stringify(key)}:${text(fields[key], sorted)}`).join(",")}}`;
    };
    for (const seed of SEEDS) {
      const source = random(seed);
      const value = small(source, () => source.pick([1, -0, "x", null, false]));
      expect([argsKey(value), documentKey(value)], `seed ${seed}`).toEqual([text(value, true), text(value, false)]);
    }
  });
});

describe("the merge of two machines", () => {
  const withSamples = (samples: unknown): Machine => ({ ...STD_MACHINE, domains: { own: { is, samples: samples as readonly unknown[] } } });
  const is = (): boolean => true;

  it("[LANG.DEEP] equal samples of 100,000 levels merge, and different samples are a conflict", () => {
    const deep = (leaf: unknown): Machine => withSamples([bury(leaf, LEVELS, random(9))]);
    expect(mergeMachines(deep(1), deep(1)).domains?.["own"]).toBeDefined();
    expect(() => mergeMachines(deep(1), deep(2))).toThrow(MergeError);
  });

  it("[LANG.DEEP] a field without a value does not count, and equal cycles merge", () => {
    const ring = (): unknown => {
      const out: Record<string, unknown> = {};
      out["a"] = [out];
      return out;
    };
    expect(mergeMachines(withSamples([{ a: 1, b: undefined }]), withSamples([{ a: 1 }])).domains?.["own"]).toBeDefined();
    expect(mergeMachines(withSamples([ring()]), withSamples([ring()])).domains?.["own"]).toBeDefined();
  });
});

describe("the stepper", () => {
  const seen: unknown[] = [];
  const profile: FormulaProfile = {
    ops: {
      see: (value: unknown) => {
        seen.push(value);
        return 1;
      },
    },
  };
  const machine: Machine = { ...formulaMachine(profile), maxDepth: 2 * LEVELS };
  const identity: Json = { type: "fn", value: { params: ["a"], body: { type: "ref", value: ["names", "a"] } } };
  const nest = (doc: Json, levels: number): Json => {
    let here = doc;
    for (let level = 0; level < levels; level += 1) here = { type: "list", value: [here] };
    return here;
  };
  const bottom = (value: unknown): unknown => {
    let here = value;
    while (Array.isArray(here)) here = here[0];
    return here;
  };

  it("[STEPPER.HOST-DEEP] host code and the result get a function in the place of a closure under 100,000 levels", () => {
    seen.length = 0;
    expect(stepper(machine, { type: ["ops", "see"], value: [nest(identity, LEVELS)] }, context(), { profile })).toEqual(ok(1));
    expect((bottom(seen[0]) as (value: number) => unknown)(5)).toBe(5);
    const result = stepper(machine, nest(identity, LEVELS), context(), { profile });
    expect((bottom(result.ok ? result.value : undefined) as (value: number) => unknown)(6)).toBe(6);
  });

  it("[STEPPER.HOST-DEEP] a configuration with a value of 100,000 levels goes through its codec", () => {
    let now = stepperStart(machine, identity, context(), { profile });
    while (now.mode !== "done") now = stepperNext(machine, now, { profile });
    const closure = now.result.ok ? now.result.value : undefined;
    const value = bury(closure, LEVELS, random(7));
    const back = decodeConfiguration(encodeConfiguration({ ...now, result: ok(value) })) as Extract<Configuration, { readonly mode: "done" }>;
    const [got, held] = leaves(back.result.ok ? back.result.value : undefined, value, LEVELS);
    // The bottom is a closure of the stepper again, and it is a new one.
    expect(held).toBe(closure);
    expect(got).toEqual(closure);
    expect((got as object).constructor).toBe((closure as object).constructor);
    expect(got).not.toBe(closure);
  });
});
