import { describe, expect, it } from "vitest";
import {
  type FormulaProfile,
  type Issue,
  type Json,
  type OpFn,
  type Signature,
  type ValueType,
  agreeTypes,
  check,
  checkWorld,
  conforms,
  context,
  evaluate,
  formulaMachine,
  member,
  random,
  typeCheck,
} from "./index.ts";
import { type Generic, expectedArgument, solveSignature } from "./generics.ts";

const COUNT = Number(process.env["COEVAL_AGREE_COUNT"] ?? 300);
const SEED = Number(process.env["COEVAL_AGREE_SEED"] ?? 1);

const LIT = { declaredType: "lit" } as const;
const op = (name: string, ...args: Json[]): Json => ({ type: ["ops", name], value: args });
const ref = (...path: Json[]): Json => ({ type: "ref", value: path });
const fn = (params: readonly string[], body: Json): Json => ({ type: "fn", value: { params: [...params], body } });
const list = (...items: Json[]): Json => ({ type: "list", value: items });
const record = (fields: Record<string, Json>): Json => ({ type: "record", value: fields });
const bind = (names: Readonly<Record<string, Json>>, body: Json): Json => ({ type: "let", value: { bind: names, body } });
const x = ref("names", "x");

const SIGS: Readonly<Record<string, Signature | readonly Signature[]>> = {
  add: { params: ["number", "number"], to: "number" },
  upper: { params: ["text"], to: "text" },
  gt: { params: ["number", "number"], to: "bool" },
  map: { vars: ["A", "B"], params: [{ list: "A" }, { fn: ["A"], to: "B" }], to: { list: "B" } },
  mapWith: { vars: ["A", "B"], params: [{ fn: ["A"], to: "B" }, { list: "A" }], to: { list: "B" } },
  filter: { vars: ["A"], params: [{ list: "A" }, { fn: ["A"], to: "bool" }], to: { list: "A" } },
  reduce: { vars: ["A", "B"], params: [{ list: "A" }, "B", { fn: ["B", "A"], to: "B" }], to: "B" },
  pipe: { vars: ["A", "B", "C"], params: ["A", { fn: ["A"], to: "B" }, { fn: ["B"], to: "C" }], to: "C" },
  first: { vars: ["A"], params: [{ list: "A" }], to: { union: ["A", "undefined"] } },
  pair: { vars: ["A"], params: ["A", "A"], to: { list: "A" } },
  orElse: { vars: ["A"], params: [{ union: ["A", "null"] }, "A"], to: "A" },
  all: { vars: ["A"], params: [], rest: "A", to: { list: "A" } },
  total: { vars: ["A"], params: [{ record: { items: { list: "A" }, of: { fn: ["A"], to: "number" } } }], to: "number" },
  size: [
    { params: ["text"], to: "number" },
    { vars: ["A"], params: [{ list: "A" }], to: { record: { first: { union: ["A", "undefined"] } }, closed: true } },
  ],
};

type Fn = (...args: unknown[]) => unknown;
/** This function fails for a value of another type, thus an operation keeps its signature for each argument (TYPE.SOUND). */
const need = <T>(value: T, type: ValueType): T => {
  if (!member(value, type)) throw new Error("The argument has another type.");
  return value;
};
const items = (value: readonly unknown[]): readonly unknown[] => need(value, { list: "unknown" });
const OPS: Readonly<Record<string, (...args: never[]) => unknown>> = {
  add: (a: number, b: number) => need(a, "number") + need(b, "number"),
  upper: (value: string) => need(value, "text").toUpperCase(),
  gt: (a: number, b: number) => need(a, "number") > need(b, "number"),
  map: (list: readonly unknown[], each: Fn) => items(list).map((item) => each(item)),
  mapWith: (each: Fn, list: readonly unknown[]) => items(list).map((item) => each(item)),
  filter: (list: readonly unknown[], test: Fn) => items(list).filter((item) => need(test(item), "bool")),
  reduce: (list: readonly unknown[], start: unknown, step: Fn) => items(list).reduce((sum, item) => step(sum, item), start),
  pipe: (value: unknown, one: Fn, two: Fn) => two(one(value)),
  first: (list: readonly unknown[]) => items(list)[0],
  pair: (a: unknown, b: unknown) => [a, b],
  orElse: (a: unknown, b: unknown) => (a === null ? b : a),
  all: (...list: unknown[]) => list,
  total: (input: { readonly items: readonly unknown[]; readonly of: Fn }) => items(input.items).reduce<number>((sum, item) => sum + (need(input.of(item), "number") as number), 0),
  size: (value: string | readonly unknown[]) => (typeof value === "string" ? value.length : { first: items(value)[0] }),
};
const PROFILE: FormulaProfile = { ops: OPS as Readonly<Record<string, OpFn>>, sigs: SIGS };
const machine = formulaMachine(PROFILE);

const issuesOf = (doc: Json): readonly Issue[] => check(machine, doc, { ...LIT, types: true }).filter((issue) => issue.code === "#TYPE!");
const typeOf = (doc: Json): ValueType => typeCheck(machine, doc, LIT).type;
/** This function gives the type of the first reference to a name in a document. */
const typeAt = (doc: Json, ...place: (string | number)[]): ValueType | undefined => typeCheck(machine, doc, LIT).places.find((item) => JSON.stringify(item.place) === JSON.stringify(place))?.type;

const numbers = list(op("add", 1, 1), op("add", 2, 1));

describe("signatures with type variables (K30, D350)", () => {
  it("[TYPE.GENERIC] the check gives the parameters of a function argument their types from the other arguments", () => {
    const doc = op("map", numbers, fn(["x"], op("upper", x)));
    expect(issuesOf(doc)).toEqual([
      {
        code: "#TYPE!",
        place: [1, "body", 0],
        reason: "The argument 1 of ops.upper has the type number. It must have the type text.",
        at: ["value", 1, "value", "body", "value", 0],
        expected: "text",
        found: "number",
      },
    ]);
    expect(typeCheck(machine, op("map", numbers, fn(["x"], op("gt", x, 1))), LIT)).toMatchObject({ type: { list: "bool" }, issues: [] });
    // The order of the arguments does not matter.
    expect(typeCheck(machine, op("mapWith", fn(["x"], op("gt", x, 1)), numbers), LIT)).toMatchObject({ type: { list: "bool" }, issues: [] });
    expect(issuesOf(op("mapWith", fn(["x"], op("upper", x)), numbers)).map((issue) => issue.place)).toEqual([[0, "body", 0]]);
    expect(typeOf(op("filter", numbers, fn(["x"], op("gt", x, 1))))).toEqual({ list: "number" });
    expect(issuesOf(op("filter", numbers, fn(["x"], x))).map((issue) => issue.reason)).toEqual(["The body of fn has the type number. It must have the type bool."]);
    // A literal value gives the types of its items, also inside a record.
    expect(typeAt(op("map", { type: "lit", value: [1, "a"] }, fn(["x"], x)), 1, "body")).toEqual({ one: [1, "a"] });
    expect(typeAt(op("total", record({ items: numbers, of: fn(["x"], op("add", x, 1)) })), 0, "of", "body", 0)).toBe("unknown");
    // A nested call gets the types of the call around it.
    expect(typeOf(op("map", list(numbers), fn(["row"], op("map", ref("names", "row"), fn(["x"], op("gt", x, 1))))))).toEqual({ list: { list: "bool" } });
  });

  it("[TYPE.GENERIC] a function gets a type from an earlier function, and unknown for a variable that a later type can change", () => {
    const pipe = op("pipe", op("add", 1, 1), fn(["x"], op("gt", x, 1)), fn(["x"], list(x)));
    expect(typeAt(pipe, 2, "body", 0)).toBe("bool");
    expect(typeOf(pipe)).toEqual({ list: "bool" });
    // The function of reduce gives the variable that it also takes, thus its first parameter has no type.
    const sum = op("reduce", numbers, 0, fn(["sum", "x"], op("add", ref("names", "sum"), x)));
    expect(typeAt(sum, 2, "body", 0)).toBe("unknown");
    expect(typeAt(sum, 2, "body", 1)).toBe("number");
    expect(typeCheck(machine, sum, LIT)).toMatchObject({ type: "number", issues: [] });
    const last = op("reduce", numbers, null, fn(["_", "x"], x));
    expect(typeCheck(machine, last, LIT)).toMatchObject({ type: { union: [{ one: [null] }, "number"] }, issues: [] });
  });

  it("[TYPE.GENERIC] a variable gets the join of its arguments, and a variable without a type is unknown", () => {
    expect(typeOf(op("pair", 1, "a"))).toEqual({ list: { one: [1, "a"] } });
    expect(typeOf(op("all", op("add", 1, 1), op("upper", "a")))).toEqual({ list: { union: ["number", "text"] } });
    expect(typeOf(op("all"))).toEqual({ list: "unknown" });
    expect(typeOf(op("first", numbers))).toEqual({ union: ["number", "undefined"] });
    // A member of the union without a variable tells nothing of the variable.
    expect(typeOf(op("orElse", null, op("add", 1, 1)))).toBe("number");
    expect(typeOf(op("orElse", { type: "if", value: { test: op("gt", 1, 2), then: op("add", 1, 1) } }, op("add", 1, 1)))).toBe("number");
    // An argument of the type unknown gives unknown.
    expect(typeCheck(machine, op("map", ref("names", "host"), fn(["x"], x)), { ...LIT, names: ["host"] })).toMatchObject({ type: { list: "unknown" }, issues: [] });
    expect(typeOf(op("map", list(), fn(["x"], op("upper", x))))).toEqual({ list: "text" });
  });

  it("[TYPE.GENERIC] an argument that fits no type of the variables is an issue, and the result is unknown", () => {
    expect(issuesOf(op("map", 1, fn(["x"], x))).map((issue) => [issue.place, issue.reason])).toEqual([[[0], "The argument 1 of ops.map has the type 1. It must have the type list<unknown>."]]);
    // The names give a function a parameter type before the call reads it.
    const options = { ...LIT, names: ["upper"], rootTypes: { names: { upper: { fn: ["text"], to: "text" } } } };
    expect(typeCheck(machine, op("map", numbers, ref("names", "upper")), options).issues.map((issue) => issue.reason)).toEqual([
      "The argument 2 of ops.map has the type (text) => text. It must have the type (number) => unknown.",
    ]);
    const names = { ...LIT, names: ["step"], rootTypes: { names: { step: { fn: ["number", "number"], to: "text" } } } };
    expect(typeCheck(machine, op("reduce", numbers, op("add", 0, 0), ref("names", "step")), names)).toMatchObject({
      type: "unknown",
      issues: [{ place: [2], reason: "The argument 3 of ops.reduce has the type (number, number) => text. The other arguments need the type (number | text, number) => (number | text)." }],
    });
    // A variable alone is not optional.
    expect(issuesOf(op("pair", 1)).map((issue) => issue.reason)).toEqual(["The operation ops.pair takes 2 arguments. It gets 1."]);
  });

  it("[TYPE.GENERIC] overloads can have variables, and the reason of an issue shows them", () => {
    expect(typeOf(op("size", "abc"))).toBe("number");
    expect(typeOf(op("size", numbers))).toEqual({ record: { first: { union: ["number", "undefined"] } }, closed: true });
    expect(issuesOf(op("size", 1)).map((issue) => issue.reason)).toEqual(["No signature of ops.size fits the arguments (1). The signatures are (text) => number and <A>(list<A>) => {first: A | undefined}."]);
  });

  it("[TYPE.GENERIC] checkWorld and the check find a bad list of variables, a variable that hides a base type and a name without a domain", () => {
    expect(checkWorld(machine, ["eval"], { types: true })).toEqual([]);
    const reasons = (sig: unknown): readonly string[] => checkWorld(formulaMachine({ ops: { id: (value: unknown) => value }, sigs: { id: sig as Signature } }), ["eval"], { types: true }).map((issue) => issue.reason);
    expect(reasons({ vars: ["number"], params: ["number"], to: "number" })).toEqual(["The type variable number of a signature of ops.id hides the base type number."]);
    expect(reasons({ vars: "A", params: ["A"], to: "A" })).toHaveLength(1);
    expect(reasons({ vars: ["A"], params: ["A"], to: "B" })).toEqual(["The result of a signature of ops.id is not a correct value type. The machine has no domain B."]);
  });

  it("[TYPE.GENERIC] conforms finds an operation that breaks its signature for some type of a variable", () => {
    const findings = (ops: Record<string, OpFn>, sigs: Record<string, Signature>): readonly string[] => conforms(formulaMachine({ ops, sigs }), "formula.op").map((finding) => finding.obligation);
    const same: Signature = { vars: ["A"], params: ["A"], to: "A" };
    expect(findings({ same: (value: unknown) => value }, { same })).toEqual([]);
    expect(findings({ same: (value: unknown) => String(value) }, { same })).toEqual(["typed"]);
  });

  it("[TYPE.GENERIC] a document with generic operations checks with no issue, and each value is a member of the type of its place", () => {
    const next = random(SEED);
    const pick = <T>(items: readonly T[]): T => next.pick(items);
    const value = (depth: number, names: readonly string[]): Json => {
      if (depth <= 0) return pick<() => Json>([() => pick([1, 2, "a", true, null]), () => (names.length === 0 ? 1 : ref("names", pick(names)))])();
      const inner = (more: readonly string[] = names): Json => value(depth - 1, more);
      const param = `p${depth}`;
      const other = `q${depth}`;
      const each = (): Json => fn([param], inner([...names, param]));
      const items = (): Json => pick([() => list(inner(), inner()), () => list(), () => op("map", list(inner()), each()), () => inner()])();
      return pick<() => Json>([
        () => op("map", items(), each()),
        () => op("mapWith", each(), items()),
        () => op("filter", items(), fn([param], op("gt", inner([...names, param]), 1))),
        () => op("reduce", items(), inner(), fn([param, other], inner([...names, param, other]))),
        () => op("pipe", inner(), each(), each()),
        () => op("pair", inner(), inner()),
        () => op("orElse", inner(), inner()),
        () => op("first", items()),
        () => op("size", items()),
        () => op("add", inner(), inner()),
        () => bind({ [param]: inner() }, inner([...names, param])),
      ])();
    };
    let clean = 0;
    for (let index = 0; index < COUNT * 4; index += 1) {
      const doc = value(1 + (index % 4), []);
      const typing = typeCheck(machine, doc, LIT);
      if (typing.issues.length > 0) continue;
      clean += 1;
      const { result } = evaluate(machine, doc, context(), LIT);
      if (result.ok) expect(member(result.value, typing.type), JSON.stringify(doc)).toBe(true);
      expect(agreeTypes(machine, doc, context(), LIT).ok, JSON.stringify(doc)).toBe(true);
    }
    expect(clean).toBeGreaterThan(COUNT / 4);
  });

  it("[TYPE.GENERIC] the solution reads shared and deep terms one time for each depth, and it does not throw for a bad term", () => {
    let deep: ValueType = "A";
    for (let index = 0; index < 40; index += 1) deep = { fn: [deep], to: deep };
    const shared: Generic = { vars: ["A"], params: [deep], to: "A" };
    expect(solveSignature(shared, ["unknown"], undefined).to).toBe("unknown");
    expect(expectedArgument(shared, 0, [undefined], undefined)).toBeDefined();
    const bad = { vars: ["A"], params: [{ list: null }, { fn: 1, to: "A" }, null], to: "A" } as unknown as Generic;
    expect(solveSignature(bad, ["number", "number", "number"], undefined).to).toBe("unknown");
  });
});
