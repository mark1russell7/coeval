import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { type LimitRung, limitReads } from "./limit-gate.ts";
import { LIVE_RUNGS, QUERY_RUNGS, liveOf, queryOf, repeated } from "./query.ts";
import { workflowText } from "./workflow-text.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (rungs: readonly LimitRung[], ratioOf: (rung: LimitRung) => number): PairedTime[] =>
  rungs.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(rung) * (1 + (round % 3) / 100) })));

/** The outcome of each rung when each arm has the ratio of the local run times `slower`. The limits are 2.5 times that ratio. */
const outcomes = (rungs: readonly LimitRung[], slower: number): string[] =>
  limitReads(records(rungs, ({ limit }) => (limit / 2.5) * slower), records(rungs, () => 1), rungs).map((read) => read.outcome);

describe("the speed gates of the query language (K307, K362)", () => {
  it.each(QUERY_RUNGS)("the evaluator and the code by hand give the same rows: $name", (rung) => {
    const rows = queryOf("query", rung)();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows).toEqual(queryOf("plain", rung)());
  });

  it.each(LIVE_RUNGS)("a live query and a full evaluation give the same rows after each change: $name", (rung) => {
    const [live, full] = [liveOf("live", rung), liveOf("full", rung)];
    const shown = [1001, 0, 1000].map((cost) => {
      const rows = live(cost);
      expect(rows).toEqual(full(cost));
      return JSON.stringify(rows);
    });
    expect(new Set(shown).size).toBe(3);
  });

  it("measures three queries, each at three sizes up to the limit of the rows of one step", () => {
    const sizes = new Map<string, number[]>();
    for (const { query, rows } of QUERY_RUNGS) sizes.set(query, [...(sizes.get(query) ?? []), rows]);
    expect(Object.fromEntries(sizes)).toEqual({ filter: [10, 1000, 10_000], group: [10, 1000, 10_000], join: [10, 1000, 10_000] });
  });

  it.each([["query", QUERY_RUNGS], ["live", LIVE_RUNGS]])("the gate %s passes the speed of today, and fails when the work is four times as slow", (_name, rungs) => {
    expect(new Set(outcomes(rungs, 1))).toEqual(new Set(["within"]));
    expect(new Set(outcomes(rungs, 4))).toEqual(new Set(["beyond"]));
  });

  it("repeats the work of an arm for the read of a red gate, and refuses a count that is not whole", () => {
    let calls = 0;
    expect(repeated(() => (calls += 1), 4)()).toBe(4);
    for (const times of [0, 1.5, Number.NaN]) expect(() => repeated(() => 0, times)).toThrow(RangeError);
  });

  it("has a job of its own in the workflow, and the summary check waits for it", () => {
    const text = workflowText("bench.yml");
    expect(text).toContain("run: node packages/core/bench/query.ts\n");
    expect(text).toContain("needs: [changes, bench, query, verdict]\n");
  });
});
