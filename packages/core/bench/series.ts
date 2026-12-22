/*
 * The series of the Speed gate: the false blocks and the power of each rule, from the records of CI (K225, D278).
 *
 *   node packages/core/bench/series.ts <folder> [units.json]
 *
 * The folder has one folder for each Speed run, as `gh run download <id> -D <folder>/<id>` writes it. The script reads
 * each pair of jobs as one unit (D179), and only a pair whose arms are equal: a slower reading there is a false block.
 * Two rules read each unit: the hold of the pooled verdict (D117, D183) and the gate "not slower" (D163).
 *
 * The power comes from the same records. The script multiplies the times of the head arm by `exp(k * margin)`, the factor
 * of the seeded run of D180. The seeded run waits in proportion to the measured time, so its factor scales the noise too.
 *
 * The script writes each unit after it reads it, and a new start skips the units that the file has. Thus a stopped read
 * goes on. At its end the script writes the counts to `series.json`, and `series.test.ts` reads the bars from them again.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { wilson } from "@mark1russell7/rigor-statistics";
import { limitsOf } from "./limits.ts";
import { equalArms, gateRead, mixedPair, verdictOf, type BenchCase, type BenchRun } from "./merge.ts";

/** The multiples of the family margin that the series seeds (D180). The multiple 0 is the A/A read. */
export const MULTIPLES = [0, 1, 1.5, 2] as const;

/** The rounds that a series reads. A record with more rounds also gives a unit at each smaller count. */
export const ROUNDS = [12, 24, 48] as const;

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

/** This function reads one unit with the two rules, as `merge.ts` reads the two jobs of a pull request. */
export function readUnit(unit: string, pair: readonly [BenchRun, BenchRun], rounds: number, multiple: number): UnitRead {
  const runs = [seeded(pair[0], rounds, multiple), seeded(pair[1], rounds, multiple)] as const;
  const mixed = mixedPair(runs) !== undefined;
  const verdicts = runs[0].cases.map((item) => verdictOf(item, runs[1].cases.find((other) => other.name === item.name), [runs[0].run, runs[1].run], mixed));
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
  /** Bar 1: enough units, and the upper end at or below the limit. */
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
      return {
        rule: row.rule,
        rounds: row.rounds,
        units: row.units,
        falseBlocks: row.blocked,
        upper,
        quiet: row.units >= BARS.units && upper <= BARS.falseBlocks,
        unitPower: slow.find((other) => other.blocked / other.units >= BARS.power)?.multiple,
        casePower: slow.find((other) => other.slowerCases / other.cases >= BARS.power)?.multiple,
      };
    });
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
  readonly rows: readonly SeriesRow[];
}

/** The file of the last series. */
export const SERIES_FILE: string = fileURLToPath(new URL("./series.json", import.meta.url));

/** This function gives the counts of the reads and the runs that they come from. */
export function seriesOf(reads: readonly UnitRead[]): Series {
  const runs: Record<string, number> = {};
  for (const unit of new Set(reads.map((item) => item.unit))) {
    const id = unit.slice(0, unit.indexOf("/"));
    runs[id] = (runs[id] ?? 0) + 1;
  }
  return { runs, rows: seriesRows(reads) };
}

function main(): void {
  const [folder, out = "units.json"] = process.argv.slice(2);
  if (folder === undefined) throw new Error("Give the folder of the downloaded Speed runs.");
  const reads: UnitRead[] = existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as UnitRead[]) : [];
  const known = new Set(reads.map((item) => `${item.unit} ${String(item.rounds)} ${String(item.multiple)}`));
  for (const { unit, pair } of equalUnits(folder)) {
    const runs = pair();
    const most = Math.min(runs[0].rounds, runs[1].rounds);
    const open = ROUNDS.filter((rounds) => rounds <= most).flatMap((rounds) => MULTIPLES.map((multiple) => [rounds, multiple] as const));
    const next = open.filter(([rounds, multiple]) => !known.has(`${unit} ${String(rounds)} ${String(multiple)}`));
    if (next.length === 0) continue;
    reads.push(...next.map(([rounds, multiple]) => readUnit(unit, runs, rounds, multiple)));
    writeFileSync(out, `${JSON.stringify(reads)}\n`);
  }
  const series = seriesOf(reads);
  const rows = series.rows.map((row) => `  ${JSON.stringify(row)}`).join(",\n");
  writeFileSync(SERIES_FILE, `{\n "runs": ${JSON.stringify(series.runs)},\n "rows": [\n${rows}\n ]\n}\n`);
  console.table(readBars(series.rows));
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
