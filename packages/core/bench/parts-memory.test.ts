import { describe, expect, it } from "vitest";
import { type Json, splitParts } from "../src/index.ts";
import { callMemory, exposedGc } from "./memory.ts";

const gc = exposedGc();
const CALLS = 20_000;

type PartsShape = Parameters<typeof splitParts>[0];

/** This function gives the median bytes that one split allocates, over five measures of 20000 splits. */
function bytesOf(shape: PartsShape, value: Json): number {
  let kept: unknown;
  const calls = (): void => {
    for (let index = 0; index < CALLS; index += 1) kept = splitParts(shape, value);
  };
  calls();
  const reads = Array.from({ length: 5 }, () => callMemory(gc, calls).allocated / CALLS).sort((a, b) => a - b);
  expect(kept).toMatchObject({ ok: true });
  return reads[2] as number;
}

/*
 * A compile splits each node of a document one time, thus a chain with 200 steps makes thousands of splits. A split that
 * makes its helper functions at each call allocates 1000 bytes or more for a value that is one part.
 */
describe("the memory of the split of a value into its parts", () => {
  it("allocates less than 600 bytes for a value that is one part", () => {
    expect(bytesOf({ shape: "term", of: "lit" }, 3)).toBeLessThan(600);
  });

  it("allocates less than 3000 bytes for a record with three named fields", () => {
    expect(bytesOf({ shape: "record", fields: ["cond", "then", "else"], of: "lit" }, { cond: 1, then: 2, else: 3 })).toBeLessThan(3000);
  });
});
