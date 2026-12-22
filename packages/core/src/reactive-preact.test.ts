import { computed, effect, signal, untracked } from "@preact/signals-core";
import { describe, expect, it } from "vitest";
import { STD_MACHINE, context, ok } from "./index.ts";
import { AGREE_PARTS, add, agreePart, evaluationLog, num, optionsOf, probe, ref, store } from "./reactive.test-support.ts";
import { type SignalLibrary, pushPullSchedule, pushSchedule } from "./reactive.ts";

// The first outside engine behind the port (S3, D297): the signals of Preact, with no change to the library.

/** The adapter to `@preact/signals-core`. The README file shows the same code. */
const preact: SignalLibrary = {
  signal(first) {
    const held = signal(first);
    return { get: () => held.value, set: (next) => void (held.value = next) };
  },
  computed(code) {
    const held = computed(code);
    return { get: () => held.value };
  },
  untracked,
};

describe("the reactive schedules on the signals of Preact", () => {
  for (const [name, make] of [["push-pull", pushPullSchedule], ["push", pushSchedule]] as const) {
    const totals = { compared: 0, cycles: 0, runs: 0, parts: 0 };
    for (let part = 0; part < AGREE_PARTS; part += 1) {
      it(`[SCHED.OUTSIDE-ENGINE] agreeSchedule finds no stale answer in the ${name} schedule on Preact: part ${part + 1} of ${AGREE_PARTS}`, () => {
        const counts = agreePart((machine, start) => make(machine, { ...optionsOf(start), signals: preact }), part, 7_300_003);
        totals.compared += counts.compared;
        totals.cycles += counts.cycles;
        totals.runs += counts.runs;
        totals.parts += 1;
      });
    }

    it(`[SCHED.OUTSIDE-ENGINE] the ${name} parts compare more than 1000 answers, with more than 50 cycles and 50 runs`, () => {
      expect(totals.parts).toBe(AGREE_PARTS);
      expect(totals.compared).toBeGreaterThan(1000);
      expect(totals.cycles).toBeGreaterThan(50);
      expect(totals.runs).toBeGreaterThan(50);
    });
  }

  it("[SCHED.OUTSIDE-ENGINE] a changed signal of Preact evaluates only the nodes that read it", () => {
    const { log, selfOf } = evaluationLog();
    const left = signal<unknown>(1);
    const right = signal<unknown>(2);
    const data = store({
      left: { get: () => left.value, set: (next) => void (left.value = next) },
      right: { get: () => right.value, set: (next) => void (right.value = next) },
    });
    const target = pushSchedule(STD_MACHINE, { signals: preact, selfOf, context: context({ names: { data } }) });
    target.set("l", probe(ref("names", "data", "left")));
    target.set("r", probe(ref("names", "data", "right")));
    target.set("sum", probe(ref("world", "l"), ref("world", "r")));
    const seen: unknown[] = [];
    target.observe("sum", (result) => seen.push(result));
    target.flush();
    log.length = 0;
    left.value = 10;
    target.changeSignals();
    target.flush();
    expect(log).toEqual(["l", "sum"]);
    expect(seen).toEqual([ok(3), ok(12)]);
  });

  it("[SCHED.OUTSIDE-ENGINE] an effect of Preact that reads a node does not follow the signals that the node read", () => {
    const left = signal<unknown>(1);
    const data = store({ left: { get: () => left.value, set: (next) => void (left.value = next) } });
    const target = pushPullSchedule(STD_MACHINE, { signals: preact, context: context({ names: { data } }) });
    target.set("p", ref("names", "data", "left"));
    let starts = 0;
    const end = effect(() => {
      starts += 1;
      target.read("p");
    });
    left.value = 2;
    target.changeSignals();
    expect(target.read("p")).toEqual(ok(2));
    expect(starts).toBe(1);
    end();
  });

  it("[SCHED.OUTSIDE-ENGINE] a chain of 20000 nodes on Preact uses no stack of the host", () => {
    const size = 20_000;
    const target = pushSchedule(STD_MACHINE, { signals: preact });
    target.set("n0", num(1));
    for (let n = 1; n < size; n += 1) target.set(`n${n}`, add(ref("world", `n${n - 1}`), 1));
    const seen: unknown[] = [];
    target.observe(`n${size - 1}`, (result) => seen.push(result));
    target.flush();
    target.set("n0", num(2));
    target.flush();
    expect(seen).toEqual([ok(size), ok(size + 1)]);
    expect(target.counts.evaluations).toBe(2 * size);
  });
});
