/*
 * The speed gate of the replay from a checkpoint (K320, D271), at 10, 1,000 and 100,000 versions.
 *
 *   node packages/core/bench/checkpoints.ts                              the gate
 *   node packages/core/bench/checkpoints.ts child <arm> <index of rung>  one arm of one rung, for the fresh runner
 *
 * The two arms give the same document from the same versions. The arm `full` replays each version. The arm `checkpoint`
 * also gets a checkpoint after each `CHECKPOINT_EVERY` versions, so it applies at most 99 diffs. The claim of each rung
 * is a limit of the ratio `checkpoint / full`. The two arms are in one run on one machine, thus the claim does not
 * depend on the machine. The A/A pair (full, full) gives the noise.
 *
 * `paths.ts` starts the gate after its table, in each job of the workflow `bench.yml`. A block or a no read fails the job.
 * The variable `GATE_RECORD_DIR` names the folder of the gate record. Without it, the gate writes no record.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gateLine, gateRecord, gateRunPlace, limitVerdict, timeArm, writeGateLine, writeGateRecord, type GateRecordCase, type LimitOutcome, type PairedTime } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { ok } from "@mark1russell7/optional";
import { CHECKPOINT_EVERY, type ChangeAlgebra, type DocAt, isCheckpointVersion, replayAt, type VersionStep } from "../src/versions.ts";
import { SAMPLES, TARGET_MS } from "./settings.ts";

/** One rung of the gate: the count of versions, and the limit of the ratio `checkpoint / full`. */
export interface Rung {
  readonly name: string;
  readonly versions: number;
  /** The version that the replay gives. It is the last one before a checkpoint, so the replay applies the most diffs. */
  readonly at: number;
  readonly limit: number;
}

/**
 * The rungs. The first rung has no checkpoint, thus its claim is that the search for one costs almost nothing. The other
 * two apply 99 diffs of 999 and of 99,999. The limits leave room for the search and for the reads of the document.
 */
export const RUNGS: readonly Rung[] = [
  { name: "10 versions", versions: 10, at: 10, limit: 1.5 },
  { name: "1,000 versions", versions: 1000, at: 999, limit: 0.4 },
  { name: "100,000 versions", versions: 100_000, at: 99_999, limit: 0.1 },
];

/** The rounds of the gate. An interval of the level 0.95 needs 6 rounds or more. */
export const GATE_ROUNDS = 8;

export type ArmName = "full" | "checkpoint";

type Doc = Readonly<Record<string, number>>;
type Change = { readonly key: string; readonly value: number };

/** The count of the keys of the document. */
const KEYS = 24;

/**
 * The document before version 1. It has each key, so the two arms copy objects of one shape. The ratio then reads only the
 * count of the diffs.
 */
const EMPTY: Doc = Object.fromEntries(Array.from({ length: KEYS }, (_, n) => [`k${String(n)}`, 0]));

const numbers: ChangeAlgebra<Doc, Change, string> = {
  empty: () => EMPTY,
  diff: (before, after) => Object.entries(after).flatMap(([key, value]) => (before[key] === value ? [] : [{ key, value }])),
  apply: (doc, changes) => {
    const next: Record<string, number> = { ...doc };
    for (const change of changes) next[change.key] = change.value;
    return ok(next);
  },
  read: (data) => ok(data as Doc),
  changeText: (change) => `set ${change.key} to ${String(change.value)}`,
  problemText: (problem) => problem,
};

/** This function gives the replay of one arm of a rung. The versions and the checkpoints exist before the first call. */
export function replayOf(arm: ArmName, rung: Rung): () => Doc {
  const steps: VersionStep<Change>[] = [];
  const checkpoints: DocAt<Doc>[] = [];
  const doc: Record<string, number> = { ...EMPTY };
  for (let version = 1; version <= rung.versions; version += 1) {
    const change = { key: `k${String(version % KEYS)}`, value: version };
    doc[change.key] = change.value;
    steps.push({ version, changes: [change] });
    if (isCheckpointVersion(version)) checkpoints.push({ version, doc: { ...doc } });
  }
  const given = arm === "checkpoint" ? checkpoints : [];
  return () => {
    const replay = replayAt(numbers, steps, rung.at, given);
    if (replay.tag === "err") throw new Error(`The replay of ${rung.name} gave the problem ${replay.error.kind}.`);
    return replay.value;
  };
}

/** The read of one rung. */
export interface RungRead {
  readonly case: string;
  readonly outcome: LimitOutcome;
  readonly limit: number;
  /** The median ratio `checkpoint / full`. */
  readonly ratio: number;
}

/** This function gives the outcome of each rung. Each rung has its own limit, and its A/A rounds give its noise. */
export function rungReads(candidate: readonly PairedTime[], aa: readonly PairedTime[], rungs: readonly Pick<Rung, "name" | "limit">[] = RUNGS): RungRead[] {
  return rungs.map((rung) => {
    const own = (records: readonly PairedTime[]): PairedTime[] => records.filter((record) => record.case === rung.name);
    const verdict = limitVerdict(own(candidate), own(aa), { limit: rung.limit, aaFrom: "rounds" });
    return { case: rung.name, outcome: verdict.outcome, limit: rung.limit, ratio: verdict.cases[0]?.ratio ?? Number.NaN };
  });
}

/** This function gives the cases of the gate record: the ratio and the limit of each rung. A rung with no times has no value. */
export function checkpointCases(reads: readonly RungRead[]): GateRecordCase[] {
  return reads.map((read) => ({ case: read.case, outcome: read.outcome, ...(Number.isFinite(read.ratio) ? { value: read.ratio } : {}), limit: read.limit, unit: "ratio" }));
}

/** This function runs the gate, and prints one line for each rung. The result is `true` when each rung is within its limit. */
export async function checkpointGate(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const file = fileURLToPath(import.meta.url);
  const arm = (id: ArmName) => ({ id, command: [process.execPath, ...flags, file, "child", id] });
  const job = Number(run);
  const fresh = await freshRun({
    base: arm("full"),
    candidates: [arm("checkpoint")],
    cases: RUNGS.map((rung) => rung.name),
    rounds,
    roundOffset: Number.isInteger(job) && job >= 1 ? (job - 1) * rounds : 0,
    job: run,
    args: (name) => [String(RUNGS.findIndex((rung) => rung.name === name))],
  });
  const reads = rungReads(fresh.pairs["checkpoint"] ?? [], fresh.pairs["full~aa"] ?? []);
  console.log(`The replay from a checkpoint of each ${String(CHECKPOINT_EVERY)} versions against the full replay (K320, D271), ${String(rounds)} rounds:`);
  for (const read of reads) console.log(`  ${read.case}: ${read.outcome}, ratio ${read.ratio.toFixed(4)}, limit ${String(read.limit)}.`);
  const title = "Checkpoint replay gate";
  const line = gateLine(reads, { title, enforced: true });
  writeGateLine(line);
  writeGateRecord(gateRecord({ gate: "checkpoint-replay", title, enforced: true, at: new Date(), ...gateRunPlace(process.env), cases: checkpointCases(reads) }));
  return line === undefined;
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "child") {
    const [arm, rung] = [process.argv[3], RUNGS[Number(process.argv[4])]];
    if ((arm !== "full" && arm !== "checkpoint") || rung === undefined) throw new Error("Give the arm full or checkpoint, and the index of a rung.");
    const replay = replayOf(arm, rung);
    const time = timeArm(replay, { samples: SAMPLES, targetMs: TARGET_MS, warmMs: 100 });
    process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: JSON.stringify(replay()) })}\n`);
  } else if (!(await checkpointGate(GATE_ROUNDS, process.env["BENCH_RUN"] ?? "1"))) process.exitCode = 1;
}
