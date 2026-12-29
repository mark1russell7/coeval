/*
 * A speed gate of two arms of the head (K320, K17, K16). Each rung has a limit of the ratio `candidate / base`. The two arms
 * are in one run on one machine, thus the claim does not depend on the machine. The A/A pair (base, base) gives the
 * noise. `checkpoints.ts`, `positions.ts` and `tune.ts` use it, and `paths.ts` starts them after its table. `query.ts` and
 * `incremental.ts` also use it, and `query.ts` starts them in a job of its own. `regions.ts` has a measure of its own, and it
 * ends its gate with `closeGate`.
 * Each run also writes the record of the gate: the ratio, its interval and the limit of each rung.
 *
 * A rung with `highest` gets more rounds on a noisy computer (D407). The count comes from the width of the first rounds of
 * the job. It does not come from the ratio, thus the gate cannot look for a good result.
 */
import { fileURLToPath } from "node:url";
import { gateLine, gateRecord, gateRunPlace, limitVerdict, timeArm, writeGateLine, writeGateRecord, type GateRecordCase, type LimitOutcome, type PairedTime } from "@mark1russell7/rigor-bench";
import { freshRun, type FreshRun } from "@mark1russell7/rigor-bench/fresh";
import { SAMPLES, TARGET_MS } from "./settings.ts";

/**
 * The rounds of a gate. An interval of the level 0.95 needs 6 rounds or more. With 6 to 8 rounds, its ends are the lowest
 * and the highest round, thus one slow round gives a rung no read. With 12 rounds, the interval leaves out two rounds at each end.
 */
export const GATE_ROUNDS = 12;

/** The most rounds of a rung with `highest` (D407). */
export const MOST_ROUNDS = 48;

/** The rounds of one more step. An even count keeps the two orders of the arms equal. */
export const STEP_ROUNDS = 4;

/**
 * The factor of the measured width. The first 12 rounds give an estimate of the width, and the estimate can be too small. The
 * replay of `rounds.test.ts` on CI records gives the verdicts with this factor.
 */
export const WIDTH_FACTOR = 1.5;

/**
 * The limit of the total time of a script with gates, in milliseconds. The bench job stops after 900 s. In 89 jobs of CI,
 * the steps before the script needed 38 s at most, and the steps after it 9 s at most.
 */
export const SCRIPT_MS = 800_000;

/** The name of a rung, and the limit of its ratio `candidate / base`. */
export interface LimitRung {
  readonly name: string;
  readonly limit: number;
  /**
   * The highest median ratio of the rung in the earlier jobs of CI, below the limit. With it, the gate calculates the rounds
   * of the rung. Without it, the rung has the rounds of the gate.
   */
  readonly highest?: number;
}

/** The read of one rung. */
export interface RungRead {
  readonly case: string;
  readonly outcome: LimitOutcome;
  readonly limit: number;
  /** The median ratio `candidate / base`. */
  readonly ratio: number;
  /** The interval of the ratio, wider by the noise of the A/A rounds. The gate compares its ends with the limit. */
  readonly low: number;
  readonly high: number;
  /** The count of the rounds that the read has. */
  readonly rounds: number;
}

/** This function gives the outcome of each rung. Each rung has its own limit, and its A/A rounds give its noise. */
export function limitReads(candidate: readonly PairedTime[], aa: readonly PairedTime[], rungs: readonly LimitRung[]): RungRead[] {
  return rungs.map((rung) => {
    const own = (records: readonly PairedTime[]): PairedTime[] => records.filter((record) => record.case === rung.name);
    const rounds = own(candidate);
    const verdict = limitVerdict(rounds, own(aa), { limit: rung.limit, aaFrom: "rounds" });
    const read = verdict.cases[0];
    return { case: rung.name, outcome: verdict.outcome, limit: rung.limit, ratio: read?.ratio ?? Number.NaN, low: read?.floor ?? Number.NaN, high: read?.bound ?? Number.NaN, rounds: rounds.length };
  });
}

/**
 * This function gives the count of the rounds that a rung needs, from the read of its first rounds (D407). The width is the
 * distance from the ratio to the high end on a log scale, and it falls with the root of the rounds. The wanted width is the
 * distance from `highest` to the limit. A change of the ratio does not change the count.
 */
export function neededRounds(rung: LimitRung, read: RungRead): number {
  if (rung.highest === undefined || !(read.ratio > 0 && Number.isFinite(read.high))) return read.rounds;
  if (!(rung.highest > 0 && rung.highest < rung.limit)) throw new RangeError(`The highest ratio of the rung "${rung.name}" must be above 0 and below its limit.`);
  const share = (WIDTH_FACTOR * Math.log(read.high / read.ratio)) / Math.log(rung.limit / rung.highest);
  const more = Math.max(0, Math.ceil((read.rounds * (share * share - 1)) / STEP_ROUNDS)) * STEP_ROUNDS;
  return Math.min(Math.max(read.rounds, MOST_ROUNDS), read.rounds + more);
}

/** The pairs of the rounds of a gate: the candidate and the A/A copy, each against the base. */
export interface GatePairs {
  readonly candidate: readonly PairedTime[];
  readonly aa: readonly PairedTime[];
}

/** The parts of `gateRounds`. A test gives its own clock and its own rounds. */
export interface GateRounds {
  readonly rungs: readonly LimitRung[];
  /** The first rounds of each rung. */
  readonly rounds: number;
  /** This function times the rungs for a count of rounds. The first of them has the number `offset`. */
  readonly time: (rungs: readonly LimitRung[], rounds: number, offset: number) => Promise<GatePairs>;
  /** The time since the start of the script, in milliseconds. */
  readonly now: () => number;
  /** The limit of that time. */
  readonly limitMs: number;
}

/**
 * This function times each rung for the first rounds, and it calculates the count of each rung one time. Then it adds steps of
 * rounds to the rungs that need more. It starts no step whose estimated end is after the limit of the time. `stopped` has the
 * rungs with fewer rounds than their count.
 */
export async function gateRounds({ rungs, rounds, time, now, limitMs }: GateRounds): Promise<GatePairs & { readonly stopped: readonly LimitRung[] }> {
  const start = now();
  let pairs = await time(rungs, rounds, 0);
  let roundMs = (now() - start) / (rungs.length * rounds);
  const reads = limitReads(pairs.candidate, pairs.aa, rungs);
  const needed = rungs.map((rung, index) => neededRounds(rung, reads[index] as RungRead));
  for (let done = rounds; ; done += STEP_ROUNDS) {
    const open = rungs.filter((_, index) => (needed[index] as number) > done);
    const before = now();
    if (open.length === 0 || before + roundMs * open.length * STEP_ROUNDS > limitMs) return { ...pairs, stopped: open };
    const step = await time(open, STEP_ROUNDS, done);
    pairs = { candidate: [...pairs.candidate, ...step.candidate], aa: [...pairs.aa, ...step.aa] };
    roundMs = Math.max(roundMs, (now() - before) / (open.length * STEP_ROUNDS));
  }
}

/** This function gives the cases of the gate record: the ratio, its interval and the limit of each rung. A rung with no times has no value. */
export function gateCases(reads: readonly RungRead[]): GateRecordCase[] {
  return reads.map((read) => ({ case: read.case, outcome: read.outcome, ...(Number.isFinite(read.ratio) ? { value: read.ratio, low: read.low, high: read.high } : {}), limit: read.limit, unit: "ratio" }));
}

/** The id of a gate in its record, and its name in the summary of the job. */
export interface GateName {
  readonly id: string;
  readonly title: string;
}

/**
 * This function ends a gate: it writes the gate line and the gate record of the reads. The result is `true` when each rung is
 * within its limit. Each gate of limits ends here, thus no gate can write a line without a record.
 */
export function closeGate({ id, title }: GateName, reads: readonly RungRead[]): boolean {
  const line = gateLine(reads, { title, enforced: true });
  writeGateLine(line);
  writeGateRecord(gateRecord({ gate: id, title, enforced: true, at: new Date(), ...gateRunPlace(process.env), cases: gateCases(reads) }));
  return line === undefined;
}

/** The parts of a gate. `file` is the URL of the script that measures one arm as `child <arm> <index of rung>`. */
export interface LimitGate extends GateName {
  readonly file: string;
  readonly base: string;
  readonly candidate: string;
  readonly rungs: readonly LimitRung[];
  /** The sentence before the lines of the rungs. */
  readonly intro: string;
}

/** This function runs a gate, and prints one line for each rung. The result is `true` when each rung is within its limit. */
export async function limitGate(gate: LimitGate, rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const { base, candidate, rungs } = gate;
  const arm = (id: string) => ({ id, command: [process.execPath, ...flags, fileURLToPath(gate.file), "child", id] });
  const job = Number(run);
  const first = Number.isInteger(job) && job >= 1 ? (job - 1) * rounds : 0;
  const time = async (open: readonly LimitRung[], count: number, offset: number): Promise<GatePairs> => {
    const fresh: FreshRun = await freshRun({
      base: arm(base),
      candidates: [arm(candidate)],
      cases: open.map((rung) => rung.name),
      rounds: count,
      roundOffset: first + offset,
      job: run,
      args: (name) => [String(rungs.findIndex((rung) => rung.name === name))],
    });
    return { candidate: fresh.pairs[candidate] ?? [], aa: fresh.pairs[`${base}~aa`] ?? [] };
  };
  // The clock of `performance` starts with the process, thus the time of the gates before this gate counts too.
  const timed = await gateRounds({ rungs, rounds, time, now: () => performance.now(), limitMs: SCRIPT_MS });
  const reads = limitReads(timed.candidate, timed.aa, rungs);
  console.log(`${gate.intro}, ${String(rounds)} rounds or more:`);
  for (const read of reads) console.log(`  ${read.case}: ${read.outcome}, ratio ${read.ratio.toFixed(5)}, interval ${read.low.toFixed(5)} to ${read.high.toFixed(5)}, limit ${String(read.limit)}, ${String(read.rounds)} rounds.`);
  for (const rung of timed.stopped) console.log(`  ${rung.name}: the limit of the time stopped its rounds before the calculated count.`);
  return closeGate(gate, reads);
}

/** The count of times that the arm under test does its work: `QUERY_SLOW`. A read with 4 shows that a gate goes red. */
export const SLOW = Number(process.env["QUERY_SLOW"] || "1");

/** This function repeats a work, as a change that makes it slower does. The environment variable `QUERY_SLOW` gives the count. */
export function repeated<T>(work: () => T, times: number): () => T {
  if (!Number.isInteger(times) || times < 1) throw new RangeError("QUERY_SLOW must be a whole number of 1 or more.");
  return () => {
    for (let count = 1; count < times; count += 1) work();
    return work();
  };
}

/**
 * This function measures one arm of one rung in this process, and prints the time and the result for the fresh runner. An
 * operation that changes its result at each call gives `last`: the result that the two arms compare. `slow` is a planted
 * loss: each sample waits until its time has that factor. The timer refuses a factor below 1.
 */
export function measureArm(operation: () => unknown, last: () => unknown = operation, slow = 1): void {
  const time = timeArm(operation, { samples: SAMPLES, targetMs: TARGET_MS, warmMs: 100, slow });
  process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: JSON.stringify(last()) })}\n`);
}
