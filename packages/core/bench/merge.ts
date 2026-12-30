/*
 * The verdict of the runs of the bench (K167, D71, K212, D114, D404).
 *
 *   node packages/core/bench/merge.ts <run 1 JSON> <run 2 JSON> [<asked run JSON> ...]
 *
 * The workflow `bench.yml` starts `paths.ts` in two jobs, thus on two runners. Each job writes its table as JSON
 * (`BENCH_JSON`). This script reads the files and prints one table with the change, the noise and the verdict of
 * each run. When the two jobs have one CPU model, the workflow starts an asked job, and its file comes after the two files.
 *
 * The shared bench core `@mark1russell7/rigor-bench` gives the verdict of each case (D114). The margin and the noise cap
 * of each case come from the A/A records of its family (`limits.ts`, D117). Its rule `difference`
 * compares the head with the A/A pair: two processes of the base. The outcome is "same", "faster", "slower" or "cannot
 * decide". The same case can take 107 ns on one runner and 206 ns on another (D70), thus one run is not sufficient.
 * Each job gives its own verdict, and `modelsVerdict` joins them over the CPU models (D404). A case is slower only when two
 * different models read it as slower. A run with one CPU model gives no case a read.
 *
 * Node removes the types of this script. The job installs the packages, because the script imports the bench core.
 * The script fails when a run is absent or when a run found different results. A "slower" case does not fail it.
 * The script writes the state of the runs and its reason as outputs of the job, and `Speed OK` reads them (K235, D167).
 * A slower case under a hold gives the state "held", unless a record of `bench/accepted` accepts it (K239, D173). The
 * bench core reads the records and decides the hold (`readHoldAcceptances`, `holdGate`, K240, D325).
 * The variable `BENCH_ACCEPTED` names another folder of records, for a test.
 *
 * The table also gives the smallest slowdown that this verdict finds in each case (D410). The reason of `Speed OK` has the
 * range of these sizes and the cases with no size. Thus a green check says which slowdowns it can miss.
 *
 * The script also prints the gate of the claim "not slower by more than the margin" (K225, D163). This gate is report only.
 * The variable `GATE_RECORD_DIR` names the folder of its gate record. Without it, the script writes no record.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { familyRead, gateLine, gateOf, gateRecord, gateRunPlace, holdGate, holdPasses, jobModels, notSlowerVerdict, pooledVerdict, readHoldAcceptances, timeVerdict, writeGateLine, writeGateRecord, type GateRecordCase, type HoldAcceptanceRead, type HoldGate, type NotSlowerVerdict, type PairedTime, type PooledVerdict, type TimeOutcome, type TimeVerdict, type VerdictOptions } from "@mark1russell7/rigor-bench";
import { FAMILIES, limitsOf, limitsRecord, percentOf, smallestOf, type Family, type LimitsRecord } from "./limits.ts";
import { FIRST_JOBS, MODELS, modelsOf, modelsVerdict, nextJob, type ModelsVerdict } from "./models.ts";

/** The measurement of one case in one run. The change and the noise are percents. */
export interface BenchCase {
  readonly name: string;
  readonly baseNs: number;
  readonly headNs: number;
  readonly change: number;
  readonly noise: number;
  /** The different results of the copies, when the copies do not agree and no row accepts the change. */
  readonly different?: string;
  /** The line of a row that accepts a changed result (K237, D169). The case has its times as each other case. */
  readonly accepted?: string;
  /** The pair of the base (arm `a`) and the head (arm `b`) in each round (D114). A record from before K212 has no pairs. */
  readonly head?: readonly PairedTime[];
  /** The A/A pair of the base (arm `a`) and the second copy of the base (arm `b`) in each round (D114). */
  readonly aa?: readonly PairedTime[];
}

/** The mode of one run: the flags of V8, the samples of each process and the cases that share a process (K199). */
export interface BenchMode {
  readonly flags: readonly string[];
  readonly warmup: number;
  readonly samples: number;
  /** The time of one sample in milliseconds. */
  readonly sampleMs: number;
  /** The cases that run together in one process, in order. Each other case runs alone in its own processes (D98). */
  readonly together: readonly string[];
}

/** The table of one run of `paths.ts`. */
export interface BenchRun {
  readonly run: string;
  readonly cpu: string;
  readonly node: string;
  readonly rounds: number;
  /** An asked job on a CPU model that the gate had. It measured nothing, thus it has no cases (D404). */
  readonly repeat?: true;
  /** The mode of the run. A record from before K199 has no mode. */
  readonly mode?: BenchMode;
  /** The hash of the bundle of each arm. A record from before K232 has no hashes. */
  readonly arms?: ArmHashes;
  readonly cases: readonly BenchCase[];
  /** The verdict of the rows of changed results (K237, D169). A record from before K237 has none. */
  readonly results?: ResultsRead;
}

/** The verdict of `resultVerdict` over the results of one run, as the record keeps it. */
export interface ResultsRead {
  readonly outcome: "pass" | "fail";
  readonly lines: readonly string[];
  /** The lines of the new rows that accept nothing: a row of a case with one result, or of a case that the run does not have. */
  readonly faults: readonly string[];
}

/** The mark of a case whose changed result a row accepts. */
export const ACCEPTED = " (accepted change)";

/**
 * This function gives the hash of the result of one case: the first 16 hexadecimal digits of its SHA-256.
 * A row of `changed-results.json` names the hash of each arm. The run and the rows use this one function.
 */
export function resultHash(result: string): string {
  return createHash("sha256").update(result).digest("hex").slice(0, 16);
}

/** The hash of the bundle of each arm in one job, each with `cases.ts` (K232, D166). */
export interface ArmHashes {
  readonly base: string;
  readonly head: string;
}

/** The lines where esbuild names a source file. The folder of an arm changes these lines and no code. */
const PATH_COMMENT = /^\/\/ .*\.(?:[cm]?[jt]sx?|json)$/gm;

/**
 * This function gives the hash of the code of a bundle, without the lines that name a source file.
 * The hash also reads the name of the folder that holds `index.ts`, because esbuild names a namespace object after it.
 * A different name reads as different arms, and this holds a merge.
 */
export function armHash(code: string): string {
  return createHash("sha256").update(code.replace(PATH_COMMENT, "")).digest("hex");
}

/** The folder of the records that accept a slower case on one head (K239, D173). A file has the number of its pull request as its name. */
export const ACCEPTED_DIR: string = fileURLToPath(new URL("./accepted", import.meta.url));

/** The answer to the question "does a slower reading hold this merge under D117?". */
export interface Hold {
  readonly hold: boolean;
  readonly line: string;
}

/** This function tells if each run has the hashes of its arms, and all these hashes are one hash. */
export function equalArms(runs: readonly (BenchRun | undefined)[]): boolean {
  const arms = runs.map((run) => run?.arms);
  if (arms.length === 0 || arms.includes(undefined)) return false;
  return new Set(arms.flatMap((item) => (item === undefined ? [] : [item.base, item.head]))).size === 1;
}

/**
 * This function tells if a slower reading holds a merge (K232, D166). It reads the hashes of the bundles that the jobs
 * ran, and no list of files. A slower reading does not hold a merge only when each run is complete and the two arms of
 * each job have one hash. A run that is short or absent gives no such reading, and `Speed OK` goes red on it (K235, D167).
 */
export function holdRead(slower: number, runs: readonly (BenchRun | undefined)[], complete: boolean): Hold {
  if (!complete) return { hold: true, line: "Hold (D117): hold. A run is short or absent, so the arms give no reading." };
  if (slower === 0) return { hold: false, line: "Hold (D117): no hold. 0 slower." };
  const arms = runs.map((run) => run?.arms);
  if (arms.length === 0 || arms.includes(undefined)) return { hold: true, line: `Hold (D117): hold. ${String(slower)} slower, and a run has no hashes of its arms.` };
  if (!equalArms(runs)) return { hold: true, line: `Hold (D117): hold. ${String(slower)} slower, and the arms differ.` };
  return { hold: false, line: `Hold (D117): no hold. ${String(slower)} slower on equal arms, a row of the A/A table: equal by construction.` };
}

/**
 * This function gives the hold of the slower cases with the records of the pull request (K239, K240). Each slower case is
 * a block of the gate, and `holdGate` of the bench core accepts it or holds it. The function starts only under a hold.
 */
export function heldCases(slower: readonly string[], runs: readonly (BenchRun | undefined)[], read: HoldAcceptanceRead): HoldGate {
  return holdGate(gateOf(slower.map((name) => ({ case: name, outcome: "beyond" }))), runs.map((run) => run?.arms?.head), read);
}

/**
 * The states of a Speed run that `Speed OK` reads (K235, D167). The state "no read" comes from a fault, and it says nothing about noise.
 * The state "different results" is a finding: the copies gave different results. On equal arms this is a fault of determinism.
 * On different arms, a changed result can explain it, as K236 read.
 * The state "no decision" has no slower case and one unread case or more. In the state "no case read", no case has a read (D203, D327).
 * A run with one CPU model has the state "no case read" (D404).
 */
export type SpeedState = "same" | "no decision" | "no case read" | "slower" | "held" | "accepted" | "no read" | "different results";

/** The counts of the verdicts of a Speed run. A case that is not in `slower` or `noRead` is the same or faster. */
export interface SpeedCounts {
  readonly cases: number;
  readonly slower: number;
  /** The cases whose jobs do not agree, or that have one CPU model only (D183, D404). */
  readonly noRead: number;
}

/**
 * This function gives the state of a Speed run and its reason, on one line. Different results come first, then a fault,
 * because each leaves no reading. A slower case under a hold gives "held" or "accepted" from the records (K239, D173).
 * Without `acceptance`, there is no hold, and a slower case gives "slower", which stays report only (D166).
 * The line `models` of the CPU models goes at the end of each reason that has counts (D183, D404).
 */
export function speedState(
  { cases, slower, noRead }: SpeedCounts,
  hold: string,
  faults: readonly string[],
  different = 0,
  equal = false,
  acceptance?: HoldGate,
  models = "",
): { readonly state: SpeedState; readonly reason: string } {
  const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
  const cause = equal ? "The arms are equal, so this is a fault of determinism." : "The arms differ or have no hashes, so a changed result can explain this.";
  if (different > 0) return { state: "different results", reason: oneLine(`${String(different)} cases read different results. ${cause} ${faults.join(" ")}`) };
  if (faults.length > 0) return { state: "no read", reason: oneLine(faults.join(" ")) };
  const counted = `${String(slower)} slower, ${String(noRead)} no read. ${hold}`;
  if (slower > 0 && acceptance !== undefined) {
    const state: SpeedState = holdPasses(acceptance.outcome) ? "accepted" : "held";
    return { state, reason: oneLine(`${counted} ${acceptance.lines.join(" ")} ${models}`) };
  }
  if (slower > 0) return { state: "slower", reason: oneLine(`${counted} ${models}`) };
  const state: SpeedState = noRead === 0 ? "same" : noRead < cases ? "no decision" : "no case read";
  return { state, reason: oneLine(`0 slower, ${String(noRead)} of ${String(cases)} cases with no decision. ${models}`) };
}

/** This function gives the line with the hashes of the arms of each run. */
export function armLine(runs: readonly (BenchRun | undefined)[]): string {
  const parts = runs.map((run) => (run?.arms === undefined ? "no hashes" : `base ${run.arms.base.slice(0, 12)} head ${run.arms.head.slice(0, 12)}`));
  return `Arms (K232): ${parts.join(", ")}.`;
}

/**
 * The options of a time verdict without the limits of a family (D114). The margin of the rule `difference` is the floor
 * of the old bound (D50, D70): 1.5 %, on a log scale. The mode run `mode.ts` uses these options. The bench gives each
 * case the limits of its family (`limitsOf`, D117).
 */
export const VERDICT: VerdictOptions = { margin: Math.log(1.015) };

/**
 * This function gives each round of one case the name of a case of its own.
 *
 * GAP (mark1russell7/rigor#34): `timeVerdict` gives one verdict over all cases of a bench, and the bench needs a
 * verdict for each case. With one case for each round, `timeVerdict` compares the rounds of one case.
 */
export function roundsAsCases<T extends PairedTime>(records: readonly T[]): T[] {
  return records.map((record) => ({ ...record, case: `${record.case} (round ${String(record.round)})` }));
}

/**
 * This function gives the time verdict of one case in one run: the rounds of the head against the rounds of the A/A
 * pair. Without options, the verdict uses `VERDICT`.
 */
export function caseVerdict(head: readonly PairedTime[], aa: readonly PairedTime[], options: VerdictOptions = VERDICT): TimeVerdict {
  return timeVerdict(roundsAsCases(head), roundsAsCases(aa), options);
}

/** The verdict of one case over the runs. The verdict "no read" comes from jobs that do not agree, or from one CPU model (D183, D404). */
export type Verdict = ModelsVerdict["verdict"] | "different results" | "one run only";

/** This function tells if a run has the paired times of a case. A record from before K212 has none. */
function hasPairs(item: BenchCase | undefined): item is BenchCase & { readonly head: readonly PairedTime[]; readonly aa: readonly PairedTime[] } {
  return item?.head !== undefined && item.aa !== undefined && item.head.length > 0;
}

/** This function gives the outcome of one case in one run. A case without paired times cannot decide. */
export function outcomeOf(item: BenchCase): TimeOutcome {
  return hasPairs(item) ? caseVerdict(item.head, item.aa, limitsOf(item.name).options).outcome : "cannot decide";
}

/**
 * This function gives the pooled verdict of one case over the runs: the rounds of all runs, one job for each run.
 * The label of a job is the name of its run. A record of the fresh runner keeps the same label in its field `job`.
 * Without options, the verdict uses the limits of the family of the case (D117).
 */
export function pooledCase(runs: readonly { readonly run: string; readonly item: BenchCase }[], options?: VerdictOptions): PooledVerdict | undefined {
  const jobs = runs.flatMap(({ run, item }) => (hasPairs(item) ? [{ job: run, candidate: roundsAsCases(item.head), aa: roundsAsCases(item.aa) }] : []));
  const name = runs[0]?.item.name;
  return jobs.length === 0 || name === undefined ? undefined : pooledVerdict(jobs, options ?? limitsOf(name).options);
}

/** The verdict of one case over the runs, and the CPU models that read it as slower. */
export interface CaseRead {
  readonly verdict: Verdict;
  readonly slower: readonly string[];
}

/**
 * This function gives the verdict of one case over the runs: the outcome of each job, and `modelsVerdict` over the CPU
 * models of the jobs (D404). A case is slower only when two different models read it as slower.
 */
export function caseRead(name: string, runs: readonly (BenchRun | undefined)[]): CaseRead {
  const found = runs.flatMap((run) => {
    const item = run?.cases.find((each) => each.name === name);
    return run === undefined || item === undefined ? [] : [{ cpu: run.cpu, item }];
  });
  if (found.some(({ item }) => item.different !== undefined)) return { verdict: "different results", slower: [] };
  if (found.length < runs.length || found.length < FIRST_JOBS) return { verdict: "one run only", slower: [] };
  return modelsVerdict(found.map(({ cpu, item }) => ({ cpu, outcome: outcomeOf(item) })));
}

/**
 * This function gives the line of the CPU models: the models, the cases that one model alone reads as slower, and the
 * cases with no read (D183, D404). `runs` also has the asked jobs that did not measure, and `cases` is the count of all cases.
 */
export function modelsLine(runs: readonly (BenchRun | undefined)[], oneModel: readonly string[], noRead: readonly string[], cases: number): string {
  const cpus = runs.flatMap((run) => (run === undefined ? [] : [run.cpu]));
  const list = (names: readonly string[]): string => (names.length === 0 ? "0" : `${String(names.length)} (${names.length === cases ? "each case" : names.join("; ")})`);
  const asked = modelsOf(cpus).length < MODELS ? ` ${nextJob(cpus).reason}` : "";
  return `CPU models (D404): ${modelsOf(cpus).join(" + ") || "none"}.${asked} A case is slower only when two models read it as slower. Slower on one model only: ${list(oneModel)}. No read: ${list(noRead)}.`;
}

/** This function gives a size as a percent with one decimal, for example `4.5 %`. */
function sizeText(size: number): string {
  return `${(size * 100).toFixed(1)} %`;
}

/** This function gives the smallest slowdown of a case for the table: a size, "none", or "not known" for a case with no record. */
export function smallestCell(name: string, record: LimitsRecord = limitsRecord()): string {
  const size = smallestOf(name, record);
  return size === undefined ? "not known" : size === null ? "none" : sizeText(size);
}

/**
 * This function gives the line of the smallest slowdowns (D410): the range over the cases, and the names of the cases with
 * no size. In more than 5 % of the runs, such a case has no read at each slowdown. The cause is an A/A noise above the cap,
 * or no second CPU model. The sizes are for the rounds of the record, also when a run has more rounds.
 */
export function smallestLine(names: readonly string[], record: LimitsRecord = limitsRecord()): string {
  const { smallest } = record;
  if (smallest === undefined) return "Smallest slowdown (D410): not known for the limits of today. Start smallest.ts.";
  const sizes = names.flatMap((name) => smallestOf(name, record) ?? []);
  const without = (value: null | undefined): string[] => names.filter((name) => smallestOf(name, record) === value);
  const list = (title: string, cases: readonly string[]): string => (cases.length === 0 ? "" : ` ${title}: ${String(cases.length)} (${cases.join("; ")}).`);
  const range = sizes.length === 0 ? "no case has a size" : `${sizeText(Math.min(...sizes))} to ${sizeText(Math.max(...sizes))} in ${String(sizes.length)} of ${String(names.length)} cases`;
  return `Smallest slowdown that ${String(smallest.share * 100)} % of the runs with ${String(smallest.rounds)} rounds block (D410): ${range}.${list("No size, because too many runs give no read at each slowdown", without(null))}${list("Not known", without(undefined))}`;
}

function percent(change: number): string {
  return `${change >= 0 ? "+" : ""}${change.toFixed(1)} %`;
}

/** This function gives the mark of a verdict with the fallback limits, or an empty text. */
export function fallbackMark(name: string): string {
  return limitsOf(name).fallback ? " (fallback limits)" : "";
}

function cells(item: BenchCase | undefined): string {
  if (item === undefined) return " | | ";
  if (item.different !== undefined) return `different results | ${item.different} | `;
  return `${percent(item.change)} | ${percent(item.noise)} | ${outcomeOf(item)}${fallbackMark(item.name)}${item.accepted === undefined ? "" : ACCEPTED}`;
}

function read(file: string | undefined): BenchRun | undefined {
  if (file === undefined || !existsSync(file)) {
    console.error(`::error::The run file ${file ?? "(none)"} is missing.`);
    return undefined;
  }
  return JSON.parse(readFileSync(file, "utf8")) as BenchRun;
}

/** This function gives the line of one run in the verdict: its runner, its Node, its rounds and its mode (K199). */
export function describeRun(run: BenchRun | undefined, index: number): string {
  if (run === undefined) return `Run ${String(index + 1)} gave no table.`;
  if (run.repeat === true) return `Run ${run.run}: ${run.cpu}. The gate asked for this job, and it had this CPU model before. Thus the job did not measure (D404).`;
  const head = `Run ${run.run}: ${run.cpu}, Node ${run.node}, ${String(run.rounds)} rounds.`;
  const mode = run.mode;
  if (mode === undefined) return `${head} The record names no mode.`;
  const flags = mode.flags.length > 0 ? `\`${mode.flags.join(" ")}\`` : "no flags";
  const samples = `${String(mode.warmup)} warmup and ${String(mode.samples)} counted samples of ${String(mode.sampleMs)} ms`;
  const together = mode.together.length > 0 ? `the ${String(mode.together.length)} cases ${mode.together.join(", ")} share one process` : "each case runs in its own processes";
  return `${head} Mode: ${flags}, ${samples} in each process, ${together}.`;
}

/** The lines that tell how the bench gives a verdict. `paths.ts` and this script print them. */
export function verdictRule(): string[] {
  const record = limitsRecord();
  const families = (Object.keys(FAMILIES) as Family[]).map((family) => {
    const limits = record.limits[family];
    return `${family} ${percentOf(limits.margin)} and ${percentOf(limits.noiseCap)}${limits.source === "fallback" ? " (fallback)" : ""}`;
  });
  const runs = record.runs.map((run) => String(run.id)).join(", ");
  return [
    "The verdict of a case in a run is the `timeVerdict` of `@mark1russell7/rigor-bench`, with the rule `difference` (D114).",
    "It compares the median ratio of the head to the base with the median ratio of the A/A pair, over the rounds of the case.",
    'The case is "same" when the bootstrap interval of the difference is inside the margin. Else it is "faster" or "slower" when the interval is wholly on one side of 1.',
    'Else the case is "cannot decide". An A/A spread or an A/A median above the noise cap also gives "cannot decide".',
    `The margin and the noise cap of each family come from the A/A records of the Speed runs ${runs} (D117): ${families.join(", ")}.`,
    `A case without a family uses the fallback limits ${percentOf(record.fallback.margin)} and ${percentOf(record.fallback.noiseCap)}, and its verdict says "(fallback limits)".`,
  ];
}

/**
 * This function gives the gate of the claim "not slower by more than the margin" over the runs (K225, D163).
 * The margin of each case comes from its family. The gate uses the looks of the bench core, so its level stays the level
 * of a gate that takes more rounds, also when a run stops at the first look.
 */
export function gateRead(runs: readonly (BenchRun | undefined)[]): NotSlowerVerdict {
  const jobs = runs.flatMap((run) =>
    run === undefined ? [] : [{ job: run.run, candidate: run.cases.flatMap((item) => item.head ?? []), aa: run.cases.flatMap((item) => item.aa ?? []) }],
  );
  return notSlowerVerdict(jobs, { margin: (name) => limitsOf(name).options.margin ?? 0 });
}

/**
 * This function gives the lines of the family read over the cases of the runs (K225, D176): Holm over the cases, and
 * the read of each job. The read is a report, and it changes no verdict. The pooled verdict of each case gets the option
 * `pValues`, and the p values come from the draws of its interval, so its outcome stays the same. A case with different
 * results or without each run has no pooled verdict, thus the read leaves it out.
 */
export function familyLines(runs: readonly (BenchRun | undefined)[], names: readonly string[]): readonly string[] {
  const items = names.flatMap((name) => {
    const found = runs.flatMap((run) => {
      const item = run?.cases.find((each) => each.name === name);
      return run === undefined || item === undefined || item.different !== undefined ? [] : [{ run: run.run, item }];
    });
    const verdict = found.length < runs.length ? undefined : pooledCase(found, { ...limitsOf(name).options, pValues: true });
    return verdict === undefined ? [] : [{ case: name, verdict }];
  });
  return familyRead(items).lines;
}

/** The line of the gate that `Speed OK` shows, and the annotation of GitHub for a block or a no read (K242). */
export interface GateCheck {
  readonly text: string;
  /** The annotation of `writeGateLine`, or an empty text for a pass. */
  readonly annotation: string;
}

/**
 * This function gives the line of the gate that `Speed OK` shows on the pull request (K225, D181, K242). The line comes
 * from `gateLine` of `rigor-bench`. It names each block and each no read, and the CPU models of the jobs.
 * Thus a gate with no read does not look like a pass, also while the gate is report only.
 */
export function gateCheck(gate: NotSlowerVerdict, runs: readonly (BenchRun | undefined)[]): GateCheck {
  const models = jobModels(runs.flatMap((run) => (run === undefined ? [] : [{ cpu: run.cpu }])));
  const line = gateLine(gate.cases, { title: GATE_TITLE, ...(models.length === 0 ? { reason: "the runs are missing" } : { models }) });
  if (line !== undefined) return { text: line.text, annotation: writeGateLine(line, { log: () => undefined, summary: undefined })?.annotation ?? "" };
  const each = models.map((item) => `${item.model} (${String(item.jobs)} ${item.jobs === 1 ? "job" : "jobs"})`).join(", ");
  return { text: `${GATE_TITLE}: pass for ${String(gate.cases.length)} of ${String(gate.cases.length)} cases. Jobs on ${String(models.length)} CPU ${models.length === 1 ? "model" : "models"}: ${each}.`, annotation: "" };
}

/** The name of the report-only gate in its line and in its annotation. */
export const GATE_TITLE = "Speed gate (D163)";

/** This function gives the lines of the gate in the verdict: one line of counts, then the reason of each slower case. */
export function gateLines(gate: NotSlowerVerdict): string[] {
  const count = (read: NotSlowerVerdict["cases"][number]["read"]): string => String(gate.cases.filter((item) => item.read === read).length);
  return [
    `Gate (report only, D163): ${gate.outcome}. ${count("not slower")} not slower, ${count("slower")} slower, ${count("no read")} no read.`,
    ...gate.cases.filter((item) => item.read === "slower").map((item) => `- ${item.reason}`),
  ];
}

/**
 * This function gives the cases of the gate record. The value of a case is the ratio `head / base` of its slowest job.
 * The limit is the margin of the case as a ratio. A case with no job that reached a look has no value.
 */
export function gateCases(gate: NotSlowerVerdict): GateRecordCase[] {
  return gate.cases.map((item) => {
    const centres = item.jobs.flatMap((job) => (job.centre === undefined ? [] : [job.centre]));
    return { case: item.case, outcome: item.outcome, ...(centres.length === 0 ? {} : { value: Math.exp(Math.max(...centres)) }), limit: Math.exp(item.margin), unit: "ratio" };
  });
}

function main(): void {
  const args = process.argv.slice(2);
  // The first two files are the jobs that each run starts. An asked job gives one more file, also when it did not measure (D404).
  const all = [args[0], args[1], ...args.slice(FIRST_JOBS)].map((file) => ({ file, run: read(file) }));
  const measured = all.filter(({ run }) => run?.repeat !== true);
  const files = measured.map(({ file }) => file);
  const runs = measured.map(({ run }) => run);
  const names: string[] = [];
  for (const run of runs) for (const item of run?.cases ?? []) if (!names.includes(item.name)) names.push(item.name);
  const { smallest: sizes } = limitsRecord();
  const rounds = sizes === undefined ? "" : ` at ${String(sizes.rounds)} rounds`;
  const lines: string[] = [
    ...all.map(({ run }, index) => describeRun(run, index)),
    "",
    ...verdictRule(),
    "Each job gives its own verdict. A case is \"slower\" only when two different CPU models read it so, each with all its jobs (D404).",
    "A case is \"same\" or \"faster\" when all jobs on two models or more say so. Else the case has no read. One CPU model gives no case a read.",
    "",
    `| Case | ${runs.map((_, index) => `Change N | Noise N | Verdict N | `.replace(/N /g, `${String(index + 1)} `)).join("")}Verdict | Smallest slowdown${rounds} |`,
    `| --- | ${runs.map(() => "---: | ---: | --- | ").join("")}--- | ---: |`,
  ];
  const counts = new Map<Verdict, number>();
  const slowerNames: string[] = [];
  const noReadNames: string[] = [];
  const oneModelNames: string[] = [];
  for (const name of names) {
    const { verdict, slower } = caseRead(name, runs);
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
    if (verdict === "slower") slowerNames.push(name);
    if (verdict === "no read") noReadNames.push(name);
    if (verdict === "no read" && slower.length > 0) oneModelNames.push(name);
    lines.push(`| ${name} | ${runs.map((run) => `${cells(run?.cases.find((item) => item.name === name))} | `).join("")}${verdict}${fallbackMark(name)} | ${smallestCell(name)} |`);
  }
  lines.push("", `Verdicts: ${[...counts].map(([verdict, count]) => `${String(count)} ${verdict}`).join(", ")}.`);
  const short = runs.flatMap((run, index) =>
    run !== undefined && (run.cases.length === 0 || run.cases.length < names.length)
      ? [`${files[index] ?? `run ${String(index + 1)}`} has ${String(run.cases.length)} of ${String(names.length)} cases.`]
      : [],
  );
  const faults = [
    ...runs.flatMap((run, index) => (run === undefined ? [`The run file ${files[index] ?? "(none)"} is missing.`] : [])),
    ...short,
    ...(names.length === 0 ? ["The run files have no cases."] : []),
    ...runs.flatMap((run) => (run?.results?.faults ?? []).map((line) => `Run ${run?.run ?? "?"}: ${line}`)),
  ];
  const records = readHoldAcceptances(process.env["BENCH_ACCEPTED"] || ACCEPTED_DIR);
  faults.push(...records.faults);
  const changed = [...new Set(runs.flatMap((run) => run?.results?.lines ?? []))];
  if (changed.length > 0) lines.push("", "Changed results (K237):", ...changed);
  const different = counts.get("different results") ?? 0;
  const slower = counts.get("slower") ?? 0;
  const held = holdRead(slower, runs, faults.length === 0 && different === 0);
  const hold = held.line;
  const acceptance = held.hold && slower > 0 ? heldCases(slowerNames, runs, records) : undefined;
  const gate = gateRead(runs);
  lines.push("", ...gateLines(gate));
  lines.push("", ...familyLines(runs, names));
  const models = modelsLine(all.map(({ run }) => run), oneModelNames, noReadNames, names.length);
  const smallest = smallestLine(names);
  lines.push("", armLine(runs), hold, ...(acceptance?.lines ?? []), models, smallest);
  const { state, reason } = speedState({ cases: names.length, slower, noRead: noReadNames.length }, hold, faults, different, equalArms(runs), acceptance, `${models} ${smallest}`);
  const check = gateCheck(gate, runs);
  writeGateRecord(gateRecord({ gate: "speed", title: GATE_TITLE, enforced: false, at: new Date(), ...gateRunPlace(process.env), cases: gateCases(gate) }));
  const output = process.env["GITHUB_OUTPUT"];
  if (output !== undefined && output !== "") appendFileSync(output, `state=${state}\nreason=${reason}\ngate=${check.text}\ngate_annotation=${check.annotation}\ngate_outcome=${gate.outcome}\n`);
  const text = lines.join("\n");
  console.log(text);
  // A case with no read gives a warning on the pull request, and the check stays green (D183, D404).
  if (noReadNames.length > 0) console.log(`::warning title=Speed (D117) no read::${models.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`);
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary !== undefined && summary !== "") appendFileSync(summary, `## The speed of plans and paths: the verdict of the runs\n\n${text}\n`);
  for (const line of short) console.error(`::error::${line}`);
  if (names.length === 0) console.error("::error::The run files have no cases.");
  if (faults.length > 0 || different > 0) process.exitCode = 1;
}

// A test imports `describeRun`, and only a start of this file gives the verdict.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
