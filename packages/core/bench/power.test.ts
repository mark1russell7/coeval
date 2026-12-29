import { readFileSync } from "node:fs";
import { wilson } from "@mark1russell7/rigor-statistics";
import { describe, expect, it } from "vitest";
import { limitsOf } from "./limits.ts";
import { caseRead, outcomeOf } from "./merge.ts";
import type { JobOutcome } from "./models.ts";
import { askedJobs, blocksAt, finds, keptUnits, outcomeAt, POWER_FILE, powerOf, powerUnit, RULES, UNITS_FILE, unitsOf, type KeptUnits, type Power, type PowerJob, type PowerUnit } from "./power.ts";
import { BARS, mixedPair, pairVerdict } from "./series.ts";
import { costly, twoRuns } from "./two-models.test-support.ts";

/** This function gives a job whose case `x` has an interval around `middle`, with a half width of 1 %. */
const job = (cpu: string, middle = 1): PowerJob => ({ cpu, cases: { x: { low: middle - 0.01, high: middle + 0.01, valid: true } } });
const unit = (name: string, ...jobs: readonly PowerJob[]): PowerUnit => ({ unit: name, jobs, ...(jobs[0]?.cpu === jobs[1]?.cpu ? { pool: jobs[0]?.cases ?? {} } : {}) });

describe("the power of the hold before and after the rule over two CPU models (D404)", () => {
  // One read of a job gives its outcome at each cost. This test compares it with a read of the times with the cost in them.
  it("gives the outcomes and the answers of the two rules on the times of the two CI runs", () => {
    for (const { id, runs } of twoRuns()) {
      const [first, second] = runs;
      if (first === undefined || second === undefined) throw new Error(`The run ${id} has no pair.`);
      const read = powerUnit(`${id}/1`, [first, second]);
      expect(read.pool === undefined).toBe(mixedPair(runs) !== undefined);
      for (const cost of [0, 0.02, 0.05]) {
        const slow = [costly(first, cost), costly(second, cost)] as const;
        for (const name of ["the same formula, with a list of reads", "a reference through an envelope", "PLAN.COMPILE-SPEED prepare"]) {
          const items = slow.map((run) => run.cases.find((item) => item.name === name));
          const margin = limitsOf(name).options.margin ?? 0;
          const interval = (index: number): JobOutcome | undefined => { const own = read.jobs[index]?.cases[name]; return own === undefined ? undefined : outcomeAt(own, margin, cost); };
          expect([interval(0), interval(1)]).toEqual(items.map((item) => (item === undefined ? undefined : outcomeOf(item))));
          expect(finds("before", read, [], name, cost)).toBe(pairVerdict(items[0], items[1], ["1", "2"], mixedPair(runs) !== undefined) === "slower");
          expect(finds("no asked jobs", read, [], name, cost)).toBe(caseRead(name, slow).verdict === "slower");
        }
      }
    }
  }, 60000);

  it("takes the next jobs in the order of the runs as asked jobs, with a limit of two", () => {
    const units = [unit("1/1", job("A"), job("A")), unit("2/1", job("A"), job("B")), unit("3/1", job("A"), job("A"))];
    expect(units.map((_, index) => askedJobs(units, index).map((item) => item.cpu))).toEqual([["A", "B"], [], ["A", "A"]]);
    expect(powerOf(units).oneModel).toEqual({ units: 2, oneJob: 0, twoJobs: 1, never: 1 });
  });

  it("finds a cost on one CPU model only with the rule before, and a cost on two models with each rule", () => {
    const one = unit("1/1", job("A", 1.05), job("A", 1.05));
    const two = unit("2/1", job("A", 1.05), job("B", 1.05));
    expect(RULES.map((rule) => finds(rule, one, [job("B", 1)], "x", 0))).toEqual([true, false, false]);
    expect(RULES.map((rule) => finds(rule, one, [job("A", 1.05), job("B", 1.05)], "x", 0))).toEqual([true, true, false]);
    expect(RULES.map((rule) => finds(rule, two, [], "x", 0))).toEqual([true, true, true]);
  });

  it("keeps the false blocks of the rule of today below 5 %, and blocks the smallest slowdown in 90 % of the pairs or more (K225, D409)", () => {
    const units = unitsOf(JSON.parse(readFileSync(UNITS_FILE, "utf8")) as KeptUnits);
    const [none, smallest] = [blocksAt(units, "after", 0), blocksAt(units, "after", 1)];
    expect(none).toEqual({ pairs: 204, blocked: 0, runs: 168, blockedRuns: 0 });
    expect(smallest).toEqual({ pairs: 204, blocked: 196, runs: 168, blockedRuns: 160 });
    const upper = [wilson(none.blocked, none.pairs), wilson(none.blockedRuns, none.runs)].map((share) => share?.high ?? 1);
    expect(upper.map((end) => end.toFixed(3))).toEqual(["0.018", "0.022"]);
    expect(Math.max(...upper)).toBeLessThanOrEqual(BARS.falseBlocks);
    expect(Math.min(smallest.blocked / smallest.pairs, smallest.blockedRuns / smallest.runs)).toBeGreaterThanOrEqual(BARS.power);
  });

  // The rules of today read the kept intervals of the 204 pairs again. Thus a change of a rule makes this test fail.
  it("keeps the counts that the decision states", () => {
    const power = JSON.parse(readFileSync(POWER_FILE, "utf8")) as Power;
    const units = unitsOf(JSON.parse(readFileSync(UNITS_FILE, "utf8")) as KeptUnits);
    expect(unitsOf(keptUnits(units))).toEqual(units);
    expect(powerOf(units)).toEqual(power);
    const row = (cost: number): number[][] => RULES.map((rule) => { const own = power.rows.find((item) => item.rule === rule && item.cost === cost); return [own?.blocked ?? -1, own?.found ?? -1]; });
    expect([power.units, power.oneModel]).toEqual([204, { units: 40, oneJob: 30, twoJobs: 9, never: 1 }]);
    // The false blocks at no cost, then the units and the cases that each rule finds at a cost of 5 %.
    expect(row(0)).toEqual([[2, 2], [0, 0], [0, 0]]);
    expect(row(0.05)).toEqual([[204, 2992], [203, 2921], [164, 2362]]);
    // The smallest cost that a rule finds in 80 % of the units.
    expect(power.smallest).toEqual({ before: { oneCase: 0.032, allCases: 0.011 }, after: { oneCase: 0.036, allCases: 0.012 }, "no asked jobs": { oneCase: null, allCases: 0.043 } });
  }, 60000);
});
