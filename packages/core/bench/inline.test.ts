import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CASES } from "./cases.ts";
import { bundle } from "./paths.ts";

const INDEX = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const CASE = "a reference with a step document";
const dir = mkdtempSync(join(tmpdir(), "coeval-inline-"));

/**
 * The most bytes of bytecode of `collapse`. The walk of a path calls it at the root and at each step. V8 puts at most
 * 920 bytes of functions into one function. With 283 bytes, both calls got a copy of the function. With 291 bytes, only
 * one call got a copy. The bound keeps some room below that edge.
 */
const MOST_BYTES = 275;

/** The case whose short walk ends at the answer of a host thing. */
const HOST_CASE = "a reference into a host thing with resolve";

/** The case that calls the code of an envelope from the evaluation of a plan. */
const ENVELOPE_CASE = "a reference through an envelope";
/**
 * The most bytes of bytecode of `placedCall`, the function that calls the evaluator of each document of a plan. The
 * first optimizing compiler of V8 (Maglev) puts a function into its caller only when the function has less than 100
 * bytes. With 120 bytes, `evaluate` called it, and each evaluation of an envelope was slower.
 */
const MOST_CALL_BYTES = 99;

/** The case that evaluates a tree and reads its attributes. */
const TREE_CASE = "the same tree, with a list of reads";
/**
 * The most bytes of bytecode of `treeNode`. It evaluates each node of a tree, and only the root needs the second
 * evaluation after an overflow (TREE.LONG-CHAIN). With the code of the root in it, it had 678 bytes, and V8 made its
 * machine code later and with more work. It now has 216 bytes.
 */
const MOST_NODE_BYTES = 300;
/** The functions that V8 calls for each node and for each attribute of a tree. */
const TREE_FUNCTIONS = ["treeNode", "read", "climb"];

/** The case that reads four steps from a name that holds a record. Each reference asks if its first name holds an error. */
const PATH_CASE = "PLAN.PATH the same path, without the declaration";
/**
 * The most bytes of bytecode of `isHeld`. It has 31 bytes and one read of a field. With a read of the prototype it had
 * 88 bytes and two calls. V8 then kept the code of a reference out of `evaluate`, and a reference was 10 % slower.
 */
const MOST_HELD_BYTES = 40;

let file = "";

beforeAll(async () => {
  file = await bundle(INDEX, "inline", dir);
}, 30000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** This function gives the bytecode of each function with a name, after one call of a case. It reads no clock. */
function bytecodeOf(name: string, of: string): string {
  const index = CASES.findIndex((one) => one.name === of);
  expect(index).toBeGreaterThanOrEqual(0);
  const child = spawnSync(process.execPath, ["--print-bytecode", `--print-bytecode-filter=${name}`, file, "child", String(index), "1"], { encoding: "utf8", maxBuffer: 1 << 26 });
  expect(child.status).toBe(0);
  return child.stdout;
}

/** This function gives the count of bytes of each function in a text of bytecode. */
function sizesOf(bytecode: string): number[] {
  return [...bytecode.matchAll(/^Bytecode length: (\d+)$/gm)].map((match) => Number(match[1]));
}

describe("the size of the hot functions of a resolution", () => {
  it("keeps `collapse` small enough for V8 to put it into both places of the walk", () => {
    const sizes = sizesOf(bytecodeOf("collapse", CASE));
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThanOrEqual(MOST_BYTES);
  }, 30000);
});

describe("the end of a short walk", () => {
  it("has the test for a reference in `endsAtRef`, thus V8 examines one function at each end and not two", () => {
    const bytecode = bytecodeOf("endsAtRef", HOST_CASE);
    expect(sizesOf(bytecode)).toHaveLength(1);
    expect(bytecode).toContain("TestTypeOf");
  }, 30000);
});

describe("the size of the call of an evaluator", () => {
  it("keeps `placedCall` small enough for the first optimizing compiler of V8 to put it into its caller", () => {
    const sizes = sizesOf(bytecodeOf("placedCall", ENVELOPE_CASE));
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThanOrEqual(MOST_CALL_BYTES);
  }, 30000);
});

describe("the test for a held error", () => {
  it("[HELD.SYMBOL] reads one field and calls no function, because each reference calls `isHeld`", () => {
    const bytecode = bytecodeOf("isHeld", PATH_CASE);
    const sizes = sizesOf(bytecode);
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThanOrEqual(MOST_HELD_BYTES);
    expect(bytecode).not.toMatch(/ Call[A-Z]/);
  }, 30000);
});

describe("the hot functions of a tree", () => {
  it("keeps the code of the root out of `treeNode`", () => {
    const sizes = sizesOf(bytecodeOf("treeNode", TREE_CASE));
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThanOrEqual(MOST_NODE_BYTES);
  }, 30000);

  it.each(TREE_FUNCTIONS)("makes no context of V8 at each call of `%s`", (name) => {
    const bytecode = bytecodeOf(name, TREE_CASE);
    expect(sizesOf(bytecode).length).toBeGreaterThan(0);
    expect(bytecode).not.toContain("CreateFunctionContext");
  }, 30000);
});
