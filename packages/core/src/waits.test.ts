import { runInNewContext } from "node:vm";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Effect,
  type EvalInput,
  type Json,
  type Machine,
  type Runner,
  type Steps,
  Failure,
  STD_CAPS,
  STD_MACHINE,
  conforms,
  fail,
  makeContext,
  ok,
  prepare,
  recorder,
  reference,
  referenceRun,
  replayer,
  run,
  stepper,
} from "./index.ts";
import { heldReason } from "./evaluate.ts";
import { isThenable, limitOf } from "./waits.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/* The readings that the tiers share: which answer of a host waits, and the limit of `all`. */

const at = makeContext({}, STD_CAPS);
const log = (text: string): Json => ({ type: "log", value: [text] });

/** Answers of a host that wait and are not a promise of this realm. */
const WAITING: readonly (readonly [string, (value: unknown) => unknown])[] = [
  ["a promise", (value) => Promise.resolve(value)],
  ["a promise of another realm", (value) => runInNewContext("Promise.resolve(value)", { value })],
  ["a thenable object", (value) => ({ then: (done: (value: unknown) => void) => void setTimeout(() => done(value), 1) })],
  ["a thenable function", (value) => Object.assign(() => undefined, { then: (done: (value: unknown) => void) => done(value) })],
];

const REJECTING: readonly (readonly [string, () => unknown])[] = [
  ["a promise of another realm", () => runInNewContext("Promise.reject(new Error('no'))")],
  ["a thenable that rejects", () => ({ then: (_done: unknown, failed: (error: unknown) => void) => failed(new Error("no")) })],
  ["a thenable that throws", () => ({ then: () => { throw new Error("no"); } })],
  ["a getter then that throws", () => Object.defineProperty({}, "then", { get: () => { throw new Error("no"); } })],
];

/** The standard machine with a runner that calls `all` with a limit, and gives the count of its parts at one time. */
function limited(concurrency: number | undefined): Machine {
  const each: Runner = function* ({ parts, all }): Steps {
    const results = yield* all(parts, concurrency === undefined ? {} : { concurrency });
    // `Array.from` shows a hole as undefined.
    return ok(Array.from(results, (result) => (result === undefined ? "a hole" : result.ok ? result.value : result.error.code)));
  };
  const kinds = { ...STD_MACHINE.world.kinds, each: { verbs: { eval: "each" }, parts: { shape: "list" } } };
  return { ...STD_MACHINE, world: { ...STD_MACHINE.world, kinds }, runners: { ...STD_MACHINE.runners, each } } as Machine;
}

describe("the answer of a host that waits", () => {
  it("[RUN.THENABLE] a run waits for each value with a function then, in the plan and in the reference", async () => {
    const doc: Json = { type: "seq", value: [log("a"), { type: "log", value: [{ type: "ref", value: ["names", "last"] }] }] };
    for (const [name, wrap] of WAITING) {
      const seen: unknown[] = [];
      const perform = (effect: Effect): unknown => {
        seen.push(effect.payload);
        return wrap(`${String(effect.payload)}!`);
      };
      expect((await run(STD_MACHINE, doc, at, { perform })).result, name).toEqual(ok("a!!"));
      expect(await referenceRun(STD_MACHINE, doc, at, { perform }), name).toEqual(ok("a!!"));
      expect(seen, name).toEqual(["a", "a!", "a", "a!"]);
    }
  });

  it("[RUN.THENABLE] a rejection of a thenable is the error of the host, in the plan and in the reference", async () => {
    for (const [name, perform] of REJECTING) {
      const done = (await run(STD_MACHINE, log("a"), at, { perform })).result;
      expect(done, name).toMatchObject({ ok: false, error: { code: "#CALC!", place: [] } });
      expect(await referenceRun(STD_MACHINE, log("a"), at, { perform }), name).toEqual(done);
    }
    const failure = { then: (_done: unknown, failed: (error: unknown) => void) => failed(new Failure(fail("#MOCK", "no").error)) };
    expect((await run(STD_MACHINE, log("a"), at, { perform: () => failure })).result).toMatchObject({ ok: false, error: { code: "#MOCK" } });
  });

  it("[RUN.THENABLE] an evaluation does not wait for a thenable: #CALC! in the plan, the reference and the stepper", () => {
    const says = { world: { kinds: { say: { verbs: { eval: "say" } } } }, evaluators: { say: (input: EvalInput) => input.effect("log", input.value) } } as never as Machine;
    const doc: Json = { type: "say", value: "a" };
    for (const [name, wrap] of WAITING) {
      const perform = (): unknown => wrap("late");
      const plan = prepare(says, doc).evaluate(at, { perform });
      expect(plan, name).toMatchObject({ ok: false, error: { code: "#CALC!" } });
      expect(reference(says, doc, at, { perform }), name).toEqual(plan);
      expect(stepper(says, doc, at, { perform }), name).toEqual(plan);
    }
  });

  it("[RUN.THENABLE] the recorder marks an effect that waited, and does not start a lazy thenable two times", async () => {
    let starts = 0;
    const recording = recorder(() => ({
      then: (done: (value: unknown) => void): void => {
        starts += 1;
        done("late");
      },
    }));
    expect((await run(STD_MACHINE, log("a"), at, { perform: recording.perform })).result).toEqual(ok("late"));
    expect(starts).toBe(1);
    expect(recording.log().effects).toMatchObject([{ waited: true, outcome: ok("late") }]);
    expect((await run(STD_MACHINE, log("a"), at, { perform: replayer(recording.log()) })).result).toEqual(ok("late"));
  });

  it("[RUN.THENABLE] conforms reads a thenable of a mock as an answer that waits", () => {
    // The runner causes an effect that it does not declare when it gets the thenable as a value.
    const reads: Runner = function* ({ effect }): Steps {
      const answer = yield* effect("log", "a");
      return answer.ok && isThenable(answer.value) ? yield* effect("write", "a") : answer;
    };
    const base = limited(undefined);
    const kinds = { ...base.world.kinds, each: { verbs: { eval: "each" }, effects: ["log"] } };
    const machine = { ...base, world: { ...base.world, kinds }, runners: { ...base.runners, each: reads } } as Machine;
    const withMock = (perform: () => unknown) => conforms(machine, "each", { perform });
    expect(withMock(() => new Promise(() => undefined))).toEqual([]);
    expect(withMock(() => ({ then: () => undefined }))).toEqual([]);
  });

  it("[RUN.THENABLE] a value without a function then does not wait", async () => {
    await fc.assert(
      fc.property(fc.anything(), (value) => {
        const expected = ((typeof value === "object" && value !== null) || typeof value === "function") && typeof Reflect.get(value, "then") === "function";
        expect(isThenable(value)).toBe(expected);
      }),
      { numRuns: scaled(100), seed: seedAt(306) },
    );
    expect(isThenable({ then: 1 })).toBe(false);
  });
});

describe("the limit of all", () => {
  it("[RUN.LIMIT] a limit that is not a finite number of 1 or more gives the default, in the plan and in the reference", async () => {
    const doc: Json = { type: "each", value: [log("a"), log("b"), log("c")] };
    const cases: readonly (readonly [number | undefined, number])[] = [
      [undefined, 3],
      [Number.NaN, 3],
      [Number.POSITIVE_INFINITY, 3],
      [0, 3],
      [-2, 3],
      [0.5, 3],
      [1, 1],
      [2, 2],
      [2.9, 2],
    ];
    for (const [concurrency, most] of cases) {
      for (const tier of ["plan", "reference"] as const) {
        let now = 0;
        let peak = 0;
        const perform = async (effect: Effect): Promise<unknown> => {
          now += 1;
          peak = Math.max(peak, now);
          await new Promise((done) => setTimeout(done, 1));
          now -= 1;
          return effect.payload;
        };
        const machine = limited(concurrency);
        const result = tier === "plan" ? (await run(machine, doc, at, { perform })).result : await referenceRun(machine, doc, at, { perform });
        expect(result, `${tier} ${String(concurrency)}`).toEqual(ok(["a", "b", "c"]));
        expect(peak, `${tier} ${String(concurrency)}`).toBe(most);
      }
    }
  });

  it("[RUN.LIMIT] each limit is a whole number of 1 or more", async () => {
    await fc.assert(
      fc.property(fc.option(fc.double(), { nil: undefined }), fc.nat(20), (concurrency, count) => {
        const limit = limitOf(concurrency, count);
        expect(Number.isInteger(limit) && limit >= 1).toBe(true);
      }),
      { numRuns: scaled(100), seed: seedAt(316) },
    );
  });
});

describe("an effect under a parent that cannot wait", () => {
  it("[RUN.HELD] a run without perform gives the #CALC! of a run with perform", async () => {
    const doc: Json = { type: "add", value: [1, log("x")] };
    const without = await run(STD_MACHINE, doc, at);
    const withHost = await run(STD_MACHINE, doc, at, { perform: () => "done" });
    expect(without.result).toMatchObject({ ok: false, error: { code: "#CALC!", place: [1] } });
    expect(without.result).toEqual(withHost.result);
    expect(without.effects.map((effect) => effect.outcome)).toEqual([fail("#CALC!", heldReason("log"), { place: [1] })]);
    expect(await referenceRun(STD_MACHINE, doc, at)).toEqual(without.result);
    // A parent that can wait still gives the payload.
    expect((await run(STD_MACHINE, log("x"), at)).result).toEqual(ok("x"));
  });
});
