import { context, run } from "@mark1russell7/coeval";
import { seedsFrom } from "@mark1russell7/rigor-generators";
import * as vex from "@mark1russell7/vex";
import { BoolDomain, NumDomain, TextDomain, Vec2Domain } from "@mark1russell7/vex-domains";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type FormulaEngine, SAMPLE_WORKFLOW, checkWorkflow, formulaLanguage, refChoices, renameJob, vexFormulas, workflowGraph, workflowMachine } from "./index.ts";

const engine = vexFormulas(vex, [NumDomain, BoolDomain, TextDomain, Vec2Domain]);
const machine = workflowMachine(formulaLanguage(engine));

const self = (...path: unknown[]): unknown => ({ type: "ref", value: ["self", ...path] });
const names = (...path: unknown[]): unknown => ({ type: "ref", value: ["names", ...path] });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });
const formula = (program: unknown, inputs?: Record<string, unknown>): unknown => ({ type: ["formula", "vex"], value: { program, ...(inputs === undefined ? {} : { inputs }) } });

const value = async (doc: unknown, scope: Record<string, unknown> = {}) => (await run(machine, doc, context({ names: scope }), { perform: () => undefined })).result;

const clone = <T>(doc: T): any => JSON.parse(JSON.stringify(doc));
/** The sample with a condition of the second job. */
function withIf(condition: unknown): any {
  const doc = clone(SAMPLE_WORKFLOW);
  doc.value.jobs.release.value.if = condition;
  return doc;
}

describe("a formula in an expression (D322)", () => {
  it("reads its inputs, and an input is an expression of the workflow", async () => {
    const doc = formula(op("gt", op("multiply", self("price"), self("count")), 100), { price: names("steps", "order", "price"), count: 3 });
    expect(await value(doc, { steps: { order: { price: 40 } } })).toEqual({ ok: true, value: true });
    expect(await value(doc, { steps: { order: { price: 20 } } })).toEqual({ ok: true, value: false });
  });

  it("stands in another expression, and another formula stands in its inputs", async () => {
    const inner = formula(op("add", self("a"), 1), { a: names("inputs", "n") });
    expect(await value({ type: "template", value: ["n = ", formula(op("multiply", self("b"), 2), { b: inner })] }, { inputs: { n: 4 } })).toEqual({ ok: true, value: "n = 10" });
  });

  it("gives a list of the program as a JSON list", async () => {
    const program = { type: "each", value: { axis: { type: ["axes", "list"], value: { list: self("rows") } }, as: ["row"], body: op("multiply", names("row"), 2) } };
    expect(await value(formula(program, { rows: names("inputs", "rows") }), { inputs: { rows: [1, 2, 3] } })).toEqual({ ok: true, value: [2, 4, 6] });
  });

  it("gives the result of the engine for each number", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: -1e6, max: 1e6 }), fc.integer({ min: -1e6, max: 1e6 }), async (a, b) => {
      expect(await value(formula(op("subtract", self("a"), self("b")), { a: names("inputs", "a"), b }), { inputs: { a } })).toEqual({ ok: true, value: a - b });
    }), { seed: seedsFrom(process.env["COEVAL_SEED"], [322])[0] as number, numRuns: 50 });
  });

  it("gives an error value, and it does not throw", async () => {
    const code = async (doc: unknown, scope?: Record<string, unknown>) => {
      const result = await value(doc, scope);
      return result.ok ? result.value : result.error.code;
    };
    // An error of the program keeps its code. A division by zero is a number that is not finite.
    expect(await code(formula(op("divide", self("a"), 0), { a: 1 }))).toBe("#NUM!");
    expect(await code(formula(self("a"), { a: null }))).toBe("#N/A");
    // An error of an input is the error of the formula.
    expect(await code(formula(self("a"), { a: names("inputs", "n", "deep", "er") }), { inputs: {} })).toMatch(/^#/);
    expect(await code(formula({ type: "nothing", value: 1 }))).toBe("#VALUE!");
    // A value of a domain has no JSON form, so it does not get into the record of a run.
    expect(await code(formula(op("vec2", self("a"), 2), { a: 1 }))).toBe("#VALUE!");
    expect(await code(formula(self("a"), { a: { type: "secret", value: "TOKEN" } }))).toBe("#VALUE!");
    expect(await code(formula(self("a", "b"), { a: names("env") }), { env: { b: Object.freeze({ secret: "TOKEN" }) } })).toBe("#VALUE!");
  });

  it("reads a program one time for each document", async () => {
    let reads = 0;
    const counted: FormulaEngine = { name: "counted", read: () => (reads++, { ok: true, program: { run: ({ n }) => ({ ok: true, value: n }) } }) };
    const other = workflowMachine(formulaLanguage(counted));
    const doc = { type: ["formula", "counted"], value: { program: { any: 1 }, inputs: { n: names("n") } } };
    for (const n of [1, 2, 3]) expect((await run(other, doc, context({ names: { n } }), { perform: () => undefined })).result).toEqual({ ok: true, value: n });
    expect(reads).toBe(1);
  });

  it("refuses a bad name of an engine and two engines with one name", () => {
    expect(() => formulaLanguage({ ...engine, name: "a.b" })).toThrow(TypeError);
    expect(() => formulaLanguage(engine, engine)).toThrow(/Two engines/);
  });
});

describe("checkWorkflow with formulas", () => {
  const found = (doc: unknown): unknown[] => checkWorkflow(doc, { formulas: [engine] }).map((issue) => [issue.code, issue.at.join("/")]);
  const at = "value/jobs/release/value/if";

  it("finds no problem in a good formula, also when the program has names of its own", () => {
    const program = { type: "let", value: { bind: { steps: op("add", self("n"), 1) }, body: op("gt", names("steps"), 3) } };
    expect(found(withIf(formula(program, { n: names("inputs", "release") })))).toEqual([]);
  });

  it("finds a bad program, a missing input and a bad reference in an input", () => {
    expect(found(withIf(formula({ type: "nothing", value: 1 })))).toEqual([["formula-program", `${at}/value/program`]]);
    expect(found(withIf(formula(op("gt", self("n"), 3), { m: 1 })))).toEqual([["formula-input", `${at}/value/inputs`]]);
    expect(found(withIf(formula(op("gt", self("n"), 3), { n: names("inputs", "nope") })))).toEqual([["ref-input", `${at}/value/inputs/n`]]);
    expect(found(withIf(formula(op("eq", self("n"), "a"), { n: { type: "secret", value: "REGISTRY_TOKEN" } })))).toContainEqual(["secret-place", `${at}/value/inputs/n`]);
  });

  it("refuses a formula of an engine that the host does not have", () => {
    expect(checkWorkflow(withIf(formula(self("n"), { n: 1 }))).map((issue) => issue.code)).toContain("#KIND?");
  });

  it("takes a formula in the data of a literal as data", () => {
    expect(found(withIf(op("eq", { type: "lit", value: formula(1) }, 1)))).toEqual([]);
  });
});

describe("the graph and the edits of a workflow with a formula", () => {
  it("follow the inputs, and not the program", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    const program = op("eq", self("steps", "test", "secretField"), names("steps"));
    const condition = formula(program, { steps: names("needs", "build", "outputs", "folder") });
    doc.value.jobs.release.value.steps[0].value.if = condition;
    expect(workflowGraph(doc).edges).toContainEqual({ from: "job:build", to: "step:release:0", kind: "data" });

    const renamed = renameJob(doc, "build", "make");
    if (!renamed.ok) throw new Error(renamed.why);
    const after = (renamed.doc as any).value.jobs.release.value.steps[0].value.if;
    expect(after).toEqual(formula(program, { steps: names("needs", "make", "outputs", "folder") }));

    const labels = refChoices(doc, ["value", "jobs", "build", "value", "outputs", "x"]).map((choice) => JSON.stringify(choice));
    expect(labels.join()).not.toContain("secretField");
  });
});
