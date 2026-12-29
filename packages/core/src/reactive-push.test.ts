import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type HostThing, type Json, type Result, type ScheduleEngine, type ScheduleEngineStart, STD_MACHINE, THING, type Machine, context, heights, ok, schedule } from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";
import { AGREE_PARTS, add, agreePart, evaluationLog, ifDoc, num, optionsOf, probe, ref } from "./reactive.test-support.ts";
import { type PushSchedule, SCHEDULE_ATTRIBUTES, SCHEDULE_DURATION, SCHEDULE_FAILURE_EVENT, pushSchedule, versionedSignals } from "./reactive.ts";

/** An engine that flushes after each change. An observed node answers with the last result of its listener. */
function pushEngine(observes: (id: string) => boolean): (machine: Machine, start: ScheduleEngineStart) => ScheduleEngine {
  return (machine, start) => {
    const target = pushSchedule(machine, optionsOf(start));
    const told = new Map<string, Result>();
    const observed = new Set<string>();
    return {
      set(id, doc) {
        target.set(id, doc);
        if (observes(id) && !observed.has(id)) {
          observed.add(id);
          target.observe(id, (result) => told.set(id, result));
        }
        target.flush();
      },
      remove(id) {
        target.remove(id);
        target.flush();
      },
      changeData(given) {
        target.changeData(given);
        target.flush();
      },
      changeMachine(next) {
        target.changeMachine(next);
        target.flush();
      },
      read: (id) => (observed.has(id) ? (told.get(id) as Result) : target.read(id)),
    };
  };
}

/** This function observes nodes and records each result that a listener gets. */
function watch(target: PushSchedule, ...ids: readonly string[]): { readonly id: string; readonly result: Result }[] {
  const told: { readonly id: string; readonly result: Result }[] = [];
  for (const id of ids) target.observe(id, (result, name) => told.push({ id: name, result }));
  return told;
}

describe("the push schedule by height", () => {
  const totals = { compared: 0, cycles: 0, runs: 0, parts: 0 };
  for (let part = 0; part < AGREE_PARTS; part += 1) {
    // The first half of the parts observes each node. The other parts observe two nodes, and they demand the rest.
    const observes = part < AGREE_PARTS / 2 ? (): boolean => true : (id: string): boolean => id === "p" || id === "r";
    it(`[SCHED.PUSH-HEIGHT] agreeSchedule finds no stale answer in the results of the listeners, part ${part + 1} of ${AGREE_PARTS}`, () => {
      const counts = agreePart(pushEngine(observes), part, 7_200_007);
      totals.compared += counts.compared;
      totals.cycles += counts.cycles;
      totals.runs += counts.runs;
      totals.parts += 1;
    });
  }

  it("[SCHED.PUSH-HEIGHT] the parts of the agreement compare more than 1000 answers, with more than 50 cycles and 50 runs", () => {
    expect(totals.parts).toBe(AGREE_PARTS);
    expect(totals.compared).toBeGreaterThan(1000);
    expect(totals.cycles).toBeGreaterThan(50);
    expect(totals.runs).toBeGreaterThan(50);
  });

  it("[SCHED.PUSH-HEIGHT] the changed nodes evaluate from the lowest height up, each one time, and an equal result stops there", () => {
    const { log, selfOf } = evaluationLog();
    const target = pushSchedule(STD_MACHINE, { selfOf });
    // The host adds the highest node first, thus only the heights give the right order.
    target.set("top", probe(ref("world", "a"), ref("world", "mid")));
    target.set("mid", probe(ref("world", "low"), 1));
    target.set("low", probe(ref("world", "a"), 1));
    target.set("a", probe(1));
    target.set("other", probe(9));
    const told = watch(target, "top");
    expect(target.flush()).toEqual(["top"]);
    expect(log).toEqual(["a", "low", "mid", "top"]);
    expect(told).toEqual([{ id: "top", result: ok(4) }]);
    log.length = 0;
    target.set("a", probe(2));
    target.set("a", probe(3));
    expect(target.flush()).toEqual(["top"]);
    expect(log).toEqual(["a", "low", "mid", "top"]);
    expect(told.at(-1)?.result).toEqual(ok(8));
    log.length = 0;
    target.set("a", probe(1, 2));
    expect(target.flush()).toEqual([]);
    expect(log).toEqual(["a"]);
    expect(target.flush()).toEqual([]);
    // Nobody observes the node, thus only a read evaluates it.
    expect(target.read("other")).toEqual(ok(9));
    expect(log).toEqual(["a", "other"]);
  });

  it("[SCHED.PUSH-HEIGHT] each flush of a random graph evaluates each node at most one time, in the order of the heights", async () => {
    const ids = ["a", "b", "c", "d", "e", "f"];
    const edit = fc.record({ id: fc.integer({ min: 0, max: 5 }), base: fc.integer({ min: 0, max: 2 }), reads: fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 3 }) });
    await fc.assert(
      fc.property(fc.array(fc.array(edit, { minLength: 1, maxLength: 3 }), { maxLength: 12 }), fc.shuffledSubarray(ids, { minLength: 1 }), fc.shuffledSubarray(ids, { minLength: 6 }), (batches, observed, entry) => {
        const { log, selfOf } = evaluationLog();
        const target = pushSchedule(STD_MACHINE, { selfOf });
        const reference = schedule(STD_MACHINE, { selfOf: () => ({ zero: 0 }) });
        for (const id of entry) for (const each of [target, reference]) each.set(id, probe(0));
        const last = new Map<string, Result>();
        for (const id of observed) target.observe(id, (result) => last.set(id, result));
        for (const batch of [[], ...batches]) {
          for (const { id, base, reads } of batch) {
            const doc = probe(base, ...reads.filter((to) => to < id).map((to) => ref("world", ids[to] as string)));
            for (const each of [target, reference]) each.set(ids[id] as string, doc);
          }
          log.length = 0;
          target.flush();
          expect(new Set(log).size).toBe(log.length);
          const levels = heights(target.graph());
          const order = log.map((id) => levels.get(id) as number);
          expect(order).toEqual([...order].sort((a, b) => a - b));
          for (const id of observed) expect(last.get(id)).toEqual(reference.read(id));
        }
      }),
      { seed: seedAt(7_200_101), numRuns: scaled(200) },
    );
  });

  it("[SCHED.PUSH-HEIGHT] a flush after a change of data keeps the order, and a lazy read demands its node", () => {
    const target = pushSchedule(STD_MACHINE, { context: context({ names: { x: 1 } }) });
    const positive: Json = { type: "greater", value: [ref("names", "x"), 0] };
    target.set("pick", ifDoc(positive, ref("world", "yes"), ref("world", "no")));
    target.set("yes", add(ref("names", "x"), 10));
    target.set("no", add(ref("names", "x"), 20));
    const told = watch(target, "pick");
    target.flush();
    const before = target.counts;
    target.changeData(context({ names: { x: -1 } }));
    target.flush();
    expect(told.map((each) => each.result)).toEqual([ok(11), ok(19)]);
    expect(target.counts.compiles - before.compiles).toBe(1);
    expect(target.counts.facts).toBe(before.facts);
  });
});

describe("the observers of the push schedule", () => {
  it("[SCHED.PUSH-OBSERVE] an observer gets the first result, each changed result, and #N/A for an absent node", () => {
    const target = pushSchedule(STD_MACHINE);
    const told = watch(target, "p");
    expect(target.flush()).toEqual(["p"]);
    target.set("p", num(1));
    target.flush();
    target.set("p", add(0, 1));
    target.flush();
    target.remove("p");
    target.flush();
    expect(told.map(({ result }) => (result.ok ? result.value : result.error.code))).toEqual(["#N/A", 1, "#N/A"]);
  });

  it("[SCHED.PUSH-OBSERVE] an ended observation gets nothing and needs no evaluation", () => {
    const { log, selfOf } = evaluationLog();
    const target = pushSchedule(STD_MACHINE, { selfOf });
    target.set("p", probe(1));
    const first: Result[] = [];
    const second: Result[] = [];
    const endFirst = target.observe("p", (result) => first.push(result));
    const endSecond = target.observe("p", (result) => second.push(result));
    target.flush();
    endFirst();
    endFirst();
    target.set("p", probe(2));
    target.flush();
    expect([first.length, second.length]).toEqual([1, 2]);
    endSecond();
    log.length = 0;
    target.set("p", probe(3));
    expect(target.flush()).toEqual([]);
    expect(log).toEqual([]);
  });

  it("[SCHED.PUSH-OBSERVE] a listener that changes the schedule and flushes gives no listener an old result", () => {
    const target = pushSchedule(STD_MACHINE);
    target.set("p", num(1));
    target.set("q", add(ref("world", "p"), 1));
    const seen: Result[] = [];
    target.observe("p", (result) => {
      if (result.ok && result.value === 1) {
        target.set("p", num(5));
        target.flush();
      }
    });
    target.observe("q", (result) => seen.push(result));
    target.flush();
    expect(seen).toEqual([ok(6)]);
  });

  it("[SCHED.PUSH-OBSERVE] a listener that throws stops no other listener, and the flush gives its error", () => {
    const target = pushSchedule(STD_MACHINE);
    target.set("p", num(1));
    target.observe("p", () => {
      throw new Error("a bad listener");
    });
    const told = watch(target, "p");
    expect(() => target.flush()).toThrow("a bad listener");
    expect(told).toHaveLength(1);
    expect(target.flush()).toEqual([]);
  });

  it("[SCHED.PUSH-OBSERVE] an evaluation cannot change or flush its schedule", () => {
    let target: PushSchedule | undefined;
    const acts: Readonly<Record<string, () => unknown>> = {
      set: () => target?.set("p", num(2)),
      remove: () => target?.remove("p"),
      flush: () => target?.flush(),
      data: () => target?.changeData(),
      signals: () => target?.changeSignals(),
      machine: () => target?.changeMachine(STD_MACHINE),
    };
    const host: HostThing = { [THING]: true, label: "host", deref: (key) => acts[String(key)]?.() ?? 0, toJson: () => 0 };
    target = pushSchedule(STD_MACHINE, { context: context({ names: { host } }) });
    target.set("p", num(1));
    for (const act of Object.keys(acts)) target.set(act, ref("names", "host", act));
    for (const act of Object.keys(acts)) {
      expect(target.read(act), act).toMatchObject({ ok: false, error: { code: "#CALC!", reason: "The evaluator ref.resolve threw: Error: An evaluation cannot change its schedule." } });
    }
    expect(target.read("p")).toEqual(ok(1));
  });
});

describe("the telemetry of the push schedule", () => {
  it("[SCHED.TELEMETRY] a flush with work gives one span and one point, and a failed flush leaves its work for the next one", async () => {
    const telemetry = captureTelemetry();
    const end = telemetry.register();
    try {
      const library = versionedSignals();
      let fails = false;
      const target = pushSchedule(STD_MACHINE, {
        signals: {
          ...library,
          computed: (code) =>
            library.computed(() => {
              if (fails) throw new TypeError("secret message");
              return code();
            }),
        },
      });
      target.set("p", num(1));
      target.set("q", add(ref("world", "p"), 1));
      const told = watch(target, "q");
      target.flush();
      target.flush();
      fails = true;
      target.set("p", num(2));
      expect(() => target.flush()).toThrow("secret message");
      fails = false;
      expect(target.flush()).toEqual(["q"]);
      expect(told.at(-1)?.result).toEqual(ok(3));
      const spans = await telemetry.spans();
      const strategy = { [SCHEDULE_ATTRIBUTES.strategy]: "push-height", [SCHEDULE_ATTRIBUTES.operation]: "flush" };
      expect(spans.map((span) => [span.name, span.attributes[SCHEDULE_ATTRIBUTES.outcome], span.attributes[SCHEDULE_ATTRIBUTES.evaluations]])).toEqual([
        ["coeval.schedule.flush", "done", 2],
        ["coeval.schedule.flush", "error", 0],
        ["coeval.schedule.flush", "done", 2],
      ]);
      const points = (await telemetry.metricPoints()).filter((point) => point.name === SCHEDULE_DURATION);
      expect(points.map((point) => point.attributes)).toEqual([
        { ...strategy, [SCHEDULE_ATTRIBUTES.outcome]: "done" },
        { ...strategy, [SCHEDULE_ATTRIBUTES.outcome]: "error", [SCHEDULE_ATTRIBUTES.error]: "TypeError" },
      ]);
      const records = await telemetry.logRecords();
      expect(records.map((record) => record.eventName)).toEqual([SCHEDULE_FAILURE_EVENT]);
      expect(JSON.stringify([records[0]?.body, records[0]?.attributes])).not.toContain("secret");
    } finally {
      end();
    }
  });
});
