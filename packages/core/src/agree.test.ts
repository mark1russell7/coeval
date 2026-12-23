import { type InputFamily, type Point, familyPoints, latinHypercube, random as randomDraws } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import {
  type AgreeOptions,
  type AgreeRunOptions,
  type AttributeDeclaration,
  type Cap,
  type CompiledEvaluator,
  type CompiledRunner,
  type Context,
  type Definitions,
  type Effect,
  type EvalError,
  type EvalFn,
  type Evaluator,
  type FormulaProfile,
  type GenerateAlphabet,
  type GenerateOptions,
  type HostThing,
  type Json,
  type Key,
  type CapsRule,
  type Kind,
  type PartShape,
  type Machine,
  type MachinePart,
  type Perform,
  type Random,
  type Read,
  type Result,
  type RunPart,
  type Runner,
  type Runtime,
  type StaticRead,
  type Steps,
  type Thing,
  type TierInput,
  type TierResult,
  Failure,
  JOURNAL,
  STD_DEFINITIONS,
  STD_MACHINE,
  STD_RUNNERS,
  THING,
  agree,
  agreeRun,
  attributeGraph,
  type AttributeGraph,
  attributeVertexId,
  capKeys,
  check,
  context,
  docEquals,
  evaluate,
  factsOf,
  fail,
  formulaDefinitions,
  formulaEvaluators,
  formulaMachine,
  generate,
  isEnvelope,
  isRef,
  isStackOverflow,
  jsTruthy,
  lookupKind,
  mergeMachines,
  nodeAt,
  ok,
  permits,
  placeOf,
  prepare,
  random,
  recorder,
  reference,
  referenceRun,
  replayer,
  resolve,
  run,
  sameResult,
  sameValue,
  typeName,
  typesOf,
  verifyReads,
  walk,
} from "./index.ts";
import { corpus, floorOf, RUN_SCALE, scaled, seedAt } from "./corpus.test-support.ts";
import { CALL_DEPTH_REASON } from "./formula.ts";
import { TREE_SEEDS, generatedTrees, sameNode, treeDocument } from "./trees.test-support.ts";

/** The number of documents for each configuration. */
const COUNT = scaled(300, 2000);

/* The values of the contexts: hard leaves, an envelope, a reference, a cycle, and host things with and without resolve. */

class Box {
  readonly v: unknown;

  constructor(v: unknown) {
    this.v = v;
  }
}

function thing(label: string, fields: Readonly<Record<string, unknown>>, withResolve: boolean, type?: string): HostThing {
  const base = {
    [THING]: true as const,
    label,
    ...(type === undefined ? {} : { type }),
    deref: (key: Key) => (Object.hasOwn(fields, String(key)) ? fields[String(key)] : undefined),
    has: (key: Key) => Object.hasOwn(fields, String(key)),
    toJson: () => fields,
  };
  if (!withResolve) return base;
  return {
    ...base,
    resolve: (keys: readonly Key[]) => {
      let here: unknown = fields;
      for (const key of keys) {
        if (typeof here !== "object" || here === null || !Object.hasOwn(here, String(key))) return undefined;
        here = (here as Record<string, unknown>)[String(key)];
      }
      return { thing: here };
    },
  };
}

const proto: Record<string, unknown> = { a: 1 };
Object.defineProperty(proto, "__proto__", { value: 3, enumerable: true, writable: true, configurable: true });

const parent = thing("node panel", { width: 4, a: 1 }, false, "panel");
const self = thing("node box", { width: 2, x: [1, 2], parent }, true, "box");

const NAMES: Readonly<Record<string, unknown>> = {
  a: 1,
  b: [1, "two", null],
  x: proto,
  n: Number.NaN,
  last: -0,
  ["__proto__"]: { a: { type: "number", value: 5 } },
  env: { type: "number", value: 5 },
  hop: { type: "ref", value: ["names", "a"] },
  loop: { type: "ref", value: ["names", "loop"] },
  u: undefined,
  h: thing("host", { a: 2, b: { x: 1 } }, true),
  k: thing("plain host", { a: 3 }, false),
  f: (value: unknown) => [value],
};

function names(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(NAMES)) Object.defineProperty(out, key, { value: NAMES[key], enumerable: true, writable: true, configurable: true });
  return out;
}

const CONTEXTS: readonly Context[] = [
  context({ names: names(), caps: ["log", "write"], self, event: { a: 1, x: { a: 2 } } }),
  context({ names: names(), caps: [] }),
  context({ names: names(), caps: [["log"]], self: { a: 1, parent: null } }),
];

/* The standard world, with a runner that waits, and a narrow limit of depth. */

const waiting: Machine = {
  ...STD_MACHINE,
  world: {
    ...STD_MACHINE.world,
    kinds: {
      ...STD_MACHINE.world.kinds,
      wait: { verbs: { eval: "test.wait" }, side: "run" },
      both: { verbs: { eval: "test.all" }, parts: { shape: "list" } },
      grant: { verbs: { eval: "test.grant" }, parts: { shape: "list" } },
    },
  },
  evaluators: {
    ...STD_MACHINE.evaluators,
    // The evaluator asks for more capabilities for its part. The kernel gives only the capabilities of the parent (CAP.NARROW).
    "test.grant": ({ parts, context: ctx }) => parts[0]?.evaluate({ ...ctx, caps: ["log", "write", "more"] }) ?? ok(null),
  },
  runners: {
    ...STD_MACHINE.runners,
    "test.wait": function* (): Steps {
      yield Promise.resolve();
      return ok(null);
    },
    "test.all": function* ({ parts, all }): Steps {
      const results = yield* all(parts, { failFast: true, concurrency: 2 });
      return ok(results.map((result) => (result.ok ? result.value : result.error.code)));
    },
  },
};

const STD_OPTIONS: Omit<GenerateOptions, "seed"> = {
  names: Object.keys(NAMES),
  own: ["math.add", "list.all", "nothing"],
  data: (type, rng) => {
    const name = type.join(".");
    if (name === "number") return rng.chance(0.9) ? rng.pick([0, 1, 2, 3.5, -1]) : "1";
    if (name === "text") return rng.chance(0.9) ? rng.pick(["", "a", "b"]) : 1;
    if (name === "bool") return rng.chance(0.9) ? rng.chance(0.5) : 0;
    if (name === "nearest") return rng.pick<Json>([{ type: "panel" }, { type: "box", self: true }, { type: "none" }, "panel"]);
    return undefined;
  },
};

/*
 * Compiled code that tries to give its parts more capabilities than its document has (CAP.NARROW-CODE, R7 P2). The
 * definitions of the reference try the same with function code, which the kernel narrows.
 */

const WIDE: readonly string[] = ["log", "write", "more"];

/** This function gives the context with more capabilities that each kind below gives its parts. */
function widened(ctx: Context): Context {
  return { ...ctx, caps: WIDE };
}

/** This function gives the values of results in their order, or the first error. */
function valuesOf(results: Iterable<Result>): Result {
  const values: unknown[] = [];
  for (const result of results) {
    if (!result.ok) return result;
    values.push(result.value);
  }
  return ok(values);
}

/** A compiled evaluator that gives each part a context with more capabilities. */
const widenCode: CompiledEvaluator = {
  compile: ({ parts }) => (ctx, rt) => valuesOf(parts.map((part) => part.code(widened(ctx), rt))),
};

/** A compiled runner that gives each part a context with more capabilities. */
const widenRun: CompiledRunner = {
  compileRun: ({ parts }) =>
    function* (ctx, rt): Steps {
      const results: Result[] = [];
      for (const part of parts) {
        const result = yield* part.run(widened(ctx), rt);
        results.push(result);
        if (!result.ok) break;
      }
      return valuesOf(results);
    },
};

/** A compiled evaluator that causes its own effect in a context with more capabilities. */
const shoutCode: CompiledEvaluator = {
  compile: ({ parts, place }) => (ctx, rt) => {
    const values = valuesOf(parts.map((part) => part.code(ctx, rt)));
    return values.ok ? rt.effect(widened(ctx), "log", values.value, place) : values;
  },
};

const widening: Machine = {
  ...waiting,
  world: {
    ...waiting.world,
    kinds: {
      ...waiting.world.kinds,
      widen: { verbs: { eval: "test.widen" }, parts: { shape: "list" } },
      widenRun: { verbs: { eval: "test.widen-run" }, parts: { shape: "list" } },
      widenLog: { verbs: { eval: "test.widen" }, parts: { shape: "list" }, caps: [{ rule: "only", caps: ["log"] }] },
      shout: { verbs: { eval: "test.shout" }, parts: { shape: "list", of: "text" }, effects: ["log"] },
    },
  },
  evaluators: { ...waiting.evaluators, "test.widen": widenCode, "test.shout": shoutCode },
  runners: { ...waiting.runners, "test.widen-run": widenRun },
};

const WIDENING_DEFINITIONS: Definitions = {
  evaluators: {
    "test.widen": ({ parts, context: ctx }) => valuesOf(parts.map((part) => part.evaluate(widened(ctx)))),
    "test.shout": ({ parts, effect }) => {
      const values = valuesOf(parts.map((part) => part.evaluate()));
      return values.ok ? effect("log", values.value) : values;
    },
  },
  runners: {
    "test.widen-run": function* ({ parts, context: ctx }): Steps {
      const results: Result[] = [];
      for (const part of parts) {
        const result = yield* part.evaluate(widened(ctx));
        results.push(result);
        if (!result.ok) break;
      }
      return valuesOf(results);
    },
  },
};

const WIDENING_KINDS = new Set(["widen", "widenRun", "widenLog"]);

/** The documents of `widening` often have a kind that widens, and they prefer effects in its parts. */
const WIDENING_OPTIONS: Omit<GenerateOptions, "seed"> = {
  ...STD_OPTIONS,
  types: [...typesOf(widening.world), ...[...WIDENING_KINDS, "shout"].flatMap((kind) => [[kind], [kind], [kind]])],
  hints: (type) => (WIDENING_KINDS.has(String(type[0])) ? [["log"], ["write"], ["shout"], ["seq"], ["ref"]] : undefined),
};

/*
 * Handlers of effects (GEN.CLAUSES, D313). The kind `trace` causes an effect with two keys, thus a clause can name the
 * kind above it. Most documents are handlers and effects.
 */

const handlers: Machine = {
  ...waiting,
  world: { ...waiting.world, kinds: { ...waiting.world.kinds, trace: { verbs: { eval: "test.trace" }, parts: { shape: "list", of: "text" }, side: "run", effects: ["log.trace"] } } },
  runners: {
    ...waiting.runners,
    "test.trace": function* ({ parts, effect }): Steps {
      const values: unknown[] = [];
      for (const part of parts) {
        const result = yield* part.evaluate();
        if (!result.ok) return result;
        values.push(result.value);
      }
      return yield* effect("log.trace", values);
    },
  },
};

const HANDLER_OPTIONS: Omit<GenerateOptions, "seed"> = {
  ...STD_OPTIONS,
  malformed: 0.01,
  types: [...Array.from({ length: 10 }, () => "handle"), "log", "trace", "write", "seq", "pure", "if", "add", "ref", "number", "text", "text"].map((kind) => [kind]),
};

/*
 * Handlers with rules on their body (HANDLE.PART). The code of `handle` runs under a grant, a grant and a mask, a grant
 * and an `only`, and no grant.
 */

const OF_HANDLE = STD_MACHINE.world.kinds["handle"] as Kind;

/** The kind `handle` with an `op` from a list, thus most clauses answer an effect of the standard world. */
function handler(rules: readonly CapsRule[]): Kind {
  const op: PartShape = { shape: "one", values: ["log", "write", ["log"], []] };
  const clause: PartShape = { shape: "record", fields: { op, do: { shape: "term" }, abort: { shape: "term" } }, required: ["op"], closed: true };
  return { ...OF_HANDLE, parts: { ...(OF_HANDLE.parts as PartShape & { shape: "record" }), fields: { with: { shape: "list", item: clause }, return: { shape: "term" }, body: { shape: "term" } } }, caps: rules };
}

const GRANT_RULE: CapsRule = { rule: "grant", from: ["with", "*", "op"], in: [["body"]] };

const ruledHandlers: Machine = {
  ...waiting,
  world: {
    ...waiting.world,
    kinds: {
      ...waiting.world.kinds,
      mend: handler([GRANT_RULE]),
      sealed: handler([GRANT_RULE, { rule: "mask", in: [["body"]] }]),
      partly: handler([{ rule: "only", caps: ["log"], in: [["body"]] }, GRANT_RULE]),
      bare: handler([]),
    },
  },
};

const RULED_KINDS = new Set(["mend", "sealed", "partly", "bare"]);

const RULED_OPTIONS: Omit<GenerateOptions, "seed"> = {
  ...STD_OPTIONS,
  malformed: 0.01,
  types: ["mend", "mend", "mend", "sealed", "partly", "bare", "log", "write", "seq", "ref", "number", "pure"].map((kind) => [kind]),
  hints: (type) => (RULED_KINDS.has(String(type[0])) ? [["log"], ["log"], ["write"], ["seq"], ["mend"], ["ref"], ["number"]] : undefined),
};

/* The formula kit, with test profiles. */

const calls: unknown[] = [];

const OPS: Readonly<Record<string, (...args: never[]) => unknown>> = {
  add: (a: unknown, b: unknown) => {
    if (typeof a === "number" && typeof b === "number") return a + b;
    if (typeof a === "string" && typeof b === "string") return a + b;
    throw new TypeError("add needs two numbers or two texts.");
  },
  neg: (a: number) => -a,
  pair: (a: unknown, b: unknown) => [a, b],
  "math.max": (...args: number[]) => Math.max(...args),
  boom: () => {
    throw new Error("boom");
  },
  tick: (value: unknown) => {
    calls.push(value);
    return value;
  },
  apply: (fn: (value: unknown) => unknown, value: unknown) => fn(value),
  map: (fn: (value: unknown) => unknown, items: readonly unknown[]) => items.map((item) => fn(item)),
  keys: (value: object) => Object.keys(value),
  box: (value: unknown) => new Box(value),
};

const LAZY: FormulaProfile["lazy"] = {
  ifError: (args) => {
    const first = args[0]?.() ?? fail("#ARGS", "ifError needs an argument.");
    return first.ok ? first : (args[1]?.() ?? first);
  },
  second: (args) => args[1]?.() ?? fail("#ARGS", "second needs two arguments."),
};

const EXT: FormulaProfile["ext"] = {
  here: (_data, ctx) => ok(ctx.self === null ? "none" : "self"),
  count: (_data, ctx) => ok(Object.keys(ctx.names).length),
  bad: () => {
    throw new Error("bad extension");
  },
};

const PROFILES: Readonly<Record<string, FormulaProfile>> = {
  strict: { ops: OPS, lazy: LAZY, ext: EXT },
  loose: {
    ops: OPS,
    lazy: LAZY,
    ext: EXT,
    truthy: jsTruthy,
    logic: "value",
    otherwise: undefined,
    omit: (error) => error.code === "#N/A",
    missing: (value) => value === undefined,
    check: (value) => (typeof value === "number" && !Number.isFinite(value) ? fail("#NUM!", "The number is not finite.") : undefined),
    combine: (errors) => ({ code: "#MANY", reason: `${errors.length} parts failed.` }),
  },
  table: {
    ops: (name) => {
      if (name === "trap") throw new Error("The table has no trap.");
      return Object.hasOwn(OPS, name) ? OPS[name] : undefined;
    },
    truthy: (value) => (value === 1 ? true : value === 0 ? false : undefined),
    otherwise: "none",
  },
};

const OP_TYPES: readonly (readonly Key[])[] = [...Object.keys(OPS).map((name) => ["ops", ...name.split(".")]), ["ops", "nothing"], ["ops", "trap"], ["ops", "ifError"], ["ops", "second"]];
const EXT_TYPES: readonly (readonly Key[])[] = [["ext", "undefined"], ["ext", "number"], ["ext", "here"], ["ext", "count"], ["ext", "bad"], ["ext", "nope"]];

function formulaOptions(machine: Machine): Omit<GenerateOptions, "seed"> {
  return {
    declaredType: "lit",
    names: Object.keys(NAMES),
    types: [...typesOf(machine.world), ...OP_TYPES, ...EXT_TYPES],
    own: ["formula.lit", "formula.list", "nothing"],
    hints: (type, path) => (type[0] === "call" && path[0] === "fn" ? [["fn"], ["ref"]] : type[0] === "ops" && (type[1] === "map" || type[1] === "apply") ? [["fn"]] : undefined),
    data: (type, rng) => {
      const name = type.join(".");
      if (name === "ext.number") return rng.pick(["NaN", "-0", "Infinity", "-Infinity", "bad"]);
      if (name === "lit" && rng.chance(0.1)) return { type: "ref", value: ["names", "a"] };
      return undefined;
    },
  };
}

/* A language on the formula kit: a deep shape for ref with step documents, an address, permitted kinds and data shapes. */

const language: Machine = formulaMachine(PROFILES["loose"], {
  // The kind ref of the language replaces the kind ref of the kit (WORLD.REPLACE).
  replaces: [["world", "kinds", "ref"]],
  world: {
    kinds: {
      ref: { verbs: { eval: "formula.ref" }, parts: { shape: "deep" } },
      moves: { kinds: {}, fallback: { verbs: { eval: "formula.step", step: "walk.at" }, parts: { shape: "deep" } } },
      probe: { verbs: { eval: "test.probe" }, parts: { shape: "record", fields: { target: { shape: "term", of: "lit", address: true } }, required: ["target"] } },
      pick: { verbs: { eval: "formula.list" }, parts: { shape: "list", item: { shape: "term", of: "lit", kinds: [["lit"], ["ops"]] } } },
      set: { verbs: { eval: "formula.list" }, parts: { shape: "list", of: "lit", distinct: true } },
      range: {
        verbs: { eval: "test.fill" },
        parts: {
          shape: "record",
          fields: { lo: { shape: "number", min: 0 }, hi: { shape: "number", whole: true, max: 9 }, mode: { shape: "one", values: ["a", "b"] }, label: { shape: "text" }, body: { shape: "term", of: "lit" } },
          required: ["body"],
          closed: true,
        },
      },
      fence: { verbs: { eval: "test.fill" }, parts: { shape: "record", fields: { open: { shape: "term", of: "lit" }, shut: { shape: "term", of: "lit" } } }, caps: [{ rule: "mask", in: [["shut"]] }, { rule: "only", caps: ["log"] }] },
      say: { verbs: { eval: "test.say" }, parts: { shape: "list", of: "lit" }, effects: ["log"] },
    },
    defaults: {},
  },
  evaluators: {
    "test.probe": ({ parts }) => {
      const target = parts[0]?.evaluate() ?? fail("#VALUE!", "probe needs a target.");
      if (!target.ok) return target;
      const value = target.value as Partial<HostThing> | null;
      return ok(typeof value === "object" && value !== null && value[THING] === true ? `thing ${String(value.label)}` : typeof value);
    },
    "test.fill": ({ parts, fill }) => {
      const results = parts.map((part) => part.evaluate());
      const failed = results.find((result) => !result.ok);
      return failed ?? ok(fill(results.map((result) => (result.ok ? result.value : null))));
    },
    "test.say": ({ parts, effect }) => {
      const results = parts.map((part) => part.evaluate());
      const failed = results.find((result) => !result.ok);
      return failed ?? effect("log", results.map((result) => (result.ok ? result.value : null)));
    },
  },
  walkers: {
    "walk.at": ({ data, here, deref }) => {
      const key = Array.isArray(data) ? data[0] : data;
      if (typeof key !== "string" && typeof key !== "number") return { ok: false, reason: "The step needs a key." };
      const reached = deref(here, key);
      return reached === undefined ? { ok: false, reason: `The step ${String(key)} reaches nothing.`, code: "#REF!" } : { ok: true, thing: reached };
    },
  },
});

const LANGUAGE_TYPES: readonly (readonly Key[])[] = [...typesOf(language.world), ["moves", "up"], ["moves", "at"], ...OP_TYPES.slice(0, 4), ["ext", "here"]];

/* The language with a default of step: the walker walk.at walks a step document of each kind without the verb step (VERB.LADDER). */
const defaulted: Machine = mergeMachines(language, { world: { defaults: { step: "walk.at" } } });

/** The rule of the tests for a value that is not JSON: two boxes are the same when their contents are the same. */
function boxes(a: unknown, b: unknown): boolean | undefined {
  return a instanceof Box && b instanceof Box ? sameValue(a.v, b.v, boxes) : undefined;
}

/*
 * Trees: mostly nodes, lists and references from self, with the attributes of the tree kinds as keys and longer paths.
 * Thus a path reads an attribute of the node, of its parent, of a child or of a sibling, and some paths form cycles.
 */
const TREE_OPTIONS: Omit<GenerateOptions, "seed"> = {
  ...STD_OPTIONS,
  types: [["panel"], ["panel"], ["box"], ["box"], ["list"], ["ref"], ["ref"], ["add"], ["number"], ["if"], ["greater"], ["nearest"]],
  roots: ["self"],
  keys: ["width", "height", "children", "children", "parent", "parent", 0, 1, "type", "a"],
  steps: 4,
  maxDepth: 5,
  maxSize: 30,
};

/* The configurations of the harness. */

interface Config {
  readonly name: string;
  readonly machine: Machine;
  readonly options: Omit<GenerateOptions, "seed">;
  readonly agree: AgreeOptions;
  /** This function gives the document of a seed. The default is `generate` with the options. */
  readonly document?: (seed: number) => unknown;
  /** The contexts of the documents, in turn. The default is `CONTEXTS`. */
  readonly contexts?: readonly Context[];
}

function formulaConfig(name: string, profile: FormulaProfile, more: Partial<Machine> = {}): Config {
  const machine = formulaMachine(profile, more);
  return {
    name,
    machine,
    options: formulaOptions(machine),
    agree: { strict: true, profile, definitions: formulaDefinitions(profile), declaredType: "lit", observe: () => calls.splice(0), equal: boxes },
  };
}

/** A navigator that adopts each record with the field `a` as a host thing. A path then reads it through the thing. */
function adopt(value: unknown): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype && Object.hasOwn(value, "a")
    ? thing("adopted", value as Record<string, unknown>, false)
    : value;
}

const STRICT = PROFILES["strict"] as FormulaProfile;
const LOOSE = PROFILES["loose"] as FormulaProfile;

/* Two languages in one machine (MACHINE.AGREES): the formula kit, and a language that extends the namespace ops and adds kinds. */

const SECOND: MachinePart = {
  world: {
    kinds: {
      ops: { kinds: { twice: { verbs: { eval: "second.twice" }, parts: { shape: "list", of: "lit" } } } },
      shout: { verbs: { eval: "second.shout" }, parts: { shape: "list", of: "lit" }, effects: ["log"] },
      double: { type: "ref", value: ["world", "ops", "twice"] },
    },
  },
  evaluators: {
    "second.twice": ({ parts }) => {
      const results = parts.map((part) => part.evaluate());
      const failed = results.find((result) => !result.ok);
      if (failed !== undefined) return failed;
      const [first] = results;
      return first?.ok === true && typeof first.value === "number" ? ok(first.value * 2) : fail("#VALUE!", "twice needs one number.");
    },
    "second.shout": ({ parts, effect }) => {
      const results = parts.map((part) => part.evaluate());
      const failed = results.find((result) => !result.ok);
      return failed ?? effect("log", results.map((result) => (result.ok ? result.value : null)));
    },
  },
};

const composed: Machine = mergeMachines(formulaMachine(STRICT), SECOND);

/** A mock of the host (AGREE.MOCK). Its answer depends only on the effect and its address, thus each tier gets the same answer. */
function hostMock(effect: Effect): unknown {
  if (effect.payload === "b") throw new Failure({ code: "#MOCK", reason: "The mock refuses b." });
  if (effect.payload === "") throw new Error("The mock refuses an empty text.");
  return effect.kind === "write" ? { stored: effect.address } : [effect.address, effect.payload];
}

/** Trees whose kinds have generated tree contracts (GEN.TREES). Each tier makes its own nodes, thus a value with nodes compares their places. */
const TREE_CONFIGS: readonly Config[] = TREE_SEEDS.map((contracts) => {
  const trees = generatedTrees({ seed: contracts });
  return {
    name: `trees, generated contracts ${contracts}`,
    ...trees,
    // One half of the documents has malformed choices, and the root of the other half is a node with children.
    document: (seed) => (seed % 2 === 0 ? generate(trees.machine.world, { ...trees.options, seed }) : treeDocument(trees, seed)),
    agree: { strict: true, equal: sameNode },
  };
});

const CONFIGS: readonly Config[] = [
  { name: "standard", machine: waiting, options: STD_OPTIONS, agree: { strict: true } },
  { name: "standard, a mock of the host", machine: waiting, options: STD_OPTIONS, agree: { strict: true, perform: hostMock } },
  { name: "standard, compiled code that widens", machine: widening, options: WIDENING_OPTIONS, agree: { strict: true, definitions: WIDENING_DEFINITIONS } },
  { name: "standard, handlers of effects", machine: handlers, options: HANDLER_OPTIONS, agree: { strict: true } },
  { name: "standard, handlers with rules", machine: ruledHandlers, options: RULED_OPTIONS, agree: { strict: true, perform: hostMock } },
  { name: "trees", machine: STD_MACHINE, options: TREE_OPTIONS, agree: { strict: true } },
  ...TREE_CONFIGS,
  {
    name: "standard, depth 3 and a rule of the host",
    machine: { ...STD_MACHINE, maxDepth: 3, permits: (caps, kind) => kind[0] !== "write" && caps.length > 0 },
    options: { ...STD_OPTIONS, maxDepth: 5 },
    agree: { strict: true },
  },
  ...Object.entries(PROFILES).map(([name, profile]) => formulaConfig(`formula, ${name}`, profile)),
  formulaConfig("formula, plain values", STRICT, { plain: true }),
  formulaConfig("formula, closed roots", STRICT, { roots: ["names", "world"] }),
  formulaConfig("formula, adopted things", STRICT, { adopt }),
  {
    name: "two languages in one machine",
    machine: composed,
    options: { ...formulaOptions(composed), types: [...typesOf(composed.world), ...OP_TYPES, ...EXT_TYPES, ["ops", "twice"]] },
    agree: { strict: true, profile: STRICT, definitions: formulaDefinitions(STRICT), declaredType: "lit", observe: () => calls.splice(0), equal: boxes },
  },
  {
    name: "language",
    machine: language,
    options: { ...formulaOptions(language), types: LANGUAGE_TYPES },
    agree: { strict: true, profile: LOOSE, definitions: formulaDefinitions(LOOSE), declaredType: "lit", observe: () => calls.splice(0) },
  },
  {
    name: "language, a default of step",
    machine: defaulted,
    options: { ...formulaOptions(defaulted), types: LANGUAGE_TYPES },
    agree: { strict: true, profile: LOOSE, definitions: formulaDefinitions(LOOSE), declaredType: "lit", observe: () => calls.splice(0) },
  },
];

interface Finding {
  readonly seed: number;
  readonly reason: string;
  readonly doc: unknown;
  readonly plan: Result;
  readonly other?: Result;
  readonly tier: string;
}

interface Outcome {
  readonly findings: readonly Finding[];
  /** The documents that `check` passed, and that gave an error that `check` finds (STATIC.AGREES). */
  readonly unchecked: readonly Finding[];
  /** The errors of runs that `check` gives with the same code and place. */
  readonly checked: number;
  /** The tiers that compared nothing, for each document (AGREE.COMPLETE). */
  readonly waived: number;
  readonly kinds: ReadonlyMap<string, number>;
  readonly codes: ReadonlyMap<string, number>;
}

/** The number of runs that read an unknown attribute, thus the comparison with check is not empty (TREE.CHECK-UNKNOWN). */
let unknownReads = 0;

/** The codes that `check` finds before a run. A document that `check` passes does not give them (STATIC.AGREES). */
const STATIC_CODES = new Set(["#KIND?", "#PART?", "#NOEVAL", "#CAP!", "#DEPTH!"]);

/**
 * This function tells if `check` must give the error of a run at the same place (STATIC.AGREES). An unknown
 * operation or extension (STATIC.KNOWN) and a value without its shape (FORMULA.FN-PARAMS) also have the same reason.
 * A name that nothing binds has the same code and place, when the reference at the place names it itself.
 */
function sameInCheck(machine: Machine, doc: unknown, error: EvalError, declared: { readonly declaredType?: string }): "reason" | "place" | undefined {
  if (error.code === "#NAME?" && /^The language has no (operation|extension) /.test(error.reason)) return "reason";
  if (error.code === "#VALUE!" && / The kind is .+\.$/.test(error.reason)) return "reason";
  if (error.code === "#N/A" && unknownAttribute(machine, doc, error, declared)) {
    unknownReads += 1;
    return "place";
  }
  const name =/^The context has no name (.+)\.$/.exec(error.reason)?.[1];
  // A host that adopts the names answers their steps itself (DEREF.ADOPT). Its things tell a name bound to undefined
  // from a missing name with has (DEREF.HOST-UNDEFINED), thus check and a run agree.
  if (error.code !== "#NAME?" || name === undefined) return undefined;
  // A reference that a path reaches and follows can name an unbound name too (DEREF.COLLAPSE). check cannot know it.
  let named = false;
  walk(machine.world, doc, (visit) => {
    if (!docEquals(visit.place, error.place ?? [])) return undefined;
    const path = visit.doc.value;
    named ||= isRef(visit.doc) && Array.isArray(path) && path[0] === "names" && String(path[1]) === name;
    return "skip";
  }, declared);
  return named ? "place" : undefined;
}

/** The standard kinds that give their parts the self of their own context, and the standard tree kinds (D106). */
const KEEPS_SELF = new Set(["list", "add", "multiply", "greater", "if", "number", "panel", "box"]);

/**
 * This function tells if the `#N/A` of a run is the read of an unknown attribute (TREE.CHECK-UNKNOWN). The reference
 * at the place goes from `self` up its parent nodes, and then it names one attribute. Each document around it is a
 * standard tree node, or standard code that keeps self, without a header. The name of the step is in the path one time, thus that step
 * failed.
 */
function unknownAttribute(machine: Machine, doc: unknown, error: EvalError, declared: { readonly declaredType?: string }): boolean {
  if (machine.world !== STD_MACHINE.world) return false;
  const name = /^The step (.+) reaches nothing\.$/.exec(error.reason)?.[1];
  if (name === undefined) return false;
  const above = new Map<object, { readonly nodes: number; readonly known: boolean }>();
  let found = false;
  walk(machine.world, doc, (visit) => {
    // A header such as own can give the document other code, thus only a plain envelope counts.
    const type = Object.keys(visit.doc).every((key) => key === "type" || key === "value") ? typeName(visit.doc.type) : "";
    const up = visit.parent === undefined ? { nodes: 0, known: true } : (above.get(visit.parent) ?? { nodes: 0, known: false });
    const node = type === "panel" || type === "box";
    above.set(visit, { nodes: up.nodes + (node ? 1 : 0), known: up.known && KEEPS_SELF.has(type) });
    if (!docEquals(visit.place, error.place ?? []) || !isRef(visit.doc) || visit.parent === undefined) return undefined;
    const path = visit.doc.value as readonly unknown[];
    const outer = above.get(visit.parent) as { readonly nodes: number; readonly known: boolean };
    let index = 1;
    while (path[index] === "parent") index += 1;
    const steps = path.map(String);
    found ||= path[0] === "self" && outer.known && outer.nodes >= index && steps[index] === name && steps.indexOf(name) === steps.lastIndexOf(name);
    return undefined;
  }, declared);
  return found;
}

function show(value: unknown): string {
  try {
    return JSON.stringify(value, (_key, item: unknown) => (typeof item === "function" ? "<fn>" : item === undefined ? "<undefined>" : item));
  } catch {
    return String(value);
  }
}

function count(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function harness(config: Config, total: number): Outcome {
  const findings: Finding[] = [];
  const unchecked: Finding[] = [];
  let checked = 0;
  let waived = 0;
  const kinds = new Map<string, number>();
  const codes = new Map<string, number>();
  const declared = config.options.declaredType === undefined ? {} : { declaredType: config.options.declaredType };
  for (let index = 0; index < total; index += 1) {
    const seed = seedAt(1_000_003, index);
    const doc = config.document?.(seed) ?? generate(config.machine.world, { ...config.options, seed });
    walk(config.machine.world, doc, (visit) => count(kinds, typeName(visit.doc.type)), declared);
    const ctx = CONTEXTS[index % CONTEXTS.length] as Context;
    const outcome = agree(config.machine, doc, ctx, config.agree);
    if (!outcome.ok) {
      findings.push({ seed, reason: outcome.reason, doc, plan: outcome.plan, other: outcome.other, tier: outcome.tier });
      continue;
    }
    const result = outcome.result;
    waived += outcome.waived.length;
    count(codes, result.ok ? "value" : result.error.code);
    // check asks the rule of the host for effects too (CAP.PERMITS), thus a machine with the hook permits takes this test.
    if (result.ok) continue;
    const error = result.error;
    const same = sameInCheck(config.machine, doc, error, declared);
    // An overflow of the stack of the host and the clock of call give #DEPTH! too, but check finds only a nesting deeper than the limit.
    // A run finds the clock of call, and check does not (FORMULA.CALL-DEPTH, D125).
    const staticCode = STATIC_CODES.has(error.code) && !(error.code === "#DEPTH!" && (isStackOverflow(error.cause) || error.reason.startsWith(CALL_DEPTH_REASON)));
    if (!staticCode && same === undefined) continue;
    const issues = check(config.machine, doc, { ...declared, names: Object.keys(ctx.names), caps: ctx.caps });
    // Each static code of a run has an issue of check with the same code at the same place, and not only some issue.
    const place = error.place ?? [];
    if (issues.some((issue) => issue.code === error.code && docEquals(issue.place, place) && (same !== "reason" || issue.reason === error.reason))) checked += 1;
    else unchecked.push({ seed, reason: `the plan gives ${error.code} at [${place.join(", ")}] ("${error.reason}"), and check does not give it there.`, doc, plan: result, tier: "check" });
  }
  return { findings, unchecked, checked, waived, kinds, codes };
}

/**
 * A host that answers an effect at once, or after a few turns of promises (RUN.AGREES). The number of turns depends on
 * the address, thus the waits of an `all` settle in another order than their start, and each run gets the same order.
 */
function waitingHost(effect: Effect): unknown {
  let turns = 0;
  for (const char of effect.address ?? "") turns = (turns + char.charCodeAt(0)) % 3;
  if (turns === 0) return hostMock(effect);
  let answer: Promise<unknown> = Promise.resolve();
  for (let turn = 0; turn < turns * 2; turn += 1) answer = answer.then(() => undefined);
  return answer.then(() => hostMock(effect));
}

/** The machine `waiting`, with the kind `par`: its parts start at the same time, without a limit and without failFast. */
const running: Machine = {
  ...waiting,
  world: { ...waiting.world, kinds: { ...waiting.world.kinds, par: { verbs: { eval: "test.par" }, parts: { shape: "list" } } } },
  runners: {
    ...waiting.runners,
    "test.par": function* ({ parts, all }): Steps {
      const results = yield* all(parts);
      return ok(results.map((result) => (result.ok ? result.value : result.error.code)));
    },
  },
};

/** The kinds that start their parts at the same time or in a sequence. Their parts prefer effects, waits and other runners. */
const RUNNING_KINDS = new Set(["both", "par", "seq"]);

/** The documents of the runs that wait: mostly runners with effects, `all` and waits in their parts. */
const RUN_OPTIONS: Omit<GenerateOptions, "seed"> = {
  ...STD_OPTIONS,
  malformed: 0.01,
  types: ["both", "par", "par", "seq", "log", "log", "write", "wait", "ref", "text", "number"].map((kind) => [kind]),
  hints: (type) => {
    const kind = String(type[0]);
    if (RUNNING_KINDS.has(kind)) return [["log"], ["log"], ["write"], ["wait"], ["par"], ["both"], ["seq"]];
    return kind === "log" || kind === "write" ? [["text"], ["number"], ["ref"]] : undefined;
  },
};

/**
 * The strict profile with pure operations. A closure of a pure document keeps only its static reads (READS.CLOSURE),
 * thus the plan knows the reads of such a run, and `agreeRun` compares them (RUN.AGREES-READS).
 */
const PURE_STRICT: FormulaProfile = { ...STRICT, pure: ["add", "neg", "pair", "math.max", "apply", "map", "keys"] };

/** The configurations of the harness of runs: each configuration of the evaluations, runs that wait under `all`, and pure closures. */
const RUN_CONFIGS: readonly Config[] = [
  ...CONFIGS,
  {
    name: "standard, runs that wait under all",
    machine: running,
    options: RUN_OPTIONS,
    agree: { strict: true },
    contexts: [CONTEXTS[0] as Context, CONTEXTS[0] as Context, CONTEXTS[2] as Context],
  },
  formulaConfig("formula, pure operations", PURE_STRICT),
];

/** What the harness of runs found, and the number of documents whose waits settled out of their order. */
interface RunOutcome {
  readonly findings: readonly Finding[];
  readonly codes: ReadonlyMap<string, number>;
  readonly reordered: number;
  /** The number of free reads that `agreeRun` compared (RUN.AGREES-READS). */
  readonly reads: number;
}

/** This function gives the options of `agreeRun` for a configuration. Without a mock, the host waits. */
function runOptions(config: Config): AgreeRunOptions {
  const { perform, other: _other, ...rest } = config.agree;
  return { ...rest, perform: perform ?? waitingHost };
}

/** This function tells if a log has a wait of an `all` that settled before the wait of an earlier item of that `all`. */
function reorders(settles: readonly { readonly all: string; readonly item: number }[]): boolean {
  return settles.some((settle, index) => settles.slice(index + 1).some((later) => later.all === settle.all && later.item < settle.item));
}

async function harnessRun(config: Config, total: number): Promise<RunOutcome> {
  const findings: Finding[] = [];
  const codes = new Map<string, number>();
  const options = runOptions(config);
  const declared = config.agree.declaredType === undefined ? {} : { declaredType: config.agree.declaredType };
  let reordered = 0;
  let reads = 0;
  for (let index = 0; index < total; index += 1) {
    const seed = seedAt(1_000_003, index);
    const doc = generate(config.machine.world, { ...config.options, seed });
    const contexts = config.contexts ?? CONTEXTS;
    const ctx = contexts[index % contexts.length] as Context;
    const outcome = await agreeRun(config.machine, doc, ctx, options);
    if (!outcome.ok) {
      findings.push({ seed, reason: outcome.reason, doc, plan: outcome.plan, other: outcome.other, tier: outcome.tier });
      continue;
    }
    count(codes, outcome.result.ok ? "value" : outcome.result.error.code);
    reads += outcome.reads?.length ?? 0;
    const recording = recorder(options.perform);
    await prepare(config.machine, doc, declared).run(ctx, { perform: recording.perform });
    config.agree.observe?.();
    if (reorders(recording.log().settles)) reordered += 1;
  }
  return { findings, codes, reordered, reads };
}

describe.each(CONFIGS.filter((config) => config.agree.profile !== undefined).map((config) => [config.name, config] as const))("the stepper on %s", (_name, config) => {
  it("[AGREE.STEPPER] the stepper gives the result of the plan for each generated document", () => {
    const findings: unknown[] = [];
    for (let index = 0; index < COUNT; index += 1) {
      const seed = seedAt(1_000_003, index);
      const doc = generate(config.machine.world, { ...config.options, seed });
      const ctx = CONTEXTS[index % CONTEXTS.length] as Context;
      const outcome = agree(config.machine, doc, ctx, { ...config.agree, tiers: ["stepper"] });
      if (!outcome.ok) findings.push({ seed, tier: outcome.tier, reason: outcome.reason, plan: outcome.plan, other: outcome.other, doc });
    }
    expect(findings.slice(0, 2)).toEqual([]);
  });
});

const outcomes = new Map<string, Outcome>();

function outcomeOf(config: Config): Outcome {
  let outcome = outcomes.get(config.name);
  if (outcome === undefined) {
    outcome = harness(config, COUNT);
    outcomes.set(config.name, outcome);
  }
  return outcome;
}

function report(findings: readonly Finding[]): readonly string[] {
  return findings.slice(0, 3).map((item) => `${item.tier}, seed ${item.seed}: ${item.reason}\n  doc ${show(item.doc)}\n  plan ${show(item.plan)}\n  other ${show(item.other)}`);
}

/* The dimensions of the documents and of the limits (AGREE.DIMENSIONS). */

/** The alphabets of the generated documents: the default, one name, names that are hard for an object, and many names. */
const ALPHABETS: readonly GenerateAlphabet[] = [
  {},
  { names: ["a"], fields: ["a"], texts: [""], numbers: [0] },
  { names: ["constructor", "toString", "é", "a b", "0"], fields: ["constructor", "é", "a.b", ""], texts: ["\u0000", "é", "😀", "\n"], numbers: [2 ** 53, 1e308, -1e308, 5e-324] },
  { names: Array.from({ length: 40 }, (_, index) => `n${index}`), fields: Array.from({ length: 40 }, (_, index) => `f${index}`) },
];

/** The dimensions that the generator draws for each document. `limit` is the place of a limit: below, at or above the document. */
const DIMENSIONS: InputFamily = {
  name: "documents",
  dimensions: [
    { name: "maxDepth", min: 1, max: 9, integer: true },
    { name: "maxSize", min: 4, max: 80, integer: true, scale: "log" },
    { name: "maxWidth", min: 0, max: 6, integer: true },
    { name: "steps", min: 0, max: 4, integer: true },
    { name: "alphabet", min: 0, max: ALPHABETS.length - 1, integer: true },
    { name: "limit", min: -1, max: 1, integer: true },
  ],
};

/** This function gives the options of `generate` at a point of the family. */
function optionsAt(options: Omit<GenerateOptions, "seed">, point: Point): Omit<GenerateOptions, "seed"> {
  const { maxDepth = 4, maxSize = 24, maxWidth = 3, steps = 2, alphabet = 0 } = point;
  return { ...options, maxDepth, maxSize, maxWidth, steps, alphabet: ALPHABETS[alphabet] ?? {} };
}

/** A configuration of the limits. `wrap` puts each generated document in another one. */
interface LimitConfig extends Config {
  readonly wrap?: (doc: unknown) => unknown;
}

/** Formulas in the body of a closure that `map` applies to three items, thus each one does counted work (WORK.LIMIT). */
const APPLYING: LimitConfig = (() => {
  const config = formulaConfig("formula, applied closures", STRICT);
  return {
    ...config,
    wrap: (doc) => ({ type: ["ops", "map"], value: [{ type: "fn", value: { params: ["a"], body: doc } }, { type: "lit", value: [1, 2, 3] }] }),
    options: {
      ...config.options,
      malformed: 0.01,
      types: [["call"], ["call"], ["ops", "map"], ["ops", "apply"], ["ops", "apply"], ["fn"], ["list"], ["ref"], ["if"]],
      hints: (type, path) => (type[0] === "call" ? (path[0] === "fn" ? [["fn"]] : [["call"], ["ops", "apply"]]) : type[0] === "ops" && path[0] === 0 ? [["fn"]] : type[0] === "fn" ? [["call"], ["ops", "apply"]] : undefined),
    },
  };
})();

const LIMIT_CONFIGS: readonly LimitConfig[] = [...CONFIGS, APPLYING];

/** This function gives the least `maxWork` that lets an evaluation end without `#WORK!`: the work of the evaluation. */
function workOf(machine: Machine, doc: unknown, ctx: Context, declared: { readonly declaredType?: string }): number {
  const stops = (maxWork: number): boolean => {
    const result = prepare({ ...machine, maxWork }, doc, declared).evaluate(ctx);
    calls.length = 0;
    return !result.ok && result.error.code === "#WORK!";
  };
  let [low, high] = [-1, 0];
  while (stops(high)) [low, high] = [high, high === 0 ? 1 : high * 2];
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (stops(middle)) low = middle;
    else high = middle;
  }
  return high;
}

describe("one meaning at each limit", () => {
  const totals = { depth: 0, size: 0, width: 0, steps: 0, alphabets: new Set<string>(), depthErrors: 0, workErrors: 0, atDepth: 0, atWork: 0, configs: 0 };

  for (const config of LIMIT_CONFIGS) {
    it("[AGREE.DIMENSIONS] the tiers agree at a limit of the depth and of the work below, at and above the need of the document: " + config.name, () => {
      const count = Math.ceil(COUNT / 3);
      const draws = randomDraws(`${config.name} ${seedAt(1)}`);
      const points = familyPoints(DIMENSIONS, latinHypercube(count, DIMENSIONS.dimensions.length, draws), draws);
      const declared = config.options.declaredType === undefined ? {} : { declaredType: config.options.declaredType };
      const faults: string[] = [];
      points.forEach((point, index) => {
        const seed = seedAt(3_000_017, index);
        const inner = generate(config.machine.world, { ...optionsAt(config.options, point), seed });
        const doc = config.wrap?.(inner) ?? inner;
        const ctx = CONTEXTS[index % CONTEXTS.length] as Context;
        let [depth, size, width] = [0, 0, 0];
        walk(config.machine.world, doc, (visit) => {
          depth = Math.max(depth, visit.depth);
          size += 1;
          if (typeof visit.doc.value === "object" && visit.doc.value !== null) width = Math.max(width, Object.keys(visit.doc.value).length);
          if (isRef(visit.doc) && Array.isArray(visit.doc.value)) totals.steps = Math.max(totals.steps, visit.doc.value.length - 2);
          return undefined;
        }, declared);
        const work = workOf(config.machine, doc, ctx, declared);
        totals.depth = Math.max(totals.depth, depth);
        totals.size = Math.max(totals.size, size);
        totals.width = Math.max(totals.width, width);
        const text = JSON.stringify(doc);
        ALPHABETS.forEach(({ names = [] }, at) => {
          if (point["alphabet"] === at && (names.length === 0 || names.some((name) => text.includes(JSON.stringify(name))))) totals.alphabets.add(String(at));
        });
        const limit = point["limit"] ?? 0;
        const where = `${config.name}, seed ${seed}, ${JSON.stringify(point)}: ${show(doc)}`;
        const deep: Machine = { ...config.machine, maxDepth: Math.max(0, depth + limit) };
        const costly: Machine = { ...config.machine, maxWork: Math.max(0, work + limit) };
        for (const [machine, code] of [[deep, "#DEPTH!"], [costly, "#WORK!"]] as const) {
          const outcome = agree(machine, doc, ctx, { ...config.agree, complete: true });
          if (!outcome.ok) {
            faults.push(`${where}\n  ${code}: ${outcome.reason}`);
            continue;
          }
          const reached = !outcome.result.ok && outcome.result.error.code === code;
          if (code === "#DEPTH!") {
            if (reached) totals.depthErrors += 1;
            else if (limit === 0) totals.atDepth += 1;
            // check knows the depth of the text, thus it gives an issue exactly when the text is deeper than the limit. The
            // equations of a tree kind are texts of the machine: check names the equation in the reason, and it is not counted.
            const found = check(machine, doc, { ...declared, names: Object.keys(ctx.names), caps: ctx.caps }).some((issue) => issue.code === "#DEPTH!" && !issue.reason.startsWith("In the equation "));
            if (found !== depth > (machine.maxDepth ?? 0)) faults.push(`${where}\n  check: the depth is ${depth}, and the limit is ${machine.maxDepth}`);
          } else {
            if (reached) totals.workErrors += 1;
            else if (work > 0 && limit === 0) totals.atWork += 1;
            // The work is the least limit without the error, thus one point less gives the error.
            if (reached !== work > (machine.maxWork ?? 0)) faults.push(`${where}\n  the work is ${work}, and the limit is ${machine.maxWork}`);
          }
        }
      });
      expect(faults.slice(0, 3), `${faults.length} faults`).toEqual([]);
      totals.configs += 1;
    }, 300_000 * RUN_SCALE);
  }

  it("[GEN.DIMENSIONS] the documents reach the ends of each dimension, and each limit stops some of them", () => {
    expect(totals.configs, "configurations that finished").toBe(LIMIT_CONFIGS.length);
    const text = show({ ...totals, alphabets: [...totals.alphabets] });
    expect(totals.alphabets.size, text).toBe(ALPHABETS.length);
    const { depth, size, width, steps } = totals;
    expect({ depth: depth >= 8, size: size >= 50, width: width >= 6, steps: steps >= 4 }, text).toEqual({ depth: true, size: true, width: true, steps: true });
    // Each limit has documents that it stops, and documents with exactly the depth or the work of the limit.
    for (const [name, floor] of [["depthErrors", COUNT / 6], ["atDepth", COUNT / 2], ["workErrors", COUNT / 12], ["atWork", COUNT / 12]] as const) expect(totals[name], `${name}: ${text}`).toBeGreaterThan(floorOf(floor));
  });
});

describe("one meaning", () => {
  for (const config of CONFIGS) {
    it("[PLAN.AGREES] the plan, the traced plan, a second evaluation and the reference agree on generated documents: " + config.name, () => {
      const outcome = outcomeOf(config);
      expect(report(outcome.findings), `results ${show(Object.fromEntries(outcome.codes))}`).toEqual([]);
      // Each tier compared each document, thus the agreement is not empty (AGREE.COMPLETE).
      expect(outcome.waived).toBe(0);
    }, 300_000 * RUN_SCALE);
  }

  it("[MACHINE.AGREES] a merged machine of two languages evaluates through the plan, the reference and agree, on generated documents", () => {
    const config = CONFIGS.find((item) => item.machine === composed) as Config;
    const outcome = outcomeOf(config);
    expect(report(outcome.findings)).toEqual([]);
    expect(report(outcome.unchecked)).toEqual([]);
    // The documents reach the kinds of both languages: the kit, the namespace that the second language extends, and its alias.
    for (const kind of ["let", "ops.add", "ops.twice", "double", "shout"]) expect(outcome.kinds.get(kind) ?? 0, kind).toBeGreaterThan(0);
  });

  it("[HANDLE.PART] a kind with a grant, with a grant and a mask, and without a grant gives one result in the plan and in the reference, on generated documents", () => {
    const config = CONFIGS.find((item) => item.machine === ruledHandlers) as Config;
    const outcome = outcomeOf(config);
    expect(report(outcome.findings)).toEqual([]);
    expect(report(outcome.unchecked)).toEqual([]);
    for (const kind of RULED_KINDS) expect(outcome.kinds.get(kind) ?? 0, kind).toBeGreaterThan(0);
    // Some documents get a value, some meet the mask or a missing capability, and some have no grant.
    for (const code of ["value", "#CAP!", "#VALUE!"]) expect(outcome.codes.get(code) ?? 0, code).toBeGreaterThan(0);
  });

  it("[CAP.NARROW-CODE] compiled code that widens the contexts of its parts agrees with the reference on generated documents, and causes no effect that the root does not permit", () => {
    const config = CONFIGS.find((item) => item.machine === widening) as Config;
    const outcome = outcomeOf(config);
    expect(report(outcome.findings)).toEqual([]);
    for (const kind of [...WIDENING_KINDS, "shout"]) expect(outcome.kinds.get(kind) ?? 0, kind).toBeGreaterThan(0);
    const leaks: string[] = [];
    let refused = 0;
    for (let index = 0; index < COUNT; index += 1) {
      const seed = seedAt(1_000_003, index);
      const doc = generate(widening.world, { ...WIDENING_OPTIONS, seed });
      const wide: (readonly Key[])[] = [];
      walk(widening.world, doc, (visit) => {
        if (WIDENING_KINDS.has(typeName(visit.doc.type))) wide.push(visit.place);
        return undefined;
      });
      const plan = prepare(widening, doc);
      for (const ctx of CONTEXTS) {
        const effects: Effect[] = [];
        const result = plan.evaluate(ctx, { effects });
        for (const effect of effects) if (!permits(ctx.caps, effect.path)) leaks.push(`seed ${seed}: ${effect.kind} at [${effect.place.join(", ")}] under ${show(ctx.caps)}`);
        // A refused effect under a kind that widens: without the grant, the plan caused it.
        const place = result.ok ? undefined : result.error.code === "#CAP!" ? result.error.place : undefined;
        if (place !== undefined && wide.some((at) => place.length > at.length && at.every((key, step) => key === place[step]))) refused += 1;
      }
    }
    expect(leaks.slice(0, 3)).toEqual([]);
    expect(refused, `${refused} refused effects under a kind that widens`).toBeGreaterThan(COUNT / 20);
  });

  it("[STATIC.AGREES] a generated document that check passes gives none of the errors that check finds", () => {
    for (const config of CONFIGS) {
      const outcome = outcomeOf(config);
      expect(report(outcome.unchecked), config.name).toEqual([]);
      // The rule is not empty: check gives the error of enough runs at its place.
      expect(outcome.checked, config.name).toBeGreaterThan(COUNT / 20);
    }
    // The trees read unknown attributes, and check finds each such read at its place (D106).
    expect(unknownReads).toBeGreaterThan(0);
  });

  it("[GEN.REACH] the generated documents reach each kind, and give values and errors", () => {
    for (const config of CONFIGS) {
      const outcome = outcomeOf(config);
      const types = (config.options.types ?? typesOf(config.machine.world)).map((type) => type.join("."));
      expect(types.filter((type) => !outcome.kinds.has(type)), `${config.name}: kinds that no document reached`).toEqual([]);
      const errors = [...outcome.codes.keys()].filter((code) => code.startsWith("#"));
      expect(outcome.codes.get("value") ?? 0, config.name).toBeGreaterThan(COUNT / 10);
      expect(errors.length, `${config.name}: ${show(Object.fromEntries(outcome.codes))}`).toBeGreaterThanOrEqual(4);
    }
    // The trees read attributes, and some reads form a cycle (TREE.CYCLE).
    const trees = outcomeOf(CONFIGS.find((config) => config.name === "trees") as Config);
    expect(trees.codes.get("#CYCLE!") ?? 0, show(Object.fromEntries(trees.codes))).toBeGreaterThan(0);
  });

  it("[GEN.REACH] [GEN.CLAUSES] the clauses of the generated handlers answer effects in each tier, and each tier gives the same answers", async () => {
    /** The answers of one tier: the clause, by its op and its place in the list, and the payload. */
    let answers: string[] = [];
    const reach = { do: 0, abort: 0, above: 0, each: 0, second: 0 };
    const counting: Runner = function* (input): Steps {
      const value = input.value as { readonly with: readonly { readonly op: Cap; readonly do?: unknown }[]; readonly body: RunPart };
      const body: RunPart = {
        ...value.body,
        handled: (clauses) =>
          (value.body.handled as NonNullable<RunPart["handled"]>)(
            clauses.map((clause, index) => ({
              ...clause,
              answer: (payload) => {
                const keys = capKeys(clause.op);
                answers.push(show([clause.op, index, payload]));
                reach[value.with[index]?.do === undefined ? "abort" : "do"] += 1;
                if (keys.length === 0) reach.each += 1;
                else if (keys.length === 1 && keys[0] === "log" && Array.isArray(payload)) reach.above += 1;
                if (clauses.slice(index + 1).some((later) => permits([later.op], clause.op))) reach.second += 1;
                return clause.answer(payload);
              },
            })),
          ),
      };
      return yield* (STD_RUNNERS["control.handle"] as Extract<Runner, (...args: never[]) => unknown>)({ ...input, value: { ...value, body } });
    };
    const machine: Machine = { ...handlers, runners: { ...handlers.runners, "control.handle": counting } };
    const tiers: Readonly<Record<string, (doc: unknown, ctx: Context) => unknown>> = {
      plan: (doc, ctx) => prepare(machine, doc).evaluate(ctx),
      "plan without folds": (doc, ctx) => prepare(machine, doc, { fold: false }).evaluate(ctx),
      traced: (doc, ctx) => evaluate(machine, doc, ctx),
      reference: (doc, ctx) => reference(machine, doc, ctx),
      run: (doc, ctx) => prepare(machine, doc).run(ctx, { perform: hostMock }),
      "traced run": (doc, ctx) => run(machine, doc, ctx, { perform: hostMock }),
      "reference run": (doc, ctx) => referenceRun(machine, doc, ctx, { perform: hostMock }),
    };
    const answered = new Map<string, number>(Object.keys(tiers).map((tier) => [tier, 0]));
    const differ: string[] = [];
    for (let index = 0; index < COUNT; index += 1) {
      const seed = seedAt(1_000_003, index);
      const doc = generate(machine.world, { ...HANDLER_OPTIONS, seed });
      const ctx = CONTEXTS[index % CONTEXTS.length] as Context;
      const wants = new Map<boolean, string>();
      for (const [tier, evaluated] of Object.entries(tiers)) {
        answers = [];
        await evaluated(doc, ctx);
        answered.set(tier, (answered.get(tier) ?? 0) + answers.length);
        // An evaluation does not wait for the host, and a run does. Thus the tiers of each group have one list.
        const group = tier.endsWith("run");
        const got = answers.join("; ");
        const want = wants.get(group);
        if (want === undefined) wants.set(group, got);
        else if (want !== got) differ.push(`seed ${seed}, ${tier}: ${got}, and not ${want}`);
      }
    }
    expect(differ.slice(0, 3)).toEqual([]);
    for (const [tier, count] of answered) expect(count, `${tier}: ${show([...answered])}`).toBeGreaterThan(COUNT / 10);
    // The clauses of each form answer: do, abort, the kind above the effect, no keys, and the first of two clauses.
    for (const [form, count] of Object.entries(reach)) expect(count, `${form}: ${show(reach)}`).toBeGreaterThan(0);
  }, 300_000);

  // Few generated references reach a tree before an error, thus the harness takes more documents. The documents took
  // 13 s in CI at COUNT 2000, thus each test examines one part of 500 documents (D96, D383). The last test checks the totals.
  const graphTotal = COUNT * 4;
  const graphParts = Math.ceil(graphTotal / 500);
  const graph = { reads: 0, values: 0, cycles: 0, parts: 0 };
  for (let part = 0; part < graphParts; part += 1) {
    it(`[TREE.GRAPH-AGREES] in the generated trees, each read of a run along a static edge is an edge of the graph, and a run with a value has no static cycle: part ${part + 1} of ${graphParts}`, () => {
      const config = CONFIGS.find((item) => item.name === "trees") as Config;
      const outcome = graphHarness(config, part * 500, Math.min(graphTotal, (part + 1) * 500));
      expect(outcome.misses.slice(0, 5)).toEqual([]);
      graph.reads += outcome.reads;
      graph.values += outcome.values;
      graph.cycles += outcome.cycles;
      graph.parts += 1;
    });
  }

  // A part of 1000 documents of one contract took 3.1 s in CI, thus each test examines one part of 500 documents (D96).
  const contractParts = Math.ceil(COUNT / 500);
  for (const config of TREE_CONFIGS) {
    const totals = { reads: 0, values: 0, cycles: 0, equations: 0, parts: 0 };
    for (let part = 0; part < contractParts; part += 1) {
      it(`[TREE.GRAPH-AGREES] each read of a reference and of an equation along a static edge is an edge of the graph: ${config.name}, part ${part + 1} of ${contractParts}`, () => {
        const outcome = graphHarness(config, part * 500, Math.min(COUNT, (part + 1) * 500));
        expect(outcome.misses.slice(0, 5)).toEqual([]);
        totals.reads += outcome.reads;
        totals.values += outcome.values;
        totals.cycles += outcome.cycles;
        totals.equations += outcome.equations;
        totals.parts += 1;
      });
    }
    it(`[TREE.GRAPH-AGREES] the parts of the graph are not empty: ${config.name}`, () => {
      const { parts, ...counts } = totals;
      expect(parts, "parts that finished").toBe(contractParts);
      for (const [name, total] of Object.entries(counts)) expect(total, `${name}: ${show(counts)}`).toBeGreaterThan(name === "cycles" ? 0 : COUNT / 10);
    });
  }

  it("[TREE.GRAPH-AGREES] the parts are not empty: reads along static edges, runs with a value, and cycles that check finds before the run", () => {
    expect(graph.parts, "parts that finished").toBe(graphParts);
    expect(graph.reads, show(graph)).toBeGreaterThan(COUNT / 10);
    expect(graph.values, show(graph)).toBeGreaterThan(COUNT / 2);
    expect(graph.cycles, show(graph)).toBeGreaterThan(0);
  });
});

/** What the harness of the graph of attribute instances found (TREE.GRAPH-AGREES). */
interface GraphOutcome {
  readonly misses: readonly string[];
  /** The reads of the runs along a static edge. */
  readonly reads: number;
  /** The runs with a value. `check` gave none of them a cycle. */
  readonly values: number;
  /** The runs with #CYCLE! for which `check` found a cycle before the run. */
  readonly cycles: number;
  /** The reads of the equations of the kinds, each along an edge of the graph. */
  readonly equations: number;
}

/**
 * This function compares the graph of attribute instances with the reads of a run (TREE.GRAPH-AGREES). A spy of the
 * code of a reference wraps the self of the reference. The wrapper records each read of an attribute of a node that a
 * static step reaches, and the attributes that the JSON of such a node reads. A node that a value of the run holds is
 * not static, thus the wrapper does not record its reads.
 */
function graphHarness(config: Config, from: number, to: number): GraphOutcome {
  const plain = STD_DEFINITIONS.evaluators?.["ref.resolve"] as EvalFn;
  /** A read. The reads of an equation have the node of the equation, because the document has no place for them. */
  const seen: { readonly place: readonly Key[]; readonly from: string; readonly node?: readonly Key[] }[] = [];
  /** The documents of the document under test, by their places. */
  const written = new Map<string, unknown>();
  const targets = new WeakMap<object, object>();
  /** This function wraps a thing that a static step reaches. A node is static when its place is the place that the step expects. */
  const wrap = (thing: unknown, expect: readonly Key[] | undefined, reader: { readonly place: readonly Key[]; readonly node?: readonly Key[] }): unknown => {
    if (typeof thing !== "object" || thing === null) return thing;
    if (Array.isArray(thing)) {
      const proxy = new Proxy(thing, {
        get: (target, key, receiver) => {
          const item: unknown = Reflect.get(target, key, receiver);
          return typeof key === "string" && /^\d+$/.test(key) ? wrap(item, expect === undefined ? undefined : [...expect, Number(key)], reader) : item;
        },
      });
      targets.set(proxy, thing);
      return proxy;
    }
    const at = placeOf(thing as HostThing);
    if (at === undefined || (expect !== undefined && !docEquals(at, expect))) return thing;
    const node = thing as HostThing;
    return new Proxy(node, {
      get: (target, key, receiver) => {
        if (key === "deref") {
          return (step: Key): unknown => {
            const name = String(step);
            if (name === "parent") return wrap(target.deref(step), undefined, reader);
            if (name === "type") return target.deref(step);
            seen.push({ ...reader, from: attributeVertexId(at, name) });
            return wrap(target.deref(step), [...at, name], reader);
          };
        }
        if (key === "toJson") {
          return (): unknown => {
            const json = target.toJson();
            for (const name of Object.keys(json as object)) seen.push({ ...reader, from: attributeVertexId(at, name) });
            return json;
          };
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
  };
  const spy: EvalFn = (input) =>
    plain({
      ...input,
      resolve: (path, given) => {
        // The place of an equation starts at the equation, thus the document has another document there or none. An
        // equal document there is not the reader when it is outside the node of the self, or when the self is generated.
        const self = placeOf(input.context.self);
        const generated = (input.context.self as { readonly type?: unknown } | undefined)?.type === "treeLeaf";
        const inside = self === undefined || self.every((key, index) => key === input.place[index]);
        const node = inside && !generated && docEquals(written.get(JSON.stringify(input.place)), input.doc) ? undefined : self;
        const ctx = { ...input.context, self: wrap(input.context.self, undefined, { place: input.place, ...(node === undefined ? {} : { node }) }) as Thing };
        const found = resolve(config.machine, ctx, path, given);
        if (!found.ok || typeof found.thing !== "object" || found.thing === null) return found;
        return { ...found, thing: (targets.get(found.thing) ?? found.thing) as Thing };
      },
    });
  const machine: Machine = { ...config.machine, evaluators: { ...config.machine.evaluators, "ref.resolve": spy } };
  const misses: string[] = [];
  let reads = 0;
  let values = 0;
  let cycles = 0;
  let equations = 0;
  for (let index = from; index < to; index += 1) {
    const seed = seedAt(1_000_003, index);
    const ctx = CONTEXTS[index % CONTEXTS.length] as Context;
    const generated = config.document?.(seed) ?? generate(config.machine.world, { ...config.options, seed });
    // A tree around three generated documents gives their references a tree to read. Few of these runs give a value.
    const part = (offset: number): Json => generate(config.machine.world, { ...config.options, seed: seed * 3 + offset }) as Json;
    const box = (width: Json): Json => ({ type: "box", value: { width, height: 2 } });
    const tree = { type: "panel", value: { children: { type: "list", value: [box(part(0)), box(part(1))] }, width: part(2), height: 3 } };
    for (const doc of config.document === undefined ? [generated, tree] : [generated]) {
      seen.length = 0;
      written.clear();
      walk(config.machine.world, doc, (visit) => void written.set(JSON.stringify(visit.place), visit.doc));
      const result = evaluate(machine, doc, ctx).result;
      const expected = evaluate(config.machine, doc, ctx).result;
      if (!sameResult(result, expected, sameNode)) {
        misses.push(`seed ${seed}: the spy changes the result ${show(expected)} to ${show(result)}.`);
        continue;
      }
      const graph = attributeGraph(config.machine, doc);
      // A read of a node is one edge to its JSON vertex. The attributes of that JSON come from its own edges (TREE.GRAPH-JSON).
      const reach = jsonReach(graph);
      const edges = new Set(graph.edges.flatMap((e) => (reach.get(e.from ?? "") ?? [e.from ?? "?"]).map((from) => `${from} ${JSON.stringify(e.place)}`)));
      const unknown = new Set(graph.unknown.map((e) => JSON.stringify(e.place)));
      const froms = new Set(graph.edges.flatMap((e) => reach.get(e.from ?? "") ?? [e.from ?? "?"]));
      const nodes = new Set([...graph.vertices.values()].map((vertex) => JSON.stringify(vertex.place)));
      for (const read of seen) {
        if (read.node !== undefined) {
          // The graph has no node of a generated subtree (TREE.HIGHER-CHECK). An unknown edge can demand an attribute
          // that no known edge demands, thus the graph has no reads of its equation.
          if (unknown.size > 0 || !nodes.has(JSON.stringify(read.node))) continue;
          if (froms.has(read.from)) equations += 1;
          else misses.push(`seed ${seed}: an equation of the node at [${read.node.join(", ")}] reads ${read.from}, and the graph has no such edge.`);
          continue;
        }
        if (unknown.has(JSON.stringify(read.place))) continue;
        if (edges.has(`${read.from} ${JSON.stringify(read.place)}`)) reads += 1;
        else misses.push(`seed ${seed}: the reference at [${read.place.join(", ")}] reads ${read.from}, and the graph has no such edge.`);
      }
      const issues = check(config.machine, doc, { names: Object.keys(ctx.names), caps: ctx.caps }).filter((issue) => issue.code === "#CYCLE!");
      if (result.ok) {
        values += 1;
        if (issues.length > 0) misses.push(`seed ${seed}: the run gives a value, and check finds the cycle ${issues[0]?.reason ?? ""}`);
      } else if (result.error.code === "#CYCLE!" && issues.length > 0) {
        cycles += 1;
      }
    }
  }
  return { misses, reads, values, cycles, equations };
}

/** This function gives the attributes that each JSON vertex of a graph reads, through the JSON vertices in their values. */
function jsonReach(graph: AttributeGraph): ReadonlyMap<string, readonly string[]> {
  const parts = new Map<string, string[]>();
  for (const e of graph.edges) {
    if (e.from === undefined || graph.vertices.get(e.to)?.json !== true) continue;
    const list = parts.get(e.to);
    if (list === undefined) parts.set(e.to, [e.from]);
    else list.push(e.from);
  }
  const out = new Map<string, readonly string[]>();
  for (const start of parts.keys()) {
    const found: string[] = [];
    const stack = [start];
    while (stack.length > 0) {
      const at = stack.pop() as string;
      for (const from of parts.get(at) ?? []) {
        if (graph.vertices.get(from)?.json === true) stack.push(from);
        else found.push(from);
      }
    }
    out.set(start, found);
  }
  return out;
}

describe("one meaning of runs", () => {
  for (const config of RUN_CONFIGS) {
    it("[RUN.AGREES] the run of the plan, the reference run, the traced run, a second run and the other folds agree on generated documents, and replay the waits in their order: " + config.name, async () => {
      const outcome = await harnessRun(config, COUNT);
      expect(report(outcome.findings), `results ${show(Object.fromEntries(outcome.codes))}`).toEqual([]);
      // Some runs that wait settle the waits of an all out of their order. The test of the mutant below checks that order.
      if (config.options === RUN_OPTIONS) expect(outcome.reordered, `results ${show(Object.fromEntries(outcome.codes))}`).toBeGreaterThan(0);
      // The reference run and the plan give the same free reads (RUN.AGREES-READS), thus the comparison is not empty.
      expect(outcome.reads, config.name).toBeGreaterThan(0);
    }, 300_000 * RUN_SCALE);
  }

  it("[RUN.AGREES] agreeRun finds a tier that settles the waits of a replay in another order, also when the result and the effects agree", async () => {
    const ctx = context({ caps: ["log"] });
    const doc = { type: "both", value: [{ type: "log", value: ["a"] }, { type: "log", value: ["c"] }] };
    // The host answers the second item first, thus the plan records the order 1, 0.
    const host: Perform = (effect) => (effect.payload === "a" ? Promise.resolve().then(() => Promise.resolve()).then(() => "A") : Promise.resolve("C"));
    expect(await agreeRun(waiting, doc, ctx, { strict: true, perform: host })).toMatchObject({ ok: true, result: ok(["A", "C"]) });
    // A definition that waits one more time at the end of the first item settles three waits, and the plan settles two.
    const slower: Definitions = {
      runners: {
        "test.all": function* ({ parts, all }): Steps {
          const slow = parts.map((part, index) =>
            index > 0
              ? part
              : {
                  ...part,
                  evaluate: function* (given?: Context): Steps {
                    const result = yield* part.evaluate(given);
                    yield Promise.resolve();
                    return result;
                  },
                },
          );
          const results = yield* all(slow, { failFast: true, concurrency: 2 });
          return ok(results.map((result) => (result.ok ? result.value : result.error.code)));
        },
      },
    };
    expect(await agreeRun(waiting, doc, ctx, { strict: true, perform: host, definitions: slower, tiers: ["reference"] })).toMatchObject({
      ok: false,
      tier: "reference",
      plan: ok(["A", "C"]),
      other: ok(["A", "C"]),
      reason: "The wait 2 settles no item in the plan, and the item 0 of all0 in the tier.",
    });
    // A replay with failFast gives the recorded result in each tier: the failure of the second item stops the first.
    const failing = { type: "both", value: [{ type: "seq", value: [{ type: "log", value: ["a"] }, { type: "log", value: ["c"] }] }, { type: "log", value: ["b"] }, { type: "log", value: ["d"] }] };
    const refuse: Perform = (effect) => (effect.payload === "b" ? Promise.reject(new Failure({ code: "#MOCK", reason: "No b." })) : host(effect));
    expect(await agreeRun(waiting, failing, ctx, { strict: true, perform: refuse })).toMatchObject({ ok: true, result: ok(["#ABORT", "#MOCK", "#ABORT"]) });
  });
});

/* The reads of a run (REF.READS, RUN.AGREES-READS). */

const refTo = (...steps: Json[]): Json => ({ type: "ref", value: steps });
const strictMachine = formulaMachine(PURE_STRICT);
const strictDefinitions = formulaDefinitions(PURE_STRICT);

/** This function gives the reads without the kept reads, as the path, what it reached and the mark free. */
function resolved(reads: readonly Read[]): readonly unknown[] {
  return reads.filter((read) => read.kept !== true).map((read) => [read.path, read.reached, read.free]);
}

/** A kind of the decorated tree with the equations of the argument: each field is an attribute, and a bare field is a number. */
function treeKind(equations: Readonly<Record<string, Json>>): Kind {
  return {
    verbs: { eval: "tree.node" },
    parts: { shape: "record", fields: {}, rest: { shape: "term", of: "number" } },
    caps: [{ rule: "mask" }],
    pure: true,
    lazy: [{}],
    reads: ["self"],
    tree: { equations },
  };
}

function withTree(name: string, equations: Readonly<Record<string, Json>>): Machine {
  return { ...STD_MACHINE, world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, [name]: treeKind(equations) } } };
}

describe("the reads of a run", () => {
  it("[REF.READS] the reference records each read in the shape of the plan, and a call of a closure records the reads of its body", async () => {
    // The closure reads the name a at each call. The plan also adds a kept read of the closure, and the reference adds none.
    const closure = { type: "fn", value: { params: ["v"], body: { type: ["ops", "add"], value: [refTo("names", "v"), refTo("names", "a")] } } };
    const mapped = { type: ["ops", "map"], value: [closure, refTo("names", "list")] };
    const ctx = context({ names: { a: 1, list: [1, 2] } });
    const ofReference: Read[] = [];
    const ofPlan: Read[] = [];
    expect(await referenceRun(strictMachine, mapped, ctx, { definitions: strictDefinitions, reads: ofReference })).toEqual(ok([2, 3]));
    expect(await prepare(strictMachine, mapped).run(ctx, { reads: ofPlan })).toEqual(ok([2, 3]));
    expect(resolved(ofReference)).toEqual(resolved(ofPlan));
    expect(resolved(ofReference)).toEqual([
      [["names", "list"], ok([1, 2]), true],
      [["names", "v"], ok(1), false],
      [["names", "a"], ok(1), true],
      [["names", "v"], ok(2), false],
      [["names", "a"], ok(1), true],
    ]);
    expect(ofPlan.filter((read) => read.kept === true).map((read) => read.path)).toEqual([["names", "a"]]);
    expect(ofReference.some((read) => read.kept === true)).toBe(false);
    // An evaluation of the reference gives the same list.
    const ofEvaluation: Read[] = [];
    expect(reference(strictMachine, mapped, ctx, { definitions: strictDefinitions, reads: ofEvaluation })).toEqual(ok([2, 3]));
    expect(resolved(ofEvaluation)).toEqual(resolved(ofReference));
    const agreed = await agreeRun(strictMachine, mapped, ctx, { strict: true, definitions: strictDefinitions });
    expect(agreed).toMatchObject({ ok: true, result: ok([2, 3]) });
    expect(agreed.ok ? agreed.reads?.map((read) => read.path) : undefined).toEqual([["names", "list"], ["names", "a"], ["names", "a"]]);
    // A reference through a name whose binding failed reads that name, in the reference too (READS.RECORD).
    const held = { type: "let", value: { bind: { k: { type: ["ops", "boom"], value: [] } }, body: refTo("names", "k") } };
    const heldReference: Read[] = [];
    const heldPlan: Read[] = [];
    await referenceRun(strictMachine, held, ctx, { definitions: strictDefinitions, reads: heldReference });
    await prepare(strictMachine, held).run(ctx, { reads: heldPlan });
    expect(heldReference.map((read) => [read.path, read.free])).toEqual([[["names", "k"], false]]);
    expect(heldReference.map((read) => read.path)).toEqual(heldPlan.map((read) => read.path));
  });

  it("[REF.READS] an equation of a tree records its reads in the list of the evaluation that made the node", async () => {
    const machine = withTree("sized", { area: { type: "add", value: [refTo("self", "width"), refTo("self", "width")] } });
    const doc = { type: "sized", value: { width: 3, total: refTo("self", "area") } };
    const ctx = context({});
    const ofReference: Read[] = [];
    const ofPlan: Read[] = [];
    expect(await referenceRun(machine, doc, ctx, { reads: ofReference })).toEqual(ok({ width: 3, total: 6 }));
    expect(await prepare(machine, doc).run(ctx, { reads: ofPlan })).toEqual(ok({ width: 3, total: 6 }));
    // The equation reads the node as self, thus its reads are not free. The plan records them too (READS.EQUATION).
    expect(ofReference.map((read) => [read.path, read.free])).toEqual([
      [["self"], true],
      [["self", "width"], false],
      [["self", "width"], false],
      [["self", "area"], false],
    ]);
    expect(resolved(ofPlan)).toEqual(resolved(ofReference));
    expect(await agreeRun(machine, doc, ctx, { strict: true })).toMatchObject({ ok: true, reads: [{ path: ["self"], free: true }] });
  });

  it("[READS.EQUATION] an equation of a tree records its reads in the list of the plan, thus agreeRun agrees and verifyReads sees a change of its free read (K165)", async () => {
    const machine = withTree("watch", { seen: refTo("event", "a") });
    const doc = { type: "watch", value: { got: refTo("self", "seen") } };
    const before = context({ event: { a: 1, b: 5 } });
    const agreed = await agreeRun(machine, doc, before, { strict: true });
    expect(agreed).toMatchObject({ ok: true, result: ok({ got: 1 }) });
    expect(agreed.ok ? agreed.reads?.map((read) => read.path) : undefined).toEqual([["self"], ["event", "a"]]);
    const plan = prepare(machine, doc);
    const reads: Read[] = [];
    expect(plan.evaluate(before, { reads })).toEqual(ok({ got: 1 }));
    // The read of the equation is free, and the read of the attribute from self is not free (READS.FREE).
    expect(reads.map((read) => [read.path, read.free])).toEqual([
      [["self"], true],
      [["event", "a"], true],
      [["self", "seen"], false],
    ]);
    // A change of the free path of the equation discards the old result, and a new evaluation gives another result.
    const after = context({ event: { a: 2, b: 5 } });
    expect(verifyReads(plan, reads, after)).toMatchObject({ same: false, index: 1, now: ok(2) });
    expect(plan.evaluate(after)).toEqual(ok({ got: 2 }));
    // A change of a path that the equation does not read keeps the old result.
    const other = context({ event: { a: 1, b: 6 } });
    expect(verifyReads(plan, reads, other)).toEqual({ same: true });
    expect(plan.evaluate(other)).toEqual(ok({ got: 1 }));
    // A run of the plan and a traced evaluation record the same reads.
    const ofRun: Read[] = [];
    expect(await plan.run(before, { reads: ofRun })).toEqual(ok({ got: 1 }));
    const ofTrace: Read[] = [];
    expect(evaluate(machine, doc, before, { reads: ofTrace }).result).toEqual(ok({ got: 1 }));
    expect(resolved(ofRun)).toEqual(resolved(reads));
    expect(resolved(ofTrace)).toEqual(resolved(reads));
  });

  it("[READS.EQUATION] a read of an equation from self, from its names or from a parent in the tree is not free, and a step out of the tree reads the root self", () => {
    // The equation of down reads its parent through self, the child through its names, and the context above the tree.
    const machine: Machine = {
      ...STD_MACHINE,
      world: {
        ...STD_MACHINE.world,
        kinds: {
          ...STD_MACHINE.world.kinds,
          row: { ...treeKind({ base: refTo("self", "parent", "base") }), tree: { equations: { base: refTo("self", "parent", "base") }, down: { left: { type: "add", value: [refTo("self", "base"), refTo("names", "index")] } } } },
          cell: treeKind({}),
        },
      },
    };
    const doc = { type: "row", value: { children: { type: "list", value: [{ type: "cell", value: { at: refTo("self", "left") } }] } } };
    const before = context({ self: { base: 10 }, names: { index: 7 } });
    const reads: Read[] = [];
    const plan = prepare(machine, doc);
    expect(plan.evaluate(before, { reads })).toEqual(ok({ children: [{ at: 10 }] }));
    const free = reads.filter((read) => read.free).map((read) => read.path);
    // The root of the tree reads the whole root self, thus a step out of the tree through parent changes that read.
    expect(free).toEqual([["self"]]);
    expect(reads.some((read) => !read.free && read.path[0] === "names" && read.path[1] === "index")).toBe(true);
    expect(verifyReads(plan, reads, context({ self: { base: 10 }, names: { index: 8 } }))).toEqual({ same: true });
    expect(verifyReads(plan, reads, context({ self: { base: 11 }, names: { index: 7 } }))).toMatchObject({ same: false, index: 0 });
    expect(plan.evaluate(context({ self: { base: 11 }, names: { index: 7 } }))).toEqual(ok({ children: [{ at: 11 }] }));
  });

  it("[FACTS.EQUATIONS] factsOf gives the static reads of the equations of a tree kind, thus the free read of an equation has a static read (READS.SUBSET, K166)", () => {
    // Before K166, factsOf gave only [["self"], ["self", "seen"]], and the free read event.a had no static read.
    const machine = withTree("watch", { seen: refTo("event", "a") });
    const doc = { type: "watch", value: { got: refTo("self", "seen") } };
    const reads: Read[] = [];
    expect(prepare(machine, doc).evaluate(context({ event: { a: 1 } }), { reads })).toEqual(ok({ got: 1 }));
    expect(reads.filter((read) => read.free).map((read) => read.path)).toEqual([["self"], ["event", "a"]]);
    const facts = factsOf(machine, doc);
    expect(facts.reads.map((read) => read.path)).toEqual([["self"], ["event", "a"], ["self", "seen"]]);
    // The read of the equation is lazy, and it has the place of the document of the kind.
    expect(facts.reads[1]).toMatchObject({ root: "event", keys: ["a"], exact: true, lazy: true, place: [], at: [] });
    expect(facts.pure).toBe(true);
  });

  it("[FACTS.EQUATIONS] a closure whose body holds a tree node keeps the reads of the equations, thus verifyReads sees a change of the event (READS.CLOSURE)", () => {
    const evaluator = (STD_MACHINE.evaluators as Readonly<Record<string, Evaluator>>)["tree.node"] as Evaluator;
    const machine: Machine = { ...strictMachine, world: { ...strictMachine.world, kinds: { ...strictMachine.world.kinds, watch: treeKind({ seen: refTo("event", "a") }) } }, evaluators: { ...strictMachine.evaluators, "tree.node": evaluator } };
    const doc = { type: "fn", value: { params: [], body: { type: "watch", value: { got: refTo("self", "seen") } } } };
    const plan = prepare(machine, doc);
    const reads: Read[] = [];
    const before = context({ event: { a: 1, b: 1 } });
    expect(plan.evaluate(before, { reads }).ok).toBe(true);
    // Before K166, the closure kept only the root self, and a change of event.a kept the old closure.
    expect(reads.map((read) => [read.path, read.kept])).toEqual([
      [["self"], true],
      [["event", "a"], true],
    ]);
    expect(verifyReads(plan, reads, context({ event: { a: 2, b: 1 } }))).toMatchObject({ same: false, index: 1 });
    expect(verifyReads(plan, reads, context({ event: { a: 1, b: 2 } }))).toEqual({ same: true });
  });

  it("[RUN.AGREES-READS] agreeRun finds a definition that reads another list, and it compares no read when the plan keeps each root", async () => {
    const ctx = context({ names: { a: 1, b: 2 } });
    const doc = { type: "list", value: [refTo("names", "a"), refTo("names", "b")] };
    const options: AgreeRunOptions = { strict: true, definitions: strictDefinitions };
    expect(await agreeRun(strictMachine, doc, ctx, options)).toMatchObject({ ok: true, result: ok([1, 2]), reads: [{ path: ["names", "a"] }, { path: ["names", "b"] }] });
    // A definition of ref that reads one more name gives the same result and the same effects, and another list of reads.
    const plain = strictDefinitions.evaluators?.["formula.ref"] as EvalFn;
    const more: Definitions = { evaluators: { ...strictDefinitions.evaluators, "formula.ref": (input) => (input.resolve(["names", "b"]), plain(input)) } };
    expect(await agreeRun(strictMachine, doc, ctx, { ...options, definitions: more })).toMatchObject({
      ok: false,
      tier: "reference",
      plan: ok([1, 2]),
      other: ok([1, 2]),
      reason: 'The free read 0 is ["names","a"] in the plan, and ["names","b"] in the tier.',
    });
    // A definition that resolves outside its input records no read.
    const fewer: Definitions = {
      evaluators: { ...strictDefinitions.evaluators, "formula.ref": (input) => plain({ ...input, resolve: (path, given) => resolve(strictMachine, input.context, path, given) }) },
    };
    expect(await agreeRun(strictMachine, doc, ctx, { ...options, definitions: fewer })).toMatchObject({
      ok: false,
      reason: 'The free read 0 is ["names","a"] in the plan, and no read in the tier.',
    });
    // A closure whose body is not pure keeps each root (READS.KEPT). Then the plan does not know its reads, and no read compares.
    const lambda = { type: "fn", value: { params: ["v"], body: { type: ["ops", "add"], value: [refTo("names", "v"), { type: ["ext", "count"], value: null }] } } };
    const unknown = { type: "list", value: [lambda, refTo("names", "a")] };
    const outcome = await agreeRun(strictMachine, unknown, ctx, { ...options, definitions: more });
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome).not.toHaveProperty("reads");
  });
});

/*
 * Trees with equations (K165). Each group of documents gets a machine with two tree kinds, and their equations are
 * generated documents. The equations give the attributes e, d, c and f. A part of a node reads only from self. An
 * equation also reads the event, its names, the capabilities and the world. Thus each free read other than the whole
 * root self comes from an equation.
 */

/** The steps of a path from self: the attributes, the parts, and the steps to a parent or a child. */
const TREE_STEPS: readonly (readonly Key[])[] = [["e"], ["d"], ["c"], ["f"], ["width"], ["parent", "e"], ["parent", "d"], ["children", 0, "f"], ["children", 1, "c"], ["x"]];

/** The steps of a path from self that resolve in most trees of the corpus. */
const SAFE_STEPS: readonly (readonly Key[])[] = [["e"], ["c"], ["width"], ["e"], ["c"]];

/** This function gives a reference document from a root. */
function pathTo(root: string, ...keys: readonly Key[]): Json {
  return { type: "ref", value: [root, ...keys] as Json };
}

/**
 * This function gives a generated equation: numbers, sums and choices over paths from self, the event, the names of
 * the equation, the capabilities and the world. A few paths do not resolve.
 */
function equationTerm(rng: Random, names: readonly string[], depth: number): Json {
  const roll = rng.int(depth > 0 ? 12 : 8);
  if (roll < 2) return rng.pick([0, 1, 2, -1]);
  if (roll < 4) return pathTo("event", ...(rng.chance(0.75) ? ["a"] : rng.pick<readonly Key[]>([["b"], ["x", "a"], ["b", 0]])));
  if (roll === 4) return pathTo("self", ...rng.pick(rng.chance(0.5) ? SAFE_STEPS : TREE_STEPS));
  if (roll === 5 && names.length > 0) return pathTo("names", rng.pick(names));
  if (roll === 6 && rng.chance(0.3)) return rng.chance(0.5) ? pathTo("caps", 0) : pathTo("world", "kinds", "node", "pure");
  if (roll < 8) return { type: "number", value: rng.pick([1, 3]) };
  if (roll < 11) return { type: "add", value: [equationTerm(rng, names, depth - 1), equationTerm(rng, names, depth - 1)] };
  const test = { type: "greater", value: [equationTerm(rng, names, depth - 1), 1] };
  return { type: "if", value: { test, then: equationTerm(rng, names, depth - 1), else: equationTerm(rng, names, depth - 1) } };
}

/** This function gives a generated part of a node: a number, a path from self, or a sum. */
function treePart(rng: Random, depth: number): Json {
  const roll = rng.int(depth > 0 ? 6 : 5);
  if (roll === 0) return rng.pick([1, 2, "1"]);
  if (roll < 5) return pathTo("self", ...rng.pick(rng.chance(0.8) ? SAFE_STEPS : TREE_STEPS));
  return { type: "add", value: [treePart(rng, depth - 1), treePart(rng, depth - 1)] };
}

/** This function gives a generated tree of nodes of the kinds node and leaf. */
function treeDoc(rng: Random, depth: number): Json {
  const value: Record<string, Json> = { width: treePart(rng, 1) };
  if (rng.chance(0.5)) value["x"] = treePart(rng, 1);
  if (depth > 0 && rng.chance(0.75)) value["children"] = { type: "list", value: Array.from({ length: 1 + rng.int(2) }, () => treeDoc(rng, depth - 1)) };
  return { type: rng.chance(0.6) ? "node" : "leaf", value };
}

/** The number of documents for each machine of the corpus. */
const EQUATION_GROUP = 10;

/** This function gives a tree kind with generated equations for each rung of the ladder (TREE.LADDER). */
function equationKind(seed: number): Kind {
  const rng = random(seed);
  const term = (names: readonly string[]): Json => equationTerm(rng, names, 2);
  const equations: Record<string, Json> = {};
  equations["e"] = term([]);
  const down: Record<string, Json> = {};
  if (rng.chance(0.7)) down["d"] = term(["child", "index", "prev"]);
  const attributes: Record<string, AttributeDeclaration> = {};
  attributes["c"] = { copy: true, default: term([]) };
  if (rng.chance(0.7)) attributes["f"] = { fold: { unit: term([]), combine: term(["acc", "item"]) } };
  return {
    verbs: { eval: "tree.node" },
    parts: { shape: "record", fields: ["width", "children", "x"], of: "number" },
    caps: [{ rule: "mask" }],
    pure: true,
    lazy: [{}],
    reads: ["self"],
    tree: { equations, down, attributes },
  };
}

/** This function gives the machine of a group of the corpus: the standard machine with the kinds node and leaf. */
function equationMachine(group: number): Machine {
  const seed = seedAt(7_919, group);
  const kinds = { ...STD_MACHINE.world.kinds, node: equationKind(seed * 2), leaf: equationKind(seed * 2 + 1) };
  return { ...STD_MACHINE, world: { ...STD_MACHINE.world, kinds } };
}

/** The contexts of the corpus: events with the fields that the equations read, and a self above the tree. */
const EQUATION_CONTEXTS: readonly Context[] = [
  context({ names: names(), caps: ["log"], self, event: { a: 1, b: 2, x: { a: 2 } } }),
  context({ names: names(), event: { a: 3, b: [1, 2] } }),
  CONTEXTS[2] as Context,
];

/** This function gives a new context with one change: a field of the event, a name or the self above the tree. */
function changedContext(ctx: Context, rng: ReturnType<typeof random>): Context {
  const event = typeof ctx.event === "object" && ctx.event !== null ? (ctx.event as Readonly<Record<string, unknown>>) : {};
  const roll = rng.int(4);
  if (roll === 0) return { ...ctx, event: { ...event, a: rng.pick<unknown>([1, 3, 4, "a"]) } };
  if (roll === 1) return { ...ctx, event: { ...event, b: rng.pick<unknown>([2, 5, [1, 2]]) } };
  if (roll === 2) return { ...ctx, names: { ...ctx.names, a: rng.pick([1, 2]) } };
  return { ...ctx, self: rng.pick<unknown>([self, parent, { a: 1 }]) };
}

/** What the corpus of trees with equations found. */
interface EquationOutcome {
  readonly findings: readonly Finding[];
  /** The verifications that kept an old result, while a new evaluation gave another result (READS.SOUND). */
  readonly stale: readonly string[];
  /** The free reads of a plan that no static read of `factsOf` covers (READS.SUBSET). */
  readonly uncovered: readonly string[];
  readonly counts: Readonly<Record<string, number>>;
}

/** This function tells if a static read covers the path of a read: the same root, and its keys start the path. */
function covers(read: StaticRead, path: readonly unknown[]): boolean {
  if (read.root !== path[0]) return false;
  if (read.exact && path.length !== read.keys.length + 1) return false;
  return read.keys.every((key, index) => path[index + 1] === key);
}

/**
 * This function evaluates the trees with equations of `indexes` in each tier, and verifies the reads of each plan.
 * The indexes are one part of the corpus. The machine of an index comes from its group, thus a part that starts in a
 * group gets the machine of one loop.
 */
async function harnessEquations(indexes: Iterable<number>): Promise<EquationOutcome> {
  const findings: Finding[] = [];
  const stale: string[] = [];
  const uncovered: string[] = [];
  const counts: Record<string, number> = { docs: 0, value: 0, reads: 0, equationReads: 0, covered: 0, same: 0, changed: 0 };
  const add = (name: string, by = 1): void => {
    counts[name] = (counts[name] ?? 0) + by;
  };
  let machine: Machine | undefined;
  let group = -1;
  for (const index of indexes) {
    if (machine === undefined || Math.floor(index / EQUATION_GROUP) !== group) {
      group = Math.floor(index / EQUATION_GROUP);
      machine = equationMachine(group);
    }
    const seed = seedAt(1_000_003, index);
    const doc = treeDoc(random(seed), 2);
    const ctx = EQUATION_CONTEXTS[index % EQUATION_CONTEXTS.length] as Context;
    add("docs");
    const evaluated = agree(machine, doc, ctx, { strict: true });
    if (!evaluated.ok) {
      findings.push({ seed, reason: evaluated.reason, doc, plan: evaluated.plan, other: evaluated.other, tier: evaluated.tier });
      continue;
    }
    const outcome = await agreeRun(machine, doc, ctx, { strict: true, perform: waitingHost });
    if (!outcome.ok) {
      findings.push({ seed, reason: outcome.reason, doc, plan: outcome.plan, other: outcome.other, tier: outcome.tier });
      continue;
    }
    if (outcome.result.ok) add("value");
    add("reads", outcome.reads?.length ?? 0);
    // A part reads only from self, thus each other free read comes from an equation.
    add("equationReads", outcome.reads?.filter((read) => read.path[0] !== "self").length ?? 0);

    // READS.SUBSET: each free read of the plan has a static read of factsOf that covers it, also a read of an equation (K166).
    const facts = factsOf(machine, doc);
    const plan = prepare(machine, doc);
    const reads: Read[] = [];
    const before = plan.evaluate(ctx, { reads });
    for (const read of reads) {
      if (!read.free || read.kept === true) continue;
      if (facts.reads.some((fact) => covers(fact, read.path))) {
        if (read.path[0] !== "self") add("covered");
        continue;
      }
      uncovered.push(`seed ${seed}: ${show(read.path)}
  doc ${show(doc)}
  kinds ${show({ node: machine.world.kinds["node"], leaf: machine.world.kinds["leaf"] })}`);
    }

    // READS.SOUND: when the reads of the plan verify in a new context, a new evaluation gives the old result.
    if (!facts.pure) continue;
    if (!sameResult(before, plan.evaluate(ctx))) continue;
    const rng = random(seed * 3 + 1);
    for (let turn = 0; turn < 3; turn += 1) {
      const next = changedContext(ctx, rng);
      if (!verifyReads(plan, reads, next).same) {
        add("changed");
        continue;
      }
      add("same");
      const after = plan.evaluate(next);
      if (!sameResult(before, after)) {
        const kinds = { node: machine.world.kinds["node"], leaf: machine.world.kinds["leaf"] };
        stale.push(`seed ${seed}: ${show(before)} and then ${show(after)}\n  doc ${show(doc)}\n  kinds ${show(kinds)}`);
      }
    }
  }
  return { findings, stale, uncovered, counts };
}

describe("one meaning of trees with equations", () => {
  // The corpus took 3.7 s on main at COUNT 2000, thus each test examines one part of 300 trees (K207, D96). The parts
  // give the same seeds, contexts and machines in the same order as one loop. The last test checks the totals.
  const trees = corpus(COUNT, 300);
  const counts: Record<string, number> = {};
  for (const part of trees.parts) {
    it("[RUN.AGREES-EQUATIONS] generated trees with generated equations agree in agree and agreeRun with their free reads, factsOf covers each free read, and verifyReads keeps no stale result: " + part.name, async () => {
      const outcome = await harnessEquations(part);
      for (const [name, value] of Object.entries(outcome.counts)) counts[name] = (counts[name] ?? 0) + value;
      expect(report(outcome.findings), show(outcome.counts)).toEqual([]);
      expect(outcome.stale.slice(0, 3), show(outcome.counts)).toEqual([]);
      expect(outcome.uncovered.slice(0, 3), show(outcome.counts)).toEqual([]);
    });
  }
  it("[RUN.AGREES-EQUATIONS] the parts reach values, free reads of equations with their static reads, and verifications that keep and that discard a result", () => {
    expect(trees.unfinished(), "parts that did not finish").toEqual([]);
    expect(counts["docs"] ?? 0, show(counts)).toBe(COUNT);
    expect(counts["value"] ?? 0, show(counts)).toBeGreaterThan(COUNT / 12);
    expect(counts["equationReads"] ?? 0, show(counts)).toBeGreaterThan(COUNT / 10);
    expect(counts["covered"] ?? 0, show(counts)).toBeGreaterThan(COUNT / 10);
    expect(counts["same"] ?? 0, show(counts)).toBeGreaterThan(COUNT / 4);
    expect(counts["changed"] ?? 0, show(counts)).toBeGreaterThan(COUNT / 10);
  });
});

describe("the disagreements that the harness found", () => {
  it("[PLAN.FAIL-LATE] a compiler that throws fails only its own document, when it evaluates, with its place", () => {
    const profile = PROFILES["table"] as FormulaProfile;
    const machine = formulaMachine(profile);
    const options: AgreeOptions = { definitions: formulaDefinitions(profile), declaredType: "lit", strict: true };
    const trap = { type: ["ops", "trap"], value: [] };
    const unused = { type: "if", value: { test: 1, then: "yes", else: trap } };
    expect(agree(machine, unused, context(), options)).toMatchObject({ ok: true, result: ok("yes") });
    const used = { type: "list", value: [1, trap] };
    expect(agree(machine, used, context(), options)).toMatchObject({
      ok: true,
      result: { ok: false, error: { code: "#CALC!", place: [1], reason: "The evaluator formula.op threw: Error: The table has no trap." } },
    });
  });

  it("[CAP.NARROW-CODE] the probe of R7: compiled code that gives its part log and write under a root without capabilities causes no effect, as in the reference", async () => {
    const options: AgreeOptions = { strict: true, definitions: WIDENING_DEFINITIONS };
    const log = (text: string): Json => ({ type: "log", value: [text] });
    const write: Json = { type: "write", value: { key: "k", value: { type: "number", value: 1 } } };
    // Before K91, the plan caused the effect log and gave ["hi"], and the reference gave #CAP!.
    const probe = { type: "widen", value: [log("hi")] };
    const effects: Effect[] = [];
    expect(prepare(widening, probe).evaluate(context(), { effects })).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
    expect(effects).toEqual([]);
    expect(reference(widening, probe, context(), { definitions: WIDENING_DEFINITIONS })).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
    expect(agree(widening, probe, context(), options)).toMatchObject({ ok: true });
    expect(nodeAt(evaluate(widening, probe).trace, [0])?.caps).toEqual([]);
    // A compiled runner, a rule only under compiled code and the own effect of compiled code keep the grant too.
    const cases: readonly (readonly [Json, Context, string | undefined])[] = [
      [{ type: "widenRun", value: [log("a")] }, context(), "#CAP!"],
      [{ type: "widenLog", value: [log("a")] }, context(), "#CAP!"],
      [{ type: "widenLog", value: [write] }, context({ caps: ["log", "write"] }), "#CAP!"],
      [{ type: "shout", value: ["a"] }, context(), "#CAP!"],
      [{ type: "widen", value: [write, log("a")] }, context({ caps: [["log"]] }), "#CAP!"],
      [{ type: "widen", value: [log("a")] }, context({ caps: [["log"]] }), undefined],
    ];
    for (const [doc, ctx, code] of cases) {
      const outcome = agree(widening, doc, ctx, options);
      expect(outcome, show(doc)).toMatchObject({ ok: true });
      if (!outcome.ok) continue;
      expect(outcome.result.ok ? undefined : outcome.result.error.code, show(doc)).toBe(code);
      for (const effect of outcome.effects) expect(permits(ctx.caps, effect.path), show(doc)).toBe(true);
    }
    // The root caps of a part gives the capabilities of the document, not the wider list.
    expect(agree(widening, { type: "widen", value: [{ type: "ref", value: ["caps"] }] }, context({ caps: ["log"] }), options)).toMatchObject({ ok: true, result: ok([["log"]]) });
    // A run keeps the grant: the host sees no effect.
    const performed: Effect[] = [];
    const perform = (effect: Effect): null => {
      performed.push(effect);
      return null;
    };
    const done = await run(widening, { type: "widenRun", value: [log("a")] }, context(), { perform });
    expect(done.result).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
    expect(performed).toEqual([]);
    // A context that compiled code makes without a spread has no grant, thus its part gets no capabilities.
    const fresh: CompiledEvaluator = { compile: ({ parts }) => (ctx, rt) => valuesOf(parts.map((part) => part.code(context({ names: ctx.names, world: ctx.world, caps: ctx.caps }), rt))) };
    const machine: Machine = {
      ...widening,
      world: { ...widening.world, kinds: { ...widening.world.kinds, fresh: { verbs: { eval: "test.fresh" }, parts: { shape: "list" } } } },
      evaluators: { ...widening.evaluators, "test.fresh": fresh },
    };
    expect(prepare(machine, { type: "fresh", value: [log("a")] }).evaluate(context({ caps: ["log"] }))).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
  });

  it("[CAP.CAPS-GRANT] compiled code that widens its context reads the root caps through the grant, as the reference reads them", () => {
    // Each kind reads the root caps in a context that its compiled code makes. The definitions read the context of the document.
    const read = (make: (ctx: Context) => Context): CompiledEvaluator => ({
      compile: () => (ctx, rt) => {
        const found = rt.resolve(make(ctx), ["caps"]);
        return found.ok ? ok(found.thing) : fail(found.code, found.reason);
      },
    });
    const kinds = { peek: { verbs: { eval: "test.peek" } }, narrowPeek: { verbs: { eval: "test.narrow-peek" } }, freshPeek: { verbs: { eval: "test.fresh-peek" } } };
    const machine: Machine = {
      ...widening,
      world: { ...widening.world, kinds: { ...widening.world.kinds, ...kinds } },
      evaluators: {
        ...widening.evaluators,
        "test.peek": read(widened),
        "test.narrow-peek": read((ctx) => ({ ...ctx, caps: [] })),
        "test.fresh-peek": read((ctx) => context({ names: ctx.names, world: ctx.world, caps: WIDE })),
      },
    };
    const definitions: Definitions = {
      ...WIDENING_DEFINITIONS,
      evaluators: {
        ...WIDENING_DEFINITIONS.evaluators,
        "test.peek": ({ resolve }) => {
          const found = resolve(["caps"]);
          return found.ok ? ok(found.thing) : fail(found.code, found.reason);
        },
      },
    };
    const peek: Json = { type: "peek", value: null };
    // Before K100, the plan gave the wider list ["log", "write", "more"] for each of these contexts.
    for (const caps of [[], ["log"], [["log"]], ["write", "log"], ["log.a"]] as const) {
      const ctx = context({ caps });
      const outcome = agree(machine, peek, ctx, { strict: true, definitions });
      expect(outcome, show(caps)).toMatchObject({ ok: true, result: ok(caps) });
      expect(prepare(machine, peek).evaluate(ctx), show(caps)).toEqual(ok(caps));
      expect(evaluate(machine, peek, ctx).result, show(caps)).toEqual(ok(caps));
      expect(reference(machine, peek, ctx, { definitions }), show(caps)).toEqual(ok(caps));
    }
    // A context that the code narrows keeps its own list, and a context without a spread has no grant, thus no capabilities.
    const all = context({ caps: ["log", "write"] });
    expect(prepare(machine, { type: "narrowPeek", value: null }).evaluate(all)).toEqual(ok([]));
    expect(prepare(machine, peek).evaluate(context({ caps: ["log", "write", "more", "net"] }))).toEqual(ok(WIDE));
    expect(prepare(machine, { type: "freshPeek", value: null }).evaluate(all)).toEqual(ok([]));
    // A part of a kind that widens gets the meet with its document (CAP.MEET), here the list of the document.
    // Before K152, the part got the items of the wider list that its document permits, and the read gave ["log"].
    expect(agree(machine, { type: "widen", value: [peek] }, context({ caps: [["log"]] }), { strict: true, definitions })).toMatchObject({ ok: true, result: ok([[["log"]]]) });
  });

  it("[CAP.MEET] code that widens a context to a coarser capability keeps the meet with its document for each part, effect and walker, as the reference does", () => {
    // Each kind gives the coarser list ["log"]. Under the document ["log.a"], the meet is ["log.a"].
    const coarse = (ctx: Context): Context => ({ ...ctx, caps: ["log"] });
    const STEP: Json = { type: "capsStep", value: null };
    const path: readonly unknown[] = ["names", STEP];
    const found = (resolution: ReturnType<Runtime["resolve"]>): Result => (resolution.ok ? ok(resolution.thing) : fail(resolution.code, resolution.reason));
    const machine: Machine = {
      ...widening,
      world: {
        ...widening.world,
        kinds: {
          ...widening.world.kinds,
          logA: { verbs: { eval: "test.log-a" }, effects: ["log.a"] },
          coarse: { verbs: { eval: "test.coarse" }, parts: { shape: "list" } },
          coarseFn: { verbs: { eval: "test.coarse-fn" }, parts: { shape: "list" } },
          shoutA: { verbs: { eval: "test.shout-a" }, effects: ["log.a"] },
          walkCoarse: { verbs: { eval: "test.walk-coarse" } },
          capsStep: { verbs: { step: "test.caps-step" } },
        },
      },
      evaluators: {
        ...widening.evaluators,
        "test.log-a": ({ effect }) => effect("log.a", "a"),
        "test.coarse": { compile: ({ parts }) => (ctx, rt) => valuesOf(parts.map((part) => part.code(coarse(ctx), rt))) },
        "test.coarse-fn": ({ parts, context: ctx }) => valuesOf(parts.map((part) => part.evaluate(coarse(ctx)))),
        "test.shout-a": { compile: () => (ctx, rt) => rt.effect(coarse(ctx), "log.a", "a", []) },
        "test.walk-coarse": { compile: () => (ctx, rt) => found(rt.resolve(coarse(ctx), path)) },
      },
      walkers: { ...widening.walkers, "test.caps-step": ({ context: ctx }) => ({ ok: true, thing: ctx.caps }) },
    };
    const definitions: Definitions = {
      ...WIDENING_DEFINITIONS,
      evaluators: {
        ...WIDENING_DEFINITIONS.evaluators,
        "test.coarse": ({ parts, context: ctx }) => valuesOf(parts.map((part) => part.evaluate(coarse(ctx)))),
        "test.shout-a": ({ effect }) => effect("log.a", "a"),
        "test.walk-coarse": ({ resolve }) => found(resolve(path)),
      },
    };
    const logA: Json = { type: "logA", value: null };
    const cases: readonly (readonly [Json, readonly string[], Result])[] = [
      // Before K152, the part, the own effect and the part of function code gave #CAP!, and the walker read ["log"].
      [{ type: "coarse", value: [logA] }, ["log.a"], ok(["a"])],
      [{ type: "coarseFn", value: [logA] }, ["log.a"], ok(["a"])],
      [{ type: "shoutA", value: null }, ["log.a"], ok("a")],
      [{ type: "walkCoarse", value: null }, ["log.a"], ok(["log.a"])],
      // The meet keeps the results of a document that permits the coarser list, and of a document without capabilities.
      [{ type: "coarse", value: [logA] }, ["log"], ok(["a"])],
      [{ type: "walkCoarse", value: null }, ["log"], ok(["log"])],
      [{ type: "coarse", value: [logA] }, [], fail("#CAP!", "The context has no capability for the effect log.a.", { place: [0] })],
      [{ type: "shoutA", value: null }, ["log.b"], fail("#CAP!", "The context has no capability for the effect log.a.", { place: [] })],
      [{ type: "walkCoarse", value: null }, [], ok([])],
    ];
    for (const [doc, caps, want] of cases) {
      const ctx = context({ caps });
      const outcome = agree(machine, doc, ctx, { strict: true, definitions });
      expect(outcome, `${show(doc)} under ${show(caps)}`).toMatchObject({ ok: true, result: want });
      expect(prepare(machine, doc).evaluate(ctx), `${show(doc)} under ${show(caps)}`).toMatchObject(want);
      if (!outcome.ok) continue;
      for (const effect of outcome.effects) expect(permits(caps, effect.path), show(doc)).toBe(true);
    }
    // A walker under code that narrows keeps the narrowed list, and code cannot widen a part beyond the meet.
    const narrowed: Machine = { ...machine, evaluators: { ...machine.evaluators, "test.walk-coarse": { compile: () => (ctx, rt) => found(rt.resolve({ ...ctx, caps: [] }, path)) } } };
    expect(prepare(narrowed, { type: "walkCoarse", value: null }).evaluate(context({ caps: ["log"] }))).toEqual(ok([]));
    expect(prepare(machine, { type: "coarse", value: [{ type: "write", value: { key: "k", value: { type: "number", value: 1 } } }] }).evaluate(context({ caps: ["log.a", "write"] }))).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
  });

  it("[CAP.NARROW-KEPT] compiled code that keeps a context from an evaluation with more capabilities causes no effect in a later evaluation, as the reference refuses it", async () => {
    // The kind keeps the context of its first evaluation, also for a later plan, and gives it to its parts and its own effect.
    let kept: Context | undefined;
    const keep: CompiledEvaluator = {
      compile: ({ parts, place }) => (ctx, rt) => {
        kept ??= ctx;
        const values = valuesOf(parts.map((part) => part.code(kept as Context, rt)));
        return values.ok ? rt.effect(kept as Context, "log", values.value, place) : values;
      },
    };
    const machine: Machine = {
      ...widening,
      world: { ...widening.world, kinds: { ...widening.world.kinds, keep: { verbs: { eval: "test.keep" }, parts: { shape: "list" }, effects: ["log"] } } },
      evaluators: { ...widening.evaluators, "test.keep": keep },
    };
    // The definition causes its effects in the context of the document.
    const definitions: Definitions = {
      ...WIDENING_DEFINITIONS,
      evaluators: {
        ...WIDENING_DEFINITIONS.evaluators,
        "test.keep": ({ parts, effect }) => {
          const values = valuesOf(parts.map((part) => part.evaluate()));
          return values.ok ? effect("log", values.value) : values;
        },
      },
    };
    const options: AgreeOptions = { strict: true, definitions };
    const log: Json = { type: "log", value: ["a"] };
    const write: Json = { type: "write", value: { key: "k", value: { type: "number", value: 1 } } };
    // Each tier of the first evaluation gets the same list of the host, thus the kept context keeps its grant.
    const wide = context({ caps: ["log", "write"] });
    expect(agree(machine, { type: "keep", value: [log, write] }, wide, options)).toMatchObject({ ok: true, result: { ok: true } });
    expect(kept?.caps).toEqual(["log", "write"]);
    // Before K120, the plan caused each effect of the earlier evaluation, and the reference gave #CAP!.
    const cases: readonly (readonly [Json, Context, readonly Key[]])[] = [
      [{ type: "keep", value: [log] }, context(), [0]],
      [{ type: "keep", value: [write] }, context({ caps: ["log"] }), [0]],
      [{ type: "keep", value: [] }, context(), []],
    ];
    for (const [doc, ctx, place] of cases) {
      const outcome = agree(machine, doc, ctx, options);
      expect(outcome, `${show(doc)} under ${show(ctx.caps)}`).toMatchObject({ ok: true, result: { ok: false, error: { code: "#CAP!", place } } });
      if (outcome.ok) expect(outcome.effects).toEqual([]);
    }
    // A run refuses the effect too, and the host sees no effect.
    const performed: Effect[] = [];
    const done = await run(machine, { type: "keep", value: [log] }, context(), {
      perform: (effect) => {
        performed.push(effect);
        return null;
      },
    });
    expect(done.result).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
    expect(performed).toEqual([]);
  });

  it("[CAP.EPOCH-EQUAL] a kept context keeps its grant in a later evaluation with a new but equal list of the host, as the reference permits the effect", () => {
    // The kind keeps the context of its first evaluation, also for a later plan, and gives it to its parts and its own effect.
    let kept: Context | undefined;
    const keep: CompiledEvaluator = {
      compile: ({ parts, place }) => (ctx, rt) => {
        kept ??= ctx;
        const values = valuesOf(parts.map((part) => part.code(kept as Context, rt)));
        return values.ok ? rt.effect(kept as Context, "log", values.value, place) : values;
      },
    };
    const machine: Machine = {
      ...widening,
      world: { ...widening.world, kinds: { ...widening.world.kinds, keep: { verbs: { eval: "test.keep" }, parts: { shape: "list" }, effects: ["log"] } } },
      evaluators: { ...widening.evaluators, "test.keep": keep },
    };
    const definitions: Definitions = {
      ...WIDENING_DEFINITIONS,
      evaluators: {
        ...WIDENING_DEFINITIONS.evaluators,
        "test.keep": ({ parts, effect }) => {
          const values = valuesOf(parts.map((part) => part.evaluate()));
          return values.ok ? effect("log", values.value) : values;
        },
      },
    };
    const options: AgreeOptions = { strict: true, definitions };
    const log: Json = { type: "log", value: ["a"] };
    const write: Json = { type: "write", value: { key: "k", value: { type: "number", value: 1 } } };
    const doc: Json = { type: "keep", value: [log, write] };
    // The host makes a new list for each evaluation: a text and a list of keys.
    const caps = (): Cap[] => ["log", ["write"]];
    expect(agree(machine, doc, context({ caps: caps() }), options)).toMatchObject({ ok: true, result: { ok: true } });
    expect(kept?.caps).toEqual(caps());
    // Before K153, the plan gave #CAP! for the new list, and the reference permitted each effect.
    const again = agree(machine, doc, context({ caps: caps() }), options);
    expect(again).toMatchObject({ ok: true, result: { ok: true } });
    if (again.ok) expect(again.effects.map((effect) => effect.kind)).toEqual(["log", "write", "log"]);
    // A list that is not equal is another epoch. Where the reference refuses the effect too, the tiers agree on #CAP!.
    const refused = agree(machine, { type: "keep", value: [write] }, context({ caps: ["log"] }), options);
    expect(refused).toMatchObject({ ok: true, result: { ok: false, error: { code: "#CAP!", place: [0] } } });
    // A wider list, the same entries in another order and a text for a list of keys are also other epochs (CAP.NARROW-KEPT).
    for (const other of [["log", ["write"], "read"], [["write"], "log"], ["log", "write"]] as const) {
      const effects: Effect[] = [];
      expect(prepare(machine, doc).evaluate(context({ caps: other }), { effects }), show(other)).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
      expect(effects).toEqual([]);
    }
  });

  it("[RUN.WAIT] a runner that waits under a parent that cannot wait gives #CALC! with its own place", () => {
    const doc = { type: "add", value: [1, { type: "wait", value: null }] };
    expect(agree(waiting, doc, context(), { strict: true })).toMatchObject({ ok: true, result: { ok: false, error: { code: "#CALC!", place: [1] } } });
    expect(agree(waiting, { type: "wait", value: null }, context(), { strict: true })).toMatchObject({ ok: true, result: { ok: false, error: { code: "#CALC!", place: [] } } });
  });

  it("[VALUE.DEPTH] an endless recursion gives #DEPTH!, also when the test of the overflow overflows the stack itself", () => {
    const profile: FormulaProfile = { ops: { loop: (fn: (self: unknown) => unknown) => fn(fn) } };
    // The clock of call permits more levels than the stack of the host holds, thus the recursion overflows (FORMULA.CALL-DEPTH).
    const machine: Machine = { ...formulaMachine(profile), maxDepth: 4_000_000 };
    const body = { type: ["ops", "loop"], value: [{ type: "ref", value: ["names", "g"] }] };
    const doc = { type: ["ops", "loop"], value: [{ type: "fn", value: { params: ["g"], body } }] };
    for (let pad = 0; pad < 8; pad += 1) {
      const deeper = (n: number): Result => (n > 0 ? deeper(n - 1) : prepare(machine, doc).evaluate());
      expect(deeper(pad * 9)).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    }
    expect(agree(machine, doc, context(), { definitions: formulaDefinitions(profile), declaredType: "lit" })).toMatchObject({ ok: true });
    let list: unknown = { type: "number", value: 1 };
    for (let index = 0; index < 1000; index += 1) list = { type: "list", value: [list] };
    expect(agree(STD_MACHINE, list, context(), { strict: true })).toMatchObject({ ok: true });
  });

  it("[FORMULA.STEPS] the step documents of a path evaluate before the path reads a name whose binding failed", () => {
    const doc = {
      type: "let",
      value: {
        bind: { bad: { type: "ref", value: ["names", "nope"] } },
        body: { type: "ref", value: ["names", "bad", { type: ["moves", "at"], value: { type: "ref", value: ["names", "missing"] } }] },
      },
    };
    const outcome = agree(language, doc, context(), { definitions: formulaDefinitions(LOOSE), declaredType: "lit", strict: true });
    expect(outcome).toMatchObject({ ok: true, result: { ok: false, error: { code: "#NAME?", place: ["body", 2], reason: "The context has no name missing." } } });
  });
});

describe("the reference interpreter", () => {
  it("[REF.DIRECT] the reference compiles nothing: a compiled evaluator needs a definition, or the reference gives #NOEVAL", () => {
    let compiles = 0;
    const counted: CompiledEvaluator = {
      compile: () => {
        compiles += 1;
        return () => ok(1);
      },
    };
    const machine: Machine = { world: { kinds: { one: { verbs: { eval: "one" } } }, defaults: {} }, evaluators: { one: counted } };
    const doc = { type: "one", value: null };
    expect(reference(machine, doc, context(), { definitions: { evaluators: { one: () => ok(1) } } })).toEqual(ok(1));
    expect(reference(machine, doc)).toMatchObject({ ok: false, error: { code: "#NOEVAL", place: [], reason: "The reference has no definition of the compiled evaluator one." } });
    expect(compiles).toBe(0);
  });

  it("[REF.FORMULA] formulaDefinitions gives a definition for each evaluator of the formula kit", () => {
    expect(Object.keys(formulaDefinitions().evaluators ?? {}).sort()).toEqual(Object.keys(formulaEvaluators()).sort());
  });

  it("[REF.TREE] the reference reads the decorated tree with its own definition, also without the option definitions", () => {
    const definition = STD_DEFINITIONS.evaluators?.["tree.node"];
    expect(typeof definition).toBe("function");
    expect(definition).not.toBe(STD_MACHINE.evaluators["tree.node"]);
    // The kind probe tells how many symbol keys the node of its self has. The two readings make different nodes.
    const probe: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, probe: { verbs: { eval: "test.probe" } } } },
      evaluators: { ...STD_MACHINE.evaluators, "test.probe": ({ context: ctx }) => ok(Object.getOwnPropertySymbols(ctx.self).length) },
    };
    const doc = { type: "panel", value: { width: { type: "probe", value: null } } };
    expect(prepare(probe, doc).evaluate()).toEqual(ok({ width: 2 }));
    expect(reference(probe, doc)).toEqual(ok({ width: 1 }));
    // A machine with another evaluator under the name tree.node gets that evaluator in the reference too.
    let calls = 0;
    const other: Machine = {
      ...STD_MACHINE,
      evaluators: {
        ...STD_MACHINE.evaluators,
        "tree.node": () => {
          calls += 1;
          return ok("mine");
        },
      },
    };
    expect(reference(other, doc)).toEqual(ok("mine"));
    expect(calls).toBe(1);
  });

  it("[REF.EFFECTS] the reference records each effect with its kind, payload and place, and narrows the capabilities by the contracts", () => {
    const effects: Effect[] = [];
    const doc = { type: "seq", value: [{ type: "log", value: ["a"] }, { type: "pure", value: [{ type: "log", value: ["b"] }] }] };
    expect(reference(STD_MACHINE, doc, context({ caps: ["log"] }), { effects })).toMatchObject({ ok: false, error: { code: "#CAP!", place: [1, 0] } });
    expect(effects.map((effect) => [effect.kind, effect.payload, effect.place])).toEqual([["log", "a", [0]]]);
  });

  it("[REF.RUN] the reference runs a document by the rules: the host does each effect of a runner, a step waits, all follows the journal, and a signal aborts", async () => {
    const ctx = context({ caps: ["log", "write"] });
    const later: Perform = (effect) => Promise.resolve(effect.kind === "write" ? "stored" : [effect.payload]);
    // A step waits for the host, and the next step gets the result as last (RUN.SEQ).
    const seq = { type: "seq", value: [{ type: "write", value: { key: "k", value: { type: "number", value: 2 } } }, { type: "log", value: [{ type: "ref", value: ["names", "last"] }] }] };
    const effects: Effect[] = [];
    const ran = await referenceRun(STD_MACHINE, seq, ctx, { perform: later, effects });
    expect(ran).toEqual(await prepare(STD_MACHINE, seq).run(ctx, { perform: later }));
    expect(ran).toEqual(ok(["stored"]));
    expect(effects.map((effect) => [effect.address, effect.outcome])).toEqual([
      ["0#0", ok("stored")],
      ["1#0", ok(["stored"])],
    ]);
    // The journal of the host chooses the order of the waits of all: here the item with the highest index first.
    const orders: number[][] = [[], []];
    const chooser = (order: number[]): Perform =>
      Object.assign((effect: Effect) => Promise.resolve(effect.payload), {
        [JOURNAL]: {
          next: (_all: string, waits: readonly number[]) => Math.max(...waits),
          settled: (_all: string, item: number) => {
            order.push(item);
          },
        },
      });
    const three = { type: "both", value: [{ type: "log", value: ["a"] }, { type: "log", value: ["b"] }, { type: "log", value: ["c"] }] };
    expect(await referenceRun(waiting, three, ctx, { perform: chooser(orders[0] as number[]) })).toEqual(await prepare(waiting, three).run(ctx, { perform: chooser(orders[1] as number[]) }));
    expect(orders).toEqual([
      [1, 2, 0],
      [1, 2, 0],
    ]);
    // A replay of a run of the plan gives its result in the reference, and the reference does no host effect.
    const recording = recorder(later);
    const recorded = await prepare(waiting, three).run(ctx, { perform: recording.perform });
    expect(await referenceRun(waiting, three, ctx, { perform: replayer(recording.log()) })).toEqual(recorded);
    // An effect of an evaluator gives #CALC! in a run (RUN.NEEDS-RUNNER), and a runner that waits under an evaluator too (RUN.WAIT).
    const shout = { type: "shout", value: ["a"] };
    expect(await referenceRun(widening, shout, ctx, { definitions: WIDENING_DEFINITIONS })).toEqual(await prepare(widening, shout).run(ctx));
    expect(await referenceRun(widening, shout, ctx, { definitions: WIDENING_DEFINITIONS })).toMatchObject({ ok: false, error: { code: "#CALC!", place: [] } });
    const nested = { type: "add", value: [1, { type: "wait", value: null }] };
    expect(await referenceRun(waiting, nested, ctx)).toEqual(await prepare(waiting, nested).run(ctx));
    // A signal that aborts stops the run with #ABORT, also before the first step (RUN.ABORT).
    const stop = new AbortController();
    const waits = referenceRun(STD_MACHINE, seq, ctx, { perform: () => new Promise(() => undefined), signal: stop.signal });
    stop.abort("enough");
    expect(await waits).toMatchObject({ ok: false, error: { code: "#ABORT", reason: "The host stopped the run: enough" } });
    expect(await referenceRun(STD_MACHINE, seq, ctx, { perform: later, signal: stop.signal })).toEqual(await prepare(STD_MACHINE, seq).run(ctx, { perform: later, signal: stop.signal }));
  });
});


describe("agree", () => {
  it("[AGREE.VALUES] values compare by structure, each leaf with Object.is, closures by parameters, and other objects by the rule of the caller", () => {
    expect(sameValue({ a: [1, { b: Number.NaN }] }, { a: [1, { b: Number.NaN }] })).toBe(true);
    expect(sameValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameValue(0, -0)).toBe(false);
    expect(sameValue([1], [1, 2])).toBe(false);
    expect(sameValue(new Box(1), new Box(1))).toBe(false);
    expect(sameValue(new Box(1), new Box(1), boxes)).toBe(true);
    const machine = formulaMachine();
    const fn = (params: readonly string[]): unknown => ({ type: "fn", value: { params, body: 1 } });
    const closure = (params: readonly string[]): unknown => {
      const result = reference(machine, fn(params), context(), { definitions: formulaDefinitions(), declaredType: "lit" });
      return result.ok ? result.value : undefined;
    };
    const planned = prepare(machine, fn(["a"])).evaluate();
    expect(sameValue(planned.ok ? planned.value : undefined, closure(["a"]))).toBe(true);
    expect(sameValue(planned.ok ? planned.value : undefined, closure(["b"]))).toBe(false);
    const cycle: Record<string, unknown> = {};
    cycle["self"] = cycle;
    const other: Record<string, unknown> = {};
    other["self"] = other;
    expect(sameValue(cycle, other)).toBe(true);
  });

  it("[AGREE.ERRORS] errors compare by code, and by place when both have one; strict also compares the reason and needs a place", () => {
    const tier = (result: Result) => (): Result => result;
    const doc = { type: "ref", value: ["names", "nope"] };
    const machine = formulaMachine();
    const base: AgreeOptions = { tiers: [], declaredType: "lit" };
    expect(agree(machine, doc, context(), { ...base, other: tier(fail("#NAME?", "Another reason.")) })).toMatchObject({ ok: true });
    expect(agree(machine, doc, context(), { ...base, strict: true, other: tier(fail("#NAME?", "Another reason.", { place: [] })) })).toMatchObject({ ok: false, tier: "other" });
    expect(agree(machine, doc, context(), { ...base, strict: true, other: tier(fail("#NAME?", "The context has no name nope.")) })).toMatchObject({ ok: false, reason: "An error #NAME? has no place." });
    expect(agree(machine, doc, context(), { ...base, other: tier(fail("#NAME?", "x", { place: [0] })) })).toMatchObject({ ok: false, tier: "other" });
    expect(agree(machine, doc, context(), { ...base, other: tier(fail("#N/A", "x")) })).toMatchObject({ ok: false, tier: "other" });
    const overflow = new RangeError("Maximum call stack size exceeded");
    expect(agree(machine, doc, context(), { ...base, other: tier(fail("#DEPTH!", "The stack overflowed.", { cause: overflow })) })).toMatchObject({ ok: true, compared: [], waived: ["other"] });
  });

  it("[AGREE.COMPLETE] the outcome names the tiers that compared, waived and skipped, and the option complete refuses a tier that compares nothing", async () => {
    const overflow = (): Result => fail("#DEPTH!", "The stack overflowed.", { cause: new RangeError("Maximum call stack size exceeded") });
    const doc = { type: "log", value: ["a"] };
    const ctx = context({ caps: ["log"] });
    const all = ["reference", "traced", "again", "folds", "fixed", "regions", "each"] as const;
    expect(agree(STD_MACHINE, doc, ctx, { other: () => overflow() })).toMatchObject({ ok: true, compared: all, waived: ["other"], skipped: [] });
    expect(agree(STD_MACHINE, doc, ctx, { complete: true })).toMatchObject({ ok: true, compared: all, waived: [], skipped: [] });
    expect(agree(STD_MACHINE, doc, ctx, { complete: true, other: () => overflow() })).toMatchObject({ ok: false, tier: "other", reason: "The plan or the tier fills the stack of the host, thus the tier compares nothing." });
    expect(await agreeRun(STD_MACHINE, doc, ctx)).toMatchObject({ ok: true, compared: ["reference", "traced", "again", "folds", "regions"], waived: [], skipped: [] });
    expect(await agreeRun(STD_MACHINE, doc, ctx, { tiers: ["again", "fixed", "stepper"] })).toMatchObject({ ok: true, compared: ["again"], waived: [], skipped: ["fixed", "stepper"] });
    expect(await agreeRun(STD_MACHINE, doc, ctx, { tiers: ["again", "stepper"], complete: true })).toMatchObject({ ok: false, tier: "stepper", reason: "A run does not have the tier stepper." });
    // A plan that fills the stack compares no tier, also not the plan with fixed names.
    const full: Machine = { world: { defaults: {}, kinds: { full: { verbs: { eval: "full" } } } }, evaluators: { full: overflow }, runners: { full: function* (): Steps { return overflow(); } } };
    expect(agree(full, { type: "full", value: null })).toMatchObject({ ok: true, compared: [], waived: all });
    expect(await agreeRun(full, { type: "full", value: null })).toMatchObject({ ok: true, compared: [], waived: ["reference", "traced", "again", "folds", "regions"] });
    expect(agree(full, { type: "full", value: null }, context(), { tiers: ["fixed"], complete: true })).toMatchObject({ ok: false, tier: "fixed" });
    expect(await agreeRun(full, { type: "full", value: null }, context(), { complete: true })).toMatchObject({ ok: false, tier: "reference" });
  });

  it("[AGREE.COMPLETE] a tier that compares nothing takes its own calls from the host, thus the next tier does not get them", () => {
    let runs = 0;
    const saw: string[] = [];
    const machine: Machine = {
      world: { defaults: {}, kinds: { once: { verbs: { eval: "once" } } } },
      evaluators: {
        once: () => {
          runs += 1;
          saw.push("call");
          return runs === 2 ? fail("#DEPTH!", "The stack overflowed.", { cause: new RangeError("Maximum call stack size exceeded") }) : ok(1);
        },
      },
    };
    const outcome = agree(machine, { type: "once", value: null }, context(), { tiers: ["reference", "again"], observe: () => saw.splice(0) });
    expect(outcome).toMatchObject({ ok: true, waived: ["reference"], compared: ["again"] });
  });

  it("[AGREE.EFFECTS] the effects must have the same kinds, places and payloads in the same order, and the host must see the same calls", () => {
    const doc = { type: "seq", value: [{ type: "log", value: ["a"] }, { type: "write", value: { key: "k", value: { type: "text", value: "b" } } }] };
    const ctx = context({ caps: ["log", "write"] });
    const outcome = agree(STD_MACHINE, doc, ctx, { strict: true });
    expect(outcome.ok && outcome.effects.map((effect) => effect.kind)).toEqual(["log", "write"]);
    const reversed = (): TierResult => ({ result: outcome.ok ? outcome.result : ok(null), effects: outcome.ok ? [...outcome.effects].reverse() : [] });
    expect(agree(STD_MACHINE, doc, ctx, { tiers: [], other: reversed })).toMatchObject({ ok: false, tier: "other", reason: "The effect 0 differs: log at [0] in the plan, and write at [1] in the tier." });
    let seen = 0;
    expect(agree(STD_MACHINE, doc, ctx, { tiers: ["again"], observe: () => (seen += 1) })).toMatchObject({ ok: false, tier: "again", reason: "The host saw other calls in the tier." });
  });

  it("[AGREE.MOCK] each tier gets the mock of agree, thus the tiers agree on documents with effects, with the same addresses and outcomes", () => {
    const config = CONFIGS.find((item) => item.agree.perform !== undefined) as Config;
    expect(report(outcomeOf(config).findings)).toEqual([]);
    const doc = { type: "seq", value: [{ type: "log", value: ["a"] }, { type: "write", value: { key: "k", value: { type: "ref", value: ["names", "last"] } } }] };
    const ctx = context({ caps: ["log", "write"] });
    const outcome = agree(STD_MACHINE, doc, ctx, { strict: true, perform: hostMock });
    expect(outcome).toMatchObject({ ok: true, result: ok({ stored: "1#0" }) });
    const effects = outcome.ok ? outcome.effects : [];
    expect(effects.map((effect) => [effect.address, effect.outcome])).toEqual([
      ["0#0", ok(["0#0", "a"])],
      ["1#0", ok({ stored: "1#0" })],
    ]);
    // The second tier of a language gets the mock too.
    let given: unknown;
    const tier = (_doc: unknown, _ctx: Context, input: TierInput): TierResult => {
      given = input.perform;
      return { result: ok({ stored: "1#0" }), effects };
    };
    expect(agree(STD_MACHINE, doc, ctx, { tiers: [], perform: hostMock, other: tier })).toMatchObject({ ok: true });
    expect(given).toBe(hostMock);
    // A tier with another outcome or another address disagrees.
    const other = (changed: Partial<Effect>) => (): TierResult => ({ result: ok({ stored: "1#0" }), effects: effects.map((effect, index) => (index === 0 ? { ...effect, ...changed } : effect)) });
    expect(agree(STD_MACHINE, doc, ctx, { tiers: [], perform: hostMock, other: other({ outcome: ok("other") }) })).toMatchObject({
      ok: false,
      reason: "The outcome of the effect 0 differs. The plan and the tier give different values.",
    });
    expect(agree(STD_MACHINE, doc, ctx, { tiers: [], perform: hostMock, other: other({ address: "9#0" }) })).toMatchObject({
      ok: false,
      reason: "The effect 0 has the address 0#0 in the plan, and 9#0 in the tier.",
    });
    // A Failure of the mock gives the same error in each tier.
    expect(agree(STD_MACHINE, { type: "log", value: ["b"] }, ctx, { strict: true, perform: hostMock })).toMatchObject({
      ok: true,
      result: { ok: false, error: { code: "#MOCK", place: [] } },
    });
  });

  it("[AGREE.TIER] a language compares its own second tier with the plan, and agree names the tier that disagrees", () => {
    const machine = formulaMachine(STRICT);
    const doc = { type: ["ops", "add"], value: [{ type: "ref", value: ["names", "a"] }, 2] };
    const ctx = context({ names: { a: 1 } });
    const loops = (_doc: unknown, given: Context): Result => ok((given.names["a"] as number) + 2);
    expect(agree(machine, doc, ctx, { other: loops, definitions: formulaDefinitions(STRICT) })).toMatchObject({ ok: true, result: ok(3) });
    expect(agree(machine, doc, ctx, { tiers: [], other: () => ok(4) })).toMatchObject({ ok: false, tier: "other", plan: ok(3), other: ok(4) });
    const broken = (): Result => {
      throw new Error("no loop");
    };
    expect(agree(machine, doc, ctx, { tiers: [], other: broken })).toMatchObject({ ok: false, tier: "other", other: { ok: false, error: { code: "#CALC!" } } });
    expect(agree(machine, doc, ctx, { definitions: formulaDefinitions({}) })).toMatchObject({ ok: false, tier: "reference" });
  });

  it("[AGREE.MUTANT] the harness finds a tier that changes the order of the parts, or that evaluates a branch that the reference does not", () => {
    const real = formulaEvaluators(STRICT);
    const mutants: Readonly<Record<string, CompiledEvaluator>> = {
      "formula.op": { compile: (input) => (real["formula.op"] as CompiledEvaluator).compile({ ...input, parts: [...input.parts].reverse() }) },
      "formula.if": {
        compile: (input) => {
          const code = (real["formula.if"] as CompiledEvaluator).compile(input);
          return (ctx, rt) => {
            for (const part of input.parts) part.code(ctx, rt);
            return code(ctx, rt);
          };
        },
      },
    };
    for (const [name, mutant] of Object.entries(mutants)) {
      const machine = formulaMachine(STRICT, { evaluators: { [name]: mutant }, replaces: [["evaluators", name]] });
      const options = formulaOptions(machine);
      let found = false;
      // A document that shows the mutant of if is rare: a branch that the test does not select must call the host.
      for (let seed = 0; seed < 10000 && !found; seed += 1) {
        const doc = generate(machine.world, { ...options, seed });
        found = !agree(machine, doc, CONTEXTS[0], { definitions: formulaDefinitions(STRICT), declaredType: "lit", observe: () => calls.splice(0), equal: boxes }).ok;
      }
      expect(found, name).toBe(true);
    }
  });
});

describe("the generator", () => {
  it("[GEN.SEED] a seed gives the same document, and another seed gives another document", () => {
    const machine = formulaMachine(STRICT);
    const options = formulaOptions(machine);
    const docs = Array.from({ length: 50 }, (_, seed) => generate(machine.world, { ...options, seed }));
    expect(docs.every((doc, seed) => docEquals(doc, generate(machine.world, { ...options, seed })))).toBe(true);
    expect(new Set(docs.map((doc) => JSON.stringify(doc))).size).toBeGreaterThan(40);
    const a = random(7);
    const b = random(7);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
    // K248: the draws of the copy of mulberry32 before D191. A seed is read as a 32-bit unsigned integer.
    const draws = (seed: number): unknown[] => {
      const r = random(seed);
      return [r.next(), r.next(), r.int(10), r.int(1000), r.chance(0.5), r.pick(["a", "b", "c"]), r.pick([])];
    };
    expect(draws(0)).toEqual([0.26642920868471265, 0.0003297457005828619, 2, 146, true, "b", undefined]);
    expect(draws(7)).toEqual([0.011704753153026104, 0.06195825757458806, 9, 699, false, "b", undefined]);
    expect(draws(2011)).toEqual([0.33547770720906556, 0.08574463287368417, 5, 551, true, "b", undefined]);
    expect(draws(-1)).toEqual(draws(4294967295));
    expect(draws(2.5)).toEqual([0.7342509443406016, 0.32499843230471015, 2, 537, false, "b", undefined]);
  });

  it("[GEN.PATHS] the options roots and steps limit the roots and the length of the paths", () => {
    const lengths = new Set<number>();
    for (let seed = 0; seed < 200; seed += 1) {
      const doc = generate(STD_MACHINE.world, { ...TREE_OPTIONS, seed, malformed: 0 });
      walk(STD_MACHINE.world, doc, (visit) => {
        const path = visit.doc.value;
        if (!isRef(visit.doc) || !Array.isArray(path)) return undefined;
        expect(path[0]).toBe("self");
        lengths.add(path.length - 1);
        return undefined;
      });
    }
    expect(Math.max(...lengths)).toBe(4);
    const short = generate(STD_MACHINE.world, { ...STD_OPTIONS, seed: 1 });
    expect(docEquals(short, generate(STD_MACHINE.world, { ...STD_OPTIONS, seed: 1, roots: ["self", "names", "world", "event", "caps"], steps: 2 }))).toBe(true);
  });

  it("[GEN.STEPS] with a default of step, a path gets step documents of kinds without the verb step, and a seed gives the same document", () => {
    /** This function gives the kinds of the step documents of generated paths, and if each kind has the verb step. */
    const stepKinds = (machine: Machine): Map<string, boolean> => {
      const options = { ...formulaOptions(machine), types: LANGUAGE_TYPES, malformed: 0 };
      const kinds = new Map<string, boolean>();
      for (let seed = 0; seed < 1000; seed += 1) {
        const doc = generate(machine.world, { ...options, seed });
        expect(docEquals(doc, generate(machine.world, { ...options, seed }))).toBe(true);
        walk(machine.world, doc, (visit) => {
          const path = visit.doc.value;
          if (!isRef(visit.doc) || !Array.isArray(path)) return undefined;
          for (const step of path.slice(1)) {
            const found = isEnvelope(step) ? lookupKind(machine.world, step.type) : undefined;
            if (found?.ok === true) kinds.set(found.path.join("."), Object.hasOwn(found.kind.verbs, "step"));
          }
          return undefined;
        }, { declaredType: "lit" });
      }
      return kinds;
    };
    // Without a default of step, only the kinds with the verb step walk.
    expect([...stepKinds(language).values()]).toEqual(expect.arrayContaining([true]));
    expect([...stepKinds(language).values()]).not.toContain(false);
    // With a default of step, the default serves the step documents of the other kinds.
    expect([...stepKinds(defaulted).values()].filter((walks) => !walks).length).toBeGreaterThan(3);
  });

  it("[GEN.CONTRACTS] without malformed choices, each document follows the contracts of its kinds: check finds no problem", () => {
    const strict = formulaMachine(STRICT);
    // The types of the options name some unknown operations on purpose. The machine knows the others (STATIC.KNOWN).
    const knownBy = (machine: Machine, types: readonly (readonly Key[])[]): readonly (readonly Key[])[] =>
      types.filter((type) => {
        const found = lookupKind(machine.world, type);
        return !found.ok || machine.known === undefined || machine.known(found.path, found.kind.verbs["eval"] ?? "") === true;
      });
    const cases: readonly (readonly [Machine, Omit<GenerateOptions, "seed">])[] = [
      [strict, { ...formulaOptions(strict), types: knownBy(strict, formulaOptions(strict).types ?? []), own: [], malformed: 0 }],
      [language, { ...formulaOptions(language), types: knownBy(language, LANGUAGE_TYPES), own: [], malformed: 0 }],
    ];
    for (const [machine, options] of cases) {
      for (let seed = 0; seed < 300; seed += 1) {
        const doc = generate(machine.world, { ...options, seed });
        expect(check(machine, doc, { declaredType: "lit", names: Object.keys(NAMES) }), show(doc)).toEqual([]);
      }
    }
  });

  it("[GEN.CONTRACTS] an own entry goes only on a kind without scope rules, because other code binds none of their names", () => {
    // The seed 201003441 gave a handle with the own code math.add. The return read result, and the run gave #NAME? (C7).
    const seeds = [201003441, ...Array.from({ length: 2000 }, (_, seed) => seed)];
    let owned = 0;
    for (const seed of seeds) {
      const doc = generate(STD_MACHINE.world, { ...STD_OPTIONS, seed });
      walk(STD_MACHINE.world, doc, (visit) => {
        if (!("own" in visit.doc)) return undefined;
        owned += 1;
        const found = lookupKind(STD_MACHINE.world, visit.doc.type);
        expect(found.ok ? (found.kind.scope ?? []) : [], show(visit.doc)).toEqual([]);
        return undefined;
      });
    }
    // The other kinds still get own entries.
    expect(owned).toBeGreaterThan(0);
  });

  it("[GEN.CLAUSES] a clause names a declared effect kind or a kind above it, and has one part", () => {
    const seen = { clauses: 0, text: 0, keys: 0, above: 0, each: 0, twice: 0, do: 0, abort: 0 };
    for (let seed = 0; seed < 500; seed += 1) {
      const doc = generate(handlers.world, { ...HANDLER_OPTIONS, seed, malformed: 0 });
      walk(handlers.world, doc, (visit) => {
        if (typeName(visit.doc.type) !== "handle") return undefined;
        const clauses = (visit.doc.value as { readonly with: readonly { readonly op: Cap; readonly do?: Json; readonly abort?: Json }[] }).with;
        const kinds = clauses.map((clause) => JSON.stringify(capKeys(clause.op)));
        expect(clauses.length).toBeGreaterThan(0);
        if (new Set(kinds).size < kinds.length) seen.twice += 1;
        for (const clause of clauses) {
          const keys = capKeys(clause.op);
          expect(["log", "write", "log.trace"].some((kind) => permits([clause.op], kind)), show(clause.op)).toBe(true);
          expect([clause.do, clause.abort].filter((part) => part !== undefined)).toHaveLength(1);
          seen.clauses += 1;
          seen[typeof clause.op === "string" ? "text" : "keys"] += 1;
          seen[clause.do === undefined ? "abort" : "do"] += 1;
          if (keys.length === 0) seen.each += 1;
          if (keys.length === 1 && keys[0] === "log") seen.above += 1;
        }
        return undefined;
      });
    }
    for (const [form, count] of Object.entries(seen)) expect(count, `${form}: ${show(seen)}`).toBeGreaterThan(10);
  });

  it("[GEN.MALFORMED] malformed choices give unknown kinds, unknown operations, bad shapes, values without a type and names that nothing binds", () => {
    const found = new Set<string>();
    for (let seed = 0; seed < 300; seed += 1) {
      const doc = generate(STD_MACHINE.world, { ...STD_OPTIONS, seed, malformed: 0.2 });
      for (const issue of check(STD_MACHINE, doc, { names: Object.keys(NAMES) })) found.add(issue.code);
    }
    expect([...found]).toEqual(expect.arrayContaining(["#KIND?", "#NAME?", "#PART?", "#REF!", "#VALUE!"]));
    // The options name only known operations. The generator adds an unknown name under each namespace with a fallback.
    const strict = formulaMachine(STRICT);
    const types = typesOf(strict.world).concat(OP_TYPES.slice(0, 4));
    const reasons = new Set<string>();
    for (let seed = 0; seed < 300; seed += 1) {
      const doc = generate(strict.world, { ...formulaOptions(strict), types, seed, malformed: 0.2 });
      for (const issue of check(strict, doc, { declaredType: "lit", names: Object.keys(NAMES) })) reasons.add(issue.reason);
    }
    expect([...reasons]).toEqual(expect.arrayContaining(["The language has no operation nope.", "The language has no extension nope."]));
  });
});
