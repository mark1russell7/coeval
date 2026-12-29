/*
 * The rounds of the Tune gate (D407). Two fixtures have records of CI:
 *
 * - `tune-runs.json` has each Tune gate of 45 Speed runs (89 jobs), from 2026-12-23 to 2026-12-29. The records keep the median
 *   ratio and the outcome of each rung. They keep no times of the rounds, thus nobody can measure those rounds again.
 *   The work of the third rung changed after these runs (D408). The fixture has no record of the new work.
 *   The list `later` has the 5 jobs of the runs 52532214146 and 52544648194, which came after the replay of D407.
 * - `control-rounds.json` has 48 real rounds of 16 cases, in each of the 10 jobs of the runs 42174468425 and 42438379740. The
 *   two arms had the same code. Each number is `log(b / a)` of one round, in units of 0.0001.
 *
 * The replay is a stand-in: it multiplies the control rounds by the recorded ratio of a rung. Thus the noise is real noise of
 * CI, but it is not the noise of the Tune rungs.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scaled, seedAt } from "../src/corpus.test-support.ts";
import { GATE_ROUNDS, gateCases, type GatePairs, gateRounds, limitGate, type LimitRung, limitReads, MOST_ROUNDS, neededRounds, type RungRead, SCRIPT_MS, STEP_ROUNDS } from "./limit-gate.ts";
import { FORMULAS } from "./tune.ts";

interface TuneJob {
  readonly run: number;
  readonly job: number;
  /** The start of the commit that the run measured. */
  readonly head: string;
  /** The seconds of the script with all its gates, and the seconds of the Tune gate, which is its last gate. */
  readonly scriptS: number;
  readonly tuneS: number;
  readonly ratios: readonly number[];
  readonly noRead: readonly number[];
}

/** The rounds of one control case: the head against the base, and the A/A copy against the base. */
interface Unit {
  readonly head: readonly number[];
  readonly aa: readonly number[];
}

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8")) as T;
const { rungs: NAMES, jobs: JOBS, later: LATER } = fixture<{ rungs: string[]; jobs: TuneJob[]; later: Pick<TuneJob, "run" | "job" | "head" | "ratios" | "noRead">[] }>("./tune-runs.json");
/**
 * The jobs before the step of the third rung, and the jobs after it (D408). After the step, that rung measured results in the
 * old heap. Its work keeps no result now, thus the ratios after the step are records of a loss.
 */
const STEP_HEAD = "74ecbb729bcd";
const BEFORE_STEP = JOBS.filter((job) => job.head !== STEP_HEAD);
/** The ratios of the third rung after the step. */
const LOSSES = [...JOBS.filter((job) => job.head === STEP_HEAD), ...LATER].map((job) => job.ratios[2] as number);
const UNITS = fixture<{ cases: Unit[] }[]>("./control-rounds.json").flatMap((job) => job.cases);

/** This function gives the unit at an index, and it starts again after the last unit. */
const unitAt = (index: number): Unit => UNITS[index % UNITS.length] as Unit;

/** This function gives rounds of a rung as paired times. `ratio` is the factor on the times of the candidate. */
const timesOf = (name: string, logs: readonly number[], offset: number, count: number, ratio: number): PairedTime[] =>
  logs.slice(offset, offset + count).map((log, index) => ({ case: name, round: offset + index, first: firstArm(offset + index), a: 1, b: ratio * Math.exp(log / 10_000) }));

/** This function gives the pairs of rungs with the noise of a unit and the ratio of each rung. */
const pairsOf = (rungs: readonly LimitRung[], unit: (rung: LimitRung) => Unit, ratio: (rung: LimitRung) => number, count: number, offset = 0): GatePairs => ({
  candidate: rungs.flatMap((rung) => timesOf(rung.name, unit(rung).head, offset, count, ratio(rung))),
  aa: rungs.flatMap((rung) => timesOf(rung.name, unit(rung).aa, offset, count, 1)),
});

const outcomes = (pairs: GatePairs, rungs: readonly LimitRung[]): string[] => limitReads(pairs.candidate, pairs.aa, rungs).map((read) => read.outcome);

/** This function replays one recorded job with the noise of the units from `start`, on a clock of the recorded times. */
async function replay(job: TuneJob, start: number): Promise<{ before: string[]; after: string[]; endMs: number }> {
  const unit = (rung: LimitRung): Unit => unitAt(start + 53 * NAMES.indexOf(rung.name));
  const ratio = (rung: LimitRung): number => job.ratios[NAMES.indexOf(rung.name)] as number;
  const roundMs = (1000 * job.tuneS) / (NAMES.length * GATE_ROUNDS);
  let clock = 1000 * (job.scriptS - job.tuneS);
  const time = (rungs: readonly LimitRung[], count: number, offset: number): Promise<GatePairs> => {
    clock += rungs.length * count * roundMs;
    return Promise.resolve(pairsOf(rungs, unit, ratio, count, offset));
  };
  const timed = await gateRounds({ rungs: FORMULAS, rounds: GATE_ROUNDS, time, now: () => clock, limitMs: SCRIPT_MS });
  return { before: outcomes(pairsOf(FORMULAS, unit, ratio, GATE_ROUNDS), FORMULAS), after: outcomes(timed, FORMULAS), endMs: clock };
}

const read = (change: Partial<RungRead>): RungRead => ({ case: "x", outcome: "within", limit: 1.1, ratio: 1, low: 0.99, high: 1.01, rounds: GATE_ROUNDS, ...change });
const RUNG: LimitRung = { name: "x", limit: 1.1, highest: 1.058 };

describe("the records of the Tune gate in CI (D407)", () => {
  it("has 89 jobs of 45 runs, and 87 of the jobs have a verdict", () => {
    expect([JOBS.length, new Set(JOBS.map((job) => job.run)).size]).toEqual([89, 45]);
    expect(NAMES).toEqual(FORMULAS.map((rung) => rung.name));
    expect(JOBS.filter((job) => job.noRead.length > 0).map((job) => [job.run, job.job, job.noRead])).toEqual([
      [51719955893, 2, [1]],
      [52508170813, 2, [1]],
    ]);
  });

  it("gives each rung a highest ratio that is the highest ratio of its jobs, rounded up", () => {
    for (const [index, rung] of FORMULAS.entries()) {
      const highest = Math.max(...(rung.generated === true ? BEFORE_STEP : [...JOBS, ...LATER]).map((job) => job.ratios[index] as number));
      expect(rung.highest).toBeCloseTo(Math.ceil(highest * 1000) / 1000, 10);
      expect(rung.highest).toBeLessThan(rung.limit);
    }
  });
});

describe("the replay of the jobs with real noise of CI", () => {
  it("gives a verdict to 80.3 of the 83 jobs before the step with 12 rounds and to 83.0 with the calculated rounds, as a mean", async () => {
    const hits = { before: 0, after: 0 };
    let beyond = 0;
    let endMs = 0;
    for (const job of BEFORE_STEP)
      for (let start = 0; start < UNITS.length; start += 1) {
        const result = await replay(job, start);
        if (!result.before.includes("cannot decide")) hits.before += 1;
        if (!result.after.includes("cannot decide")) hits.after += 1;
        if (result.after.includes("beyond")) beyond += 1;
        endMs = Math.max(endMs, result.endMs);
      }
    expect((hits.before / UNITS.length).toFixed(1)).toBe("80.3");
    expect((hits.after / UNITS.length).toFixed(1)).toBe("83.0");
    expect(beyond).toBe(0);
    expect(endMs).toBeLessThanOrEqual(SCRIPT_MS);
  }, 60_000);

  it.each([
    [51719955893, 7, 7],
    [52508170813, 51, 45],
  ])("of the replays of run %i job 2 with no read of the second rung at 12 rounds (%i), %i get a verdict", async (run, open, decided) => {
    const job = JOBS.find((each) => each.run === run && each.job === 2) as TuneJob;
    const results = await Promise.all(UNITS.map((_, start) => replay(job, start)));
    const noRead = results.filter((result) => result.before[1] === "cannot decide");
    expect([noRead.length, noRead.filter((result) => result.after[1] !== "cannot decide").length]).toEqual([open, decided]);
  });

  /** This function gives the outcomes of the third rung for a list of its ratios, with each unit of the noise. */
  const thirdOutcomes = async (ratios: readonly number[]): Promise<Set<string | undefined>> => {
    const found = new Set<string | undefined>();
    for (const ratio of ratios) {
      const job: TuneJob = { run: 0, job: 1, head: "", scriptS: 500, tuneS: 100, ratios: [0.4, 1, ratio], noRead: [] };
      for (let start = 0; start < UNITS.length; start += 1) found.add((await replay(job, start)).after[2]);
    }
    return found;
  };

  it("stops each of the 11 jobs after the step of the third rung, with each unit (D408)", async () => {
    expect(LOSSES).toHaveLength(11);
    expect(await thirdOutcomes(LOSSES)).toEqual(new Set(["beyond"]));
  }, 60_000);

  it("does not pass a planted loss of 50 percent on any job before the step (D408)", async () => {
    const size = (ratios: readonly number[]): number => [...ratios].sort((a, b) => a - b)[ratios.length >> 1] as number;
    const fast = BEFORE_STEP.map((job) => job.ratios[2] as number);
    expect(size(LOSSES) / size(fast)).toBeGreaterThan(1.5);
    expect(await thirdOutcomes(fast.map((ratio) => 1.5 * ratio))).not.toContain("within");
  }, 60_000);

  it("does not pass a ratio just above the limit with any unit", async () => {
    const above = FORMULAS.map((rung) => rung.limit * 1.0001);
    const job: TuneJob = { run: 0, job: 1, head: "", scriptS: 500, tuneS: 100, ratios: above, noRead: [] };
    const results = await Promise.all(UNITS.map((_, start) => replay(job, start)));
    expect(results.flatMap((result) => result.after).filter((outcome) => outcome === "within")).toEqual([]);
  });
});

describe("the count of the rounds of a rung", () => {
  it("does not change with the ratio, is in whole steps, and has a limit", async () => {
    const law = fc.asyncProperty(fc.nat({ max: UNITS.length - 1 }), fc.double({ min: 0.5, max: 2, noNaN: true }), (index, ratio) => {
      const count = (factor: number): number => {
        const pairs = pairsOf([RUNG], () => unitAt(index), () => factor, GATE_ROUNDS);
        return neededRounds(RUNG, limitReads(pairs.candidate, pairs.aa, [RUNG])[0] as RungRead);
      };
      expect(count(ratio)).toBe(count(1));
      expect(count(1)).toBeGreaterThanOrEqual(GATE_ROUNDS);
      expect(count(1)).toBeLessThanOrEqual(MOST_ROUNDS);
      expect((count(1) - GATE_ROUNDS) % STEP_ROUNDS).toBe(0);
      return Promise.resolve();
    });
    await fc.assert(law, { numRuns: scaled(200, 1000), seed: seedAt(408) });
  });

  it("grows with the width of the first rounds", () => {
    expect([1.005, 1.02, 1.03, 1.04, 1.06, 1.5].map((high) => neededRounds(RUNG, read({ high })))).toEqual([12, 12, 16, 28, 48, 48]);
  });

  it("keeps the rounds of a rung with no highest ratio, and of a rung with no times", () => {
    expect(neededRounds({ name: "x", limit: 1.1 }, read({ high: 1.5 }))).toBe(GATE_ROUNDS);
    expect(neededRounds(RUNG, read({ ratio: Number.NaN, high: Number.NaN, rounds: 0 }))).toBe(0);
  });

  it.each([0, 1.1, 1.2])("refuses the highest ratio %d for the limit 1.1", (highest) => {
    expect(() => neededRounds({ ...RUNG, highest }, read({}))).toThrow(RangeError);
  });
});

describe("the added rounds of a gate", () => {
  const rungs: readonly LimitRung[] = [{ ...RUNG, name: "quiet" }, { ...RUNG, name: "noisy" }, { name: "fixed", limit: 1.1 }];
  /** The noise of a round: the quiet rung has none, and the other rungs change by 10 percent. */
  const unit = (rung: LimitRung): Unit => {
    const logs = Array.from({ length: MOST_ROUNDS }, (_, round) => (rung.name === "quiet" ? 0 : [-1000, 1000, 0, 500][round % 4]) as number);
    return { head: logs, aa: logs };
  };
  /** This function runs the gate on a clock with one second for each round. */
  const run = async (limitMs: number) => {
    const calls: [string[], number, number][] = [];
    let clock = 0;
    const time = (open: readonly LimitRung[], count: number, offset: number): Promise<GatePairs> => {
      calls.push([open.map((rung) => rung.name), count, offset]);
      clock += 1000 * open.length * count;
      return Promise.resolve(pairsOf(open, unit, () => 1, count, offset));
    };
    const result = await gateRounds({ rungs, rounds: GATE_ROUNDS, time, now: () => clock, limitMs });
    return { calls, clock, result };
  };

  it("adds steps to a noisy rung only, to its count", async () => {
    const { calls, result } = await run(1e9);
    expect(calls[0]).toEqual([["quiet", "noisy", "fixed"], GATE_ROUNDS, 0]);
    expect(calls.slice(1)).toEqual(Array.from({ length: 9 }, (_, step) => [["noisy"], STEP_ROUNDS, GATE_ROUNDS + step * STEP_ROUNDS]));
    expect(limitReads(result.candidate, result.aa, rungs).map((each) => each.rounds)).toEqual([12, 48, 12]);
    expect(result.stopped).toEqual([]);
  });

  it("starts no step that ends after the limit of the time, and names the rung", async () => {
    const { clock, result } = await run(43_000);
    expect(clock).toBe(40_000);
    expect(limitReads(result.candidate, result.aa, rungs).map((each) => each.rounds)).toEqual([12, 16, 12]);
    expect(result.stopped.map((rung) => rung.name)).toEqual(["noisy"]);
  });

  it("keeps the first rounds when no time is left", async () => {
    const { calls, result } = await run(0);
    expect(calls).toHaveLength(1);
    expect(result.stopped.map((rung) => rung.name)).toEqual(["noisy"]);
  });

  it("writes the interval of each rung in the gate record", async () => {
    const { result } = await run(1e9);
    const cases = gateCases(limitReads(result.candidate, result.aa, rungs));
    expect(cases[0]).toEqual({ case: "quiet", outcome: "within", value: 1, low: 1, high: 1, limit: 1.1, unit: "ratio" });
    expect(cases[1]?.low).toBeLessThan(1);
    expect(cases[1]?.high).toBeGreaterThan(1);
  });
});

/** A script that measures nothing: it prints a fixed time for each start. The second rung has noise, and its candidate needs half the time. */
const CHILD = `
import { appendFileSync, statSync } from "node:fs";
const [, , , arm, rung] = process.argv;
const file = new URL("./" + rung + "-" + arm, import.meta.url);
appendFileSync(file, "x");
const noise = rung === "1" ? [0, 0.02, -0.02, 0.01, 0, -0.01, 0.015][statSync(file).size % 7] : 0;
console.log(JSON.stringify({ ms: 10 * (1 + noise) * (rung === "1" && arm === "new" ? 0.5 : 1), hash: "same" }));
`;

describe("a gate with fresh processes", () => {
  const dir = mkdtempSync(join(tmpdir(), "coeval-rounds-"));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts the added rounds for the noisy rung, and prints and records the interval", async () => {
    writeFileSync(join(dir, "child.mjs"), CHILD);
    vi.stubEnv("GATE_RECORD_DIR", dir);
    vi.stubEnv("GITHUB_STEP_SUMMARY", "");
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    const rungs = [{ name: "quiet", limit: 1.1, highest: 1.05 }, { name: "noisy", limit: 0.53, highest: 0.51 }];
    const passed = await limitGate({ file: pathToFileURL(join(dir, "child.mjs")).href, base: "old", candidate: "new", rungs, id: "rounds-test", title: "Rounds test", intro: "A test" }, GATE_ROUNDS, "1");
    expect(passed).toBe(true);
    const starts = (name: string): number => statSync(join(dir, name)).size;
    const noisy = starts("1-new");
    // Each round has a pair of the base and the candidate, and a pair of the base and its copy.
    expect([starts("0-new"), starts("0-old")]).toEqual([GATE_ROUNDS, 3 * GATE_ROUNDS]);
    expect(noisy).toBeGreaterThan(GATE_ROUNDS);
    expect(starts("1-old")).toBe(3 * noisy);
    expect(lines.join("\n")).toMatch(new RegExp(`noisy: within, ratio 0\\.\\d+, interval 0\\.\\d+ to 0\\.\\d+, limit 0\\.53, ${String(noisy)} rounds\\.`));
    const record = JSON.parse(readFileSync(join(dir, "rounds-test.json"), "utf8")) as { cases: { case: string; low: number; high: number }[] };
    expect(record.cases.map((each) => [each.case, each.low < each.high || each.case === "quiet", each.high < 1.1])).toEqual([["quiet", true, true], ["noisy", true, true]]);
  }, 60_000);
});
