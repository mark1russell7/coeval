import { readFileSync } from "node:fs";
import type { PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import type { BenchCase, BenchRun } from "./merge.ts";
import { readBars, readUnit, seeded, SERIES_FILE, seriesOf, type Series } from "./series.ts";

/** This function gives the rounds of one case, with a small jitter. */
const pair = (rounds: number, offset: number): PairedTime[] =>
  Array.from({ length: rounds }, (_, index) => ({ case: "x", round: offset + index, first: index % 2 === 0 ? "a" : "b", a: 1, b: 1 + 0.002 * ((index % 5) - 2) }));

/** This function gives a run of one case whose two arms take the same time. */
function runOf(run: string, offset: number, rounds = 24): BenchRun {
  const item: BenchCase = { name: "x", baseNs: 1e6, headNs: 1e6, change: 0, noise: 0, head: pair(rounds, offset), aa: pair(rounds, offset) };
  return { run, cpu: "a CPU", node: "26", rounds, arms: { base: "a", head: "a" }, cases: [item] };
}

const PAIR = [runOf("1", 0), runOf("2", 24)] as const;

describe("the series of the Speed gate (K225, D327)", () => {
  it("cuts the rounds and slows only the head arm", () => {
    const slow = seeded(PAIR[0], 12, 2).cases[0];
    const plain = PAIR[0].cases[0];
    expect(slow?.head).toHaveLength(12);
    expect(slow?.aa).toEqual(plain?.aa?.slice(0, 12));
    expect(slow?.head?.[0]?.a).toBe(1);
    expect((slow?.head?.[0]?.b ?? 0) / (plain?.head?.[0]?.b ?? 1)).toBeGreaterThan(1.02);
    expect(seeded(PAIR[0], 24, 0)).toEqual(PAIR[0]);
  });

  it("reads equal arms as not slower, and a seeded slowdown as slower, with the two rules", () => {
    const plain = readUnit("7/1", PAIR, 24, 0);
    const slow = readUnit("7/1", PAIR, 24, 2);
    expect(plain).toMatchObject({ mixed: false, cases: 1, hold: { slower: 0, unread: 0 }, gate: { slower: 0, unread: 0 } });
    expect(slow).toMatchObject({ hold: { slower: 1 }, gate: { slower: 1 } });
    const series = seriesOf([plain, slow, { ...plain, unit: "7/3" }, { ...slow, unit: "8/1", hold: { slower: 0, unread: 1 } }]);
    expect(series.runs).toEqual({ 7: 2, 8: 1 });
    expect(series.rows.find((row) => row.rule === "hold" && row.multiple === 2)).toMatchObject({ units: 2, blocked: 1, blind: 1 });
    expect(series.rows.find((row) => row.rule === "gate" && row.multiple === 0)).toMatchObject({ units: 2, blocked: 0, blind: 0 });
  });

  it("keeps the counts that the decision states", () => {
    const series = JSON.parse(readFileSync(SERIES_FILE, "utf8")) as Series;
    const units = Object.values(series.runs).reduce((sum, count) => sum + count, 0);
    const bars = readBars(series.rows);
    expect(bars.map(({ rule, rounds, units: count, falseBlocks, quiet, unitPower, casePower }) => [rule, rounds, count, falseBlocks, quiet, unitPower, casePower])).toEqual([
      ["hold", 12, 157, 2, true, 1, undefined],
      ["gate", 12, 157, 0, true, undefined, undefined],
      ["hold", 24, 37, 0, false, 1, 2],
      ["gate", 24, 37, 0, false, undefined, undefined],
      ["hold", 48, 37, 0, false, 1, 1.5],
      ["gate", 48, 37, 0, false, 2, undefined],
    ]);
    expect(units).toBe(157);
    expect(bars[0]?.upper).toBeCloseTo(0.0453, 4);
  });
});
