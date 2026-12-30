/*
 * The power of the hold of the Speed gate before and after the rule over two CPU models, from the records of CI (D404).
 *
 *   node packages/core/bench/power.ts [<folder>]
 *
 * The folder has one folder for each Speed run, as `gh run download <id> -p "bench-run-*" -D <folder>/<id>` writes it.
 * The script reads the pairs of jobs with equal arms that `series.json` names. A slower case there is a false block.
 *
 * Three rules read each pair at 12 rounds. "before" is the rule of `pairVerdict`. "after" is `modelsVerdict` with the
 * asked jobs. "no asked jobs" is `modelsVerdict` over the two first jobs only.
 *
 * No record has asked jobs. Thus the script takes the next jobs in the order of the runs as the asked jobs of a pair with
 * one CPU model. The mix of the models is then the mix that CI gave. An asked job comes from another commit, but each job
 * compares a base with itself, thus the commit does not matter for the read.
 *
 * A cost multiplies the times of the head arm. The bootstrap of the bench core has a fixed seed and it reads log ratios.
 * Thus a cost multiplies the two ends of the interval, and one read of a job gives its outcome at each cost.
 *
 * The script writes the intervals to `power-units.json` and the counts to `power.json`. The records of CI go away after
 * 90 days, and the intervals stay. `power.test.ts` calculates the counts from them again. With no folder, the script does the same.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TimeVerdict } from "@mark1russell7/rigor-bench";
import { limitsOf } from "./limits.ts";
import { caseVerdict, pooledCase, type BenchRun } from "./merge.ts";
import { FIRST_JOBS, modelsVerdict, MORE_JOBS, nextJob, type JobOutcome, type JobRead } from "./models.ts";
import { equalUnits, SERIES_FILE, seeded, type Series, type UnitRead } from "./series.ts";

/** The rules that the script compares. */
export const RULES = ["before", "after", "no asked jobs"] as const;
export type PowerRule = (typeof RULES)[number];

/** The costs of the rows, as parts of the time of a case. */
export const COSTS = [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1] as const;

/** The part of the runs that must find a cost, for the smallest cost of a rule. */
export const FOUND = 0.8;

/** The interval of one case with no cost. A case that is not valid cannot decide at each cost. */
export interface CaseInterval {
  readonly low: number;
  readonly high: number;
  readonly valid: boolean;
}

/** One job of a unit: its CPU model and the interval of each case. */
export interface PowerJob {
  readonly cpu: string;
  readonly cases: Readonly<Record<string, CaseInterval>>;
}

/** One pair of jobs with equal arms. A pair with one CPU model also has the interval of its pool. */
export interface PowerUnit {
  readonly unit: string;
  readonly jobs: readonly PowerJob[];
  readonly pool?: PowerJob["cases"];
}

/** This function gives the interval of a verdict. An A/A arm above the noise cap makes the interval not valid. */
export function intervalOf(verdict: TimeVerdict | undefined): CaseInterval {
  const { interval, noise } = verdict ?? {};
  return { low: interval?.low ?? 0, high: interval?.high ?? 0, valid: interval !== undefined && noise?.noisy !== true && noise?.biased !== true };
}

/** This function gives the outcome of a case at a cost, as the rule "difference" of the bench core gives it. */
export function outcomeAt({ low, high, valid }: CaseInterval, margin: number, cost: number): JobOutcome {
  if (!valid) return "cannot decide";
  const [from, to] = [Math.log(low * (1 + cost)), Math.log(high * (1 + cost))];
  if (from >= -margin && to <= margin) return "same";
  return from > 0 ? "slower" : to < 0 ? "faster" : "cannot decide";
}

/** This function gives the asked jobs of a unit: the next jobs in the order of the runs, as long as the gate asks. */
export function askedJobs(units: readonly PowerUnit[], index: number): PowerJob[] {
  const later = [...units.slice(index + 1), ...units.slice(0, index)].flatMap((unit) => unit.jobs);
  const jobs = [...(units[index]?.jobs ?? [])];
  while (nextJob(jobs.map((job) => job.cpu)).ask) {
    const next = later[jobs.length - FIRST_JOBS];
    if (next === undefined) break;
    jobs.push(next);
  }
  return jobs.slice(FIRST_JOBS);
}

/** This function gives the asked jobs that measure. An asked job with a repeated model does not, thus only a job on a new model gives a read. */
export function measuredJobs(unit: PowerUnit, asked: readonly PowerJob[]): PowerJob[] {
  const known = new Set(unit.jobs.map((item) => item.cpu));
  return asked.filter((job) => !known.has(job.cpu));
}

/** This function tells if a rule finds a cost in one case of a unit. */
export function finds(rule: PowerRule, unit: PowerUnit, asked: readonly PowerJob[], name: string, cost: number): boolean {
  const margin = limitsOf(name).options.margin ?? 0;
  const read = ({ cpu, cases }: PowerJob): JobRead => ({ cpu, outcome: cases[name] === undefined ? "cannot decide" : outcomeAt(cases[name], margin, cost) });
  const first = unit.jobs.map(read);
  if (rule === "before") {
    const pool = unit.pool?.[name];
    return pool === undefined ? first.every((item) => item.outcome === "slower") : outcomeAt(pool, margin, cost) === "slower" && first.every((item) => item.outcome !== "faster");
  }
  const more = rule === "after" ? measuredJobs(unit, asked).map(read) : [];
  return modelsVerdict([...first, ...more]).verdict === "slower";
}

/** The counts of one rule at one cost over the units. */
export interface PowerRow {
  readonly rule: PowerRule;
  readonly cost: number;
  readonly units: number;
  /** The units with one slower case or more, when each case has the cost. At a cost of 0, each of them is a false block. */
  readonly blocked: number;
  readonly cases: number;
  /** The cases that the rule finds, each case alone. */
  readonly found: number;
}

/** The file `power.json`. */
export interface Power {
  readonly units: number;
  /** The pairs with one CPU model, and how many more jobs they need: one job, two jobs, or no second model after two jobs. */
  readonly oneModel: { readonly units: number; readonly oneJob: number; readonly twoJobs: number; readonly never: number };
  /** The smallest cost in steps of 0.1 % that a rule finds in 80 % of the units: in one case alone, and in all cases. It is null when no cost to 20 % is found so often. */
  readonly smallest: Readonly<Record<PowerRule, { readonly oneCase: number | null; readonly allCases: number | null }>>;
  readonly rows: readonly PowerRow[];
}

/** This function counts each rule at each cost over the units. */
export function powerOf(units: readonly PowerUnit[]): Power {
  const asked = units.map((unit, index) => (unit.pool === undefined ? [] : askedJobs(units, index)));
  const row = (rule: PowerRule, cost: number): PowerRow => {
    const counts = units.map((unit, index) => Object.keys(unit.jobs[0]?.cases ?? {}).map((name) => finds(rule, unit, asked[index] ?? [], name, cost)));
    const all = counts.flat();
    return { rule, cost, units: units.length, blocked: counts.filter((list) => list.includes(true)).length, cases: all.length, found: all.filter(Boolean).length };
  };
  const steps = Array.from({ length: 201 }, (_, index) => index / 1000);
  const smallest = (rule: PowerRule): { oneCase: number | null; allCases: number | null } => {
    const rows = steps.map((cost) => row(rule, cost));
    return { oneCase: rows.find((item) => item.found / item.cases >= FOUND)?.cost ?? null, allCases: rows.find((item) => item.blocked / item.units >= FOUND)?.cost ?? null };
  };
  const one = units.flatMap((unit, index) => (unit.pool === undefined ? [] : [{ jobs: asked[index]?.length ?? 0, ok: (asked[index] ?? []).some((job) => job.cpu !== unit.jobs[0]?.cpu) }]));
  return {
    units: units.length,
    oneModel: { units: one.length, oneJob: one.filter((item) => item.ok && item.jobs === 1).length, twoJobs: one.filter((item) => item.ok && item.jobs === MORE_JOBS).length, never: one.filter((item) => !item.ok).length },
    smallest: Object.fromEntries(RULES.map((rule) => [rule, smallest(rule)])) as Power["smallest"],
    rows: RULES.flatMap((rule) => COSTS.map((cost) => row(rule, cost))),
  };
}

/**
 * This function reads the units with a rule, when each case has a slowdown of a multiple of its margin. The functions
 * `seriesRows` and `readBars` of the series then count the reads and compare them with the bars. The slower cases are in the
 * field `hold`, because the rule holds a change. The fields `unread` and `gate` are 0: this function does not count them.
 */
export function readsAt(units: readonly PowerUnit[], rule: PowerRule, multiples: readonly number[]): UnitRead[] {
  return units.flatMap((unit, index) => {
    const asked = unit.pool === undefined ? [] : askedJobs(units, index);
    const names = Object.keys(unit.jobs[0]?.cases ?? {});
    return multiples.map((multiple) => {
      const slower = names.filter((name) => finds(rule, unit, asked, name, Math.expm1(multiple * (limitsOf(name).options.margin ?? 0)))).length;
      return { unit: unit.unit, mixed: unit.pool === undefined, rounds: 12, multiple, cases: names.length, hold: { slower, unread: 0 }, gate: { slower: 0, unread: 0 } };
    });
  });
}

/** This function reads one pair of jobs at 12 rounds. */
export function powerUnit(unit: string, pair: readonly [BenchRun, BenchRun]): PowerUnit {
  const [first, second] = [seeded(pair[0], 12, 0), seeded(pair[1], 12, 0)];
  const jobs = [first, second].map((run): PowerJob => ({ cpu: run.cpu, cases: Object.fromEntries(run.cases.map((item) => [item.name, intervalOf(caseVerdict(item.head ?? [], item.aa ?? [], limitsOf(item.name).options))])) }));
  if (first.cpu !== second.cpu) return { unit, jobs };
  const pool = first.cases.map((item) => {
    const other = second.cases.find((each) => each.name === item.name);
    return [item.name, intervalOf(other === undefined ? undefined : pooledCase([{ run: first.run, item }, { run: second.run, item: other }])?.pooled)] as const;
  });
  return { unit, jobs, pool: Object.fromEntries(pool) };
}

/** The file of the last counts. */
export const POWER_FILE: string = fileURLToPath(new URL("./power.json", import.meta.url));

/** The file of the intervals of each unit. */
export const UNITS_FILE: string = fileURLToPath(new URL("./power-units.json", import.meta.url));

/** One interval in `power-units.json`: its low end, its high end, and 0 when it is not valid. */
type KeptInterval = readonly [low: number, high: number, valid: 0 | 1];

/** The intervals of the units, in the order of the names of the cases. */
export interface KeptUnits {
  readonly cases: readonly string[];
  /** The id of each unit, the CPU model and the intervals of each job, and the intervals of the pool of a pair on one model. */
  readonly units: readonly { readonly unit: string; readonly jobs: readonly { readonly cpu: string; readonly cases: readonly KeptInterval[] }[]; readonly pool?: readonly KeptInterval[] }[];
}

/** This function gives the form of the units for the file. Each end of an interval keeps six digits. */
export function keptUnits(units: readonly PowerUnit[]): KeptUnits {
  const names = [...new Set(units.flatMap((unit) => unit.jobs.flatMap((job) => Object.keys(job.cases))))];
  const keep = (cases: PowerJob["cases"]): KeptInterval[] => names.map((name) => { const item = cases[name]; return [Number((item?.low ?? 0).toFixed(6)), Number((item?.high ?? 0).toFixed(6)), item?.valid === true ? 1 : 0]; });
  return { cases: names, units: units.map(({ unit, jobs, pool }) => ({ unit, jobs: jobs.map(({ cpu, cases }) => ({ cpu, cases: keep(cases) })), ...(pool === undefined ? {} : { pool: keep(pool) }) })) };
}

/** This function gives the units of the file. */
export function unitsOf({ cases, units }: KeptUnits): PowerUnit[] {
  const read = (list: readonly KeptInterval[]): PowerJob["cases"] => Object.fromEntries(list.map(([low, high, valid], index) => [cases[index] ?? "", { low, high, valid: valid === 1 }]));
  return units.map(({ unit, jobs, pool }) => ({ unit, jobs: jobs.map((job) => ({ cpu: job.cpu, cases: read(job.cases) })), ...(pool === undefined ? {} : { pool: read(pool) }) }));
}

function main(): void {
  const [folder] = process.argv.slice(2);
  if (folder !== undefined) {
    const { runs } = JSON.parse(readFileSync(SERIES_FILE, "utf8")) as Series;
    const units = equalUnits(folder).filter(({ unit }) => runs[unit.slice(0, unit.indexOf("/"))] !== undefined);
    const { cases, units: list } = keptUnits(units.map(({ unit, pair }) => powerUnit(unit, pair())));
    writeFileSync(UNITS_FILE, `{"cases":${JSON.stringify(cases)},"units":[\n${list.map((item) => JSON.stringify(item)).join(",\n")}\n]}\n`);
  }
  const { rows, ...facts } = powerOf(unitsOf(JSON.parse(readFileSync(UNITS_FILE, "utf8")) as KeptUnits));
  writeFileSync(POWER_FILE, `{\n${Object.entries(facts).map(([key, value]) => ` ${JSON.stringify(key)}: ${JSON.stringify(value)},\n`).join("")} "rows": [\n${rows.map((item) => `  ${JSON.stringify(item)}`).join(",\n")}\n ]\n}\n`);
  console.log(JSON.stringify(facts));
  console.table(rows);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
