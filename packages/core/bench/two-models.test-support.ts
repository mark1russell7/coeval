import { readFileSync } from "node:fs";
import type { BenchRun } from "./merge.ts";
import { flipRuns, type FlipFixture } from "./series.ts";

/** The hash of the head arm of the two runs, as `bench/accepted/666.json` names it. */
export const HEAD = "33f15e74df17";

/** One Speed run of the fixture: its id and its two jobs. */
export interface FixtureRun {
  readonly id: string;
  readonly runs: readonly BenchRun[];
}

/**
 * This function gives the Speed runs 52322741091 and 52325969429 (D404). The two runs measured the same two arms, and the
 * rule before D404 gave them two answers. `flipOf` wrote the fixture from the records of CI.
 */
export function twoRuns(): FixtureRun[] {
  const fixtures = JSON.parse(readFileSync(new URL("./two-models.json", import.meta.url), "utf8")) as FlipFixture[];
  return fixtures.map((fixture, place) => ({
    id: fixture.unit.slice(0, fixture.unit.indexOf("/")),
    // Each job gets its own label and its own rounds, thus a test can join the jobs of the two runs.
    runs: flipRuns(fixture, 0).map((run, index) => relabeled({ ...run, arms: { base: "0fadfab5f0b4", head: HEAD } }, 2 * place + index + 1)),
  }));
}

/** The cases that got no slowdown in the run of `plantedRun`: on that day, `limits.json` had no size for them. New limits do not change this list. */
export const PLANTED_WITHOUT: readonly string[] = ["FORMULA.SPEED formula", "the same formula, with a list of reads", "a reference of five steps", "a reference into a host thing with resolve", "a reference with a step document"];

/**
 * This function gives the two jobs of the Speed run 52715088551 (D410). A dispatch from main started it with `slow` at
 * `smallest`, thus the two arms have equal code and the head has the seeded slowdown. `flipOf` wrote the fixture from the
 * records of CI.
 */
export function plantedRun(): readonly BenchRun[] {
  const [fixture] = JSON.parse(readFileSync(new URL("./planted.json", import.meta.url), "utf8")) as FlipFixture[];
  if (fixture === undefined) throw new Error("planted.json has no run.");
  return flipRuns(fixture, 0).map((run) => ({ ...run, arms: { base: "74ecbb729bcd", head: "4d34588e54cb" } }));
}

/** This function gives a run the label `label` and the rounds of the job with that number. */
export function relabeled(run: BenchRun, label: number): BenchRun {
  const rounds = <T extends { readonly round: number }>(list: readonly T[] | undefined): T[] => (list ?? []).map((record, index) => ({ ...record, round: (label - 1) * run.rounds + index, job: String(label) }));
  return { ...run, run: String(label), cases: run.cases.map((item) => ({ ...item, head: rounds(item.head), aa: rounds(item.aa) })) };
}

/** This function gives a run whose head arm takes `cost` more time, for example 0.05 for 5 %. With `only`, that case alone has the cost. */
export function costly(run: BenchRun, cost: number, only?: string): BenchRun {
  return { ...run, cases: run.cases.map((item) => (only !== undefined && item.name !== only ? item : { ...item, head: (item.head ?? []).map((record) => ({ ...record, b: record.b * (1 + cost) })) })) };
}
