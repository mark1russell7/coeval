import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { type LimitRung, limitReads, repeated } from "./limit-gate.ts";
import { LIVE_RUNGS, QUERY_RUNGS, SQLITE_RUNGS, liveOf, queryOf, sortedRows, sqliteOf } from "./query.ts";
import { workflowText } from "./workflow-text.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (rungs: readonly LimitRung[], ratioOf: (rung: LimitRung) => number): PairedTime[] =>
  rungs.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(rung) * (1 + (round % 3) / 100) })));

/** The outcome of each rung when each arm has the ratio of the local run times `slower`. The limits are 2.5 times that ratio. */
const outcomes = (rungs: readonly LimitRung[], slower: number): string[] =>
  limitReads(records(rungs, ({ limit }) => (limit / 2.5) * slower), records(rungs, () => 1), rungs).map((read) => read.outcome);

/** The median ratio of each rung in the first read in CI, in the order of the rungs. */
const CI_RATIOS: Readonly<Record<string, readonly number[]>> = {
  query: [388.2, 196.2, 188.4, 32.8, 43.1, 81.2, 30.1, 91.6, 123.4],
  live: [0.1534, 0.01427, 0.001987],
  sqlite: [6.89, 1.308, 1.117, 3.76, 1.27, 1.085, 4.15, 1.173, 0.982],
};

describe("the speed gates of the query language (K307, K362, D394)", () => {
  it.each(QUERY_RUNGS)("the evaluator and the code by hand give the same rows: $name", (rung) => {
    const rows = queryOf("query", rung)();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows).toEqual(queryOf("plain", rung)());
  });

  it.each(SQLITE_RUNGS)("the compiled text, the text by hand and the evaluator give the same rows: $name", (rung) => {
    const rows = sortedRows(sqliteOf("sqlite", rung)());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows).toEqual(sortedRows(sqliteOf("hand", rung)()));
    expect(rows).toEqual(sortedRows(queryOf("query", rung)()));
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
    for (const rungs of [QUERY_RUNGS, SQLITE_RUNGS]) {
      const sizes = new Map<string, number[]>();
      for (const { query, rows } of rungs) sizes.set(query, [...(sizes.get(query) ?? []), rows]);
      expect(Object.fromEntries(sizes)).toEqual({ filter: [10, 1000, 10_000], group: [10, 1000, 10_000], join: [10, 1000, 10_000] });
    }
  });

  it.each([["query", QUERY_RUNGS], ["live", LIVE_RUNGS], ["sqlite", SQLITE_RUNGS]])("the gate %s passes the speed of today, and fails when the work is four times as slow", (_name, rungs) => {
    expect(new Set(outcomes(rungs, 1))).toEqual(new Set(["within"]));
    expect(new Set(outcomes(rungs, 4))).toEqual(new Set(["beyond"]));
  });

  it.each([["query", QUERY_RUNGS], ["live", LIVE_RUNGS], ["sqlite", SQLITE_RUNGS]])("the gate %s passes the ratios of CI, and four times such a ratio is beyond each limit", (name, rungs) => {
    const ratios = new Map(rungs.map((rung, at) => [rung.name, CI_RATIOS[name]?.[at] ?? Number.NaN]));
    const read = (slower: number): string[] =>
      limitReads(records(rungs, (rung) => (ratios.get(rung.name) ?? Number.NaN) * slower), records(rungs, () => 1), rungs).map((one) => `${one.outcome}: ${one.case}`);
    expect(read(1)).toEqual(rungs.map((rung) => `within: ${rung.name}`));
    expect(read(4)).toEqual(rungs.map((rung) => `beyond: ${rung.name}`));
  });

  it("repeats the work of an arm for the read of a red gate, and refuses a count that is not whole", () => {
    let calls = 0;
    expect(repeated(() => (calls += 1), 4)()).toBe(4);
    for (const times of [0, 1.5, Number.NaN]) expect(() => repeated(() => 0, times)).toThrow(RangeError);
  });

  it("has a job of its own in the workflow, and the summary check waits for it", () => {
    const text = workflowText("bench.yml");
    expect(text).toContain("run: node packages/core/bench/query.ts\n");
    expect(text).toMatch(/^ {4}needs: \[changes, bench, (?:more, )?query, verdict\]$/m);
  });
});
