import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { type AaPairs, type Edges, isThin, marginOf as marginWith, marginText, slopeNoise } from "./margin.ts";

const EDGES = { bandTop: 1.052, bandBottom: 0.948, upper: 1.2 };
const SIZES = [250, 500, 1000, 2000];
/** The A/A pairs of runs with no noise. */
const QUIET: AaPairs = { ratios: [[1], [1]], sizes: SIZES };

/** This function gives the margin of runs whose A/A pairs have no noise. */
function marginOf(interval: { readonly low: number; readonly high: number }, runs: readonly (readonly number[])[], edges: Edges | { readonly upper: number }) {
  return marginWith(interval, runs, edges, QUIET);
}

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

describe("the A/A floor of the spread (D402)", () => {
  it("gives the noise of a slope from the noise of one rung", () => {
    // One rung is 1 % slower or faster in each pair. The log sizes 0, 1, 2 and 3 times ln 2 have the sum of squares 5 ln(2)^2.
    const step = 0.01;
    const pairs = { ratios: [[Math.exp(step)], [Math.exp(-step)]], sizes: SIZES };
    const rung = Math.sqrt((4 * step ** 2) / 3) / Math.SQRT2;
    expect(slopeNoise(pairs)).toBeCloseTo(rung / (Math.sqrt(5) * Math.LN2), 12);
    // An offset that all runs share is noise too: the two documents are equal.
    expect(slopeNoise({ ratios: [[Math.exp(step)], [Math.exp(step)]], sizes: SIZES })).toBeCloseTo(slopeNoise(pairs), 12);
    expect(slopeNoise(QUIET)).toBe(0);
  });

  it("keeps a verdict when a round gives no ratio, and does not pass a run with no ratio", () => {
    // The bytes of an arm less the empty measure can be 0 or less. JSON writes a NaN as null.
    const gap = [0, -1, Number.NaN, null as unknown as number, 1];
    expect(slopeNoise({ ratios: [gap, [1]], sizes: SIZES })).toBe(0);
    const none = marginWith({ low: 1, high: 1.01 }, [[1], [1.01]], EDGES, { ratios: [[0, Number.NaN], [1]], sizes: SIZES });
    expect([none.spreads, isThin(none), marginText(none)]).toEqual([0, true, "0.052 to the band top, 0.0 spreads of the A/A pairs"]);
  });

  it("makes a margin thin when the runs agree by chance and their A/A pairs do not", () => {
    const interval = { low: 1.04, high: 1.046 };
    const runs = [[1.043], [1.0431], [1.0432]];
    const noisy = { ratios: [[1.05], [0.95], [1.04]], sizes: SIZES };
    expect(isThin(marginWith(interval, runs, EDGES, QUIET))).toBe(false);
    const read = marginWith(interval, runs, EDGES, noisy);
    expect([read.edge, isThin(read), read.spread, read.from]).toEqual(["band top", true, slopeNoise(noisy), "A/A pairs"]);
    // The floor changes no distance, thus a walk over an edge stays a block.
    expect(marginWith({ low: 1.06, high: 1.07 }, runs, EDGES, noisy).distance).toBeCloseTo(-0.008, 12);
    // One run has no spread, with or without its A/A pairs.
    expect(marginWith(interval, [[1.043]], EDGES, { ratios: [[1.05]], sizes: SIZES }).spread).toBeNaN();
  });
});

/** This function starts the merge of the ladder on runs whose rounds have the given slopes, with the gate that blocks. */
function merge(
  slopes: readonly (readonly number[])[],
  byteSlopes: readonly (readonly number[])[] = slopes.map((rounds) => rounds.map(() => 1)),
  aa: readonly (readonly number[])[] = slopes.map((rounds) => rounds.map(() => 1)),
) {
  const folder = mkdtempSync(join(tmpdir(), "ladder-margin-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const files = slopes.map((rounds, index) => {
    const ones = rounds.map(() => 1);
    const walk = { name: "steps", ns: [1, 2, 4, 8], slopes: rounds, aa: aa[index], counts: [1, 2, 4, 8], bytes: [1, 2, 4, 8], byteSlopes: byteSlopes[index], byteAa: ones };
    const file = join(folder, `run-${index}.json`);
    writeFileSync(file, JSON.stringify({ run: `${index}`, cpu: "test", node: "test", levels: SIZES, rounds: rounds.length, passes: 1, seconds: 1, memorySeconds: 1, baseBytes: 0, walks: [walk] }));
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

  it("fails a walk near an edge whose runs agree, when its A/A pairs are noisy", { timeout: 60_000 }, () => {
    // Each A/A band holds 1, thus each run counts. The medians of the pairs are 4 % apart.
    const pairs = [1.02, 0.98, 1.02].map((center) => Array.from({ length: 12 }, (_, index) => center + (index - 5.5) / 100));
    const near = [run(1.045), run(1.0451), run(1.0452)];
    expect(merge(near).code).toBe(0);
    const noisy = merge(near, undefined, pairs);
    expect([noisy.code, /too thin.*The time of steps/.test(noisy.out)]).toEqual([4, true]);
  });
});

/** The records of one walk on one runner. */
interface RecordedWalk {
  readonly name: string;
  readonly slopes: readonly number[];
  readonly aa: readonly number[];
  readonly faultSlopes: readonly number[];
  readonly faultAa: readonly number[];
}

/** Two sets of `ladder-plain`, each with the slopes and the A/A ratios of five runners. */
interface Recorded {
  readonly scheduled: { readonly runs: readonly { readonly walks: readonly RecordedWalk[] }[] };
  readonly noisy: { readonly runs: readonly Pick<RecordedWalk, "slopes" | "aa">[] };
}

describe("the gate of the ladder on the records of CI (D402)", () => {
  const record = JSON.parse(readFileSync(new URL("ladder-record.json", import.meta.url), "utf8")) as Recorded;
  /** The records of one walk, one item for each runner. */
  const walk = (name: string) => record.scheduled.runs.map((run) => run.walks.find((item) => item.name === name) as RecordedWalk);

  it.each(["typeCheck of steps", "typeCheck of binders"])("passes %s, gives 4 for a planted loss that reaches the last spread, and 3 for a slope over the edge", { timeout: 60_000 }, (name) => {
    const runs = walk(name);
    const plant = (loss: number) => merge(runs.map((item) => item.slopes.map((slope) => slope + loss)), undefined, runs.map((item) => item.aa));
    const clean = plant(0);
    const text = clean.out.split("\n").find((line) => line.startsWith("MEASURE ")) ?? "";
    const { margin } = (JSON.parse(text.slice("MEASURE ".length)) as { walks: [{ margin: { distance: number; spread: number; spreads: number } }] }).walks[0];
    expect([clean.code, margin.spreads > 2]).toEqual([0, true]);
    // The loss leaves half a spread to the edge. The verdict of the walk still passes, and the margin does not.
    const thin = plant(margin.distance - margin.spread / 2);
    expect([thin.code, /Gate .*: pass\./.test(thin.out), /too thin.*The time of steps/.test(thin.out)]).toEqual([4, true, true]);
    expect(plant(margin.distance + margin.spread).code).toBe(3);
    // The seeded slope of 1.25 of the same runners.
    const fault = merge(runs.map((item) => item.faultSlopes), undefined, runs.map((item) => item.faultAa));
    expect([fault.code, /steps is not linear/.test(fault.out)]).toEqual([3, true]);
  });

  it("does not pass a set whose equal documents read 8 % to 26 % apart", { timeout: 60_000 }, () => {
    const { runs } = record.noisy;
    const noisy = merge(runs.map((run) => run.slopes), undefined, runs.map((run) => run.aa));
    expect([noisy.code, /Gate .*: pass\./.test(noisy.out), /too thin.*0\.9 spreads of the A\/A pairs/.test(noisy.out)]).toEqual([4, true, true]);
    // The slopes alone look stable: with quiet pairs the same set passes.
    expect(merge(runs.map((run) => run.slopes)).code).toBe(0);
  });
});
