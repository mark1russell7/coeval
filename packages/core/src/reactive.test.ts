import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { type HostThing, type Json, type Perform, STD_MACHINE, THING, agreeSchedule, context, ok, schedule } from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";
import { AGREE_PARTS, add, agreePart, evaluationLog, ifDoc, num, optionsOf, probe, ref, store } from "./reactive.test-support.ts";
import {
  type ReactiveSchedule,
  type SignalLibrary,
  SCHEDULE_ATTRIBUTES,
  SCHEDULE_DURATION,
  SCHEDULE_FAILURE_EVENT,
  SCHEDULE_OVERFLOW_EVENT,
  pushPullSchedule,
  versionedSignals,
} from "./reactive.ts";

describe("the push-pull schedule", () => {
  const totals = { compared: 0, cycles: 0, runs: 0, parts: 0 };
  for (let part = 0; part < AGREE_PARTS; part += 1) {
    it(`[SCHED.PUSH-PULL] agreeSchedule finds no stale answer in the push-pull schedule, part ${part + 1} of ${AGREE_PARTS}`, () => {
      const counts = agreePart((machine, start) => pushPullSchedule(machine, optionsOf(start)), part, 7_100_003);
      totals.compared += counts.compared;
      totals.cycles += counts.cycles;
      totals.runs += counts.runs;
      totals.parts += 1;
    });
  }

  it("[SCHED.PUSH-PULL] the parts of the agreement compare more than 1000 answers, with more than 50 cycles and 50 runs", () => {
    expect(totals.parts).toBe(AGREE_PARTS);
    expect(totals.compared).toBeGreaterThan(1000);
    expect(totals.cycles).toBeGreaterThan(50);
    expect(totals.runs).toBeGreaterThan(50);
  });

  it("[SCHED.PUSH-PULL] the harness finds a library that loses a change", () => {
    // A computed that never runs again is the fault that the marks alone do not find.
    const broken = (): SignalLibrary => {
      const library = versionedSignals();
      return {
        ...library,
        computed<T>(code: () => T) {
          let held: { readonly value: T } | undefined;
          return { get: () => (held ??= { value: code() }).value };
        },
      };
    };
    const outcome = agreeSchedule((machine, start) => pushPullSchedule(machine, { ...optionsOf(start), signals: broken() }), { count: scaled(250), steps: 30, seed: seedAt(7_100_003) });
    expect(outcome).toMatchObject({ ok: false, reason: expect.stringContaining("the node ") as string });
  });

  it("[SCHED.PUSH-PULL] a demand evaluates only the dirty nodes, and an equal result stops at the cutoff", () => {
    const { log, selfOf } = evaluationLog();
    const target = pushPullSchedule(STD_MACHINE, { selfOf });
    target.set("p", probe(1));
    target.set("q", probe(ref("world", "p"), 1));
    target.set("r", probe(ref("world", "q"), 1));
    target.set("s", probe(5));
    for (const id of ["p", "q", "r", "s"]) target.read(id);
    expect(log).toEqual(["p", "q", "r", "s"]);
    log.length = 0;
    // A clean node costs no evaluation and no verification, also after a change of another node.
    target.set("p", probe(2));
    const before = target.counts;
    expect(target.read("s")).toEqual(ok(5));
    expect(target.counts).toEqual(before);
    expect(target.read("r")).toEqual(ok(4));
    expect(log).toEqual(["p", "q", "r"]);
    // A new document with an equal result stops at its node, and its readers only verify.
    log.length = 0;
    target.set("p", probe(1, 1));
    expect(target.read("r")).toEqual(ok(4));
    expect(log).toEqual(["p"]);
    expect(target.counts.verifications - before.verifications).toBe(4);
    expect(target.counts.reuses - before.reuses).toBe(2);
  });

  it("[SCHED.DATA-GRAIN] a change of data reaches only the nodes that read data", () => {
    const target = pushPullSchedule(STD_MACHINE, { context: context({ names: { x: 1, y: 1 } }) });
    target.set("x", ref("names", "x"));
    target.set("y", add(ref("world", "x"), 1));
    target.set("k", add(1, 2));
    for (const id of ["x", "y", "k"]) target.read(id);
    let before = target.counts;
    target.changeData(context({ names: { x: 1, y: 2 } }));
    expect(target.read("k")).toEqual(ok(3));
    expect(target.counts.verifications).toBe(before.verifications);
    // The node x reads the data again. Its result is equal, thus y keeps its result.
    expect(target.read("y")).toEqual(ok(2));
    expect(target.counts.evaluations - before.evaluations).toBe(1);
    before = target.counts;
    target.changeData(context({ names: { x: 5 } }));
    expect(target.read("y")).toEqual(ok(6));
    expect(target.counts.evaluations - before.evaluations).toBe(2);
    expect(target.counts.compiles).toBe(before.compiles);
  });

  describe("a chain of 4000 nodes", () => {
    // SCHED.LONG-CHAIN shows that 2000 lazy nodes are too many for the stack of the host. This chain has twice that length.
    const size = 4000;
    const last = `n${size - 1}`;
    const chainOf = (link: (below: Json) => Json): ReactiveSchedule => {
      const target = pushPullSchedule(STD_MACHINE);
      target.set("n0", num(1));
      for (let n = 1; n < size; n += 1) target.set(`n${n}`, link(ref("world", `n${n - 1}`)));
      return target;
    };

    it("[SCHED.PUSH-PULL] a chain of 4000 nodes evaluates each node one time and uses no stack of the host", () => {
      const target = chainOf((below) => add(below, 1));
      expect(target.read(last)).toEqual(ok(size));
      expect(target.counts.evaluations).toBe(size);
      target.set("n0", num(2));
      expect(target.read(last)).toEqual(ok(size + 1));
    });

    it("[SCHED.PUSH-PULL] a lazy chain of 4000 nodes uses no stack of the host", () => {
      const target = chainOf((below) => ifDoc({ type: "greater", value: [1, 0] }, below, 0));
      expect(target.read(last)).toEqual(ok(1));
      // Each evaluation enters a node or finishes a node.
      expect(target.counts.evaluations).toBeLessThan(2 * size);
    });

    it("[SCHED.PUSH-PULL] a cycle of 4000 nodes gives #CYCLE!, and a change that opens it gives the values again", () => {
      const target = chainOf((below) => add(below, 1));
      target.set("n0", ref("world", last));
      expect(target.read("n7")).toMatchObject({ ok: false, error: { code: "#CYCLE!" } });
      target.set("n0", num(1));
      expect(target.read(last)).toEqual(ok(size));
    });
  });

  it("[SCHED.PUSH-PULL] a read of the whole root follows the set of the nodes", () => {
    const target = pushPullSchedule(STD_MACHINE);
    target.set("p", num(1));
    target.set("q", num(2));
    target.set("log", { type: "log", value: ["x"] });
    expect(JSON.parse(JSON.stringify((target.context.world as HostThing).toJson()))).toEqual({ p: 1, q: 2 });
    target.set("late", ref("world", "new"));
    expect(target.read("late")).toMatchObject({ ok: false, error: { code: "#N/A", place: [] } });
    target.set("new", num(3));
    expect(target.read("late")).toEqual(ok(3));
    expect(target.remove("new")).toBe(true);
    expect(target.remove("new")).toBe(false);
    expect(target.read("late")).toMatchObject({ ok: false, error: { code: "#N/A", place: [] } });
    expect(target.read("new")).toMatchObject({ ok: false, error: { code: "#N/A" } });
    expect([...target.graph().keys()]).toEqual(["p", "q", "log", "late"]);
  });

  it("[SCHED.PUSH-PULL] a run starts from the host, with the event and the effects of the host", async () => {
    const target = pushPullSchedule(STD_MACHINE, { context: context({ caps: ["log"] }) });
    target.set("p", num(1));
    target.set("log", { type: "log", value: [ref("world", "p")] });
    const done: unknown[] = [];
    const perform: Perform = (request) => {
      done.push(request);
      return null;
    };
    const result = await target.run("log", { perform });
    expect(result.ok).toBe(true);
    expect(done).toHaveLength(1);
    expect(await target.run("none")).toMatchObject({ ok: false, error: { code: "#N/A" } });
    expect(target.read("log")).toMatchObject({ ok: false, error: { code: "#REF!" } });
  });

  it("[SCHED.PUSH-PULL] with a read of each node after each edit, the evaluations and the verifications are at most those of the demand schedule", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const edit = fc.record({ id: fc.integer({ min: 0, max: 4 }), base: fc.integer({ min: 0, max: 2 }), reads: fc.array(fc.integer({ min: 0, max: 3 }), { maxLength: 2 }) });
    await fc.assert(
      fc.property(fc.array(edit, { maxLength: 25 }), (edits) => {
        const mine = pushPullSchedule(STD_MACHINE);
        const reference = schedule(STD_MACHINE);
        for (const id of ids) for (const each of [mine, reference]) each.set(id, num(0));
        for (const { id, base, reads } of edits) {
          // A node reads only nodes before it, thus the graph has no cycle.
          const doc = add(base, ...reads.filter((to) => to < id).map((to) => ref("world", ids[to] as string)));
          for (const each of [mine, reference]) each.set(ids[id] as string, doc);
          for (const each of ids) expect(mine.read(each)).toEqual(reference.read(each));
        }
        expect(mine.counts.evaluations).toBeLessThanOrEqual(reference.counts.evaluations);
        expect(mine.counts.verifications).toBeLessThanOrEqual(reference.counts.verifications);
      }),
      { seed: seedAt(7_100_101), numRuns: scaled(200) },
    );
  });
});

describe("signals in the values of the host", () => {
  it("[SCHED.HOST-SIGNALS] a changed signal evaluates only the nodes that read it", () => {
    const signals = versionedSignals();
    const left = signals.signal<unknown>(1);
    const right = signals.signal<unknown>(2);
    const target = pushPullSchedule(STD_MACHINE, { signals, context: context({ names: { data: store({ left, right }) } }) });
    target.set("l", ref("names", "data", "left"));
    target.set("r", ref("names", "data", "right"));
    target.set("sum", add(ref("world", "l"), ref("world", "r")));
    expect(target.read("sum")).toEqual(ok(3));
    const before = target.counts;
    left.set(10);
    target.changeSignals();
    expect(target.read("sum")).toEqual(ok(12));
    expect(target.counts.evaluations - before.evaluations).toBe(2);
    expect(target.counts.reuses - before.reuses).toBe(1);
  });

  it("[SCHED.ADAPTER] a demand inside a computed of the host adds no read to it", () => {
    const signals = versionedSignals();
    const target = pushPullSchedule(STD_MACHINE, { signals });
    target.set("p", num(1));
    let runs = 0;
    const outer = signals.computed(() => {
      runs += 1;
      return target.read("p");
    });
    expect(outer.get()).toEqual(ok(1));
    target.set("p", num(2));
    target.read("p");
    expect(outer.get()).toEqual(ok(1));
    expect(runs).toBe(1);
  });
});

describe("the library of signals of the kernel", () => {
  it("[SCHED.ADAPTER] a computed runs again only after a change of a value that it read", () => {
    const { signal, computed, untracked } = versionedSignals();
    const test = signal(true);
    const left = signal(1);
    const right = signal(2);
    const hidden = signal(5);
    let runs = 0;
    const chosen = computed(() => {
      runs += 1;
      return { value: (test.get() ? left.get() : right.get()) + untracked(() => hidden.get()) };
    });
    const twice = computed(() => chosen.get().value * 2);
    expect(twice.get()).toBe(12);
    right.set(20);
    hidden.set(6);
    left.set(1);
    expect(twice.get()).toBe(12);
    expect(runs).toBe(1);
    test.set(false);
    expect(twice.get()).toBe(52);
    expect(runs).toBe(2);
    expect(chosen.get()).toBe(chosen.get());
  });

  it("[SCHED.ADAPTER] a computed that throws keeps nothing, and its next read runs it again", () => {
    const { computed } = versionedSignals();
    let fails = true;
    const value = computed(() => {
      if (fails) throw new Error("once");
      return 1;
    });
    expect(() => value.get()).toThrow("once");
    fails = false;
    expect(value.get()).toBe(1);
  });
});

describe("the telemetry of a reactive schedule", () => {
  let end: (() => void) | undefined;
  afterEach(() => {
    end?.();
    end = undefined;
  });

  it("[SCHED.TELEMETRY] a demand with work gives a span and a point, and a clean demand gives none", async () => {
    const telemetry = captureTelemetry();
    end = telemetry.register();
    const target: ReactiveSchedule = pushPullSchedule(STD_MACHINE);
    target.set("secret-name", add(41, 1));
    target.set("reader", ref("world", "secret-name"));
    target.read("reader");
    target.read("reader");
    const spans = await telemetry.spans();
    expect(spans.map((span) => span.name)).toEqual(["coeval.schedule.read"]);
    expect(spans[0]?.attributes).toEqual({
      [SCHEDULE_ATTRIBUTES.strategy]: "push-pull",
      [SCHEDULE_ATTRIBUTES.operation]: "read",
      [SCHEDULE_ATTRIBUTES.outcome]: "done",
      [SCHEDULE_ATTRIBUTES.evaluations]: 2,
      [SCHEDULE_ATTRIBUTES.reuses]: 0,
    });
    expect(JSON.stringify([spans[0]?.name, spans[0]?.attributes])).not.toContain("secret");
    const points = (await telemetry.metricPoints()).filter((point) => point.name === SCHEDULE_DURATION);
    expect(points).toHaveLength(1);
    expect(await telemetry.logRecords()).toEqual([]);
  });

  it("[SCHED.TELEMETRY] a thrown error of the library gives an error span and a log record, and the schedule then recovers", async () => {
    const telemetry = captureTelemetry();
    end = telemetry.register();
    const library = versionedSignals();
    let fails = true;
    const target = pushPullSchedule(STD_MACHINE, {
      signals: {
        ...library,
        computed: (code) => {
          const made = library.computed(code);
          return {
            get() {
              if (fails) throw new TypeError("broken");
              return made.get();
            },
          };
        },
      },
    });
    target.set("p", num(1));
    expect(() => target.read("p")).toThrow("broken");
    fails = false;
    expect(target.read("p")).toEqual(ok(1));
    const spans = await telemetry.spans();
    expect(spans.map((span) => span.attributes[SCHEDULE_ATTRIBUTES.outcome])).toEqual(["error", "done"]);
    const [record] = await telemetry.logRecords();
    expect(record).toMatchObject({ eventName: SCHEDULE_FAILURE_EVENT });
    expect(record?.attributes).toMatchObject({ "error.type": "TypeError" });
    expect(record?.spanContext?.spanId).toBe(spans[0]?.spanContext().spanId);
  });

  it("[SCHED.TELEMETRY] an evaluation that uses the whole stack gives a log record, and its result does not stay", async () => {
    const telemetry = captureTelemetry();
    end = telemetry.register();
    let deep = true;
    const down = (n: number): number => (n === 0 ? 0 : 1 + down(n - 1));
    const target = pushPullSchedule(STD_MACHINE, {
      context: context({ names: { data: { [THING]: true, label: "deep", deref: () => (deep ? down(10_000_000) : 7), toJson: () => 0 } satisfies HostThing } }),
    });
    target.set("p", ref("names", "data", "x"));
    target.set("q", num(1));
    expect(target.read("p")).toMatchObject({ ok: false, error: { code: "#DEPTH!" } });
    expect((await telemetry.logRecords()).map((record) => record.eventName)).toEqual([SCHEDULE_OVERFLOW_EVENT]);
    deep = false;
    target.set("q", num(2));
    expect(target.read("p")).toEqual(ok(7));
  });
});
