import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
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

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the size of the hot functions of a resolution", () => {
  it("keeps `collapse` small enough for V8 to put it into both places of the walk", async () => {
    const index = CASES.findIndex((one) => one.name === CASE);
    expect(index).toBeGreaterThanOrEqual(0);
    const file = await bundle(INDEX, "inline", dir);
    // The size of the bytecode does not depend on the load of the machine, thus this test reads no clock.
    const args = ["--print-bytecode", "--print-bytecode-filter=collapse", file, "child", String(index), "1"];
    const child = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 1 << 26 });
    expect(child.status).toBe(0);
    const sizes = [...child.stdout.matchAll(/^Bytecode length: (\d+)$/gm)].map((match) => Number(match[1]));
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThanOrEqual(MOST_BYTES);
  }, 30000);
});
