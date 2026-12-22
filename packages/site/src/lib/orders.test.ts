import { describe, expect, it } from "vitest";
import { permutations, trialOrder } from "./orders.ts";

const STEPS = ["a", "b", "c", "d", "e"];

describe("the orders of the steps", () => {
  it("are each order one time", () => {
    const all = permutations(STEPS).map((order) => order.join(""));
    expect(all).toHaveLength(120);
    expect(new Set(all).size).toBe(120);
    expect(permutations([])).toEqual([[]]);
  });

  it("have the same random order for the same trial, and other orders for the next trials", () => {
    const first = [1, 2, 3, 4, 5, 6].map((count) => trialOrder(STEPS, count).join(""));
    expect([1, 2, 3, 4, 5, 6].map((count) => trialOrder(STEPS, count).join(""))).toEqual(first);
    expect(new Set(first).size).toBeGreaterThan(3);
    for (const order of first) expect([...order].sort().join("")).toBe("abcde");
  });
});
