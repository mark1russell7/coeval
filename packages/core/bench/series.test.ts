import { readFileSync } from "node:fs";
import type { PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import type { BenchCase, BenchRun } from "./merge.ts";
import { BARS, flipsOf, mixedPair, pairVerdict, readBars, readUnit, seeded, SERIES_FILE, seriesOf, slowdownOf, typicalUnits, type FlipFixture, type Series, type UnitRead } from "./series.ts";

/** This function gives the rounds of one case, with a small jitter. */
const pair = (rounds: number, offset: number): PairedTime[] =>
  Array.from({ length: rounds }, (_, index) => ({ case: "x", round: offset + index, first: index % 2 === 0 ? "a" : "b", a: 1, b: 1 + 0.002 * ((index % 5) - 2) }));

/** This function gives a run of one case whose two arms take the same time. */
function runOf(run: string, offset: number, rounds = 24): BenchRun {
  const item: BenchCase = { name: "x", baseNs: 1e6, headNs: 1e6, change: 0, noise: 0, head: pair(rounds, offset), aa: pair(rounds, offset) };
  return { run, cpu: "a CPU", node: "26", rounds, arms: { base: "a", head: "a" }, cases: [item] };
}

const PAIR = [runOf("1", 0), runOf("2", 24)] as const;

/** This function gives the case of 12 rounds whose head arm takes `ratio` times the time of the base. */
function slowed(ratio: number, offset: number): BenchCase {
  const [item] = runOf("1", offset, 12).cases;
  if (item === undefined) throw new Error("The run has no case.");
  return { ...item, head: pair(12, offset).map((record) => ({ ...record, b: record.b * ratio })) };
}

describe("the rule before D404, which the series reads (D114, D183)", () => {
  it("pools the rounds of two jobs on one CPU model, and jobs with opposite directions cannot decide", () => {
    expect(pairVerdict(slowed(1.1, 0), slowed(1.1, 12))).toBe("slower");
    expect(pairVerdict(slowed(1.003, 0), slowed(1.002, 12))).toBe("same");
    expect(pairVerdict(slowed(1.1, 0), slowed(0.95, 12))).toBe("cannot decide");
    expect(pairVerdict({ ...slowed(1, 0), different: "1 and 2" }, slowed(1, 12))).toBe("different results");
    expect(pairVerdict(slowed(1, 0), undefined)).toBe("one run only");
  });

  it("takes the verdict of the two jobs of a mixed pair only when they agree", () => {
    const mixed = (first: number, second: number): string => pairVerdict(slowed(first, 0), slowed(second, 12), ["1", "2"], true);
    expect([mixed(1.1, 1.1), mixed(1.003, 1.002), mixed(0.9, 0.9), mixed(1.1, 1.003), mixed(1.1, 0.9)]).toEqual(["slower", "same", "faster", "no read", "no read"]);
    const [one] = PAIR;
    expect(mixedPair([{ ...one, cpu: "a" }, { ...one, cpu: "b" }])).toBe("a + b");
    expect(mixedPair([one, one])).toBeUndefined();
    expect(mixedPair([one, undefined])).toBeUndefined();
  });
});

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
    expect(series.rows.find((row) => row.rule === "hold" && row.multiple === 2)).toMatchObject({ units: 2, blocked: 1, blind: 1, runs: 2, blockedRuns: 1 });
    expect(series.rows.find((row) => row.rule === "gate" && row.multiple === 0)).toMatchObject({ units: 2, blocked: 0, blind: 0, runs: 1, blockedRuns: 0 });
  });

  it("counts the units of one control run as one run, thus one control run cannot meet the bar of false blocks alone", () => {
    const plain = readUnit("7/1", PAIR, 24, 0);
    const units = (count: number, name: (index: number) => string): UnitRead[] => Array.from({ length: count }, (_, index) => ({ ...plain, rounds: 12, unit: name(index) }));
    const bar = (reads: readonly UnitRead[]) => readBars(seriesOf(reads).rows).find((item) => item.rule === "hold");
    const one = bar(units(BARS.units, (index) => `7/${String(2 * index + 1)}`));
    expect(one).toMatchObject({ units: 73, falseBlocks: 0, quiet: false });
    expect(one?.upper).toBeLessThanOrEqual(BARS.falseBlocks);
    expect(one?.runUpper).toBeGreaterThan(BARS.falseBlocks);
    expect(bar(units(BARS.units, (index) => `${String(index)}/1`))?.quiet).toBe(true);
  });

  it("takes the unit with the median count of slower cases and the smallest id as typical, and no unit that reads slow at the start", () => {
    const unit = (name: string, mixed: boolean, slower: number, atStart = 0): UnitRead[] =>
      [atStart, slower].map((count, multiple) => ({ unit: name, mixed, rounds: 12, multiple, cases: 16, hold: { slower: count, unread: 0 }, gate: { slower: 0, unread: 0 } }));
    const reads = [...unit("5/1", false, 9), ...unit("4/1", false, 9), ...unit("3/1", false, 9, 1), ...unit("2/1", false, 16), ...unit("1/1", false, 2), ...unit("6/1", true, 3)];
    expect(typicalUnits(reads)).toEqual([{ unit: "4/1", mixed: false, slower: 9 }, { unit: "6/1", mixed: true, slower: 3 }]);
  });

  it("keeps the fixture of a typical unit whose records are gone, and gives an error when there is no fixture", () => {
    const typical = [{ unit: "7/1", mixed: false, slower: 1 }];
    const kept: FlipFixture = { unit: "7/1", jobs: [] };
    expect(flipsOf(typical, [], [kept])).toEqual([kept]);
    expect(flipsOf(typical, [{ unit: "7/1", pair: () => PAIR }], [kept])[0]?.jobs).toHaveLength(2);
    expect(() => flipsOf(typical, [], [])).toThrow("The unit 7/1 is typical");
  });

  it("gives the slowdown of a multiple as a ratio of times, for each family", () => {
    const text = (multiple: number): string[] => Object.values(slowdownOf(multiple)).map((ratio) => `${((ratio - 1) * 100).toFixed(1)} %`);
    expect(text(1)).toEqual(["1.5 %", "1.5 %", "1.5 %", "2.2 %"]);
    expect(text(3)).toEqual(["4.6 %", "4.6 %", "4.6 %", "6.8 %"]);
  });

  it("keeps the counts that the decision states", () => {
    const series = JSON.parse(readFileSync(SERIES_FILE, "utf8")) as Series;
    const units = Object.values(series.runs).reduce((sum, count) => sum + count, 0);
    const bars = readBars(series.rows);
    // Below 12 rounds, the series asks one question: do fewer rounds meet the bars of the rule that turns `Speed OK` red?
    expect(bars.filter(({ rule, rounds }) => rule === "hold" && rounds <= 12).map(({ rounds, falseBlocks, quiet }) => [rounds, falseBlocks, quiet])).toEqual([[6, 6, false], [8, 3, false], [10, 4, false], [12, 1, true]]);
    const read = bars.filter(({ rounds }) => rounds >= 12);
    expect(read.map(({ rule, rounds, units: count, falseBlocks, quiet, unitPower, casePower }) => [rule, rounds, count, falseBlocks, quiet, unitPower, casePower])).toEqual([
      ["hold", 12, 204, 1, true, 1, 3],
      ["gate", 12, 204, 0, true, 4, undefined],
      ["hold", 24, 37, 0, false, 1, 2],
      ["gate", 24, 37, 0, false, 2.5, 4],
      ["hold", 48, 37, 0, false, 1, 1.5],
      ["gate", 48, 37, 0, false, 2, 2.5],
    ]);
    expect([units, Object.keys(series.runs).length]).toEqual([204, 168]);
    expect(read[0]?.upper).toBeCloseTo(0.0272, 4);
    expect(read[0]?.runUpper).toBeCloseTo(0.0329, 4);
    // The power of the rule that turns `Speed OK` red, at the smallest slowdown that the decision states.
    expect(series.rows.find((row) => row.rule === "hold" && row.rounds === 12 && row.multiple === 1)).toMatchObject({ blocked: 200, units: 204, blockedRuns: 164, runs: 168 });
  });
});
