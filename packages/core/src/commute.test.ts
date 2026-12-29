import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Effect,
  type Json,
  type Kind,
  type Machine,
  type Runner,
  type StepSpec,
  type World,
  STD_CAPS,
  STD_MACHINE,
  STD_WORLD,
  context,
  dataEdges,
  effectConflicts,
  effectEdges,
  effectsCommute,
  isAllowedOrder,
  layers,
  run,
  stepsCommute,
  stepsOf,
} from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

const num = (value: number): Json => ({ type: "number", value });
const name = (...path: Json[]): Json => ({ type: "ref", value: ["names", ...path] });
const write = (key: string, value: Json = num(1)): { type: string; value: Json } => ({ type: "write", value: { key, value } });
const log = (value: Json): { type: string; value: Json } => ({ type: "log", value: [value] });
const seq = (...value: Json[]): Json => ({ type: "seq", value });

/** This function gives the standard machine with more kinds, or with other contracts. */
const withKinds = (kinds: Readonly<Record<string, Kind | World["kinds"][string]>>, runners: Readonly<Record<string, Runner>> = {}): Machine => ({
  ...STD_MACHINE,
  world: { ...STD_WORLD, kinds: { ...STD_WORLD.kinds, ...kinds } },
  runners: { ...STD_MACHINE.runners, ...runners },
});

const use = (key: string): { kind: readonly string[]; value: Json } => ({ kind: ["write"], value: write(key).value });

describe("effects that commute", () => {
  it("[EFFECT.COMMUTE] two writes to different keys commute, and one declaration serves both directions", () => {
    expect(effectsCommute(STD_WORLD, use("a"), use("b"))).toBe(true);
    expect(effectsCommute(STD_WORLD, use("a"), use("a"))).toBe(false);
    const line = { kind: ["log"], value: ["x"] };
    expect(effectsCommute(STD_WORLD, use("a"), line)).toBe(false);
    expect(effectsCommute(STD_WORLD, line, line)).toBe(false);
    const { world } = withKinds({ write: { ...(STD_WORLD.kinds["write"] as Kind), commutes: [{ with: "log" }] } });
    expect(effectsCommute(world, use("a"), line)).toBe(true);
    expect(effectsCommute(world, line, use("a"))).toBe(true);
    expect(effectsCommute(world, use("a"), use("b"))).toBe(false);
  });

  it("[EFFECT.COMMUTE] an unknown thing keeps the order: no value, no plain data, another type of the key, and an unknown kind", () => {
    expect(effectsCommute(STD_WORLD, use("a"), { kind: ["write"] })).toBe(false);
    expect(effectsCommute(STD_WORLD, use("a"), { kind: ["write"], value: { key: name("k"), value: num(1) } })).toBe(false);
    expect(effectsCommute(STD_WORLD, use("1"), { kind: ["write"], value: { key: 1, value: num(1) } })).toBe(false);
    expect(effectsCommute(STD_WORLD, use("a"), { kind: ["none"] })).toBe(false);
    // A part is a document, also when its value is a bare number. Its result is not known.
    const { world } = withKinds({ put: { verbs: { eval: "effect.write" }, parts: { shape: "record", fields: ["key"], of: "text" }, effects: ["put"], commutes: [{ with: "put", apart: ["key"] }] } });
    expect(effectsCommute(world, { kind: ["put"], value: { key: "a" } }, { kind: ["put"], value: { key: "b" } })).toBe(false);
  });

  it("[EFFECT.COMMUTE] a rule covers each kind under its keys, and a namespace gives its fallback kind", () => {
    const { world } = withKinds({ db: { kinds: {}, fallback: { verbs: { eval: "effect.write" }, commutes: [{ with: ["mail"] }] } }, mail: { kinds: {}, fallback: { verbs: { eval: "effect.write" } } } });
    expect(effectsCommute(world, { kind: ["db", "read"] }, { kind: ["mail", "send"] })).toBe(true);
    expect(effectsCommute(world, { kind: ["mail", "send"] }, { kind: ["db", "read"] })).toBe(true);
    expect(effectsCommute(world, { kind: ["mail", "send"] }, { kind: ["mail", "send"] })).toBe(false);
  });
});

const effectStep = (id: string, key?: string): StepSpec => ({ id, reads: [], effect: true, ...(key === undefined ? {} : { effects: [use(key)] }) });

describe("the order of steps that commute", () => {
  const commutes = stepsCommute(STD_WORLD);

  it("[ORDER.COMMUTE] steps that commute get no edge, and each other pair keeps its order, also with steps between them", () => {
    const steps = [effectStep("a", "x"), effectStep("b", "y"), effectStep("c", "x"), effectStep("d", "x")];
    expect(effectEdges(steps, commutes)).toEqual([["a", "c"], ["c", "d"]]);
    expect(layers(steps, commutes)).toEqual([["a", "b"], ["c"], ["d"]]);
    expect(isAllowedOrder(steps, ["a", "c", "d", "b"], commutes)).toBe(true);
    expect(isAllowedOrder(steps, ["c", "a", "b", "d"], commutes)).toBe(false);
    expect(isAllowedOrder(steps, ["a", "c", "d", "b"])).toBe(false);
  });

  it("[ORDER.COMMUTE] a step with an unknown effect keeps its place", () => {
    const steps = [effectStep("a", "x"), effectStep("b"), effectStep("c", "y")];
    expect(effectEdges(steps, commutes)).toEqual([["a", "b"], ["b", "c"]]);
  });

  it("[ORDER.COMMUTE] the edges order exactly the pairs that do not commute, and a relation that is always false gives the written order", async () => {
    const step = fc.record({ effect: fc.boolean(), key: fc.constantFrom("x", "y", "z", undefined) });
    await fc.assert(
      fc.property(fc.array(step, { maxLength: 9 }), (list) => {
        const steps = list.map(({ effect, key }, index): StepSpec => (effect ? effectStep(`s${index}`, key) : { id: `s${index}`, reads: [], effect }));
        expect(effectEdges(steps, () => false)).toEqual(effectEdges(steps));
        const reach = (edges: readonly (readonly [string, string])[], from: string): Set<string> => {
          const out = new Set<string>();
          const work = [from];
          for (let at = work.pop(); at !== undefined; at = work.pop()) for (const [a, b] of edges) if (a === at && !out.has(b)) work.push(b), out.add(b);
          return out;
        };
        const all: [string, string][] = [];
        steps.forEach((a, i) => steps.slice(i + 1).forEach((b) => a.effect && b.effect && !commutes(a, b) && all.push([a.id, b.id])));
        const edges = effectEdges(steps, commutes);
        for (const { id } of steps) expect(reach(edges, id)).toEqual(reach(all, id));
        // No edge follows from the other edges.
        for (const edge of edges) expect(reach(edges.filter((other) => other !== edge), edge[0]).has(edge[1])).toBe(false);
      }),
      { seed: seedAt(7_400_001), numRuns: scaled(300) },
    );
  });
});

describe("the steps of a document", () => {
  it("[ORDER.STEPS] a sequence gives its steps, with the steps that each one reads and the effects of each one", () => {
    const steps = stepsOf(STD_MACHINE, seq({ ...write("a"), name: "x" } as Json, num(2), log({ type: "add", value: [name("x"), name("last")] }), log(name("host"))));
    expect(steps.map(({ id, reads, effect }) => [id, reads, effect])).toEqual([["0", [], true], ["1", [], false], ["2", ["0", "1"], true], ["3", [], true]]);
    expect(steps[0]?.effects).toEqual([{ kind: ["write"], value: write("a").value }]);
    expect(steps[1]?.effects).toEqual([]);
  });

  it("[ORDER.STEPS] a name gives the last step with that name, and a read of all the names gives each earlier step", () => {
    const steps = stepsOf(STD_MACHINE, seq({ ...(num(1) as object), name: "x" } as Json, { ...(num(2) as object), name: "x" } as Json, num(3), log(name("x")), log(name())));
    expect(steps[3]?.reads).toEqual(["1"]);
    expect(steps[4]?.reads).toEqual(["0", "1", "2", "3"]);
  });

  it("[ORDER.STEPS] a step that no contract describes reads each earlier step and has an unknown effect", () => {
    const machine = withKinds({ odd: { verbs: { eval: "data.number" } }, clock: { verbs: { eval: "data.number" }, pure: true, volatile: true } });
    for (const doc of [{ type: "none", value: 1 }, { type: "odd", value: 1 }, { type: "clock", value: 1 }, { type: "number", value: 1, own: { eval: "mine" } }] as Json[]) {
      const steps = stepsOf(machine, seq(write("a"), num(1), doc, write("b")));
      expect(steps[2]).toEqual({ id: "2", reads: ["0", "1"], effect: true });
      expect(effectEdges(steps, stepsCommute(machine.world))).toEqual([["0", "2"], ["2", "3"]]);
    }
  });

  it("[ORDER.STEPS] an effect that the document removes is no effect of a step, and a bad document has no steps", () => {
    const quiet = { type: "pure", value: [write("a")] };
    expect(stepsOf(STD_MACHINE, seq(quiet))[0]).toMatchObject({ effect: false, effects: [] });
    expect(stepsOf(STD_MACHINE, seq(write("a"), log(num(1))), { caps: ["log"] }).map((step) => step.effect)).toEqual([false, true]);
    expect(stepsOf(STD_MACHINE, 5)).toEqual([]);
    expect(stepsOf(STD_MACHINE, { type: "seq", value: 5 })).toEqual([]);
  });

  /** The state of a host: a store and a log. */
  interface Host {
    readonly store: Record<string, unknown>;
    readonly lines: unknown[];
    readonly results: Record<string, unknown>;
  }

  /** This function runs the steps of a sequence, group by group. The steps of one group run at the same time, and `delay` moves their effects. */
  async function runGroups(machine: Machine, parts: readonly Json[], groups: readonly (readonly string[])[], delay: (id: string) => number): Promise<Host> {
    const host: Host = { store: {}, lines: [], results: {} };
    for (const group of groups) {
      const known = { ...host.results };
      await Promise.all(
        group.map(async (id) => {
          const names: Record<string, unknown> = {};
          // A step sees the results of the steps before it in the written order. A step that did not run yet gives no name.
          for (let at = 0; at < Number(id); at += 1) {
            delete names["last"];
            if (!Object.hasOwn(known, String(at))) continue;
            names["last"] = known[String(at)];
            names[`n${at}`] = known[String(at)];
          }
          const perform = async (effect: Effect): Promise<unknown> => {
            for (let tick = delay(id); tick > 0; tick -= 1) await Promise.resolve();
            if (effect.kind === "log") host.lines.push(effect.payload);
            else {
              const { key, value } = effect.payload as { key: string; value: unknown };
              host.store[key] = value;
            }
            return effect.kind === "log" ? "logged" : "stored";
          };
          const { result } = await run(machine, parts[Number(id)], context({ names, caps: STD_CAPS }), { perform });
          host.results[id] = result.ok ? result.value : result.error.code;
        }),
      );
    }
    return host;
  }

  const part = fc.oneof(
    fc.record({ kind: fc.constant("write" as const), key: fc.constantFrom("x", "y", "z"), read: fc.option(fc.nat({ max: 8 })) }),
    fc.record({ kind: fc.constant("log" as const), key: fc.constant(""), read: fc.option(fc.nat({ max: 8 })) }),
    fc.record({ kind: fc.constant("value" as const), key: fc.constant(""), read: fc.option(fc.nat({ max: 8 })) }),
  );
  const documents = fc.array(part, { minLength: 2, maxLength: 7 }).map((list) =>
    list.map(({ kind, key, read }, index): Json => {
      const from = read === null || index === 0 ? undefined : read % (index + 1);
      const value: Json = from === undefined ? num(index) : from === index ? name("last") : name(`n${from}`);
      const doc = kind === "write" ? write(key, value) : kind === "log" ? log(value) : { type: "list", value: [value] };
      return { ...doc, name: `n${index}` } as Json;
    }),
  );

  /** This function examines documents: a random permitted order, and the layers at the same time, against the written order. */
  async function examine(machine: Machine, numRuns: number): Promise<{ readonly failure: string | undefined; readonly moved: number }> {
    const commutes = stepsCommute(machine.world);
    let moved = 0;
    // The caller examines the failure, because a world with a wrong declaration must fail
    try {
      await fc.assert(
        fc.property(documents, fc.array(fc.nat(), { minLength: 7, maxLength: 7 }), async (parts, picks) => {
          const steps = stepsOf(machine, seq(...parts));
          const ids = steps.map((step) => step.id);
          const written = await runGroups(machine, parts, ids.map((id) => [id]), () => 0);
          const edges = [...dataEdges(steps), ...effectEdges(steps, commutes)];
          const order: string[] = [];
          while (order.length < ids.length) {
            const free = ids.filter((id) => !order.includes(id) && edges.every(([before, after]) => after !== id || order.includes(before)));
            order.push(free[(picks[order.length] as number) % free.length] as string);
          }
          if (!isAllowedOrder(steps, order, commutes)) return false;
          if (!isAllowedOrder(steps, order)) moved += 1;
          const other = await runGroups(machine, parts, order.map((id) => [id]), () => 0);
          const together = await runGroups(machine, parts, layers(steps, commutes), (id) => (picks[Number(id)] as number) % 4);
          for (const host of [other, together]) if (JSON.stringify([host.lines, sorted(host.store), sorted(host.results)]) !== JSON.stringify([written.lines, sorted(written.store), sorted(written.results)])) return false;
          return true;
        }),
        { seed: seedAt(7_400_101), numRuns },
      );
    } catch (error) {
      return { failure: String(error), moved };
    }
    return { failure: undefined, moved };
  }
  const sorted = (record: Readonly<Record<string, unknown>>): unknown => Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));

  it("[ORDER.COMMUTE] each permitted order, and the steps of each layer at the same time, give the store, the log and the results of the written order", async () => {
    const { failure, moved } = await examine(STD_MACHINE, scaled(1000));
    expect(failure).toBeUndefined();
    // The declarations permit more than the written order of the effects.
    expect(moved).toBeGreaterThan(50);
  });

  it("[ORDER.COMMUTE] the property finds a wrong declaration", async () => {
    const wrong = withKinds({ write: { ...(STD_WORLD.kinds["write"] as Kind), commutes: [{ with: "write" }] } });
    expect((await examine(wrong, 300)).failure).toMatch(/Property failed after \d+ tests/);
  });
});

describe("effects at the same time", () => {
  const all: Runner = function* ({ parts, all: together }) {
    const results = yield* together(parts);
    return results.find((result) => !result.ok) ?? { ok: true, value: null };
  };
  const machine = withKinds(
    {
      all: { verbs: { eval: "control.all" }, parts: { shape: "list" }, pure: true, parallel: [{}] },
      first: { verbs: { eval: "control.all" }, parts: { shape: "list" }, pure: true, parallel: [{ after: 1 }] },
    },
    { "control.all": all },
  );
  const both = (...value: Json[]): Json => ({ type: "all", value });

  it("[EFFECT.CONFLICT] two parallel parts whose effects do not commute give one conflict with their places", () => {
    const doc = seq(num(1), both(write("a"), num(2), seq(write("b"), write("a"))));
    expect(effectConflicts(machine, doc)).toEqual([
      {
        place: [1],
        at: ["value", 1],
        parts: [[0], [2]],
        effects: ["write", "write"],
        reason: "The parts 0 and 2 run at the same time, and no contract declares that their effects write and write commute here.",
      },
    ]);
    expect(effectConflicts(machine, both(write("a"), write("b"), num(1)))).toEqual([]);
    expect(effectConflicts(machine, seq(write("a"), write("a")))).toEqual([]);
  });

  it("[EFFECT.CONFLICT] only the parts of the field parallel conflict, and a removed effect conflicts with nothing", () => {
    const first = (...value: Json[]): Json => ({ type: "first", value });
    expect(effectConflicts(machine, first(log(num(1)), log(num(2))))).toEqual([]);
    expect(effectConflicts(machine, first(num(1), log(num(1)), log(num(2))))).toHaveLength(1);
    expect(effectConflicts(machine, { type: "pure", value: [both(log(num(1)), log(num(2)))] })).toEqual([]);
    expect(effectConflicts(machine, both(log(num(1)), log(num(2))), { caps: ["write"] })).toEqual([]);
  });

  it("[EFFECT.CONFLICT] an effect that a handler around the parts answers commutes with nothing", () => {
    const handled = (op: string): Json => ({ type: "handle", value: { with: [{ op, do: num(0) }], body: both(write("a"), write("b")) } });
    expect(effectConflicts(machine, handled("write"))).toHaveLength(1);
    expect(effectConflicts(machine, handled("log"))).toEqual([]);
    const inside: Json = { type: "handle", value: { with: [{ op: "log", do: num(0) }], body: log(num(1)) } };
    expect(effectConflicts(machine, both(inside, inside))).toEqual([]);
  });
});
