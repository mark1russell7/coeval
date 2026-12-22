import { describe, expect, it } from "vitest";
import {
  type FormulaProfile,
  type Json,
  type Kind,
  type Machine,
  type Random,
  type RootTypes,
  type TreeContract,
  type ValueType,
  STD_MACHINE,
  agreeTypes,
  context,
  evaluate,
  formulaMachine,
  ok,
  random,
  treeNodeEvaluator,
  typeCheck,
} from "./index.ts";
import { corpus, floorOf, inOrder, scaled, seedAt } from "./corpus.test-support.ts";

/*
 * K74: the type rule of a node of the decorated tree (D287). The machine is a formula language with tree kinds, thus
 * the references and the operations of the language have types.
 */

const COUNT = scaled(300, 2000);

const LANGUAGE: FormulaProfile = {
  ops: {
    add: (a: number, b: number) => a + b,
    concat: (a: string, b: string) => a + b,
    isNum: (value: unknown) => typeof value === "number",
    pick: (value: unknown) => value,
  },
  sigs: { add: { params: ["number", "number"], to: "number" }, concat: { params: ["text", "text"], to: "text" }, isNum: { params: ["unknown"], to: "bool", proves: "number" }, pick: { params: ["unknown"], to: "unknown" } },
};

const treeKind = (tree?: TreeContract): Kind => ({
  verbs: { eval: "tree.node" },
  parts: { shape: "record", fields: {}, rest: { shape: "term", of: "lit" } },
  caps: [{ rule: "mask" }],
  pure: true,
  lazy: [{}],
  reads: ["self"],
  ...(tree === undefined ? {} : { tree }),
});

const machineWith = (evaluator = treeNodeEvaluator()): Machine =>
  formulaMachine(LANGUAGE, {
    world: {
      kinds: {
        box: treeKind(),
        card: treeKind({ equations: { area: { type: ["ops", "add"], value: [{ type: "ref", value: ["self", "w"] }, 1] } } }),
        loop: treeKind({ attributes: { w: { circular: { start: "none" } }, h: { circular: { start: 0 } } } }),
      },
      defaults: {},
    },
    evaluators: { "tree.node": evaluator },
  });
const machine = machineWith();
const LIT = { declaredType: "lit" } as const;

const op = (name: string, ...value: Json[]): Json => ({ type: ["ops", name], value });
const ref = (...value: Json[]): Json => ({ type: "ref", value });
const self = (...value: Json[]): Json => ref("self", ...value);
const node = (type: string, value: Readonly<Record<string, Json>>): Json => ({ type, value });
const box = (value: Readonly<Record<string, Json>>): Json => node("box", value);

const issuesOf = (doc: Json, rootTypes: RootTypes = {}, on = machine): readonly (readonly [Json, string])[] =>
  typeCheck(on, doc, { ...LIT, rootTypes }).issues.map((issue) => [issue.place as Json, issue.reason]);
const typeAt = (doc: Json, place: readonly string[], rootTypes: RootTypes = {}): ValueType | undefined =>
  typeCheck(machine, doc, { ...LIT, rootTypes }).places.find((item) => item.place.join(".") === place.join("."))?.type;

describe("the types of a node of the tree", () => {
  it("[TREE.TYPE-SELF] a part reads the type of another part of its node, in each order of the fields", () => {
    const wrong = (order: readonly string[]): Json => {
      const parts: Readonly<Record<string, Json>> = { w: op("add", 1, 2), h: op("add", self("w"), 1), label: op("concat", "w", self("h")) };
      return box(Object.fromEntries(order.map((key) => [key, parts[key] as Json])));
    };
    for (const order of [["w", "h", "label"], ["label", "h", "w"], ["h", "label", "w"]]) {
      const doc = wrong(order);
      expect(issuesOf(doc), order.join()).toEqual([[["label", 1], "The argument 2 of ops.concat has the type number. It must have the type text."]]);
      expect(typeAt(doc, ["h", "0"]), order.join()).toBe("number");
    }
    // The type of the node is a text, and a path to the node itself gives its JSON.
    expect(typeAt(box({ a: self("type") }), ["a"])).toBe("text");
    expect(typeAt(box({ a: 1, b: self() }), ["b"])).toBe("unknown");
  });

  it("[TREE.TYPE-SELF] the step parent reaches the types of the node around it, and then the self around the tree", () => {
    const doc = box({ w: op("add", 1, 2), inner: box({ a: self("parent", "w"), b: box({ c: self("parent", "parent", "w"), d: self("parent", "a") }) }), last: self("parent", "size") });
    const rootTypes: RootTypes = { self: { record: { size: "text" }, closed: true } };
    expect(typeAt(doc, ["inner", "a"])).toBe("number");
    expect(typeAt(doc, ["inner", "b", "c"])).toBe("number");
    expect(typeAt(doc, ["inner", "b", "d"])).toBe("number");
    expect(typeAt(doc, ["last"], rootTypes)).toBe("text");
    expect(typeAt(doc, ["last"])).toBe("unknown");
    expect(issuesOf(box({ a: self("parent", "sise") }), rootTypes)).toEqual([[["a"], "The value at self.parent has no field sise. Its fields are size."]]);
    // A part keeps the types of the other roots, and a proof of a branch narrows an attribute.
    expect(typeAt(box({ a: ref("world", "n") }), ["a"], { world: { record: { n: "number" } } })).toBe("number");
    const narrowed = (test: Json): Json => box({ v: op("pick", 1), a: { type: "if", value: { test, then: op("add", self("v"), self("v")), else: 0 } } });
    expect(typeAt(narrowed(op("isNum", self("v"))), ["a", "then", "0"])).toBe("number");
    expect(typeAt(narrowed(true), ["a", "then", "0"])).toBe("unknown");
  });

  it("[TREE.TYPE-SELF] an attribute of an equation, a circular attribute, a part in a cycle and a part with an issue are unknown", () => {
    expect(typeAt(node("card", { w: 1, a: self("area") }), ["a"])).toBe("unknown");
    // The start value of the circular attribute is a text, although its part gives a number.
    const loop = node("loop", { seen: self("w"), h: self("w"), w: { type: "if", value: { test: op("isNum", self("h")), then: 1, else: 2 } } });
    expect(typeAt(loop, ["w"])).not.toBe("unknown");
    expect(typeAt(loop, ["seen"])).toBe("unknown");
    expect(typeAt(loop, ["h"])).toBe("unknown");
    expect(agreeTypes(machine, loop, context(), LIT)).toMatchObject({ ok: true, checked: true });
    expect(typeAt(box({ a: self("b"), b: self("a") }), ["a"])).toBe("unknown");
    expect(issuesOf(box({ a: self("parent", "none"), b: op("add", self("a"), 1) }), { self: { record: {}, closed: true } })).toHaveLength(1);
  });

  it("[TREE.TYPE-SELF] the node of a host with memo cells has the same rule", () => {
    const hosted = machineWith(treeNodeEvaluator({ cell: (_place, _attribute, compute) => compute() }));
    expect(issuesOf(box({ w: op("add", 1, 2), label: op("concat", "w", self("w")) }), {}, hosted)).toHaveLength(1);
    expect((STD_MACHINE.evaluators["tree.node"] as { readonly type?: unknown }).type).toBeDefined();
  });

  it("[TREE.TYPE-RESULT] the root of a tree has the type of its JSON when self is not a node", () => {
    const doc = box({ w: op("add", 1, 2), inner: box({ a: op("concat", "x", "y") }), items: { type: "list", value: [op("add", 1, 1)] } });
    const outside: RootTypes = { self: "null" };
    expect(typeCheck(machine, doc, { ...LIT, rootTypes: outside }).type).toEqual({ record: { w: "number", inner: "unknown", items: { list: "number" } }, closed: true });
    expect(evaluate(machine, doc, context()).result).toEqual(ok({ w: 3, inner: { a: "xy" }, items: [2] }));
    // An unknown self can be a node of an open tree, and the document then gives a host thing.
    for (const rootTypes of [{}, { self: { record: {} } }] as const) expect(typeCheck(machine, doc, { ...LIT, rootTypes }).type).toBe("unknown");
    expect(issuesOf(op("add", box({ w: 1 }), 1), outside).map(([place]) => place)).toEqual([[0]]);
  });

  describe("each value of a generated tree that checks is a member of the type of its place", () => {
    const rng = random(seedAt(18));
    const names = ["a", "b", "c"] as const;
    const term = (draw: Random, depth: number, levels: number): Json => {
      const up = Array.from({ length: draw.int(levels) }, () => "parent");
      const leaf = [
        () => self(...up, draw.pick(names)),
        () => self(...up, draw.pick(names)),
        () => draw.pick<Json>([1, 2, "x", true, null]),
      ];
      const inner = () => term(draw, depth - 1, levels);
      const deep = [
        () => op("add", inner(), inner()),
        () => op("concat", inner(), inner()),
        () => ({ type: "list", value: [inner(), inner()] }),
        () => ({ type: "if", value: { test: op("isNum", inner()), then: inner(), else: inner() } }),
        () => tree(draw, depth - 1, levels + 1),
      ];
      return draw.pick(depth <= 0 ? leaf : [...leaf, ...deep])();
    };
    const tree = (draw: Random, depth: number, levels: number): Json =>
      node(draw.pick(["box", "box", "card", "loop"]), Object.fromEntries([...names].filter(() => draw.int(4) > 0).map((name) => [name === "a" && draw.int(3) === 0 ? "w" : name, term(draw, depth, levels)])));
    const docAt = inOrder(() => tree(rng, 3, 1));
    const options = { ...LIT, rootTypes: { self: "null" } } as const;
    const docs = corpus(5 * COUNT, 1000);
    const totals = { checked: 0, known: 0 };
    for (const part of docs.parts) {
      it("[TREE.TYPE-SELF] each value of a generated tree is a member of the type of its place, " + part.name, () => {
        for (const index of part) {
          const doc = docAt(index);
          const typing = typeCheck(machine, doc, options);
          const found = agreeTypes(machine, doc, context(), options);
          expect(found.ok, JSON.stringify({ doc, found })).toBe(true);
          if (typing.issues.length > 0) continue;
          totals.checked += 1;
          if (typing.places.some((item) => item.read === true && item.type !== "unknown")) totals.known += 1;
        }
      });
    }

    it("[TREE.TYPE-SELF] the generated trees hold sufficient trees that check, and sufficient reads with a known type", () => {
      expect(docs.unfinished()).toEqual([]);
      expect(totals.checked).toBeGreaterThan(floorOf(COUNT / 4));
      expect(totals.known).toBeGreaterThan(floorOf(COUNT / 10));
    });
  });

  it("[TREE.TYPE-SELF] a chain of 3000 parts, each with a read of the next one, gets its types in one pass", () => {
    const size = 3000;
    const parts: Record<string, Json> = {};
    for (let index = 0; index < size; index += 1) parts[`p${index}`] = index === size - 1 ? op("add", 1, 1) : self(`p${index + 1}`);
    expect(typeAt(box(parts), ["p0"])).toBe("number");
  });
});
