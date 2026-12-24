import { describe, expect, it } from "vitest";
import {
  type EvalError,
  type Json,
  type Machine,
  type Read,
  Held,
  STD_MACHINE,
  context,
  encodeConfiguration,
  evaluate,
  formulaDefinitions,
  formulaMachine,
  isHeld,
  isStackOverflow,
  ok,
  prepare,
  reference,
  run,
  sameResult,
  stepper,
  stepperStart,
  verifyReads,
} from "./index.ts";
import { sameValue } from "./agree.ts";

const GONE: EvalError = { code: "#GONE", reason: "The binding failed." };

/** Another copy of the kernel has another class with the same global brand. */
class ForeignHeld {
  readonly error: EvalError;

  constructor(error: EvalError) {
    this.error = error;
    Object.defineProperty(this, Symbol.for("coeval.held"), { value: true });
  }
}

const refTo = (...path: Json[]): Json => ({ type: "ref", value: path });

describe("a held error of another copy of the kernel", () => {
  const machine = formulaMachine({});
  const definitions = formulaDefinitions({});
  const foreign = new ForeignHeld(GONE);

  it("[HELD.SYMBOL] a reference to the name gives the held error in each engine", async () => {
    expect(foreign).not.toBeInstanceOf(Held);
    const ctx = context({ names: { x: foreign, box: { inner: foreign } } });
    // A name, a longer path through the name, and a value that a path reaches.
    for (const doc of [refTo("names", "x"), refTo("names", "x", "field"), refTo("names", "box", "inner")]) {
      expect(prepare(machine, doc).evaluate(ctx)).toMatchObject({ ok: false, error: GONE });
      expect(evaluate(machine, doc, ctx).result).toMatchObject({ ok: false, error: GONE });
      expect((await run(machine, doc, ctx)).result).toMatchObject({ ok: false, error: GONE });
      expect(reference(machine, doc, ctx, { definitions })).toMatchObject({ ok: false, error: GONE });
      expect(stepper(machine, doc, ctx, { profile: {} })).toMatchObject({ ok: false, error: GONE });
    }
  });

  it("[HELD.SYMBOL] two held errors of two copies compare by their errors", () => {
    expect(sameResult(ok({ x: foreign }), ok({ x: new Held(GONE) }))).toBe(true);
    expect(sameResult(ok(foreign), ok(new ForeignHeld({ ...GONE, reason: "Another binding failed." })))).toBe(false);
    expect(sameValue(foreign, new Held(GONE))).toBe(true);
    expect(sameValue(foreign, new ForeignHeld({ ...GONE, code: "#LOST" }))).toBe(false);
  });

  it("[HELD.SYMBOL] the check of the reads gives the held error of a name that a longer path goes through", () => {
    const plan = prepare(machine, refTo("names", "x", "field"));
    const reads: Read[] = [];
    expect(plan.evaluate(context({ names: { x: { field: 1 } } }), { reads })).toEqual(ok(1));
    expect(verifyReads(plan, reads, context({ names: { x: foreign } }))).toMatchObject({ same: false, index: 0, now: { ok: false, error: GONE } });
    // The name still holds the same error, thus the old result stays valid.
    const kept: Read[] = [];
    plan.evaluate(context({ names: { x: foreign } }), { reads: kept });
    expect(verifyReads(plan, kept, context({ names: { x: new ForeignHeld(GONE) } }))).toEqual({ same: true });
  });

  it("[HELD.SYMBOL] the JSON form of a configuration has the mark of a held error", () => {
    const start = stepperStart(machine, refTo("names", "x"), context({ names: { x: foreign } }));
    expect(JSON.stringify(encodeConfiguration(start))).toContain('"coeval.held"');
  });

  it("[HELD.SYMBOL] a plain record with the fields of a held error is data, and a proxy that throws is not one", () => {
    expect(isHeld({ error: GONE })).toBe(false);
    expect(isHeld([GONE])).toBe(false);
    expect(isHeld(null)).toBe(false);
    expect(isHeld("held")).toBe(false);
    expect(isHeld(new Held(GONE))).toBe(true);
    const hostile = new Proxy(new Date(0), {
      get: () => {
        throw new Error("No read.");
      },
    });
    expect(isHeld(hostile)).toBe(false);
  });
});

describe("a stack overflow of another host", () => {
  /** SpiderMonkey throws an `InternalError`. Other engines do not have the class, thus the test makes it. */
  const spider = (message = "too much recursion"): Error => Object.assign(new Error(message), { name: "InternalError" });

  it("[VALUE.DEPTH-HOSTS] an InternalError with the text of SpiderMonkey gives #DEPTH! in each engine", async () => {
    const machine: Machine = {
      ...STD_MACHINE,
      world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, deep: { verbs: { eval: "deep" } } } },
      evaluators: {
        ...STD_MACHINE.evaluators,
        deep: () => {
          throw spider();
        },
      },
    };
    const doc: Json = { type: "deep", value: null };
    const deep = { ok: false, error: { code: "#DEPTH!" } };
    expect(prepare(machine, doc).evaluate()).toMatchObject(deep);
    expect(evaluate(machine, doc).result).toMatchObject(deep);
    expect((await run(machine, doc)).result).toMatchObject(deep);
    expect(reference(machine, doc)).toMatchObject(deep);
    expect(stepper(machine, doc)).toMatchObject(deep);
  });

  it("[VALUE.DEPTH-HOSTS] another InternalError and another error with that text are not an overflow", () => {
    expect(isStackOverflow(spider())).toBe(true);
    expect(isStackOverflow(spider("allocation size overflow"))).toBe(false);
    expect(isStackOverflow(new Error("too much recursion"))).toBe(false);
  });
});
