import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { typed, type Json } from "@mark1russell7/coeval";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";
import { SITE_WORLD } from "../glyphs/View.tsx";
import { stepNames } from "./contract.ts";
import { countOrders, permutations } from "./orders.ts";
import { swapResult } from "./swap.ts";

const component = (name: string): string => readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), "utf8");
const name = (key: string): Json => ({ type: "ref", value: ["names", key] });

describe("the swap diagram", () => {
  const sum = typed("add", [2, 3]);
  const five = typed("number", 5);

  it("gives the same result for equal parts of a parent that evaluates", () => {
    for (const part of [sum, five]) expect(swapResult(SITE_MACHINE, "evaluate", part)).toMatchObject({ ok: true, value: 50 });
  });

  it("gives another result for each part of a parent that inspects", () => {
    expect(swapResult(SITE_MACHINE, "inspect", sum)).toMatchObject({ ok: true, value: "add" });
    expect(swapResult(SITE_MACHINE, "inspect", five)).toMatchObject({ ok: true, value: "number" });
  });

  it("gives the error of the kernel for a part with an error", () => {
    expect(swapResult(SITE_MACHINE, "evaluate", typed("add", ["x", 3]))).toMatchObject({ ok: false, error: { code: "#VALUE!" } });
  });
});

describe("the names of a step", () => {
  const steps: readonly Json[] = [
    { type: "add", value: [1, 2], name: "a" },
    { type: "multiply", value: [name("a"), 10], name: "b" },
    { type: "log", value: [name("b")] },
    { type: "add", value: [name("a"), name("b")], name: "c" },
  ];

  // The kernel also gives each step the name `last`: the result of the step before it.
  it("gives the earlier names and the later names, from the scope rules of the kernel", () => {
    expect(steps.map((_, step) => stepNames(SITE_WORLD, steps, step))).toEqual([
      { before: [], after: ["b", "c"] },
      { before: ["a", "last"], after: ["c"] },
      { before: ["a", "b", "last"], after: ["c"] },
      { before: ["a", "b", "last"], after: [] },
    ]);
  });
});

describe("the count of the orders", () => {
  it("counts the allowed orders and all of the orders", () => {
    const steps = [
      { id: "a", reads: [], effect: false },
      { id: "b", reads: ["a"], effect: false },
      { id: "c", reads: [], effect: true },
      { id: "d", reads: [], effect: true },
    ];
    expect(countOrders(steps)).toEqual({ allowed: 6, total: 24 });
    expect(countOrders(steps.slice(0, 2))).toEqual({ allowed: 1, total: 2 });
    expect(countOrders([])).toEqual({ allowed: 1, total: 1 });
    expect(new Set(permutations(["a", "b", "c"]).map((order) => order.join(""))).size).toBe(6);
  });
});

describe("the answers of the diagrams", () => {
  it("come from the library modules, not from the text of a component", () => {
    expect(component("OrderDiagram")).not.toMatch(/of 120 orders/);
    expect(component("OrderDiagram")).toContain("countOrders(");
    expect(component("DirectionDiagram")).not.toContain("STEP_NAMES");
    expect(component("DirectionDiagram")).toContain("stepNames(SITE_WORLD");
    expect(component("SwapDiagram")).toContain("swapResult(SITE_MACHINE");
    expect(component("SwapDiagram")).not.toMatch(/\* 10/);
    expect(component("ScheduleDiagram")).toContain("fourSchedules(SITE_MACHINE");
    expect(component("ScheduleDiagram")).not.toContain("evaluate(");
  });
});
