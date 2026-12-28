/*
 * The series of the Speed gate: the false blocks and the power of each rule, from the records of CI (K225, D327).
 *
 *   node packages/core/bench/series.ts <folder> [units.json]
 *
 * The folder has one folder for each Speed run, as `gh run download <id> -D <folder>/<id>` writes it. The script reads
 * each pair of jobs as one unit (D179), and only a pair whose arms are equal: a slower reading there is a false block.
 * Two rules read each unit: the hold of the pooled verdict (D117, D183) and the gate "not slower" (D163).
 *
 * The hold of the series is the rule before D404. The script `power.ts` compares it with the rule over two CPU models.
 *
 * The power comes from the same records. The script multiplies the times of the head arm by `exp(k * margin)`, the factor
 * of the seeded run of D180. The seeded run waits in proportion to the measured time, so its factor scales the noise too.
 *
 * The script writes each unit after it reads it, and a new start skips the units that the file has. Thus a stopped read
 * goes on. At its end the script writes the counts to `series.json`, and `series.test.ts` reads the bars from them again.
 * The script also writes `flip.json`, the records of the flip test of `Speed OK`.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TimeOutcome } from "@mark1russell7/rigor-bench";
import { median, wilson } from "@mark1russell7/rigor-statistics";
import { FAMILIES, limitsOf, limitsRecord, type Family } from "./limits.ts";
import { fromFixture, toFixture, type FixtureRound } from "./refresh.ts";
import { equalArms, gateRead, outcomeOf, pooledCase, type BenchCase, type BenchRun } from "./merge.ts";

/** The multiples of the family margin that the series seeds (D180). The multiple 0 is the A/A read. */
export const MULTIPLES = [0, 0.5, 1, 1.5, 2, 2.5, 3, 4] as const;

/** The rounds that a series reads. A record with more rounds also gives a unit at each smaller count. */
export const ROUNDS = [6, 8, 10, 12, 24, 48] as const;

/** This function gives the multiples of a count of rounds. Below the 12 rounds of a job, the series asks only if fewer rounds meet the bars. */
export const multiplesOf = (rounds: number): readonly number[] => (rounds < 12 ? [0, 1] : MULTIPLES);

/** The bars of the owner of the gate for a rule that can turn `Speed OK` red (K225). */
export const BARS = { units: 73, falseBlocks: 0.05, power: 0.9 } as const;

/** The read of one unit at one count of rounds and one multiple. */
export interface UnitRead {
  /** The id of the Speed run and the first job of the pair, for example `43322755938/1`. */
  readonly unit: string;
  readonly mixed: boolean;
  readonly rounds: number;
  readonly multiple: number;
  readonly cases: number;
  /** The cases that the pooled verdict reads as slower, and the cases with no decision. */
  readonly hold: { readonly slower: number; readonly unread: number };
  /** The cases that the gate reads as slower, and the cases with no read. */
  readonly gate: { readonly slower: number; readonly unread: number };
}

/** The verdict of one case over a pair of jobs, with the rule before D404. */
export type PairVerdict = TimeOutcome | "different results" | "one run only" | "no read";

/**
 * This function gives the verdict of the rule before D404: the outcome of `pooledCase`. On a mixed CPU pair, a pool
 * puts the rounds of two CPU models in one bootstrap (D183). Thus each job gives its own verdict, and the case takes it
 * only when the two jobs agree. Else the case has no read.
 */
export function pairVerdict(first: BenchCase | undefined, second: BenchCase | undefined, names: readonly [string, string] = ["1", "2"], mixed = false): PairVerdict {
  if (first?.different !== undefined || second?.different !== undefined) return "different results";
  if (first === undefined || second === undefined) return "one run only";
  if (mixed) {
    const one = outcomeOf(first);
    const two = outcomeOf(second);
    return one === two && one !== "cannot decide" ? one : "no read";
  }
  return pooledCase([{ run: names[0], item: first }, { run: names[1], item: second }])?.outcome ?? "cannot decide";
}

/** This function gives the CPU pair of two runs as "A + B" when their CPU models differ (D183). Else it gives undefined. */
export function mixedPair(runs: readonly (BenchRun | undefined)[]): string | undefined {
  const cpus = runs.map((run) => run?.cpu);
  if (cpus.length !== 2 || cpus.includes(undefined) || cpus[0] === cpus[1]) return undefined;
  return cpus.join(" + ");
}

/** The name of a rule that can hold a merge. */
export type Rule = "hold" | "gate";

/** The counts of one rule at one count of rounds and one multiple, over the units. */
export interface SeriesRow {
  readonly rule: Rule;
  readonly rounds: number;
  readonly multiple: number;
  readonly units: number;
  /** The units with one slower case or more. On a multiple of 0, each of them is a false block. */
  readonly blocked: number;
  /** The Speed runs of the units, and the runs with one blocked unit or more. The units of one run share a commit and an hour. */
  readonly runs: number;
  readonly blockedRuns: number;
  /** The units that read no case at all. */
  readonly blind: number;
  readonly cases: number;
  readonly slowerCases: number;
  readonly unreadCases: number;
}

/** This function gives a run with its first `rounds` rounds, and the times of its head arm times `exp(multiple * margin)`. */
export function seeded(run: BenchRun, rounds: number, multiple: number): BenchRun {
  const cases = run.cases.map((item): BenchCase => {
    const factor = Math.exp(multiple * (limitsOf(item.name).options.margin ?? 0));
    const head = (item.head ?? []).slice(0, rounds).map((record) => ({ ...record, b: record.b * factor }));
    return { ...item, head, aa: (item.aa ?? []).slice(0, rounds) };
  });
  return { ...run, rounds, cases };
}

/** This function reads one unit with the two rules. */
export function readUnit(unit: string, pair: readonly [BenchRun, BenchRun], rounds: number, multiple: number): UnitRead {
  const runs = [seeded(pair[0], rounds, multiple), seeded(pair[1], rounds, multiple)] as const;
  const mixed = mixedPair(runs) !== undefined;
  const verdicts = runs[0].cases.map((item) => pairVerdict(item, runs[1].cases.find((other) => other.name === item.name), [runs[0].run, runs[1].run], mixed));
  const gate = gateRead(runs).cases;
  return {
    unit,
    mixed,
    rounds,
    multiple,
    cases: verdicts.length,
    hold: { slower: verdicts.filter((verdict) => verdict === "slower").length, unread: verdicts.filter((verdict) => verdict === "cannot decide" || verdict === "no read").length },
    gate: { slower: gate.filter((item) => item.read === "slower").length, unread: gate.filter((item) => item.read === "no read").length },
  };
}

/** This function gives the id of the Speed run of a unit. */
function runOfUnit(unit: string): string {
  return unit.slice(0, unit.indexOf("/"));
}

/** This function counts the units of each rule, each count of rounds and each multiple. */
export function seriesRows(reads: readonly UnitRead[]): SeriesRow[] {
  const sum = (list: readonly number[]): number => list.reduce((total, value) => total + value, 0);
  return ROUNDS.flatMap((rounds) =>
    MULTIPLES.flatMap((multiple) => {
      const own = reads.filter((item) => item.rounds === rounds && item.multiple === multiple);
      if (own.length === 0) return [];
      return (["hold", "gate"] as const).map((rule) => ({
        rule,
        rounds,
        multiple,
        units: own.length,
        blocked: own.filter((item) => item[rule].slower > 0).length,
        runs: new Set(own.map((item) => runOfUnit(item.unit))).size,
        blockedRuns: new Set(own.filter((item) => item[rule].slower > 0).map((item) => runOfUnit(item.unit))).size,
        blind: own.filter((item) => item[rule].unread === item.cases).length,
        cases: sum(own.map((item) => item.cases)),
        slowerCases: sum(own.map((item) => item[rule].slower)),
        unreadCases: sum(own.map((item) => item[rule].unread)),
      }));
    }),
  );
}

/** The answer to the bars for one rule at one count of rounds. */
export interface BarRead {
  readonly rule: Rule;
  readonly rounds: number;
  readonly units: number;
  readonly falseBlocks: number;
  /** The upper end of the Wilson interval at 95 % of the rate of false blocks. */
  readonly upper: number;
  /** The same upper end with one count for each Speed run. The units of one control run are not independent. */
  readonly runUpper: number;
  /** Bar 1: enough units, and the two upper ends at or below the limit. */
  readonly quiet: boolean;
  /** The smallest multiple at which the rule blocks enough of the units with a slowdown in all cases. */
  readonly unitPower: number | undefined;
  /** The smallest multiple at which the rule finds enough of the slowed cases, each case alone. */
  readonly casePower: number | undefined;
}

/** This function reads the bars for each rule and each count of rounds (K225). */
export function readBars(rows: readonly SeriesRow[]): BarRead[] {
  return rows
    .filter((row) => row.multiple === 0)
    .map((row) => {
      const slow = rows.filter((other) => other.rule === row.rule && other.rounds === row.rounds && other.multiple > 0).sort((a, b) => a.multiple - b.multiple);
      const upper = wilson(row.blocked, row.units).high;
      const runUpper = wilson(row.blockedRuns, row.runs).high;
      return {
        rule: row.rule,
        rounds: row.rounds,
        units: row.units,
        falseBlocks: row.blocked,
        upper,
        runUpper,
        quiet: row.units >= BARS.units && upper <= BARS.falseBlocks && runUpper <= BARS.falseBlocks,
        unitPower: slow.find((other) => other.blocked / other.units >= BARS.power)?.multiple,
        casePower: slow.find((other) => other.slowerCases / other.cases >= BARS.power)?.multiple,
      };
    });
}

/** This function gives the slowdown of a multiple of the margin of each family, as a ratio of times: `exp(multiple * margin)`. */
export function slowdownOf(multiple: number): Readonly<Record<Family, number>> {
  const { limits } = limitsRecord();
  return Object.fromEntries((Object.keys(FAMILIES) as Family[]).map((family) => [family, Math.exp(multiple * limits[family].margin)])) as Record<Family, number>;
}

/** This function gives the pairs of jobs of a folder of Speed runs whose four arms have one hash. */
export function equalUnits(folder: string): { readonly unit: string; readonly pair: () => readonly [BenchRun, BenchRun] }[] {
  const file = (id: string, job: number): string => join(folder, id, `bench-run-${String(job)}`, `bench-${String(job)}.json`);
  const read = (path: string): BenchRun => JSON.parse(readFileSync(path, "utf8")) as BenchRun;
  const ids = readdirSync(folder).filter((name) => /^\d+$/.test(name)).sort();
  return ids.flatMap((id) => {
    const jobs = readdirSync(join(folder, id)).length;
    return Array.from({ length: Math.floor(jobs / 2) }, (_, index) => 2 * index + 1)
      .filter((job) => existsSync(file(id, job)) && existsSync(file(id, job + 1)))
      .filter((job) => equalArms([read(file(id, job)), read(file(id, job + 1))]))
      .map((job) => ({ unit: `${id}/${String(job)}`, pair: () => [read(file(id, job)), read(file(id, job + 1))] as const }));
  });
}

/** The counts of a series, as `series.json` keeps them. */
export interface Series {
  /** The number of units of each Speed run, by the id of the run. */
  readonly runs: Readonly<Record<string, number>>;
  /** The typical unit of each kind of pair of jobs. The flip test of `Speed OK` reads their records. */
  readonly typical: readonly TypicalUnit[];
  readonly rows: readonly SeriesRow[];
}

/** A typical unit of a kind of pair of jobs, at 12 rounds. */
export interface TypicalUnit {
  readonly unit: string;
  /** The kind: the two jobs are on two CPU models, or on one. */
  readonly mixed: boolean;
  /** The cases that the hold reads as slower at a multiple of 1: the median of the units of the kind. */
  readonly slower: number;
}

/**
 * This function gives the typical unit of each kind of pair of jobs, at 12 rounds. The hold has one rule for two jobs on one CPU
 * model and another rule for two models (D183), thus each rule has a unit.
 *
 * At a multiple of 1, a typical unit has the median count of slower cases of its kind. At a multiple of 0 it has no slower case.
 * Of such units, the one with the smallest id is the typical unit. Thus no person selects the records of the flip test.
 */
export function typicalUnits(reads: readonly UnitRead[]): TypicalUnit[] {
  const own = reads.filter((item) => item.rounds === 12);
  const equal = new Set(own.filter((item) => item.multiple === 0 && item.hold.slower === 0).map((item) => item.unit));
  return [false, true].flatMap((mixed) => {
    const slowed = own.filter((item) => item.multiple === 1 && item.mixed === mixed);
    if (slowed.length === 0) return [];
    const slower = Math.floor(median(slowed.map((item) => item.hold.slower)));
    const [unit] = slowed.filter((item) => item.hold.slower === slower && equal.has(item.unit)).map((item) => item.unit).sort();
    return unit === undefined ? [] : [{ unit, mixed, slower }];
  });
}

/** The file of the last series. */
export const SERIES_FILE: string = fileURLToPath(new URL("./series.json", import.meta.url));

/** This function gives the counts of the reads and the runs that they come from. */
export function seriesOf(reads: readonly UnitRead[]): Series {
  const runs: Record<string, number> = {};
  for (const unit of new Set(reads.map((item) => item.unit))) {
    const id = runOfUnit(unit);
    runs[id] = (runs[id] ?? 0) + 1;
  }
  return { runs, typical: typicalUnits(reads), rows: seriesRows(reads) };
}

/** A unit of the fixture `flip.json`: its two jobs, with the ratios of each round. */
export interface FlipFixture {
  readonly unit: string;
  readonly jobs: readonly { readonly cpu: string; readonly node: string; readonly cases: readonly { readonly name: string; readonly head: readonly FixtureRound[]; readonly aa: readonly FixtureRound[] }[] }[];
}

/** The fixture file of the flip test. */
export const FLIP_FILE: string = fileURLToPath(new URL("./flip.json", import.meta.url));

/** This function gives the fixture of a unit. */
export function flipOf(unit: string, pair: readonly [BenchRun, BenchRun]): FlipFixture {
  const jobs = pair.map((run) => {
    const cut = seeded(run, 12, 0);
    return { cpu: run.cpu, node: run.node, cases: cut.cases.map((item) => ({ name: item.name, head: toFixture(item.head ?? []), aa: toFixture(item.aa ?? []) })) };
  });
  return { unit, jobs };
}

/**
 * This function gives the fixture of each typical unit, from the downloaded records or from the fixtures that the file has.
 *
 * @param typical - The typical units of the series.
 * @param units - The units of the folder.
 * @param kept - The fixtures that `flip.json` has. The records of CI go away after 90 days, and a fixture stays.
 * @returns One fixture for each typical unit.
 * @throws {Error} A typical unit has no record in the folder and no fixture. The file then keeps its fixtures.
 */
export function flipsOf(typical: readonly TypicalUnit[], units: ReturnType<typeof equalUnits>, kept: readonly FlipFixture[]): FlipFixture[] {
  return typical.map(({ unit }) => {
    const pair = units.find((item) => item.unit === unit)?.pair();
    const fixture = pair === undefined ? kept.find((item) => item.unit === unit) : flipOf(unit, pair);
    if (fixture === undefined) throw new Error(`The unit ${unit} is typical, and it has no record in the folder and no fixture in flip.json.`);
    return fixture;
  });
}

/** This function gives the two runs of the fixture with a slowdown. The arms get two names, as in a pull request that changes the code. */
export function flipRuns(fixture: FlipFixture, multiple: number): BenchRun[] {
  return fixture.jobs.map((job, index) => {
    const run = String(index + 1);
    const cases = job.cases.map((item): BenchCase => ({ name: item.name, baseNs: 1e6, headNs: 1e6, change: 0, noise: 0, head: fromFixture(item.name, run, item.head), aa: fromFixture(item.name, run, item.aa) }));
    return seeded({ run, cpu: job.cpu, node: job.node, rounds: 12, arms: { base: "a", head: "b" }, cases }, 12, multiple);
  });
}

function main(): void {
  const [folder, out = "units.json"] = process.argv.slice(2);
  if (folder === undefined) throw new Error("Give the folder of the downloaded Speed runs.");
  const reads: UnitRead[] = existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as UnitRead[]) : [];
  const known = new Set(reads.map((item) => `${item.unit} ${String(item.rounds)} ${String(item.multiple)}`));
  const units = equalUnits(folder);
  for (const { unit, pair } of units) {
    const runs = pair();
    const most = Math.min(runs[0].rounds, runs[1].rounds);
    const open = ROUNDS.filter((rounds) => rounds <= most).flatMap((rounds) => multiplesOf(rounds).map((multiple) => [rounds, multiple] as const));
    const next = open.filter(([rounds, multiple]) => !known.has(`${unit} ${String(rounds)} ${String(multiple)}`));
    if (next.length === 0) continue;
    reads.push(...next.map(([rounds, multiple]) => readUnit(unit, runs, rounds, multiple)));
    writeFileSync(out, `${JSON.stringify(reads)}\n`);
  }
  const series = seriesOf(reads);
  const kept = existsSync(FLIP_FILE) ? (JSON.parse(readFileSync(FLIP_FILE, "utf8")) as FlipFixture[]) : [];
  writeFileSync(FLIP_FILE, `${JSON.stringify(flipsOf(series.typical, units, kept))}\n`);
  const rows = series.rows.map((row) => `  ${JSON.stringify(row)}`).join(",\n");
  writeFileSync(SERIES_FILE, `{\n "runs": ${JSON.stringify(series.runs)},\n "typical": ${JSON.stringify(series.typical)},\n "rows": [\n${rows}\n ]\n}\n`);
  const percents = (multiple: number | undefined): string => (multiple === undefined ? "" : Object.entries(slowdownOf(multiple)).map(([family, ratio]) => `${family} ${((ratio - 1) * 100).toFixed(1)} %`).join(", "));
  console.table(readBars(series.rows).map((bar) => ({ ...bar, unitSlowdown: percents(bar.unitPower), caseSlowdown: percents(bar.casePower) })));
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
