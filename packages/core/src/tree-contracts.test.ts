import { describe, expect, it } from "vitest";
import {
  STD_CAPS,
  STD_MACHINE,
  check,
  evaluate,
  generate,
  generateTreeKinds,
  makeContext,
  reference,
  sameResult,
  walk,
  type Evaluator,
  type GeneratedEquation,
  type Json,
  type Kind,
  type Machine,
  type Result,
  type TreeContract,
} from "./index.ts";
import { TREE_SEEDS, generatedTrees, sameNode, treeDocument, type GeneratedTrees } from "./trees.test-support.ts";

/** The number of documents for each contract. CI and a nightly run can raise it with COEVAL_AGREE_COUNT. */
const COUNT = Number(process.env["COEVAL_AGREE_COUNT"] ?? 300);
const SEED = Number(process.env["COEVAL_AGREE_SEED"] ?? 1);
const CTX = makeContext({}, STD_CAPS);

/* The counts: the kind `tick` around each equation records the start and the end of its evaluation. */

/** One step of an evaluation: an equation of an attribute of a node starts or ends. */
interface Step {
  readonly start: boolean;
  /** The number of the node, the attribute and its argument. The nodes get their numbers in the order of the evaluation. */
  readonly instance: string;
  readonly attribute: string;
  readonly circular: boolean;
}

let steps: Step[] = [];
let nodes = new Map<unknown, number>();

const tick: Evaluator = ({ value, parts, context }) => {
  const { at } = value as { readonly at: GeneratedEquation };
  // An equation of `down` has the parent as its self, and its attribute is of the child.
  const thing = at.rung === "down" ? context.names["child"] : context.self;
  const node = nodes.get(thing) ?? nodes.size;
  nodes.set(thing, node);
  const instance = JSON.stringify([node, at.attribute, at.rung === "at" ? (context.names["n"] ?? null) : null]);
  steps.push({ start: true, instance, attribute: at.attribute, circular: at.circular });
  const result = (parts[0] as { evaluate(): Result }).evaluate();
  steps.push({ start: false, instance, attribute: at.attribute, circular: at.circular });
  return result;
};

// The kind is not pure, thus the plan does not fold an equation without references.
const counting: Machine = {
  ...STD_MACHINE,
  world: { ...STD_MACHINE.world, kinds: { ...STD_MACHINE.world.kinds, tick: { verbs: { eval: "test.tick" }, parts: { shape: "record", fields: { at: { shape: "none" }, of: { shape: "term" } } } } } },
  evaluators: { ...STD_MACHINE.evaluators, "test.tick": tick },
};
const wrap = (term: Json, at: GeneratedEquation): Json => ({ type: "tick", value: { at: { ...at }, of: term } });

/** This function gives the number of evaluations of each instance of an attribute. */
function countsOf(list: readonly Step[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const step of list) if (step.start) out.set(step.instance, (out.get(step.instance) ?? 0) + 1);
  return out;
}

/**
 * This function finds an equation that evaluates again too early (TREE.CIRCULAR-ONCE). Only one fixed point is open at
 * a time, and its leader is around each of its evaluations. Thus an equation can evaluate again only after the end of a
 * circular attribute that no other circular attribute is around: the end of a round, or the end of the fixed point.
 * A plain attribute that evaluated outside a circular attribute has a final value, thus it does not evaluate again.
 */
function again(list: readonly Step[]): string | undefined {
  /** The number of ends of outermost circular attributes at the last evaluation of each instance. */
  const last = new Map<string, number>();
  const final = new Set<string>();
  let depth = 0;
  let rounds = 0;
  for (const step of list) {
    if (!step.start) {
      if (!step.circular) continue;
      depth -= 1;
      if (depth === 0) rounds += 1;
      continue;
    }
    if (final.has(step.instance)) return `${step.instance} has a final value, and it evaluates again.`;
    if (last.get(step.instance) === rounds) return `${step.instance} evaluates two times in one round.`;
    last.set(step.instance, rounds);
    if (step.circular) depth += 1;
    else if (depth === 0) final.add(step.instance);
  }
  return undefined;
}

const treesOf = (seed: number): GeneratedTrees => generatedTrees({ seed, wrap }, counting);
const seedOf = (index: number): number => SEED * 1_000_003 + index;

function traced(run: () => Result): { readonly result: Result; readonly steps: readonly Step[] } {
  steps = [];
  nodes = new Map();
  const result = run();
  return { result, steps };
}

describe("the generated tree contracts", () => {
  it("[GEN.TREES] a seed gives the same kinds, and another seed gives other kinds", () => {
    expect(generateTreeKinds({ seed: 5 }).kinds).toEqual(generateTreeKinds({ seed: 5 }).kinds);
    expect(generateTreeKinds({ seed: 5 }).kinds).not.toEqual(generateTreeKinds({ seed: 6 }).kinds);
    expect(Object.keys(generateTreeKinds({ seed: 5, count: 2 }).kinds)).toEqual(["tree0", "tree1", "treeLeaf"]);
  });

  it("[GEN.TREES] the contracts of the seeds use each table of a contract and each declaration of an attribute", () => {
    const tables = new Set<string>();
    const declared = new Set<string>();
    for (const seed of TREE_SEEDS) {
      for (const kind of Object.values(generateTreeKinds({ seed }).kinds) as readonly Kind[]) {
        const tree = kind.tree as TreeContract;
        for (const [table, entries] of Object.entries(tree)) if (typeof entries === "string" || Object.keys(entries as object).length > 0) tables.add(table);
        for (const attribute of Object.values(tree.attributes ?? {})) for (const field of Object.keys(attribute)) declared.add(field);
      }
    }
    expect([...tables].sort()).toEqual(["at", "attributes", "contributes", "down", "equations", "forwards"]);
    expect([...declared].sort()).toEqual(["circular", "collect", "copy", "default", "fold", "higher"]);
  });

  it("[GEN.TREES] check finds no bad declaration in the contracts, and no cycle in a document without references", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const { machine } = generatedTrees({ seed });
      for (const type of Object.keys(generateTreeKinds({ seed }).kinds)) {
        const doc = { type, value: { a: 1, children: { type: "list", value: [{ type: "tree0", value: {} }, { type: "tree1", value: {} }] } } };
        const issues = check(machine, doc).filter((issue) => issue.code !== "#N/A");
        expect(issues, `seed ${seed}, ${type}`).toEqual([]);
      }
    }
  });

  it("[GEN.TREES] a reference of a document reads the attributes of each rung, and without the option paths the documents stay the same", () => {
    const trees = generatedTrees({ seed: 1 });
    const read = new Set<string>();
    for (let index = 0; index < COUNT; index += 1) {
      walk(trees.machine.world, treeDocument(trees, seedOf(index)), (visit) => {
        const path = visit.doc.value;
        if (visit.doc.type === "ref" && Array.isArray(path)) for (const step of path) read.add(typeof step === "string" ? step : typeof step === "object" ? "w" : "0");
        return undefined;
      });
    }
    for (const name of ["a", "b", "e", "d", "c", "f", "t", "k", "z", "w", "p", "r", "s", "m", "q", "h"]) expect([...read], name).toContain(name);
    const plain = { seed: 9, types: [["add"], ["ref"], ["list"]], roots: ["self"] as const };
    expect(generate(STD_MACHINE.world, { ...plain, paths: () => undefined })).toEqual(generate(STD_MACHINE.world, plain));
  });

  for (const contracts of TREE_SEEDS) {
    it(`[TREE.ONCE] [TREE.CIRCULAR-ONCE] each equation of the generated trees evaluates at most one time in each round, and the reference evaluates the same equations in the same order: contracts ${contracts}`, () => {
      const trees = treesOf(contracts);
      const early: string[] = [];
      const reach = { once: 0, more: 0, circular: 0, generated: 0 };
      for (let index = 0; index < COUNT; index += 1) {
        const seed = seedOf(index);
        const doc = treeDocument(trees, seed);
        const plan = traced(() => evaluate(trees.machine, doc, CTX).result);
        const other = traced(() => reference(trees.machine, doc, CTX));
        for (const [tier, run] of [["plan", plan], ["reference", other]] as const) {
          const why = again(run.steps);
          if (why !== undefined) early.push(`seed ${seed}, ${tier}: ${why}`);
        }
        // The two tiers have separate nodes, thus the comparison has the attributes of the steps and not their nodes.
        const orders = [plan, other].map((run) => run.steps.map((step) => `${step.start ? "start" : "end"} ${step.attribute}`));
        const at = (orders[0] as string[]).findIndex((step, position) => step !== orders[1]?.[position]);
        if (at >= 0 || orders[0]?.length !== orders[1]?.length) early.push(`seed ${seed}: the step ${at} of the plan is ${orders[0]?.[at] ?? "none"}, and of the reference ${orders[1]?.[at] ?? "none"}.`);
        const counts = countsOf(plan.steps);
        for (const count of counts.values()) reach[count === 1 ? "once" : "more"] += 1;
        if (plan.steps.some((step) => step.circular)) reach.circular += 1;
        if (plan.steps.some((step) => step.attribute === "h")) reach.generated += 1;
      }
      expect(early.slice(0, 3)).toEqual([]);
      // Some equations evaluate again in a later round, thus the test examines the rounds.
      for (const [name, count] of Object.entries(reach)) expect(count, `${name}: ${JSON.stringify(reach)}`).toBeGreaterThan(COUNT / 10);
    }, 120_000);

    it(`[TREE.CIRCULAR-LIMIT] a larger limit changes no value of the generated trees, and their monotone equations become stable within the limit without a declaration: contracts ${contracts}`, () => {
      const cases = [1, 2, 3, 4, undefined, 1000].map((limit) => generatedTrees({ seed: contracts, ...(limit === undefined ? {} : { limit }) }));
      const findings: string[] = [];
      const reach = { limited: 0, value: 0 };
      for (let index = 0; index < COUNT; index += 1) {
        const seed = seedOf(index);
        const doc = treeDocument(cases[0] as GeneratedTrees, seed);
        let before: Result | undefined;
        cases.forEach(({ machine }, at) => {
          const { result } = evaluate(machine, doc, CTX);
          const limited = !result.ok && result.error.reason.includes("does not become stable");
          if (limited && at >= 4) findings.push(`seed ${seed}: the case ${at} gives ${result.error.reason}`);
          if (limited) reach.limited += 1;
          if (before?.ok === true && !sameResult(before, result, sameNode)) findings.push(`seed ${seed}: the case ${at} changes the value ${JSON.stringify(before)} to ${JSON.stringify(result)}`);
          before = result;
        });
        if (before?.ok === true) reach.value += 1;
      }
      expect(findings.slice(0, 3)).toEqual([]);
      expect(reach.limited, JSON.stringify(reach)).toBeGreaterThan(COUNT / 10);
      expect(reach.value, JSON.stringify(reach)).toBeGreaterThan(COUNT / 10);
    }, 120_000);
  }
});
