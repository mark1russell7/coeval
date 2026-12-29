import { describe, expect, it } from "vitest";
import {
  type Json,
  type Machine,
  type RunInput,
  type Runner,
  type StopSignal,
  type Steps,
  STD_CAPS,
  STD_MACHINE,
  makeContext,
  ok,
  prepare,
  referenceRun,
  run,
} from "./index.ts";

const ctx = makeContext({}, STD_CAPS);
const log = (text: string): Json => ({ type: "log", value: [text] });
const never = (): Promise<unknown> => new Promise(() => undefined);
const turn = (ms = 0): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** This function gives the machine of the tests: runners that tell when their `finally` code runs. */
function machineOf(told: string[], kept: RunInput[] = []): Machine {
  const holds: Runner = function* (input): Steps {
    kept.push(input);
    const name = input.place.length === 0 ? "root" : input.place.join(".");
    try {
      for (const part of input.parts) yield* part.evaluate();
      return ok("done");
    } finally {
      told.push(`end ${name}`);
    }
  };
  const waits: Runner = function* (input): Steps {
    try {
      return yield* input.effect("log", "wait");
    } finally {
      told.push("before the wait");
      yield* input.effect("log", "clean");
      told.push("after the wait");
    }
  };
  const together =
    (failFast: boolean): Runner =>
    function* ({ parts, all }): Steps {
      const results = yield* all(parts, { failFast });
      return ok(results.map((result) => (result.ok ? result.value : result.error.code)));
    };
  const list = (name: string) => ({ verbs: { eval: name }, parts: { shape: "list" } }) as const;
  return {
    ...STD_MACHINE,
    world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, holds: list("holds"), waits: { verbs: { eval: "waits" }, parts: { shape: "none" } }, together: list("together"), fast: list("fast") } },
    runners: { ...STD_MACHINE.runners, holds, waits, together: together(false), fast: together(true) },
  };
}

type Tier = "run" | "plan" | "reference";
const TIERS: readonly Tier[] = ["run", "plan", "reference"];

async function runIn(tier: Tier, machine: Machine, doc: Json, options: { readonly signal?: StopSignal; readonly perform?: (effect?: { readonly payload: unknown }) => unknown }): Promise<unknown> {
  if (tier === "run") return (await run(machine, doc, ctx, options)).result;
  if (tier === "plan") return prepare(machine, doc).run(ctx, options);
  return referenceRun(machine, doc, ctx, options);
}

/** This class is a signal that counts its listeners. */
class CountingSignal implements StopSignal {
  aborted = false;
  reason: unknown = undefined;
  most = 0;
  readonly listeners = new Set<() => void>();

  addEventListener(_type: "abort", listener: () => void): void {
    this.listeners.add(listener);
    this.most = Math.max(this.most, this.listeners.size);
  }

  removeEventListener(_type: "abort", listener: () => void): void {
    this.listeners.delete(listener);
  }

  abort(reason: unknown): void {
    this.aborted = true;
    this.reason = reason;
    for (const listener of [...this.listeners]) listener();
  }
}

describe("a stop of a run", () => {
  it("[RUN.UNWIND] an abort runs the finally code of each runner, the inner runner first, in each tier", async () => {
    for (const tier of TIERS) {
      const told: string[] = [];
      const controller = new AbortController();
      const doc: Json = { type: "holds", value: [{ type: "holds", value: [log("x")] }] };
      const pending = runIn(tier, machineOf(told), doc, { signal: controller.signal, perform: never });
      await turn();
      expect(told, tier).toEqual([]);
      controller.abort("closed");
      expect(await pending, tier).toMatchObject({ ok: false, error: { code: "#ABORT" } });
      expect(told, tier).toEqual(["end 0", "end root"]);
    }
  });

  it("[RUN.UNWIND] an abort runs the finally code of each item of all, in the order of the items", async () => {
    for (const tier of TIERS) {
      const told: string[] = [];
      const controller = new AbortController();
      const doc: Json = { type: "together", value: [{ type: "holds", value: [log("x")] }, { type: "holds", value: [log("y")] }] };
      const pending = runIn(tier, machineOf(told), doc, { signal: controller.signal, perform: never });
      await turn();
      controller.abort("closed");
      expect(await pending, tier).toMatchObject({ ok: false, error: { code: "#ABORT" } });
      expect(told, tier).toEqual(["end 0", "end 1"]);
    }
  });

  it("[RUN.UNWIND] a failure with failFast runs the finally code of the items that wait", async () => {
    for (const tier of TIERS) {
      const told: string[] = [];
      const doc: Json = { type: "fast", value: [{ type: "holds", value: [log("x")] }, { type: "seq", value: [log("boom")] }] };
      let calls = 0;
      const perform = (): Promise<unknown> => {
        calls += 1;
        return calls === 1 ? never() : Promise.reject(new Error("boom"));
      };
      expect(await runIn(tier, machineOf(told), doc, { perform }), tier).toMatchObject({ ok: true, value: ["#ABORT", "#CALC!"] });
      expect(told, tier).toEqual(["end 0"]);
    }
  });

  it("[RUN.UNWIND] a wait in the finally code gets no answer, and the outer runner still ends", async () => {
    for (const tier of TIERS) {
      const told: string[] = [];
      const controller = new AbortController();
      const pending = runIn(tier, machineOf(told), { type: "holds", value: [{ type: "waits", value: null }] }, { signal: controller.signal, perform: never });
      await turn();
      controller.abort("closed");
      expect(await pending, tier).toMatchObject({ ok: false, error: { code: "#ABORT" } });
      expect(told, tier).toEqual(["before the wait", "end root"]);
    }
  });

  it("[RUN.UNWIND] [HANDLE.ENDED] an abort ends the frame of a handler, thus a kept effect gives #CAP!", async () => {
    for (const tier of TIERS) {
      const kept: RunInput[] = [];
      const controller = new AbortController();
      const body: Json = { type: "holds", value: [log("x")] };
      const doc: Json = { type: "handle", value: { with: [{ op: "ask", do: { type: "number", value: 1 } }], body } };
      const pending = runIn(tier, machineOf([], kept), doc, { signal: controller.signal, perform: never });
      await turn();
      controller.abort("closed");
      await pending;
      const step = (kept[0] as RunInput).effect("ask", 1).next();
      expect(step, tier).toMatchObject({ done: true, value: { ok: false, error: { code: "#CAP!", reason: "The handler of the effect ask has ended." } } });
    }
  });

  it("[RUN.LISTENER] one signal of many runs keeps no listener, and one run has one listener", async () => {
    for (const tier of TIERS) {
      const signal = new CountingSignal();
      const doc: Json = { type: "seq", value: [log("a"), log("b"), log("c")] };
      for (let index = 0; index < 50; index += 1) expect(await runIn(tier, STD_MACHINE, doc, { signal, perform: async () => "done" })).toEqual({ ok: true, value: "done" });
      expect([signal.most, signal.listeners.size], tier).toEqual([1, 0]);
      const pending = runIn(tier, STD_MACHINE, doc, { signal, perform: never });
      await turn();
      signal.abort("closed");
      expect(await pending, tier).toMatchObject({ ok: false, error: { code: "#ABORT", reason: "The host stopped the run: closed" } });
      expect(signal.listeners.size, tier).toBe(0);
    }
  });

  it("[RUN.LISTENER] a signal without removeEventListener still stops a run", async () => {
    for (const tier of TIERS) {
      const listeners: (() => void)[] = [];
      const signal = { aborted: false, reason: "closed", addEventListener: (_type: "abort", listener: () => void) => void listeners.push(listener) };
      const pending = runIn(tier, STD_MACHINE, { type: "seq", value: [log("a")] }, { signal, perform: never });
      await turn();
      signal.aborted = true;
      for (const listener of listeners) listener();
      expect(await pending, tier).toMatchObject({ ok: false, error: { code: "#ABORT" } });
    }
  });

  it("[RUN.ALL-QUEUE] all gives each wait one reaction, also when many items stay slow", async () => {
    // A race over each item at each turn gives 50 slow items 50 new reactions for each of the 40 fast steps: 2000 in all.
    const [slow, steps] = [50, 40];
    for (const tier of TIERS) {
      const release: ((value: unknown) => void)[] = [];
      let fast = 0;
      const perform = (effect?: { readonly payload: unknown }): Promise<unknown> => {
        if (effect?.payload === "slow") return new Promise((resolve) => release.push(resolve));
        fast += 1;
        if (fast === steps) setTimeout(() => release.forEach((each) => each("slow")), 0);
        return Promise.resolve("fast");
      };
      const doc: Json = { type: "together", value: [{ type: "seq", value: Array.from({ length: steps }, () => log("fast")) }, ...Array.from({ length: slow }, () => log("slow"))] };
      // A plain count, because the spies of the test library use promises too.
      const real = Object.getOwnPropertyDescriptor(Promise.prototype, "then") as PropertyDescriptor & { value: (...args: unknown[]) => unknown };
      let reactions = 0;
      const counted = function (this: unknown, ...args: unknown[]): unknown {
        reactions += 1;
        return Reflect.apply(real.value, this, args);
      };
      if (!Reflect.defineProperty(Promise.prototype, "then", { ...real, value: counted })) throw new Error("The method then does not get the count.");
      let result: unknown;
      try {
        result = await runIn(tier, machineOf([]), doc, { perform });
      } finally {
        if (!Reflect.defineProperty(Promise.prototype, "then", real)) throw new Error("The method then does not get its old value.");
      }
      expect(result, tier).toEqual({ ok: true, value: ["fast", ...Array.from({ length: slow }, () => "slow")] });
      expect(reactions, tier).toBeLessThan(10 * (slow + steps));
    }
  });
});
