/*
 * A speed gate of two arms of the head (K320, K17, K16). Each rung has a limit of the ratio `candidate / base`. The two arms
 * are in one run on one machine, thus the claim does not depend on the machine. The A/A pair (base, base) gives the
 * noise. `checkpoints.ts`, `positions.ts` and `tune.ts` use it, and `paths.ts` starts them after its table. `query.ts` and
 * `incremental.ts` also use it, and `query.ts` starts them in a job of its own. `regions.ts` has a measure of its own, and it
 * ends its gate with `closeGate`.
 * Each run also writes the record of the gate: the ratio and the limit of each rung.
 */
import { fileURLToPath } from "node:url";
import { gateLine, gateRecord, gateRunPlace, limitVerdict, timeArm, writeGateLine, writeGateRecord, type GateRecordCase, type LimitOutcome, type PairedTime } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { SAMPLES, TARGET_MS } from "./settings.ts";

/**
 * The rounds of a gate. An interval of the level 0.95 needs 6 rounds or more. With 6 to 8 rounds, its ends are the lowest
 * and the highest round, thus one slow round gives a rung no read. With 12 rounds, the interval leaves out two rounds at each end.
 */
export const GATE_ROUNDS = 12;

/** The name of a rung, and the limit of its ratio `candidate / base`. */
export interface LimitRung {
  readonly name: string;
  readonly limit: number;
}

/** The read of one rung. */
export interface RungRead {
  readonly case: string;
  readonly outcome: LimitOutcome;
  readonly limit: number;
  /** The median ratio `candidate / base`. */
  readonly ratio: number;
}

/** This function gives the outcome of each rung. Each rung has its own limit, and its A/A rounds give its noise. */
export function limitReads(candidate: readonly PairedTime[], aa: readonly PairedTime[], rungs: readonly LimitRung[]): RungRead[] {
  return rungs.map((rung) => {
    const own = (records: readonly PairedTime[]): PairedTime[] => records.filter((record) => record.case === rung.name);
    const verdict = limitVerdict(own(candidate), own(aa), { limit: rung.limit, aaFrom: "rounds" });
    return { case: rung.name, outcome: verdict.outcome, limit: rung.limit, ratio: verdict.cases[0]?.ratio ?? Number.NaN };
  });
}

/** This function gives the cases of the gate record: the ratio and the limit of each rung. A rung with no times has no value. */
export function gateCases(reads: readonly RungRead[]): GateRecordCase[] {
  return reads.map((read) => ({ case: read.case, outcome: read.outcome, ...(Number.isFinite(read.ratio) ? { value: read.ratio } : {}), limit: read.limit, unit: "ratio" }));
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
  const fresh = await freshRun({
    base: arm(base),
    candidates: [arm(candidate)],
    cases: rungs.map((rung) => rung.name),
    rounds,
    roundOffset: Number.isInteger(job) && job >= 1 ? (job - 1) * rounds : 0,
    job: run,
    args: (name) => [String(rungs.findIndex((rung) => rung.name === name))],
  });
  const reads = limitReads(fresh.pairs[candidate] ?? [], fresh.pairs[`${base}~aa`] ?? [], rungs);
  console.log(`${gate.intro}, ${String(rounds)} rounds:`);
  for (const read of reads) console.log(`  ${read.case}: ${read.outcome}, ratio ${read.ratio.toFixed(5)}, limit ${String(read.limit)}.`);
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
 * operation that changes its result at each call gives `last`: the result that the two arms compare.
 */
export function measureArm(operation: () => unknown, last: () => unknown = operation): void {
  const time = timeArm(operation, { samples: SAMPLES, targetMs: TARGET_MS, warmMs: 100 });
  process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: JSON.stringify(last()) })}\n`);
}
