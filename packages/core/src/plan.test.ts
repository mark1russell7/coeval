import { getHeapSpaceStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  type Json,
  type CompiledEvaluator,
  type Context,
  type CompiledRunner,
  type Effect,
  type EvalFn,
  type Machine,
  type Plan,
  type Result,
  type Runner,
  type Steps,
  STD_CAPS,
  STD_MACHINE,
  THING,
  agree,
  check,
  context,
  evaluate,
  fail,
  failures,
  formulaMachine,
  intersectCaps,
  makeContext,
  narrow,
  nodeAt,
  ok,
  partCaps,
  permits,
  planner,
  prepare,
  run,
  stepper,
} from "./index.ts";

/**
 * The limit of PLAN.LEAN on `data`, in bytes for each plan (K229, D171). It is the worst value plus the spread of the
 * values: 50 jobs `measure` of 10 runs, from 42158439505 to 42381192156, gave 392.0 to 392.7 bytes. 392.7 + 0.7 = 393.4.
 * The jobs ran on 5 CPU models: AMD EPYC 7763, 9V45 and 9V74, Intel Xeon Platinum 8370C and 8573C.
 */
const DATA_LIMIT = 393.4;

const sum = { type: "add", value: [1, 2, { type: "multiply", value: [3, 4] }] };

/**
 * This function gives the used bytes of the spaces of the heap that hold data (K229, D170). The code space and the
 * trusted space hold the code of the JIT and its metadata, thus it does not count them.
 */
function dataSpaces(): number {
  return getHeapSpaceStatistics()
    .filter((space) => !/^(code|trusted)/.test(space.space_name))
    .reduce((sum, space) => sum + space.space_used_size, 0);
}

describe("plans", () => {
  it("[PLAN.ONCE] a plan evaluates many times with the same result as evaluate", () => {
    const plan = prepare(STD_MACHINE, sum);
    expect(plan.evaluate()).toEqual({ ok: true, value: 15 });
    expect(plan.evaluate()).toEqual({ ok: true, value: 15 });
    expect(evaluate(STD_MACHINE, sum).result).toEqual(plan.evaluate());
  });

  it("[PLAN.ONCE] the ladder runs at compile time only", () => {
    let compiles = 0;
    let calls = 0;
    const counted: CompiledEvaluator = {
      compile: () => {
        compiles += 1;
        return () => {
          calls += 1;
          return ok(1);
        };
      },
    };
    const machine: Machine = { world: { kinds: { one: { verbs: { eval: "one" } } }, defaults: {} }, evaluators: { one: counted } };
    const plan = prepare(machine, { type: "one", value: null });
    for (let index = 0; index < 5; index += 1) plan.evaluate();
    expect({ compiles, calls }).toEqual({ compiles: 1, calls: 5 });
  });

  it("[PLAN.FAIL-LATE] a document that does not compile fails when it evaluates, with its place", () => {
    const plan = prepare(STD_MACHINE, { type: "add", value: [1, { type: "nothing", value: 2 }] });
    const result = plan.evaluate();
    expect(result).toMatchObject({ ok: false, error: { code: "#KIND?", place: [1] } });
  });

  it("[PLAN.LEAN] a plan keeps its code, and not the document or the split of its value", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const make = (): { readonly plan: Plan; readonly doc: WeakRef<object> } => {
      const doc = { type: "lit", value: { big: Array.from({ length: 10 }, (_, index) => index) } };
      return { plan: prepare(formulaMachine(), doc), doc: new WeakRef(doc) };
    };
    const { plan, doc } = make();
    // A reference with a static path keeps its compiled path, and not its document or its split.
    const makeRef = (): { readonly plan: Plan; readonly doc: WeakRef<object> } => {
      const doc = { type: "ref", value: ["names", "x", "y"] };
      return { plan: prepare(formulaMachine(), doc), doc: new WeakRef(doc) };
    };
    const ref = makeRef();
    // A weak reference keeps its target until the end of the job that made it
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    expect(doc.deref()).toBeUndefined();
    expect(ref.doc.deref()).toBeUndefined();
    expect(plan.evaluate()).toEqual({ ok: true, value: { big: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] } });
    expect(ref.plan.evaluate(makeContext({ x: { y: 5 } }))).toEqual({ ok: true, value: 5 });
  });

  // The limit applies only in the job `measure`, because that job measured it (D104). The full suite of the job
  // `checks` gave 396.0 bytes in run 41442630692 and 418.5 bytes in run 41488821854. Without the variable, the test
  // shows as skipped, and the reporter names the rule with the skipped test (D312).
  it.skipIf(process.env["COEVAL_MEASURE"] === undefined)("[PLAN.LEAN] a plan of one bare reference keeps less than 393.4 bytes of data", () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const machine = formulaMachine();
    const COUNT = 10_000;
    // Each document has its own path. Half of the documents read a name, and the other half read a node of the world.
    const docs = Array.from({ length: COUNT }, (_, index) => ({ type: "ref", value: index % 2 === 0 ? ["names", "row", index] : ["world", `n${index}`] }));
    // A first round of all the documents makes the code of the kernel ready, thus the measure does not count that code.
    // With a warm-up of 100 documents, the first measure in one process counted 11.5 bytes more for each plan (D95).
    for (const doc of docs) prepare(machine, doc).evaluate();
    gc();
    gc();
    const before = process.memoryUsage().heapUsed;
    const dataBefore = dataSpaces();
    const plans = docs.map((doc) => prepare(machine, doc));
    // The second flip row of `measure.yml` makes each plan keep an array of this many bytes: a true retained cost (K229).
    const retain = Number(process.env["COEVAL_MEASURE_RETAIN"] ?? 0);
    // Without the fault, the list is empty, thus the measure counts no list of its own.
    const kept = retain > 0 ? plans.map(() => new Array<number>(retain / 8).fill(0)) : [];
    gc();
    gc();
    const bytes = (process.memoryUsage().heapUsed - before) / COUNT;
    const data = (dataSpaces() - dataBefore) / COUNT;
    // The documents stay alive during the measure, thus it counts only what the plans keep.
    expect(plans).toHaveLength(docs.length);
    expect(kept).toHaveLength(retain > 0 ? docs.length : 0);
    const row = Array.from({ length: COUNT }, (_, index) => index * 2);
    expect(plans[4]?.evaluate(makeContext({ row }))).toEqual({ ok: true, value: 8 });
    // The value is the retained bytes of each plan: gc() runs before both readings, and the plans stay alive.
    // The limit is the worst value of `data` plus the spread of the values (K200, D171). See DATA_LIMIT.
    // K229: `data` reads the spaces of the heap without the code and the trusted spaces. Those spaces hold the code of
    // the JIT, and a compile in the window of the measure gave the second level of `bytes` (D170).
    console.log(`MEASURE ${JSON.stringify({ id: "PLAN.LEAN", bytes: Number(bytes.toFixed(1)), data: Number(data.toFixed(1)) })}`);
    // Before K105, such a plan kept approximately 1500 bytes: closures for each path, the split and the document.
    // The limit reads `data`, and `bytes` stays on the line above as a report (K229, D170).
    // The first flip row of `measure.yml` adds a stated number of bytes to the value that the limit reads (K227, D162). The line above stays the true value.
    const read = data + Number(process.env["COEVAL_MEASURE_INJECT"] ?? 0);
    expect(read, `${read.toFixed(1)} bytes of data for each plan`).toBeLessThan(DATA_LIMIT);
  });

  it("[PLAN.TRACE] a traced plan gives the trace of evaluate, an untraced one gives none", () => {
    const traced = evaluate(STD_MACHINE, sum);
    expect(traced.trace.children).toHaveLength(3);
    expect(traced.trace.children[2]?.path).toEqual(["2"]);
    expect(traced.time).toBeGreaterThan(0);
    // The evaluator keeps the session of its plan, thus the test reads the record of the plan with no trace too.
    const sessions: { readonly holder?: { readonly children: readonly unknown[] }; readonly current?: unknown }[] = [];
    const probe: CompiledEvaluator = {
      compile: () => (_ctx, rt) => {
        sessions.push(rt as (typeof sessions)[number]);
        return ok(1);
      },
    };
    const machine: Machine = { world: { kinds: { one: { verbs: { eval: "one" } } }, defaults: {} }, evaluators: { one: probe } };
    const doc = { type: "one", value: null };
    expect(prepare(machine, doc, { trace: true }).evaluate()).toEqual(ok(1));
    expect(prepare(machine, doc).evaluate()).toEqual(ok(1));
    expect(sessions.map((session) => session.holder?.children.length)).toEqual([1, undefined]);
    expect(sessions[1]?.current).toBeUndefined();
  });

  it("[PLAN.CACHE] a planner compiles one document object one time", () => {
    const plans = planner(STD_MACHINE);
    expect(plans(sum)).toBe(plans(sum));
    expect(plans(7)).toBe(plans(7));
  });

  it("[PLAN.CACHE-OVERFLOW] a planner keeps no plan of a compilation with a stack overflow, thus the next call compiles again", () => {
    let armed = false;
    let compiles = 0;
    // The compilation throws the error of a stack overflow on demand. Thus the test needs no deep document.
    const deep: CompiledEvaluator = {
      compile: () => {
        compiles += 1;
        if (armed) throw new RangeError("Maximum call stack size exceeded");
        return () => ok(1);
      },
    };
    const machine: Machine = { world: { kinds: { deep: { verbs: { eval: "deep" } } }, defaults: {} }, evaluators: { deep } };
    for (const [doc, options] of [
      [{ type: "deep", value: null }, {}],
      ["x", { declaredType: "deep" }],
    ] as const) {
      const plans = planner(machine, options);
      armed = true;
      const first = plans(doc);
      armed = false;
      expect(first.evaluate()).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
      // The plan of the overflow depends on the depth of the stack, not on the document. The next call compiles again.
      const second = plans(doc);
      expect(second).not.toBe(first);
      expect(second.evaluate()).toEqual(ok(1));
      expect(plans(doc)).toBe(second);
    }
    expect(compiles).toBe(4);
  });

  it("[PLAN.CACHE-ZERO] a planner keeps -0 and 0 apart", () => {
    const plans = planner(STD_MACHINE, { declaredType: "number" });
    expect(plans(0).evaluate()).toEqual({ ok: true, value: 0 });
    expect(plans(-0).evaluate()).toEqual({ ok: true, value: -0 });
    expect(plans(0).evaluate()).toEqual({ ok: true, value: 0 });
  });

  it("[VALUE.ANY] a value can be any value of the host", () => {
    const stamp = new Date(0);
    const machine: Machine = {
      world: { kinds: { now: { verbs: { eval: "now" } } }, defaults: {} },
      evaluators: { now: () => ok(stamp) },
    };
    expect(prepare(machine, { type: "now", value: null }).evaluate()).toEqual({ ok: true, value: stamp });
  });

  it("[VALUE.THROW] an evaluator that throws gives #CALC! with the exception as the cause", () => {
    const boom = new Error("boom");
    const machine: Machine = {
      world: { kinds: { bad: { verbs: { eval: "bad" } } }, defaults: {} },
      evaluators: {
        bad: () => {
          throw boom;
        },
      },
    };
    const result = prepare(machine, { type: "bad", value: null }).evaluate();
    expect(result).toMatchObject({ ok: false, error: { code: "#CALC!", cause: boom, place: [] } });
  });

  it.each([
    ["no result", undefined],
    ["null", null],
    ["a failure with no error", { ok: false }],
  ])("[VALUE.THROW] an evaluator that gives %s gives #CALC! at its place, and it throws nothing", (_, bad) => {
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, bad: { verbs: { eval: "bad" } } } },
      evaluators: { ...STD_MACHINE.evaluators, bad: () => bad as never },
    };
    expect(prepare(machine, { type: "bad", value: null }).evaluate()).toMatchObject({ ok: false, error: { code: "#CALC!", place: [] } });
    const inside = prepare(machine, { type: "add", value: [1, { type: "bad", value: null }] }).evaluate();
    expect(inside).toMatchObject({ ok: false, error: { code: "#CALC!", place: [1] } });
  });

  it("[VALUE.DEPTH] a stack overflow in an evaluator gives #DEPTH!", () => {
    const deep = (n: number): number => deep(n + 1) + 1;
    const machine: Machine = {
      world: { kinds: { deep: { verbs: { eval: "deep" } } }, defaults: {} },
      evaluators: { deep: () => ok(deep(0)) },
    };
    expect(prepare(machine, { type: "deep", value: null }).evaluate()).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
  });

  it("[PLAN.DEPTH] the nesting of documents has a limit", () => {
    let doc: unknown = 1;
    for (let index = 0; index < 30; index += 1) doc = { type: "add", value: [doc] };
    const machine: Machine = { ...STD_MACHINE, maxDepth: 10 };
    expect(prepare(machine, doc).evaluate()).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    expect(prepare(STD_MACHINE, doc).evaluate()).toEqual({ ok: true, value: 1 });
  });

  /** A nest of lists of the formula language, deeper than the stack of the host. */
  const nest = (levels: number): Json => {
    let doc: Json = 1;
    for (let index = 0; index < levels; index += 1) doc = { type: "list", value: [doc] };
    return doc;
  };

  const refTo = (name: string): Json => ({ type: "ref", value: ["names", name] });
  const namesOf = (width: number): string[] => Array.from({ length: width }, (_, index) => `p${String(index)}`);
  /** The documents of PLAN.WIDE: a wide function, operator, `let` and list. `seen` counts the reads of the wide part. */
  const wide: Readonly<Record<string, (width: number, seen: <T extends object>(value: T) => T) => Json>> = {
    fn: (width, seen) => ({ type: "fn", value: { params: seen(namesOf(width)), body: refTo("p0") } }),
    operator: (width, seen) => ({ type: "fn", value: { params: ["x"], body: { type: ["ops", "add"], value: seen(namesOf(width).map(() => refTo("x"))) } } }),
    let: (width, seen) => ({ type: "let", value: { bind: seen(Object.fromEntries(namesOf(width).map((name) => [name, 1]))), body: { type: "list", value: namesOf(width).map(refTo) } } }),
    children: (width, seen) => ({ type: "list", value: seen(namesOf(width).map((name) => ({ type: "list", value: [name] }))) }),
  };
  const adder = formulaMachine({ ops: { add: (...terms: number[]) => terms.length } });

  it("[PLAN.WIDE] prepare and check read a wide document in linear steps", () => {
    // The count of the reads of the wide list or record: a scan of the earlier items for each item reads its square.
    const reads = (make: (typeof wide)[string], width: number, use: (doc: Json) => unknown): number => {
      let count = 0;
      const seen = <T extends object>(value: T): T =>
        new Proxy(value, {
          get: (target, key, receiver) => {
            count += 1;
            return Reflect.get(target, key, receiver) as unknown;
          },
        });
      use(make(width, seen));
      return count;
    };
    for (const [name, make] of Object.entries(wide)) {
      for (const use of [(doc: Json) => prepare(adder, doc), (doc: Json) => check(adder, doc)]) {
        const small = reads(make, 200, use);
        expect(small, name).toBeGreaterThan(199);
        expect(reads(make, 800, use) / small, name).toBeLessThan(4.5);
      }
    }
  });

  it.each(Object.entries(wide))("[PLAN.WIDE] prepare and check read a document with 40,000 parts: %s", (_name, make) => {
    // The old test of the parameters took more than the time limit of a test for this width.
    const doc = make(40_000, (value) => value);
    expect(check(adder, doc)).toEqual([]);
    expect(prepare(adder, doc).evaluate()).toMatchObject({ ok: true });
  });

  it("[PLAN.FAIL-PART] a document too deep for the stack of the host fails under plan, evaluate and run, and an untaken part of that depth does not", async () => {
    const machine: Machine = { ...formulaMachine(), maxDepth: Number.POSITIVE_INFINITY };
    const deep = nest(50000);
    expect(prepare(machine, deep).evaluate()).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    const traced = evaluate(machine, deep);
    expect(traced.result).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    expect(traced.trace.path).toEqual([]);
    const ran = await run(machine, deep);
    expect(ran.result).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    expect(ran.trace.path).toEqual([]);
    const untaken = { type: "if", value: { test: true, then: "yes", else: deep } };
    expect(prepare(machine, untaken).evaluate()).toEqual(ok("yes"));
    expect(evaluate(machine, untaken).result).toEqual(ok("yes"));
    expect((await run(machine, untaken)).result).toEqual(ok("yes"));
  });

  it("[PLAN.FAIL-PART] a compilation that throws outside a compiler fails at the place of the part, with a node in the trace", async () => {
    const machine = formulaMachine();
    const trap = {
      type: "list",
      get value(): Json {
        throw new Error("The value has no read.");
      },
    };
    const error = { code: "#CALC!", reason: "The compilation threw: Error: The value has no read." };
    for (const [doc, place] of [
      [trap, []],
      [{ type: "list", value: [1, trap] }, [1]],
      [{ type: "if", value: { test: true, then: { type: "list", value: [trap] }, else: 2 } }, ["then", 0]],
    ] as const) {
      const failed = { ok: false, error: { ...error, place } };
      expect(prepare(machine, doc).evaluate()).toMatchObject(failed);
      const traced = evaluate(machine, doc);
      expect(traced.result).toMatchObject(failed);
      expect(nodeAt(traced.trace, place)?.result).toMatchObject(failed);
      expect((await run(machine, doc)).result).toMatchObject(failed);
    }
    const untaken = { type: "if", value: { test: true, then: "yes", else: trap } };
    expect(prepare(machine, untaken).evaluate()).toEqual(ok("yes"));
    expect(evaluate(machine, untaken).result).toEqual(ok("yes"));
  });

  it("[TRACE.SELF] a trace makes the text of an object self one time, also when each node has it", () => {
    let reads = 0;
    const self = {
      get size(): number {
        reads += 1;
        return 1;
      },
    };
    const doc = { type: "list", value: Array.from({ length: 200 }, (_, index) => ({ type: "list", value: [index] })) };
    const traced = evaluate(formulaMachine(), doc, { ...makeContext(), self });
    expect(traced.trace.children).toHaveLength(200);
    for (const child of traced.trace.children) expect(child.self).toBe('{"size":1}');
    expect(reads).toBe(1);
  });

  it("[PLAN.DEPTH] each tier permits exactly maxDepth levels of documents, and one more level gives #DEPTH!", () => {
    // The root has the depth 0, thus a chain of `depth` lists around a number has the depth `depth`.
    const chain = (depth: number): unknown => {
      let doc: unknown = { type: "number", value: 7 };
      for (let index = 0; index < depth; index += 1) doc = { type: "list", value: [doc] };
      return doc;
    };
    const limits = [[10, { ...STD_MACHINE, maxDepth: 10 }], [1000, STD_MACHINE]] as const;
    for (const [limit, machine] of limits) {
      // The reference and the trace can fill the stack of the host at 1000 levels, thus only the small limit needs each tier.
      const options = { strict: true, complete: limit === 10 };
      const inside = agree(machine, chain(limit), context(), options);
      expect(inside.ok && inside.result.ok, inside.ok ? "" : inside.reason).toBe(true);
      expect(check(machine, chain(limit))).toEqual([]);
      const error = { code: "#DEPTH!", reason: `The nesting is deeper than ${limit} documents.`, place: Array.from({ length: limit + 1 }, () => 0) };
      const outside = agree(machine, chain(limit + 1), context(), options);
      expect(outside, outside.ok ? "" : outside.reason).toMatchObject({ ok: true, result: { ok: false, error } });
      // The stepper runs the formula kit, thus its chain is the same lists of that kit.
      const kit = formulaMachine({ ops: {} }, { maxDepth: limit });
      const lists = (depth: number): unknown => JSON.parse(JSON.stringify(chain(depth)).replace('"number"', '"lit"'));
      expect(stepper(kit, lists(limit + 1), context())).toMatchObject({ ok: false, error });
      expect(stepper(kit, lists(limit), context())).toMatchObject({ ok: true });
      expect(check(machine, chain(limit + 1)).map(({ code, place }) => ({ code, place }))).toEqual([{ code: "#DEPTH!", place: error.place }]);
    }
  });

  it("[VALUE.FAILURES] failures lists the errors where they started", () => {
    const trace = evaluate(STD_MACHINE, { type: "add", value: [1, { type: "text", value: 3 }] }).trace;
    expect(failures(trace).map((error) => error.code)).toEqual(["#VALUE!"]);
  });

  it("[DEREF.SYMBOL] the brand of a host thing is a global symbol", () => {
    expect(THING).toBe(Symbol.for("coeval.thing"));
  });
});

describe("code that cannot fail", () => {
  const ops = {
    add: (a: number, b: number) => a + b,
    boom: () => {
      throw new Error("The operation boom throws.");
    },
  };
  // The kind spy gives its parts no context. Only code without the wrapper of a place does not read it (PLAN.TOTAL).
  const spy: CompiledEvaluator = { compile: ({ parts }) => (_ctx, rt) => ok(parts.map((part) => part.code(undefined as never, rt).ok)) };
  const machine = formulaMachine({ ops }, { world: { kinds: { spy: { verbs: { eval: "test.spy" }, parts: { shape: "list", of: "lit" } }, step: { verbs: { eval: "formula.step" } } } }, evaluators: { "test.spy": spy } });

  it("[PLAN.TOTAL] the code of a literal and of a step document without parts has no wrapper, and gives the same result", () => {
    const doc = { type: "spy", value: [5, "text", { type: "lit", value: [1, 2] }, { type: "step", value: 3 }, { type: ["ops", "add"], value: [1, 2] }] };
    // The literals and the step document do not read the context. The operation has the wrapper, and it reads the context.
    expect(prepare(machine, doc, { fold: false }).evaluate()).toEqual(ok([true, true, true, true, false]));
    expect(prepare(machine, { type: "step", value: 3 }).evaluate()).toEqual(ok({ type: "step", value: 3 }));
    for (const fold of [true, false]) {
      expect(prepare(machine, { type: "list", value: [5, "text", { type: "lit", value: { a: 1 } }] }, { fold }).evaluate()).toEqual(ok([5, "text", { a: 1 }]));
    }
  });

  it("[PLAN.TOTAL] a failing sibling of a literal keeps its error and its place", () => {
    const docs = [
      { type: "list", value: [1, { type: "ref", value: ["names", "nope"] }, "a"] },
      { type: "list", value: ["a", { type: "list", value: [2, { type: ["ops", "boom"], value: [] }] }] },
      { type: "record", value: { a: 1, b: { type: ["ops", "nope"], value: [1] } } },
    ];
    const places = [[1], [1, 1], ["b"]];
    docs.forEach((doc, index) => {
      const traced = evaluate(machine, doc, makeContext(), { declaredType: "lit" }).result;
      expect(traced.ok).toBe(false);
      if (traced.ok) return;
      expect(traced.error.place).toEqual(places[index]);
      for (const fold of [true, false]) expect(prepare(machine, doc, { fold, declaredType: "lit" }).evaluate()).toEqual(traced);
    });
  });
});

describe("capabilities", () => {
  it("[CAP.KEYS] a capability permits the kinds under it, key by key", () => {
    expect(permits(["store"], "store.update")).toBe(true);
    expect(permits(["fs.read"], "fs.read")).toBe(true);
    expect(permits(["fs.read"], ["fs", "read.json"])).toBe(false);
    expect(permits([["fs", "read.json"]], ["fs", "read.json"])).toBe(true);
    expect(permits(["store.update"], "store")).toBe(false);
  });

  it("[CAP.NARROW] a part cannot get more capabilities than its parent", () => {
    const parent = makeContext({}, ["log"]);
    expect(narrow(parent, { ...parent, caps: ["log", "write"] }).caps).toEqual(["log"]);
    expect(narrow(parent, { ...parent, caps: ["log.debug"] }).caps).toEqual(["log.debug"]);
    // A coarser capability keeps the meet with the parent (CAP.MEET), not nothing.
    expect(narrow(makeContext({}, ["log.a"]), { ...parent, caps: ["log"] }).caps).toEqual(["log.a"]);
  });

  it("[CAP.NARROW-KEPT] a context that compiled code keeps from an earlier evaluation has no grant in a later one, and function code narrows it to its document", () => {
    // Each kind keeps the context of the first evaluation of its plan. The function evaluator keeps one for the test.
    const keep: CompiledEvaluator = {
      compile: ({ parts }) => {
        let first: Context | undefined;
        return (ctx, rt) => {
          first ??= ctx;
          const values: unknown[] = [];
          for (const part of parts) {
            const result = part.code(first, rt);
            if (!result.ok) return result;
            values.push(result.value);
          }
          return ok(values);
        };
      },
    };
    const peek: CompiledEvaluator = {
      compile: () => {
        let first: Context | undefined;
        return (ctx, rt) => {
          first ??= ctx;
          const found = rt.resolve(first, ["caps"]);
          return found.ok ? ok(found.thing) : fail(found.code, found.reason);
        };
      },
    };
    let held: Context | undefined;
    const keepFn: EvalFn = ({ parts, context: ctx }) => {
      held ??= ctx;
      return (parts[0] as (typeof parts)[number]).evaluate(held);
    };
    const machine: Machine = {
      ...STD_MACHINE,
      world: {
        ...STD_MACHINE.world,
        kinds: {
          ...STD_MACHINE.world.kinds,
          keep: { verbs: { eval: "test.keep" }, parts: { shape: "list" } },
          peek: { verbs: { eval: "test.peek" } },
          keepFn: { verbs: { eval: "test.keep-fn" }, parts: { shape: "list" } },
        },
      },
      evaluators: { ...STD_MACHINE.evaluators, "test.keep": keep, "test.peek": peek, "test.keep-fn": keepFn },
    };
    const log = { type: "log", value: ["a"] };
    const refused = { ok: false, error: { code: "#CAP!", place: [0] } };
    const logs = ["log"] as const;
    const first = makeContext({}, logs);
    const plan = prepare(machine, { type: "keep", value: [log] });
    const effects: Effect[] = [];
    expect(plan.evaluate(first, { effects })).toMatchObject({ ok: true });
    expect(effects.map((effect) => effect.kind)).toEqual(["log"]);
    // Before K120, each later evaluation caused the effect log with the kept context.
    for (const later of [makeContext(), makeContext({}, ["write"]), makeContext({}, ["log", "write"])]) {
      const again: Effect[] = [];
      expect(plan.evaluate(later, { effects: again }), String(later.caps)).toMatchObject(refused);
      expect(again).toEqual([]);
    }
    // The epoch is the list of the host, thus a later evaluation with the same list keeps the grant.
    expect(plan.evaluate(makeContext({ other: 1 }, logs))).toMatchObject({ ok: true });
    // Since K153, a new list with the same entries is the same epoch (CAP.EPOCH-EQUAL). Before, it gave #CAP!.
    expect(plan.evaluate(makeContext({}, ["log"]))).toMatchObject({ ok: true });
    // A read of the root caps through a kept context of another epoch gives no capabilities. Before K120, it gave ["log"].
    const caps = prepare(machine, { type: "peek", value: null });
    expect(caps.evaluate(first)).toEqual(ok(["log"]));
    expect(caps.evaluate(makeContext({}, ["log", "write"]))).toEqual(ok([]));
    expect(caps.evaluate(makeContext({}, ["log"]))).toEqual(ok(["log"]));
    // Function code narrows a kept context to its document, thus it keeps the result of the reference.
    const fn = prepare(machine, { type: "keepFn", value: [log] });
    expect(fn.evaluate(makeContext({}, ["log", "write"]))).toMatchObject({ ok: true });
    expect(fn.evaluate(makeContext({}, ["log"]))).toMatchObject({ ok: true });
    expect(fn.evaluate(makeContext())).toMatchObject(refused);
  });

  it("[CAP.CONTRACT] the kernel narrows the context of each part by the capability rules of its kind", async () => {
    const plain: Runner = function* ({ parts }) {
      let last: Result = ok(null);
      for (const part of parts) {
        last = yield* part.evaluate();
        if (!last.ok) return last;
      }
      return last;
    };
    // This runner tries to give its part more capabilities. The contract still masks them.
    const leaky: Runner = function* ({ parts, context }) {
      return yield* (parts[0] as (typeof parts)[number]).evaluate({ ...context, caps: ["log", "write"] });
    };
    const compiled: CompiledRunner = { compileRun: (input) => (ctx, rt) => (input.parts[0] as (typeof input.parts)[number]).run(ctx, rt) };
    const machine: Machine = {
      ...STD_MACHINE,
      world: {
        ...STD_MACHINE.world,
        kinds: {
          ...STD_MACHINE.world.kinds,
          quiet: { verbs: { eval: "plain" }, parts: { shape: "list" }, caps: [{ rule: "mask" }] },
          leaky: { verbs: { eval: "leaky" }, parts: { shape: "list" }, caps: [{ rule: "mask" }] },
          sealed: { verbs: { eval: "compiled" }, parts: { shape: "list" }, caps: [{ rule: "mask" }] },
          split: { verbs: { eval: "plain" }, parts: { shape: "record", fields: ["inner", "outer"] }, caps: [{ rule: "only", caps: ["log"], in: [["inner"]] }] },
          open: { verbs: { eval: "plain" }, parts: { shape: "list" }, caps: [{ rule: "same" }] },
        },
      },
      runners: { ...STD_MACHINE.runners, plain, leaky, compiled },
    };
    const log = { type: "log", value: ["x"] };
    const write = { type: "write", value: { key: "k", value: { type: "number", value: 1 } } };
    const ctx = makeContext({}, STD_CAPS);
    for (const type of ["quiet", "leaky", "sealed"]) {
      const done = await run(machine, { type, value: [log] }, ctx);
      expect(done.result, type).toMatchObject({ ok: false, error: { code: "#CAP!", place: [0] } });
      expect(done.effects, type).toEqual([]);
    }
    expect(nodeAt((await run(machine, { type: "quiet", value: [log] }, ctx)).trace, [0])?.caps).toEqual([]);
    expect((await run(machine, { type: "split", value: { inner: log, outer: write } }, ctx)).result).toMatchObject({ ok: true });
    expect((await run(machine, { type: "split", value: { inner: write, outer: log } }, ctx)).result).toMatchObject({ ok: false, error: { code: "#CAP!", place: ["inner"] } });
    expect((await run(machine, { type: "open", value: [log, write] }, ctx)).result).toMatchObject({ ok: true });
    // An evaluation without a run narrows the same way.
    expect(prepare(machine, { type: "quiet", value: [log] }).evaluate(ctx)).toMatchObject({ ok: false, error: { code: "#CAP!" } });
  });

  it("[CAP.ONLY] a rule only gives a part the effects that the capabilities of its document and the list both permit", () => {
    expect(intersectCaps(["log", "write"], ["log"])).toEqual(["log"]);
    expect(intersectCaps(["log"], ["log.debug", "write"])).toEqual(["log.debug"]);
    expect(intersectCaps(["store"], ["fs"])).toEqual([]);
    const narrowed = ["log.debug"];
    expect(intersectCaps(narrowed, ["log"])).toBe(narrowed);
    // The result permits exactly the effects that both lists permit.
    const lists = [[], ["log"], ["log.debug"], ["log", "write"], ["write.disk", "log.debug"], [["fs", "read.json"]], ["fs"]] as const;
    const kinds = ["log", "log.debug", "log.debug.deep", "write", "write.disk", "fs.read", ["fs", "read.json"], "other"] as const;
    for (const a of lists) {
      for (const b of lists) {
        for (const kind of kinds) expect(permits(intersectCaps(a, b), kind), `${JSON.stringify(a)} ${JSON.stringify(b)} ${String(kind)}`).toBe(permits(a, kind) && permits(b, kind));
      }
    }
    expect(partCaps([{ rule: "only", caps: ["log"] }], [0], STD_CAPS)).toEqual(["log"]);
    expect(partCaps([{ rule: "only", caps: ["log"], in: [["inner"]] }], ["outer"], STD_CAPS)).toBe(STD_CAPS);
    expect(partCaps([{ rule: "only", caps: ["log", "write.disk"] }, { rule: "only", caps: ["write"] }], [0], STD_CAPS)).toEqual(["write.disk"]);
    expect(partCaps([{ rule: "only", caps: ["log"] }, { rule: "mask", in: [["*"]] }], [0], STD_CAPS)).toEqual([]);
    expect(partCaps(undefined, [0], STD_CAPS)).toBe(STD_CAPS);
  });

  it("[CAP.HOOK] a machine can give the rule of the host for an effect", async () => {
    const machine: Machine = { ...STD_MACHINE, permits: (_caps, kind) => kind.join(".") !== "write" };
    const doc = { type: "seq", value: [{ type: "log", value: ["a"] }, { type: "write", value: { key: "k", value: { type: "number", value: 1 } } }] };
    const done = await run(machine, doc, makeContext({}, []));
    expect(done.result).toMatchObject({ ok: false, error: { code: "#CAP!" } });
    expect(done.effects.map((effect) => effect.kind)).toEqual(["log"]);
  });
});

function waiter(ms: number, value: unknown): Promise<unknown> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

describe("the run side", () => {
  it("[RUN.EFFECT] an effect carries its kind, its place and its context", async () => {
    const seen: Effect[] = [];
    const doc = { type: "seq", value: [{ type: "log", value: ["hello"] }] };
    const done = await prepare(STD_MACHINE, doc).run(makeContext({ who: "me" }, STD_CAPS), {
      perform: (effect) => {
        seen.push(effect);
        return null;
      },
    });
    expect(done.ok).toBe(true);
    expect(seen[0]).toMatchObject({ kind: "log", path: ["log"], payload: "hello", place: [0] });
    expect(seen[0]?.context.names).toEqual({ who: "me" });
  });

  it("[RUN.CAUSE] a host error stays the cause of the error value", async () => {
    const boom = new TypeError("no store");
    const done = await prepare(STD_MACHINE, { type: "log", value: ["x"] }).run(makeContext({}, STD_CAPS), {
      perform: () => Promise.reject(boom),
    });
    expect(done).toMatchObject({ ok: false, error: { code: "#CALC!", cause: boom } });
  });

  it("[RUN.ALL] parts can run at the same time, and the results keep the order of the parts", async () => {
    const order: string[] = [];
    const parallel: Runner = function* ({ parts, all }): Steps {
      const results = yield* all(parts);
      const bad = results.find((result) => !result.ok);
      return bad ?? ok(results.map((result) => (result as { value: unknown }).value));
    };
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, par: { verbs: { eval: "par" }, parts: { shape: "list" } } } },
      runners: { ...STD_MACHINE.runners, par: parallel },
    };
    const doc = { type: "par", value: [{ type: "log", value: ["slow"] }, { type: "log", value: ["fast"] }] };
    const done = await prepare(machine, doc).run(makeContext({}, STD_CAPS), {
      perform: async (effect) => {
        const text = String(effect.payload);
        await waiter(text === "slow" ? 30 : 1, null);
        order.push(text);
        return text.toUpperCase();
      },
    });
    expect(done).toEqual({ ok: true, value: ["SLOW", "FAST"] });
    expect(order).toEqual(["fast", "slow"]);
  });

  it("[RUN.ALL] a limit of one runs the parts one after the other", async () => {
    const order: string[] = [];
    const serial: Runner = function* ({ parts, all }): Steps {
      const results = yield* all(parts, { concurrency: 1 });
      return ok(results.length);
    };
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, ser: { verbs: { eval: "ser" }, parts: { shape: "list" } } } },
      runners: { ...STD_MACHINE.runners, ser: serial },
    };
    const doc = { type: "ser", value: [{ type: "log", value: ["slow"] }, { type: "log", value: ["fast"] }] };
    await prepare(machine, doc).run(makeContext({}, STD_CAPS), {
      perform: async (effect) => {
        const text = String(effect.payload);
        await waiter(text === "slow" ? 20 : 1, null);
        order.push(text);
        return null;
      },
    });
    expect(order).toEqual(["slow", "fast"]);
  });

  it("[RUN.FAIL-FAST] with failFast, the first failure stops the parts, and the results come at once", async () => {
    const started: string[] = [];
    const finished: string[] = [];
    const fast: Runner = function* ({ parts, all }): Steps {
      const results = yield* all(parts, { concurrency: 2, failFast: true });
      return ok(results.map((result) => (result.ok ? result.value : result.error.code)));
    };
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, fast: { verbs: { eval: "fast" }, parts: { shape: "list" } } } },
      runners: { ...STD_MACHINE.runners, fast },
    };
    const doc = {
      type: "fast",
      value: [
        { type: "seq", value: [{ type: "log", value: ["slow"] }, { type: "log", value: ["after slow"] }] },
        { type: "log", value: ["boom"] },
        { type: "log", value: ["later"] },
      ],
    };
    const done = await prepare(machine, doc).run(makeContext({}, STD_CAPS), {
      perform: async (effect) => {
        const text = String(effect.payload);
        started.push(text);
        await waiter(text === "slow" ? 200 : 1, null);
        if (text === "boom") throw new Error("boom");
        finished.push(text);
        return text;
      },
    });
    expect(done).toEqual({ ok: true, value: ["#ABORT", "#CALC!", "#ABORT"] });
    // The results came before the slow effect finished: the order of the events, not a time (K200).
    expect(finished).toEqual([]);
    expect(started).toEqual(["slow", "boom"]);
    await waiter(250, null);
    // The part that ran stopped at its wait: its next step did not start
    expect(started).toEqual(["slow", "boom"]);
    expect(finished).toEqual(["slow"]);
  });

  it("[RUN.FAIL-FAST] without failFast, a failure does not stop the other parts", async () => {
    const all: Runner = function* ({ parts, all: drive }): Steps {
      const results = yield* drive(parts, { concurrency: 1 });
      return ok(results.map((result) => (result.ok ? result.value : result.error.code)));
    };
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, each: { verbs: { eval: "each" }, parts: { shape: "list" } } } },
      runners: { ...STD_MACHINE.runners, each: all },
    };
    const doc = { type: "each", value: [{ type: "log", value: ["boom"] }, { type: "log", value: ["later"] }] };
    const done = await prepare(machine, doc).run(makeContext({}, STD_CAPS), {
      perform: (effect) => {
        if (effect.payload === "boom") throw new Error("boom");
        return effect.payload;
      },
    });
    expect(done).toEqual({ ok: true, value: ["#CALC!", "later"] });
  });

  it("[EVAL.FILL] an evaluator puts the result of each part in its place, and the data stays the same objects", () => {
    const shared = { big: [1, 2, 3] };
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, data: { verbs: { eval: "data" }, parts: { shape: "deep" } } } },
      evaluators: {
        ...STD_MACHINE.evaluators,
        data: ({ parts, fill }) => {
          const results = parts.map((part) => part.evaluate());
          const bad = results.find((result) => !result.ok);
          return bad ?? ok(fill(results.map((result) => (result as { value: unknown }).value)));
        },
      },
    };
    const value = JSON.parse('{"__proto__": {"type": "add", "value": [1, 2]}, "list": [0, {"type": "add", "value": [3, 4]}]}') as Record<string, unknown>;
    value["shared"] = shared;
    const result = prepare(machine, { type: "data", value }).evaluate();
    expect(result.ok).toBe(true);
    const out = (result as { value: Record<string, unknown> }).value;
    expect(Object.hasOwn(out, "__proto__")).toBe(true);
    expect(out["__proto__"]).toBe(3);
    expect(out["list"]).toEqual([0, 7]);
    expect(out["shared"]).toBe(shared);
    // A document without parts gives its value itself
    const plain = { a: 1 };
    expect(prepare(machine, { type: "data", value: plain }).evaluate()).toEqual({ ok: true, value: plain });
  });

  it("[EVAL.FILL] a runner fills its value too", async () => {
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, data: { verbs: { eval: "data" }, parts: { shape: "deep" } } } },
      runners: {
        ...STD_MACHINE.runners,
        data: function* ({ parts, fill }): Steps {
          const values: unknown[] = [];
          for (const part of parts) {
            const result = yield* part.evaluate();
            if (!result.ok) return result;
            values.push(result.value);
          }
          return ok(fill(values));
        },
      },
    };
    const doc = { type: "data", value: { a: { type: "log", value: ["x"] }, b: "kept" } };
    const done = await prepare(machine, doc).run(makeContext({}, STD_CAPS), { perform: () => "logged" });
    expect(done).toEqual({ ok: true, value: { a: "logged", b: "kept" } });
  });

  it("[RUN.ABORT] a run stops with #ABORT when the host aborts", async () => {
    const controller = new AbortController();
    const doc = { type: "seq", value: [{ type: "log", value: ["a"] }, { type: "log", value: ["b"] }] };
    const seen: unknown[] = [];
    const pending = prepare(STD_MACHINE, doc).run(makeContext({}, STD_CAPS), {
      signal: controller.signal,
      perform: (effect) => {
        seen.push(effect.payload);
        return waiter(50, null);
      },
    });
    controller.abort("closed");
    const done = await pending;
    expect(done).toMatchObject({ ok: false, error: { code: "#ABORT" } });
    expect(seen).toEqual(["a"]);
  });

  it("[RUN.WAIT] a part that waits under an evaluator fails with #CALC!", async () => {
    const doc = { type: "list", value: [{ type: "log", value: ["x"] }] };
    const evaluatorOnly: Machine = { ...STD_MACHINE, evaluators: { ...STD_MACHINE.evaluators, "list.all": ({ parts }) => {
      const results: Result[] = parts.map((part) => part.evaluate());
      return results.find((result) => !result.ok) ?? ok(null);
    } }, runners: { ...STD_MACHINE.runners, "list.all": undefined as never } };
    const machine: Machine = { ...evaluatorOnly, runners: Object.fromEntries(Object.entries(STD_MACHINE.runners ?? {}).filter(([name]) => name !== "list.all")) };
    const done = await run(machine, doc, makeContext({}, STD_CAPS), { perform: () => waiter(1, null) });
    expect(done.result).toMatchObject({ ok: false, error: { code: "#CALC!" } });
  });

  it("[RUN.EVAL] an evaluation of a run document records its effects and does none", () => {
    const effects: Effect[] = [];
    const result = prepare(STD_MACHINE, { type: "log", value: ["x"] }).evaluate(makeContext({}, STD_CAPS), { effects });
    expect(result).toEqual({ ok: true, value: "x" });
    expect(effects.map((effect) => effect.kind)).toEqual(["log"]);
    expect(fail("#CAP!", "x")).toMatchObject({ ok: false, error: { code: "#CAP!", reason: "x" } });
  });
});
