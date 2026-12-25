import { readFileSync } from "node:fs";
import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { changeOf, type Rung, RUNGS } from "./incremental.ts";
import { limitReads } from "./limit-gate.ts";
import { workflowText } from "./workflow-text.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratioOf: (rung: Rung) => number): PairedTime[] =>
  RUNGS.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(rung) * (1 + (round % 3) / 100) })));

const aa = records(() => 1);

/** The median ratio of each rung in ten reads in CI: the two jobs of the runs of five commits of 2026-12-24 and 2026-12-25. */
const CI_READS: Readonly<Record<string, readonly number[]>> = {
  "1,000 rows": [0.01634, 0.03742, 0.03249, 0.01415, 0.02054, 0.01516, 0.02173, 0.0316, 0.01902, 0.01972],
  "100,000 rows": [0.00021, 0.00027, 0.00027, 0.00023, 0.00027, 0.00022, 0.00025, 0.00025, 0.00021, 0.00021],
};
/** The outcomes when each rung has the read at the place `at` of its sorted reads, times `slower`. */
const outcomes = (at: number, slower: number): string[] =>
  limitReads(records((rung) => ([...(CI_READS[rung.name] ?? [])].sort((a, b) => a - b)[at] ?? Number.NaN) * slower), aa, RUNGS).map((read) => read.outcome);

describe("the speed gate of a kept query with a join (K323)", () => {
  it("gives the two arms the same result after each change", () => {
    const rung = RUNGS[0]!;
    const [plan, full] = [changeOf("plan", rung), changeOf("full", rung)];
    const results = [0, 3, 9].map((cost) => {
      const result = plan(cost);
      expect(result).toEqual(full(cost));
      return JSON.stringify(result);
    });
    expect(new Set(results).size).toBe(3);
  });

  it("passes a change that reads only its groups", () => {
    expect(limitReads(records((rung) => 4 / rung.rows), aa, RUNGS).map((read) => read.outcome)).toEqual(["within", "within"]);
  });

  it("fails when the gain goes: a change that reads all the rows is beyond each limit", () => {
    expect(limitReads(records(() => 1), aa, RUNGS).map((read) => read.outcome)).toEqual(["beyond", "beyond"]);
  });

  it("passes the slowest read of CI", () => {
    expect(outcomes(9, 1)).toEqual(["within", "within"]);
  });

  it("fails for a plan that is four times as slow as the median read of CI, and at 100,000 rows also as the fastest read", () => {
    expect(outcomes(5, 4)).toEqual(["beyond", "beyond"]);
    expect(outcomes(0, 4)[1]).toBe("beyond");
  });

  it("has its rungs in the job of the query gates, and not in the job of the paths", () => {
    expect(workflowText("bench.yml")).toContain("run: node packages/core/bench/query.ts\n");
    const source = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");
    expect(source("./query.ts")).toContain("await incrementalGate(rounds, run)");
    expect(source("./paths.ts")).not.toContain("incrementalGate");
  });

  it("does not pass a rung with no times", () => {
    expect(limitReads([], [], RUNGS).map((read) => read.outcome)).toEqual(["cannot decide", "cannot decide"]);
  });
});
