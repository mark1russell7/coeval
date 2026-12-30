/*
 * The smallest slowdown that the Speed gate finds in each case, from the recorded noise of CI (D410).
 *
 *   node packages/core/bench/smallest.ts
 *
 * The script writes the sizes to the field `smallest` of `limits.json`, because the gate reads that file. It prints a
 * table of the cases, and the cheapest design for a case whose size is more than two times its margin.
 *
 * A size is the smallest slowdown, in steps of 0.1 %, that the gate finds in 95 % of the recorded pairs of jobs. One case
 * alone has the slowdown. The pairs have equal arms (`power-units.json`), and the rule is the rule of the gate: two CPU
 * models read the case as slower, with the asked jobs. The interval of a size comes from a bootstrap over the runs.
 *
 * A slowdown adds one number to each log ratio of the head arm. Thus one read of a job gives the smallest slowdown that
 * the job finds: its low end must go above 1, and its high end must go above the margin. A job above the noise cap finds
 * no slowdown. A pair with one CPU model after its asked jobs also finds none. When this is so in more than 5 % of the
 * pairs, the case has no size.
 *
 * The recorded pairs have 12 rounds and one process of each arm in a round. A simulation gives the sizes of other designs.
 * It draws rounds with replacement from the 48 rounds of each control job (`control-rounds.json`), with a fixed seed. The
 * value of a round with more processes is the median of its draws. The verdict of `merge.ts` then reads the rounds. Each
 * two jobs on different CPU models make a pair. The first design is the design of today, thus it checks the simulation.
 *
 * The simulation knows only the noise of 10 jobs. It supposes that the rounds of a job do not depend on each other.
 */
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import type { PairedTime } from "@mark1russell7/rigor-bench";
import { random } from "@mark1russell7/rigor-generators";
import { bootstrapClusters, median, quantile } from "@mark1russell7/rigor-statistics";
import { LIMITS_FILE, limitsOf, limitsRecord, limitsText, percentOf, type Design, type SmallestCase, type SmallestRecord } from "./limits.ts";
import { caseVerdict } from "./merge.ts";
import { askedJobs, intervalOf, measuredJobs, UNITS_FILE, unitsOf, type CaseInterval, type KeptUnits, type PowerJob, type PowerUnit } from "./power.ts";

/** The share of the runs that must block the change. */
export const SHARE = 0.95;

/** The rounds of each recorded pair in `power-units.json`. */
export const ROUNDS = 12;

/** The designs of the simulation. The first design is the design of today. */
export const DESIGNS: readonly Design[] = [
  { rounds: ROUNDS, processes: 1 },
  { rounds: 24, processes: 1 },
  { rounds: 48, processes: 1 },
  { rounds: 12, processes: 4 },
  { rounds: 12, processes: 6 },
  { rounds: 24, processes: 4 },
];

/** The draws of each control job for one design. */
export const DRAWS = 20;

/** The time of one case in one round with one process of each arm, in seconds: 113.7 s for 16 cases and 12 rounds in job 1 of the Speed run 52645747957. */
export const ROUND_SECONDS = 113.7 / (16 * 12);

/** The control jobs. Each list has the log ratios of the rounds of one case, in units of 0.0001, in the order of the cases of the units. */
export type ControlJobs = readonly { readonly cpu: string; readonly cases: readonly { readonly head: readonly number[]; readonly aa: readonly number[] }[] }[];

export const CONTROL_FILE: string = fileURLToPath(new URL("./control-rounds.json", import.meta.url));

/**
 * This function gives the smallest slowdown that a job finds, on a log scale. The job finds each larger slowdown. The value
 * is negative or 0 when the job is slower with no slowdown, and it is infinite for a job that is not valid.
 */
export function jobThreshold({ low, high, valid }: CaseInterval, margin: number): number {
  return valid ? Math.max(-Math.log(low), margin - Math.log(high)) : Number.POSITIVE_INFINITY;
}

/** This function gives the smallest slowdown that the gate finds with these jobs: the second smallest value of the CPU models. Each job of a model must find it. */
export function gateThreshold(jobs: readonly { readonly cpu: string; readonly threshold: number }[]): number {
  const models = new Map<string, number>();
  for (const { cpu, threshold } of jobs) models.set(cpu, Math.max(models.get(cpu) ?? Number.NEGATIVE_INFINITY, threshold));
  return [...models.values()].sort((a, b) => a - b)[1] ?? Number.POSITIVE_INFINITY;
}

/** This function gives the thresholds of one case over the recorded pairs, with the asked jobs of a pair on one model. */
export function thresholdsOf(units: readonly PowerUnit[], name: string): number[] {
  const margin = limitsOf(name).options.margin ?? 0;
  const read = ({ cpu, cases }: PowerJob): { cpu: string; threshold: number } => ({ cpu, threshold: cases[name] === undefined ? Number.POSITIVE_INFINITY : jobThreshold(cases[name], margin) });
  return units.map((unit, index) => gateThreshold([...unit.jobs, ...(unit.pool === undefined ? [] : measuredJobs(unit, askedJobs(units, index)))].map(read)));
}

/** This function gives the smallest size, in steps of 0.1 %, that a share of the thresholds finds. It is null when no size does so. */
export function sizeOf(thresholds: readonly number[], share: number = SHARE): number | null {
  return sizeAt(quantile(thresholds, share, "nearest-rank"));
}

/** This function gives the size above a threshold: the next step of 0.1 %. */
function sizeAt(threshold: number): number | null {
  return Number.isFinite(threshold) ? Math.max(0, Math.floor(Math.expm1(threshold) * 1000) + 1) / 1000 : null;
}

/** The threshold of a draw with no size, for the bootstrap. The bootstrap ignores an infinite value, and its upper end is then too low. */
const NEVER = 100;

/** This function gives the size of one case and its interval from the recorded pairs. The id of a unit starts with the id of its run. */
export function recordedSize(units: readonly PowerUnit[], name: string): Pick<SmallestCase, "size" | "interval" | "unread"> {
  const rows = thresholdsOf(units, name).map((threshold, index) => ({ threshold, run: units[index]?.unit.split("/")[0] ?? "" }));
  const statistic = (list: readonly { readonly threshold: number }[]): number => Math.min(NEVER, quantile(list.map((row) => row.threshold), SHARE, "nearest-rank"));
  const ends = bootstrapClusters(rows, (row) => row.run, statistic, { runs: 2000, seed: name, method: "nearest-rank" });
  const end = (threshold: number): number | null => sizeAt(threshold === NEVER ? Number.POSITIVE_INFINITY : threshold);
  const jobs = units.flatMap((unit) => unit.jobs);
  return { size: sizeOf(rows.map((row) => row.threshold)), interval: [end(ends.low), end(ends.high)], unread: part(jobs.filter((job) => job.cases[name]?.valid !== true).length, jobs.length) };
}

/** This function gives the size of one case for one design, from the simulation over the control jobs. */
export function simulatedSize(jobs: ControlJobs, index: number, name: string, design: Design, draws: number = DRAWS): { readonly size: number | null; readonly unread: number } {
  const source = random(`${name} ${String(design.rounds)}x${String(design.processes)}`);
  const { options } = limitsOf(name);
  const reads = jobs.map(({ cpu, cases }) => {
    const { head = [], aa = [] } = cases[index] ?? {};
    const thresholds = Array.from({ length: draws }, () => {
      // The two pairs of a round share their base in time, thus one draw takes the head and the A/A pair of one round.
      const rounds = Array.from({ length: design.rounds }, () => Array.from({ length: design.processes }, () => source.below(head.length)));
      const arm = (list: readonly number[]): PairedTime[] => rounds.map((places, round) => ({ case: name, round, first: round % 2 === 0 ? "a" : "b", a: 1, b: Math.exp(median(places.map((place) => list[place] ?? 0)) / 1e4) }));
      return jobThreshold(intervalOf(caseVerdict(arm(head), arm(aa), options)), options.margin ?? 0);
    });
    return { cpu, thresholds };
  });
  const pairs = reads.flatMap((first, place) => reads.slice(place + 1).filter((second) => second.cpu !== first.cpu).flatMap((second) => first.thresholds.flatMap((a) => second.thresholds.map((b) => Math.max(a, b)))));
  const all = reads.flatMap((read) => read.thresholds);
  return { size: sizeOf(pairs), unread: part(all.filter((value) => value === Number.POSITIVE_INFINITY).length, all.length) };
}

/** This function gives a part with three digits. */
function part(count: number, all: number): number {
  return Number((count / all).toFixed(3));
}

/** This function gives the CI minutes that a design adds to one case, over the two jobs of a run. */
export function extraMinutes({ rounds, processes }: Design): number {
  return (2 * (rounds * processes - ROUNDS) * ROUND_SECONDS) / 60;
}

/** This function gives the cheapest design whose size is two margins or less, or undefined when no design of the simulation does so. */
export function designFor(name: string, { designs }: Pick<SmallestCase, "designs">): SmallestCase["designs"][number] | undefined {
  const limit = 2 * (limitsOf(name).options.margin ?? 0);
  return designs.filter(({ size }) => size !== null && Math.log1p(size) <= limit).sort((a, b) => a.rounds * a.processes - b.rounds * b.processes)[0];
}

/** This function gives the recorded units and the control jobs of the files. */
export function smallestRecords(): { readonly names: readonly string[]; readonly units: readonly PowerUnit[]; readonly control: ControlJobs } {
  const kept = JSON.parse(readFileSync(UNITS_FILE, "utf8")) as KeptUnits;
  return { names: kept.cases, units: unitsOf(kept), control: JSON.parse(readFileSync(CONTROL_FILE, "utf8")) as ControlJobs };
}

/** This function gives the record of one case. */
function smallestCase(name: string): SmallestCase {
  const { names, units, control } = smallestRecords();
  return { ...recordedSize(units, name), designs: DESIGNS.map((design) => ({ ...design, ...simulatedSize(control, names.indexOf(name), name, design) })) };
}

/** This function reads each case in one of four threads, because one case takes approximately one minute of processor time. */
async function allCases(names: readonly string[]): Promise<Record<string, SmallestCase>> {
  const found = new Map<string, SmallestCase>();
  const waiting = [...names];
  const thread = async (): Promise<void> => {
    for (let name = waiting.shift(); name !== undefined; name = waiting.shift()) {
      const worker = new Worker(new URL(import.meta.url), { workerData: name });
      found.set(name, await new Promise<SmallestCase>((resolve, reject) => { worker.once("message", resolve); worker.once("error", reject); }));
    }
  };
  await Promise.all(Array.from({ length: 4 }, thread));
  return Object.fromEntries(names.flatMap((name) => { const item = found.get(name); return item === undefined ? [] : [[name, item]]; }));
}

async function main(): Promise<void> {
  const { names, units } = smallestRecords();
  const smallest: SmallestRecord = { share: SHARE, rounds: ROUNDS, pairs: units.length, runs: new Set(units.map(({ unit }) => unit.split("/")[0])).size, cases: await allCases(names) };
  writeFileSync(LIMITS_FILE, limitsText({ ...limitsRecord(), smallest }));
  const shown = (size: number | null): string => (size === null ? "none" : `${(size * 100).toFixed(1)} %`);
  console.table(Object.entries(smallest.cases).map(([name, item]) => {
    const design = designFor(name, item);
    return {
      case: name,
      margin: percentOf(limitsOf(name).options.margin ?? 0),
      smallest: shown(item.size),
      interval: item.interval.map(shown).join(" to "),
      ...Object.fromEntries(item.designs.map((each) => [`${String(each.rounds)}x${String(each.processes)}`, shown(each.size)])),
      design: design === undefined ? "none" : `${String(design.rounds)}x${String(design.processes)}, ${extraMinutes(design).toFixed(1)} min`,
    };
  }));
}

if (!isMainThread && typeof workerData === "string") parentPort?.postMessage(smallestCase(workerData));
else if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
