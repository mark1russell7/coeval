import { describe, expect, it } from "vitest";
import {
  type Json,
  type Machine,
  type Perform,
  type Random,
  type RunInput,
  type Steps,
  type TypeRule,
  type ValueType,
  type World,
  boundariesOf,
  check,
  checkProcedure,
  checkWorld,
  evaluate,
  formulaMachine,
  ifRunner,
  makeContext,
  member,
  mergeMachines,
  random,
  run,
  typeCheck,
  typeText,
  STD_MACHINE,
  STD_RUNNERS,
} from "./index.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/*
 * The types of the run side (K29, D292). A procedure is a kind with the type of its input, the type of its result and
 * its effects. A sequence gives each step the types of the steps before it.
 */

const ISSUE: ValueType = { record: { id: "number", title: "text", labels: { list: "text" } }, closed: true };

/** A runner that gives its value, with the results of its parts, to the host. */
function* call({ kind, parts, fill, effect }: RunInput): Steps {
  const values: unknown[] = [];
  for (const part of parts) {
    const result = yield* part.evaluate();
    if (!result.ok) return result;
    values.push(result.value);
  }
  return yield* effect(kind, fill(values));
}

const PROCEDURES: World = {
  defaults: { view: "view.card" },
  kinds: {
    issue: {
      kinds: {
        get: {
          verbs: { eval: "host.call" },
          parts: { shape: "map" },
          side: "run",
          effects: ["issue.get"],
          input: { record: { id: "number" }, closed: true },
          result: ISSUE,
          summary: "It reads an issue.",
        },
        rename: {
          verbs: { eval: "host.call" },
          parts: { shape: "map" },
          side: "run",
          effects: ["issue.rename"],
          input: { record: { id: "number", title: "text", labels: { list: "text" } }, optional: ["labels"], closed: true },
          result: "bool",
          summary: "It changes the title of an issue.",
        },
      },
    },
  },
};

const machine: Machine = mergeMachines(STD_MACHINE, { world: PROCEDURES, evaluators: {}, runners: { "host.call": call } });

const num = (value: number): Json => ({ type: "number", value });
const text = (value: string): Json => ({ type: "text", value });
const ref = (...path: Json[]): Json => ({ type: "ref", value: path });
const get = (id: Json, name?: string): Json => ({ type: ["issue", "get"], ...(name === undefined ? {} : { name }), value: { id } });
const rename = (value: Json): Json => ({ type: ["issue", "rename"], value });
const seq = (...value: Json[]): Json => ({ type: "seq", value });
const issuesOf = (doc: Json, on: Machine = machine): readonly unknown[] => check(on, doc, { types: true }).map((issue) => [issue.code, issue.place, issue.reason]);
const typeOf = (doc: Json, on: Machine = machine): ValueType => typeCheck(on, doc).type;

describe("the type rule of a runner", () => {
  it("[TYPE.RUNNER] a runner gives the types of its rule, as a function and as an object, and it hides the rule of the evaluator", () => {
    const fixed = (type: ValueType): TypeRule => ({ synth: () => type });
    const kinds = { make: { verbs: { eval: "own.make" } } };
    const withRunner = (runner: NonNullable<Machine["runners"]>[string]): Machine => ({
      world: { kinds, defaults: {} },
      evaluators: { "own.make": { compile: () => () => ({ ok: true, value: 1 }), type: fixed("number") } },
      runners: { "own.make": runner },
    });
    const plain = function* (): Steps {
      return { ok: true, value: "a" };
    };
    const typed = Object.assign(function* (): Steps {
      return { ok: true, value: "a" };
    }, { type: fixed("text") });
    const compiled = { compileRun: () => plain, type: fixed("text") } as unknown as NonNullable<Machine["runners"]>[string];
    expect(typeOf({ type: "make", value: 0 }, withRunner(typed))).toBe("text");
    expect(typeOf({ type: "make", value: 0 }, withRunner(compiled))).toBe("text");
    // A runner without a rule gives `unknown`, also when an evaluator with a rule has the same name.
    expect(typeOf({ type: "make", value: 0 }, withRunner(plain))).toBe("unknown");
  });

  it("[TYPE.RUNNER] the standard kinds have the types of their results", () => {
    expect(typeOf({ type: "add", value: [1, 2] })).toBe("number");
    expect(typeOf({ type: "greater", value: [1, 2] })).toBe("bool");
    expect(typeOf({ type: ["tree", "quote"], value: { a: 1 } })).toEqual({ one: [{ a: 1 }] });
    expect(typeOf({ type: "list", value: [text("a"), num(1)] })).toEqual({ list: { one: ["a", 1] } });
    expect(typeOf({ type: "pure", value: [text("a")] })).toEqual({ one: ["a"] });
    expect(typeOf({ type: "if", value: { test: { type: "bool", value: true }, then: num(1) } })).toEqual({ union: [{ one: [1] }, "null"] });
    expect(typeOf({ type: "log", value: ["a"] })).toBe("unknown");
    expect(issuesOf({ type: "add", value: [1, text("a")] })).toEqual([["#TYPE!", [1], 'The part 2 of add has the type "a". It must have the type number.']]);
    expect(issuesOf({ type: "if", value: { test: num(1), then: num(1) } })).toEqual([["#TYPE!", ["test"], "The test of if has the type 1. It must have the type bool."]]);
  });

  it("[TYPE.RUNNER] ifRunner accepts each test without a type of its truth, and a bad type is an issue of checkWorld", () => {
    const on = (truthType?: ValueType): Machine => ({ ...STD_MACHINE, runners: { ...STD_RUNNERS, "control.if": ifRunner((value) => value === 1, truthType) } });
    const doc: Json = { type: "if", value: { test: num(1), then: num(2), else: num(3) } };
    expect(issuesOf(doc, on())).toEqual([]);
    expect(issuesOf(doc, on("number"))).toEqual([]);
    expect(issuesOf(doc, on("text"))).toEqual([["#TYPE!", ["test"], "The test of if has the type 1. It must have the type text."]]);
    expect(checkWorld(on("nmber"), [], { types: true }).map((issue) => [issue.code, issue.evaluator, issue.at])).toEqual([["#TYPE!", "control.if", ["truthType"]]]);
  });
});

describe("the types of a sequence", () => {
  it("[TYPE.SEQ] a step that reads a field that an earlier call does not give is an issue before the run", () => {
    const wrong = seq(get(num(1), "found"), rename({ id: ref("names", "found", "id"), title: ref("names", "found", "name") }));
    expect(issuesOf(wrong)).toEqual([["#TYPE!", [1, "title"], "The value at names.found has no field name. Its fields are id, title and labels."]]);
    // Without the check, the host does the first effect before the run fails.
    const done: string[] = [];
    const perform: Perform = (effect) => {
      done.push(effect.kind);
      return { id: 1, title: "a", labels: [] };
    };
    expect(evaluate(machine, wrong, makeContext({}, ["issue"]), { perform }).result).toMatchObject({ ok: false, error: { code: "#N/A" } });
    expect(done).toEqual(["issue.get"]);
    expect(issuesOf(seq(get(num(1), "found"), rename({ id: ref("names", "found", "id"), title: ref("names", "found", "title") })))).toEqual([]);
  });

  it("[TYPE.SEQ] last has the type of the step before, and a name has the type of its last earlier step", () => {
    const named = (name: string, doc: Json): Json => ({ ...(doc as Record<string, Json>), name });
    expect(typeOf(seq())).toBe("null");
    expect(typeOf(seq(num(1), text("a"), ref("names", "last")))).toEqual({ one: ["a"] });
    expect(typeOf(seq(named("x", num(1)), named("x", text("a")), num(2), ref("names", "x")))).toEqual({ one: ["a"] });
    expect(typeOf(seq(named("x", num(1)), named("x", ref("names", "x")), ref("names", "x")))).toEqual({ one: [1] });
    expect(typeOf(seq(named("last", num(1)), text("a"), ref("names", "last")))).toEqual({ one: ["a"] });
    // The need of the sequence goes to its last step only.
    expect(issuesOf({ type: "add", value: [1, seq(text("a"), num(2))] })).toEqual([]);
    expect(issuesOf({ type: "add", value: [1, seq(num(2), text("a"))] })).toEqual([["#TYPE!", [1, 1], 'The last step of seq has the type "a". It must have the type number.']]);
  });

  it("[TYPE.HANDLE] return reads the type of the body, each abort can give the result, and the payload is unknown", () => {
    const handle = (body: Json, more: Json, clauses: Json[] = []): Json => ({ type: "handle", value: { with: clauses, ...(more as Record<string, Json>), body } });
    expect(typeOf(handle(num(1), {}))).toEqual({ one: [1] });
    expect(typeOf(handle(get(num(1)), { return: ref("names", "result", "title") }))).toBe("text");
    expect(typeOf(handle(get(num(1)), { return: ref("names", "result", "title") }, [{ op: "issue.get", abort: num(0) }]))).toEqual({ union: ["text", { one: [0] }] });
    expect(typeOf(handle(num(1), {}, [{ op: "log", abort: ref("names", "payload") }]))).toBe("unknown");
    expect(issuesOf(handle(get(num(1)), { return: ref("names", "result", "name") }))).toEqual([["#TYPE!", ["return"], "The value at names.result has no field name. Its fields are id, title and labels."]]);
  });
});

describe("the contract of a procedure", () => {
  it("[TYPE.INPUT] a part gets its need from the input of its kind, and the full value must fit the input", () => {
    expect(issuesOf(get(num(1)))).toEqual([]);
    expect(issuesOf(get(text("a")))).toEqual([["#TYPE!", ["id"], 'The part id of the input of issue.get has the type "a". It must have the type number.']]);
    expect(issuesOf({ type: ["issue", "get"], value: {} })).toEqual([["#TYPE!", [], "The value of issue.get has the type {}. The input of issue.get must have the type {id: number}."]]);
    expect(issuesOf({ type: ["issue", "get"], value: { id: num(1), more: num(2) } }).map((issue) => (issue as unknown[])[0])).toEqual(["#TYPE!"]);
    // An optional field can be absent. A part inside a list gets the type of the items.
    expect(issuesOf(rename({ id: num(1), title: text("a") }))).toEqual([]);
    // A call with a wrong input gets the type `unknown`, thus one problem gives one issue.
    expect(issuesOf(seq({ ...(get(text("a"), "found") as Record<string, Json>), value: {} }, ref("names", "found", "name")))).toHaveLength(1);
  });

  it("[TYPE.INPUT] data of a value without a part is examined too, at each depth", () => {
    const deep: Machine = {
      ...machine,
      world: { ...machine.world, kinds: { ...machine.world.kinds, send: { verbs: { eval: "host.call" }, parts: { shape: "record", fields: { body: { shape: "list" } } }, input: { record: { to: "text", body: { list: "number" } }, closed: true }, result: "null" } } },
    };
    expect(issuesOf({ type: "send", value: { to: "a", body: [num(1), num(2)] } }, deep)).toEqual([]);
    expect(issuesOf({ type: "send", value: { to: 1, body: [num(1)] } }, deep)).toEqual([["#TYPE!", [], "The value of send has the type {to: 1, body: list<1>}. The input of send must have the type {to: text, body: list<number>}."]]);
    expect(issuesOf({ type: "send", value: { to: "a", body: [num(1), text("b")] } }, deep)).toEqual([["#TYPE!", ["body", 1], 'The part body.1 of the input of send has the type "b". It must have the type number.']]);
  });

  it("[TYPE.INPUT] the input is a contract of the verb eval, and checkWorld examines it", () => {
    const viewed: Machine = { ...machine, evaluators: { ...machine.evaluators, "view.card": () => ({ ok: true, value: 1 }), "view.value": () => ({ ok: true, value: 1 }) } };
    expect(check(viewed, get(text("a")), { types: true, verb: "view" })).toEqual([]);
    const bad: Machine = { ...STD_MACHINE, world: { kinds: { send: { verbs: { eval: "data.quote" }, input: { record: { to: "txt" } } } }, defaults: {} } };
    expect(checkWorld(bad, ["eval"], { types: true }).map((issue) => [issue.code, issue.kind, issue.at])).toEqual([["#TYPE!", ["send"], ["input", "record", "to"]]]);
    expect(checkWorld(machine, ["eval"], { types: true }).filter((issue) => issue.code === "#TYPE!")).toEqual([]);
  });

  it("[TYPE.INPUT] [PLAN.GUARD-BOUNDARY] the result of an effect is a boundary, thus a plan with guards tests the answer of the host", async () => {
    const doc = seq(get(num(1), "found"), ref("names", "found", "title"));
    const typing = typeCheck(machine, doc);
    const guards = boundariesOf(typing, machine.domains);
    expect(guards).toContainEqual({ place: [0], type: ISSUE });
    const perform: Perform = () => ({ id: 1, title: 2, labels: [] });
    const context = makeContext({}, ["issue"]);
    expect((await run(machine, doc, context, { perform, guards })).result).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [0] } });
    expect((await run(machine, doc, context, { perform })).result).toEqual({ ok: true, value: 2 });
  });

  it("[TYPE.PROCEDURE] the body of a procedure must agree with the input, the result and the effects of its entry", () => {
    const entry = { input: { record: { id: "number" }, closed: true }, result: "bool", effects: ["issue.get", "issue.rename"] } as const;
    const body = seq(get(ref("names", "input", "id"), "found"), rename({ id: ref("names", "input", "id"), title: ref("names", "found", "title") }));
    expect(checkProcedure(machine, entry, body)).toMatchObject({ type: "bool", issues: [] });
    expect(checkProcedure(machine, { ...entry, result: "text" }, body).issues.map((issue) => [issue.code, issue.place])).toEqual([["#TYPE!", [1]]]);
    expect(checkProcedure(machine, { ...entry, input: { record: {}, closed: true } }, body).issues.map((issue) => [issue.code, issue.place])).toEqual([["#TYPE!", [0, "id"]], ["#TYPE!", [1, "id"]]]);
    expect(checkProcedure(machine, { ...entry, effects: ["issue.get"] }, body).issues.map((issue) => [issue.code, issue.place])).toEqual([["#CAP!", [1]]]);
    // Another name for the input, and an entry whose effect is its own type.
    expect(checkProcedure(machine, { input: "number", effects: "type" }, ref("names", "self"), { as: "self" })).toMatchObject({ type: "number", issues: [] });
    expect(checkProcedure(machine, {}, ref("names", "other")).issues.map((issue) => issue.code)).toEqual(["#NAME?"]);
  });
});

describe("the types of the run side are sound", () => {
  const COUNT = 600;
  const answers: Readonly<Record<string, unknown>> = { "issue.get": { id: 3, title: "t", labels: ["l"] }, "issue.rename": true, log: "logged", write: 5 };
  const perform: Perform = (effect) => answers[effect.kind];

  /** This function gives a document of the run side. Most of its references and arguments are correct. */
  const programOf = (rng: Random, depth: number, names: readonly string[]): Json => {
    const inner = (more: readonly string[] = names): Json => programOf(rng, depth - 1, more);
    const read = (): Json => ref("names", rng.pick(names), ...rng.pick<Json[]>([[], ["id"], ["title"], ["labels"], ["labels", 0], ["labels", "length"]]));
    const id = (): Json => (rng.chance(0.5) ? num(rng.int(3)) : ref("names", "a", "id"));
    const roll = depth === 0 ? rng.int(4) : rng.int(12);
    if (roll === 0) return num(rng.int(3));
    if (roll === 1) return text(rng.pick(["a", "b"]));
    if (roll === 2) return read();
    if (roll === 3 || roll === 4) return get(id());
    if (roll === 5) return rename({ id: id(), title: rng.chance(0.7) ? text("t") : inner() });
    if (roll === 6) return { type: "if", value: { test: rng.chance(0.5) ? { type: "bool", value: rng.chance(0.5) } : { type: "greater", value: [rng.int(3), rng.int(3)] }, then: inner(), ...(rng.chance(0.7) ? { else: inner() } : {}) } };
    if (roll === 7) return { type: "list", value: Array.from({ length: rng.int(3) }, () => inner()) };
    if (roll === 8) return { type: "pure", value: [inner()] };
    if (roll === 9) {
      const clause: Json = rng.chance(0.5) ? { op: "issue.get", abort: inner([...names, "payload"]) } : { op: "log", do: inner([...names, "payload"]) };
      return { type: "handle", value: { with: rng.chance(0.6) ? [clause] : [], ...(rng.chance(0.5) ? { return: inner([...names, "result"]) } : {}), body: inner() } };
    }
    const steps: Json[] = [];
    let seen = names;
    for (let count = 1 + rng.int(4); count > 0; count -= 1) {
      const step = inner(seen) as Record<string, Json>;
      const name = rng.pick(["x", "y", "a"]);
      const named = rng.chance(0.7);
      steps.push(named ? { ...step, name } : step);
      seen = [...seen, "last", ...(named ? [name] : [])];
    }
    return { type: "seq", value: steps };
  };

  it("[TYPE.RUN-SOUND] each value of the trace of a document that checks is a member of the type of its place", () => {
    const totals = { accepted: 0, refused: 0, precise: 0, reads: 0, calls: 0 };
    for (let index = 0; index < scaled(COUNT); index += 1) {
      const doc = programOf(random(seedAt(29, index)), 4, ["a"]);
      const typing = typeCheck(machine, doc, { names: ["a"], rootTypes: { names: { a: ISSUE } } });
      if (typing.issues.length > 0) {
        totals.refused += 1;
        continue;
      }
      totals.accepted += 1;
      if (typing.type !== "unknown") totals.precise += 1;
      const places = new Map(typing.places.map((item) => [JSON.stringify(item.place.map(String)), item.type]));
      const stack = [evaluate(machine, doc, makeContext({ a: answers["issue.get"] }, ["issue", "log"]), { perform }).trace];
      while (stack.length > 0) {
        const node = stack.pop() as (typeof stack)[number];
        stack.push(...node.children);
        const type = places.get(JSON.stringify(node.path));
        if (type === undefined || !node.result.ok) continue;
        if (node.answer.evaluator === "host.call") totals.calls += 1;
        if (node.answer.evaluator === "ref.resolve" && type !== "unknown") totals.reads += 1;
        expect(member(node.result.value, type, machine.domains), `${JSON.stringify(doc)} at ${JSON.stringify(node.path)} gives ${JSON.stringify(node.result.value)}, not a member of ${typeText(type)}`).toBe(true);
      }
    }
    expect(totals.accepted).toBeGreaterThan(COUNT / 4);
    expect(totals.refused).toBeGreaterThan(COUNT / 10);
    expect(totals.precise).toBeGreaterThan(COUNT / 4);
    expect(totals.reads).toBeGreaterThan(COUNT / 4);
    expect(totals.calls).toBeGreaterThan(COUNT / 4);
  });

  it("[TYPE.RUNNER] the formula kit and the standard world give one type to a branch and to a list", () => {
    const formulas = formulaMachine({ ops: {} });
    const lit = (value: Json): Json => ({ type: "lit", value });
    expect(typeOf({ type: "list", value: [lit(1), lit(2)] }, formulas)).toEqual(typeOf({ type: "list", value: [num(1), num(2)] }));
    expect(typeOf({ type: "if", value: { test: lit(true), then: lit(1), else: lit(2) } }, formulas)).toEqual(typeOf({ type: "if", value: { test: { type: "bool", value: true }, then: num(1), else: num(2) } }));
  });
});
