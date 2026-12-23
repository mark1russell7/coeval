import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { isThin, marginOf, marginText } from "./margin.ts";

const EDGES = { bandTop: 1.052, bandBottom: 0.948, upper: 1.2 };

describe("the margin of a ladder walk (D343)", () => {
  it("reads the nearest edge in spreads of the runs", () => {
    // The runs have the medians 1.00, 1.02 and 1.04, thus a standard deviation of 0.02.
    const runs = [[1], [1.02], [1.04]];
    const far = marginOf({ low: 1.01, high: 1.03 }, runs, EDGES);
    expect(far.edge).toBe("band top");
    expect(far.spreads).toBeCloseTo(2.1, 5);
    expect(isThin(far)).toBe(false);
    // The old case: a wide interval whose upper end is 0.006 under the bound.
    const near = marginOf({ low: 0.882, high: 1.194 }, runs, EDGES);
    expect([near.edge, marginText(near), isThin(near)]).toEqual(["upper bound", "0.006 to the upper bound, 0.3 spreads", true]);
    // A slope under the band has the edge at its bottom.
    expect(marginOf({ low: 0.94, high: 0.95 }, runs, EDGES).edge).toBe("band bottom");
    // The memory verdict has only the upper bound, thus a slope far under 1 is far from it.
    expect(isThin(marginOf({ low: 0.4, high: 0.5 }, runs, { upper: 1.2 }))).toBe(false);
  });

  it("gives no read for one run, and no end for runs with no variation", () => {
    const one = marginOf({ low: 1, high: 1.199 }, [[1.1]], EDGES);
    expect([Number.isNaN(one.spreads), isThin(one), marginText(one)]).toEqual([true, false, "0.001 to the upper bound, no spread"]);
    const same = marginOf({ low: 1, high: 1 }, [[1], [1]], EDGES);
    expect([same.spreads, isThin(same)]).toEqual([Number.POSITIVE_INFINITY, false]);
    expect(isThin(marginOf({ low: 1.052, high: 1.06 }, [[1.05], [1.05]], EDGES))).toBe(true);
  });
});

/** This function starts the merge of the ladder on runs whose rounds have the given slopes, with the gate that blocks. */
function merge(slopes: readonly (readonly number[])[], byteSlopes: readonly (readonly number[])[] = slopes.map((rounds) => rounds.map(() => 1))) {
  const folder = mkdtempSync(join(tmpdir(), "ladder-margin-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const files = slopes.map((rounds, index) => {
    const ones = rounds.map(() => 1);
    const walk = { name: "steps", ns: [1, 2, 4, 8], slopes: rounds, aa: ones, counts: [1, 2, 4, 8], bytes: [1, 2, 4, 8], byteSlopes: byteSlopes[index], byteAa: ones };
    const file = join(folder, `run-${index}.json`);
    writeFileSync(file, JSON.stringify({ run: `${index}`, cpu: "test", node: "test", levels: [1, 2, 4, 8], rounds: rounds.length, passes: 1, seconds: 1, memorySeconds: 1, baseBytes: 0, walks: [walk] }));
    return file;
  });
  const done = spawnSync(process.execPath, [fileURLToPath(new URL("ladder.ts", import.meta.url)), "merge", ...files], {
    encoding: "utf8",
    env: { ...process.env, LADDER_BLOCK: "1", GITHUB_STEP_SUMMARY: "" },
  });
  return { code: done.status, out: done.stdout };
}

describe("the gate of the ladder", () => {
  const run = (center: number): number[] => Array.from({ length: 12 }, (_, index) => center + (index - 5.5) / 1000);

  it("passes a walk far from each edge, fails a walk that passes by chance, and blocks a walk over the edge", { timeout: 60_000 }, () => {
    const far = merge([run(1), run(1.004), run(1.008)]);
    expect([far.code, /Gate .*: pass\./.test(far.out)]).toEqual([0, true]);
    // The pooled interval meets the band at its top, and the medians of the runs move by more than that distance.
    const thin = merge([run(1.02), run(1.05), run(1.08)]);
    expect([thin.code, /Gate .*: pass\./.test(thin.out)]).toEqual([4, true]);
    expect(thin.out).toMatch(/Margins \(D343\): too thin.*The time of steps/);
    const block = merge([run(1.3), run(1.31), run(1.32)]);
    expect([block.code, /steps is not linear/.test(block.out)]).toEqual([3, true]);
    // The memory has the same rule at its bound.
    const memory = merge([run(1), run(1.004), run(1.008)], [run(1.15), run(1.18), run(1.21)]);
    expect([memory.code, /too thin.*The memory of steps/.test(memory.out)]).toEqual([4, true]);
    // One run has no spread, thus the flip row with one run keeps its read.
    expect(merge([run(1.045)]).code).toBe(0);
  });
});

describe("the pull request job of the ladder (D164, D343)", () => {
  it("stays green on a block and on a thin margin, and turns red on each other failure", () => {
    const workflow = readFileSync(fileURLToPath(new URL("../../../.github/workflows/measure.yml", import.meta.url)), "utf8");
    const step = /run: node packages\/core\/bench\/ladder\.ts merge [^|\n]*(\|\|[^\n]*)/.exec(workflow)?.[1];
    if (step === undefined) throw new Error("measure.yml has no merge step of the ladder");
    // The shell runs the end of the step after a command that gives the exit code of the gate.
    const green = (code: number): boolean => spawnSync("bash", ["-e", "-o", "pipefail", "-c", `(exit ${code}) ${step}`]).status === 0;
    expect([0, 1, 2, 3, 4, 5].filter(green)).toEqual([0, 3, 4]);
  });
});
