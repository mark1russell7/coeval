import { describe, expect, it } from "vitest";
import { scaled, seedAt } from "./corpus.test-support.ts";
import { checkSteps, dataEdges, effectEdges, isAllowedOrder, layers, random, type StepSpec } from "./index.ts";

const steps: readonly StepSpec[] = [
  { id: "a", reads: [], effect: false },
  { id: "b", reads: [], effect: false },
  { id: "c", reads: ["a", "b"], effect: false },
  { id: "d", reads: [], effect: true },
  { id: "e", reads: ["c"], effect: true },
];

describe("order of a sequence", () => {
  it("[ORDER.EDGES] gives the data edges and the effect edges", () => {
    expect(dataEdges(steps)).toEqual([
      ["a", "c"],
      ["b", "c"],
      ["c", "e"],
    ]);
    expect(effectEdges(steps)).toEqual([["d", "e"]]);
  });

  it("[ORDER.ALLOWED] allows each order that obeys the edges", () => {
    expect(isAllowedOrder(steps, ["a", "b", "c", "d", "e"])).toBe(true);
    expect(isAllowedOrder(steps, ["d", "b", "a", "c", "e"])).toBe(true);
    expect(isAllowedOrder(steps, ["c", "a", "b", "d", "e"])).toBe(false);
    expect(isAllowedOrder(steps, ["a", "b", "c", "e", "d"])).toBe(false);
    expect(isAllowedOrder(steps, ["a", "b", "c", "d"])).toBe(false);
    expect(isAllowedOrder(steps, ["a", "a", "c", "d", "e"])).toBe(false);
  });

  it("[ORDER.LAYERS] puts independent steps in one layer", () => {
    expect(layers(steps)).toEqual([["a", "b", "d"], ["c"], ["e"]]);
  });

  it("[ORDER.CHECK] finds a read of a later step and a read of an unknown name", () => {
    expect(
      checkSteps([
        { id: "x", reads: ["y"], effect: false },
        { id: "y", reads: ["z"], effect: false },
      ]),
    ).toEqual([
      { step: "x", reads: "y", problem: "read-before-defined" },
      { step: "y", reads: "z", problem: "unknown-name" },
    ]);
  });

  it("[ORDER.DUPLICATE] gives a finding for two steps with one ID, and each read reaches the first step", () => {
    const twice: readonly StepSpec[] = [
      { id: "a", reads: [], effect: false },
      { id: "b", reads: ["a"], effect: false },
      { id: "a", reads: ["b"], effect: false },
      { id: "c", reads: ["a"], effect: false },
      { id: "a", reads: [], effect: false },
    ];
    const finding = { step: "a", reads: "a", problem: "duplicate-id" };
    expect(checkSteps(twice)).toEqual([finding, finding]);
    expect(layers(twice)).toEqual([["a", "a"], ["b", "c"], ["a"]]);
    // No order of the names tells the two steps apart, thus no order is permitted.
    expect(isAllowedOrder(twice, ["a", "b", "a", "c", "a"])).toBe(false);
    expect(isAllowedOrder(twice.slice(0, 3), ["a", "b", "z"])).toBe(false);
  });

  it("[ORDER.LINEAR] reads each step a fixed number of times", () => {
    const count = 2000;
    let read = 0;
    const long = Array.from({ length: count }, (_, index): StepSpec => ({
      get id() {
        read += 1;
        return `s${index}`;
      },
      reads: index === 0 ? [] : [`s${index - 1}`, "s0"],
      effect: index % 2 === 0,
    }));
    const order = long.map((step) => step.id);
    const work = (run: () => unknown): number => {
      read = 0;
      run();
      return read / count;
    };
    expect(work(() => checkSteps(long))).toBeLessThanOrEqual(8);
    expect(work(() => dataEdges(long))).toBeLessThanOrEqual(8);
    expect(work(() => layers(long))).toBeLessThanOrEqual(8);
    expect(work(() => isAllowedOrder(long, order))).toBeLessThanOrEqual(8);
    expect(layers(long)).toHaveLength(count);
  });

  it("[ORDER.LINEAR] permits a step that reads 300000 names", () => {
    const wide: readonly StepSpec[] = [
      { id: "a", reads: [], effect: false },
      { id: "b", reads: Array<string>(300_000).fill("a"), effect: false },
    ];
    expect(layers(wide)).toEqual([["a"], ["b"]]);
  });

  it("[ORDER.LAYERS] gives the longest path of the data edges and the effect edges", () => {
    const { int, chance } = random(seedAt(4100));
    for (let run = 0; run < scaled(300); run += 1) {
      const count = int(12);
      const drawn = Array.from({ length: count }, (_, index): StepSpec => ({
        id: `s${index}`,
        reads: Array.from({ length: int(4) }, () => `s${int(count + 1)}`),
        effect: chance(0.4),
      }));
      const edges = [...dataEdges(drawn), ...effectEdges(drawn)];
      const longest = (id: string): number => edges.reduce((most, [before, after]) => (after === id ? Math.max(most, longest(before) + 1) : most), 0);
      const found = layers(drawn);
      for (const step of drawn) expect(found.findIndex((layer) => layer.includes(step.id))).toBe(longest(step.id));
      expect(isAllowedOrder(drawn, found.flat())).toBe(true);
    }
  });
});
