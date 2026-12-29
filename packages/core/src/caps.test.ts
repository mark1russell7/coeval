import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type Cap,
  type CapsRule,
  type Definitions,
  type EvalInput,
  type Json,
  type Kind,
  type Machine,
  type RunPart,
  type Runner,
  type World,
  STD_MACHINE,
  agreeRun,
  capKeys,
  capOf,
  check,
  conforms,
  context,
  fail,
  formulaDefinitions,
  formulaMachine,
  intersectCaps,
  lookupKind,
  ok,
  permits,
  prepare,
  reference,
  stepLadder,
  stepOf,
  stepper,
} from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/* The functions that the tiers share: the meet of two lists, the parts with `handled`, the keys and the steps. */

const CAPS: readonly Cap[] = ["log", "log.a", ["log"], ["log", "a"], "write", "write.disk", "write.disk.b", ["fs", "read.json"], "fs"];
const caps = fc.array(fc.constantFrom(...CAPS), { maxLength: 5 });
const PROFILE = {};
const base = formulaMachine(PROFILE);

/** A machine of the formula kit with kinds of one part. The rules and the contexts change the capabilities of the part. */
function machineOf(kinds: Readonly<Record<string, { readonly rules?: readonly CapsRule[]; readonly give?: readonly Cap[] }>>): Machine {
  const world = Object.fromEntries(Object.entries(kinds).map(([name, { rules }]) => [name, { verbs: { eval: name }, parts: { shape: "term" }, ...(rules === undefined ? {} : { caps: rules }) } as Kind]));
  const evaluators = Object.fromEntries(
    Object.entries(kinds).map(([name, { give }]) => [name, ({ parts, context: ctx }: EvalInput) => parts[0]?.evaluate(give === undefined ? ctx : { ...ctx, caps: give }) ?? ok(null)]),
  );
  return { ...base, world: { ...base.world, kinds: { ...base.world.kinds, ...world } }, evaluators: { ...base.evaluators, ...evaluators } };
}

describe("the meet of two lists of capabilities", () => {
  it("[CAP.KEYS] capOf gives the keys back: a text with dots, or the list of the keys when a key holds a dot", async () => {
    expect(capOf(["fs", "read"])).toBe("fs.read");
    expect(capOf(["fs", "read.json"])).toEqual(["fs", "read.json"]);
    expect(capOf([])).toEqual([]);
    await fc.assert(
      fc.property(fc.array(fc.oneof(fc.string({ unit: fc.constantFrom("a", "b", ".") }), fc.nat(3))), (keys) => {
        expect(capKeys(capOf(keys))).toEqual(keys.map(String));
      }),
      { numRuns: scaled(100), seed: seedAt(305) },
    );
  });

  it("[CAP.MEET] permits an effect when both lists permit it, and has one canonical form", async () => {
    await fc.assert(
      fc.property(caps, caps, (a, b) => {
        const meet = intersectCaps(a, b);
        for (const kind of [...CAPS, "log.a.deep", "other"]) expect(permits(meet, kind)).toBe(permits(a, kind) && permits(b, kind));
        if (a.every((cap) => permits(b, cap))) {
          expect(meet).toBe(a);
        } else if (b.every((cap) => permits(a, cap))) {
          expect(meet).toBe(b);
        } else {
          // The definition: the capabilities that both permit, without a finer one and without a second equal one.
          const all = [...b, ...a].filter((cap) => permits(a, cap) && permits(b, cap));
          expect(meet).toEqual(all.filter((cap, at) => !all.some((other, index) => index !== at && permits([other], cap) && (!permits([cap], other) || index < at))));
        }
      }),
      { numRuns: scaled(100), seed: seedAt(315) },
    );
  });

  it("[CAP.MEET] a read of the root caps under each kind of rule gives one list in the plan, the reference and the stepper", async () => {
    const rule: fc.Arbitrary<CapsRule> = fc.oneof(
      fc.constant<CapsRule>({ rule: "same" }),
      fc.constant<CapsRule>({ rule: "mask" }),
      fc.constant<CapsRule>({ rule: "mask", in: [["other"]] }),
      fc.record({ rule: fc.constant("only" as const), caps }),
      fc.constant<CapsRule>({ rule: "grant", from: ["op"] }),
    );
    const layer = fc.oneof(fc.record({ rules: fc.array(rule, { maxLength: 3 }) }), fc.record({ give: caps }));
    let changed = 0;
    await fc.assert(
      fc.property(caps, fc.array(layer, { minLength: 1, maxLength: 4 }), (root, layers) => {
        const machine = machineOf(Object.fromEntries(layers.map((each, index) => [`k${index}`, each])));
        const doc = layers.reduceRight<Json>((inner, _, index) => ({ type: `k${index}`, value: inner }), { type: "ref", value: ["caps"] });
        const at = context({ caps: root });
        const plan = prepare(machine, doc).evaluate(at);
        expect(plan.ok).toBe(true);
        if (plan.ok && JSON.stringify(plan.value) !== JSON.stringify(root)) changed += 1;
        const definitions: Definitions = formulaDefinitions(PROFILE);
        expect(reference(machine, doc, at, { definitions })).toEqual(plan);
        expect(stepper(machine, doc, at, { profile: PROFILE, definitions })).toEqual(plan);
      }),
      { numRuns: scaled(100), seed: seedAt(325) },
    );
    expect(changed).toBeGreaterThan(10);
  });
});

describe("the parts that a runner can evaluate under clauses", () => {
  const handleKind = STD_MACHINE.world.kinds["handle"] as Kind;
  const log = (value: Json): Json => ({ type: "log", value: [value] });
  const num = (value: number): Json => ({ type: "number", value });

  function withKinds(kinds: Record<string, Kind>, runners: Record<string, Runner> = {}): Machine {
    return { ...STD_MACHINE, world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, ...kinds } }, runners: { ...STD_MACHINE.runners, ...runners } };
  }

  /** The value or the code of a run, on which the plan and the reference agree, and the effects of the host. */
  async function both(machine: Machine, doc: Json, list: readonly Cap[] = []): Promise<readonly [unknown, readonly unknown[]]> {
    const host: unknown[] = [];
    const agreed = await agreeRun(machine, doc, context({ caps: list }), { strict: true, perform: (effect) => (host.push(effect.kind), effect.payload) });
    if (!agreed.ok) throw new Error(`The tier ${agreed.tier} disagrees: ${agreed.reason}`);
    return [agreed.result.ok ? agreed.result.value : agreed.result.error.code, host];
  }

  it("[HANDLE.PART] only a part that a rule grant covers has handled, in the plan, the reference and conforms", async () => {
    const seen: Runner = function* ({ parts }) {
      return ok(parts.map((part) => [part.key, part.handled !== undefined]));
    };
    const parts = { shape: "record", fields: { ops: { shape: "none" }, body: { shape: "term" }, rest: { shape: "term" } } } as const;
    const machine = withKinds(
      {
        some: { verbs: { eval: "test.seen" }, parts, caps: [{ rule: "grant", from: ["ops"], in: [["body"]] }] },
        none: { verbs: { eval: "test.seen" }, parts, caps: [{ rule: "only", caps: ["log"] }] },
      },
      { "test.seen": seen },
    );
    const value = { ops: "log", body: num(1), rest: num(2) };
    expect((await both(machine, { type: "some", value }))[0]).toEqual([["body", true], ["rest", false]]);
    expect((await both(machine, { type: "none", value }))[0]).toEqual([["body", false], ["rest", false]]);
    // A runner that calls handled only for the part of the rule conforms, thus the probe gives the same parts.
    const calls: Runner = function* ({ parts: all }) {
      for (const part of all) {
        if ((part.handled !== undefined) !== (part.key === "body")) return fail("#VALUE!", "Another part has handled.");
        const result = yield* part.handled?.([]) ?? part.evaluate();
        if (!result.ok) return result;
      }
      return ok(null);
    };
    const strict = withKinds({ some: { verbs: { eval: "test.calls" }, parts, caps: [{ rule: "grant", from: ["ops"], in: [["body"]] }] } }, { "test.calls": calls });
    expect(conforms(strict, "test.calls").map((finding) => finding.obligation)).toEqual([]);
  });

  it("[HANDLE.PART] the code of handle under a kind without a grant gives one #VALUE! in each tier", async () => {
    const { caps: _rules, ...bare } = handleKind;
    const machine = withKinds({ bare });
    const doc: Json = { type: "bare", value: { with: [{ op: "log", do: num(1) }], body: log(num(2)) } };
    expect(await both(machine, doc, ["log"])).toEqual(["#VALUE!", []]);
    expect(prepare(machine, doc).evaluate(context())).toMatchObject({ ok: false, error: { reason: "The kind of handle needs a rule grant for its body." } });
  });

  it("[CAP.GRANT] a clause for a kind that the document does not name permits no effect, as in the check", async () => {
    // The runner answers log, and the document names another kind at the path of the rule.
    const secret: Runner = function* ({ parts }) {
      return yield* ((parts[0] as RunPart).handled as NonNullable<RunPart["handled"]>)([{ op: "log", answer: function* () { return ok("answered"); } }]);
    };
    const kind: Kind = { verbs: { eval: "test.secret" }, parts: { shape: "record", fields: { ops: { shape: "none" }, body: { shape: "term" } } }, caps: [{ rule: "grant", from: ["ops", "*"], in: [["body"]] }] };
    const machine = withKinds({ secret: kind }, { "test.secret": secret });
    const doc = (...ops: Json[]): Json => ({ type: "secret", value: { ops, body: log(num(2)) } });
    const refused = (value: Json): boolean => check(machine, value, { caps: [] }).some((issue) => issue.code === "#CAP!");
    for (const [ops, result] of [[["write"], "#CAP!"], [[], "#CAP!"], [["log.a"], "#CAP!"], [["log"], "answered"], [[["log"]], "answered"], [[[]], "answered"]] as const) {
      expect(await both(machine, doc(...(ops as readonly Json[]))), JSON.stringify(ops)).toEqual([result, []]);
      expect(refused(doc(...(ops as readonly Json[]))), JSON.stringify(ops)).toBe(result === "#CAP!");
    }
  });
});

describe("the keys and the steps", () => {
  it("[WORLD.NO-KIND] an alias with a target that is not a list of keys reaches no kind, in the lookup, the plan, the reference and the stepper", () => {
    const target = (key: Json): World => ({ ...base.world, kinds: { ...base.world.kinds, ops: { kinds: { "-1": base.world.kinds["lit"] as Kind, "1.5": base.world.kinds["lit"] as Kind, "1": base.world.kinds["lit"] as Kind } }, a: { type: "ref", value: ["world", "ops", key] } } });
    for (const key of [-1, 1.5, Number.NaN]) {
      const world = target(key);
      expect(lookupKind(world, "a"), String(key)).toEqual({ ok: false, reason: "not-a-kind", path: ["a"] });
      const machine: Machine = { ...base, world };
      const doc: Json = { type: "a", value: 3 };
      const plan = prepare(machine, doc).evaluate(context());
      expect(plan).toMatchObject({ ok: false, error: { code: "#KIND?" } });
      expect(reference(machine, doc, context(), { definitions: formulaDefinitions(PROFILE) })).toEqual(plan);
      expect(stepper(machine, doc, context(), { profile: PROFILE })).toEqual(plan);
    }
    expect(lookupKind(target(1), "a")).toMatchObject({ ok: true });
  });

  it("[STEPS.LOWEST] a misspelt step of a ladder throws, and does not pass as the lowest step", () => {
    const walk = { construct: (node: string) => node, children: () => [] };
    const good = stepLadder(["A", "B"], { fix: "B", lit: "A" });
    // A host that reads its ladder from data makes it without stepLadder.
    const misspelt = { steps: good.steps, constructs: { fix: "b", lit: "A" } } as never as typeof good;
    expect(stepOf(good, walk, "fix").step).toBe("B");
    expect(() => stepOf(misspelt, walk, "fix")).toThrow(new TypeError('"b" is not a step of the ladder. The steps are A, B'));
    expect(stepOf(misspelt, walk, "lit")).toEqual({ step: "A" });
  });
});
