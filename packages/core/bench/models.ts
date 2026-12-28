/*
 * The rule of the Speed gate over the CPU models of its jobs (D404).
 *
 *   node packages/core/bench/models.ts cpu <run>
 *   node packages/core/bench/models.ts more <folder> <run> <file>
 *
 * GitHub gives each job a runner, and the runners have different CPU models. One model can show a cost that no other
 * model shows. Thus a case is slower only when two different models read it as slower.
 *
 * Two jobs start. When both have one model, the gate asks for one more job, and it asks for `MORE_JOBS` more jobs at most.
 * GitHub does not let a job choose its CPU model. Thus an asked job reads its own model first. A job with a model that
 * the gate has does not measure: it writes a record with the field `repeat`, and the gate can ask one more time.
 *
 * The mode "cpu" writes the model of this runner to the outputs of the job. The mode "more" reads the records of
 * `<folder>`. It writes the output `measure`, and it writes `<file>` when the model of this runner is a repeat.
 *
 * The script imports no package, because an asked job starts it before the install.
 */
import { appendFileSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The count of CPU models that must read a case as slower. */
export const MODELS = 2;

/** The jobs that each run of the gate starts. */
export const FIRST_JOBS = 2;

/** The most jobs that the gate asks for after the first jobs. */
export const MORE_JOBS = 2;

/** The outcome of one case in one job. */
export type JobOutcome = "same" | "faster" | "slower" | "cannot decide";

/** The read of one case in one job: the CPU model of the job and the outcome. */
export interface JobRead {
  readonly cpu: string;
  readonly outcome: JobOutcome;
}

/** The verdict of one case over the CPU models of its jobs. */
export interface ModelsVerdict {
  readonly verdict: "same" | "faster" | "slower" | "no read";
  /** The models that read the case as slower. With one such model, the verdict is "no read". */
  readonly slower: readonly string[];
}

/** This function gives the known CPU models of the jobs, one time each, in a fixed order. A job with no known model adds none. */
export function modelsOf(names: readonly string[]): string[] {
  return [...new Set(names.map((name) => name.trim()))].filter((name) => name !== "" && !/^(?:an )?unknown\b/i.test(name)).sort();
}

/**
 * This function gives the verdict of one case from the reads of its jobs (D404).
 *
 * A model reads the case as slower only when each of its jobs does. The case is "slower" when two models read it so.
 * It is "same" or "faster" when all jobs say so on two models or more. Else the case has no read.
 *
 * The order of the jobs changes nothing. A job that does not read the case as slower never makes the case slower.
 */
export function modelsVerdict(reads: readonly JobRead[]): ModelsVerdict {
  const models = modelsOf(reads.map((read) => read.cpu));
  const slower = models.filter((model) => reads.every((read) => read.cpu.trim() !== model || read.outcome === "slower"));
  if (slower.length >= MODELS) return { verdict: "slower", slower };
  const agreed = (["same", "faster"] as const).find((outcome) => reads.every((read) => read.outcome === outcome));
  return { verdict: models.length >= MODELS && agreed !== undefined ? agreed : "no read", slower };
}

/** The answer to the question "does the gate ask for one more job?". */
export interface NextJob {
  readonly ask: boolean;
  readonly reason: string;
}

/** This function tells if the gate asks for one more job, from the CPU model of each job that has a record. A repeat also counts as a job. */
export function nextJob(names: readonly string[]): NextJob {
  const models = modelsOf(names);
  const jobs = `${String(names.length)} jobs on ${models.length === 0 ? "no known CPU model" : models.join(" + ")}`;
  if (models.length >= MODELS) return { ask: false, reason: `${jobs}: the gate has its ${String(MODELS)} models.` };
  if (names.length < FIRST_JOBS) return { ask: false, reason: `${jobs}: a first job has no record.` };
  if (names.length >= FIRST_JOBS + MORE_JOBS) return { ask: false, reason: `${jobs}: the gate has no second model after ${String(MORE_JOBS)} more jobs.` };
  return { ask: true, reason: `${jobs}: the gate asks for one more job on another model.` };
}

/** This function gives the CPU model of this computer. The bench core gives a record the same text. */
export function ownModel(): string {
  return cpus()[0]?.model.trim() ?? "";
}

/** The decision of an asked job, before it installs a package. */
export interface AskedJob {
  readonly measure: boolean;
  /** True when the gate asked for the job and its model is not a new one. The job then writes a record with no cases. */
  readonly repeat: boolean;
  readonly reason: string;
}

/** This function tells if an asked job on the model `own` measures, from the models of the jobs before it. */
export function askedJob(own: string, names: readonly string[]): AskedJob {
  const next = nextJob(names);
  if (!next.ask) return { measure: false, repeat: false, reason: next.reason };
  const [model] = modelsOf([own]);
  const measure = model !== undefined && !modelsOf(names).includes(model);
  return { measure, repeat: !measure, reason: `${next.reason} This job has ${model ?? "no known CPU model"}${measure ? ", and it measures." : ", thus it does not measure."}` };
}

/** This function gives the CPU model of each record of a folder. A record that is not JSON is an error. */
export function modelsIn(folder: string): string[] {
  const files = readdirSync(folder).filter((name) => name.endsWith(".json")).sort();
  return files.map((name) => String((JSON.parse(readFileSync(join(folder, name), "utf8")) as { readonly cpu?: unknown }).cpu ?? ""));
}

function main(): void {
  const [mode, ...rest] = process.argv.slice(2);
  const own = ownModel();
  const output = (line: string): void => {
    console.log(line);
    const file = process.env["GITHUB_OUTPUT"];
    if (file !== undefined && file !== "") appendFileSync(file, `${line}\n`);
  };
  if (mode === "cpu" && rest[0] !== undefined) {
    // An unknown model gives an empty output, and the workflow then starts the asked jobs.
    output(`cpu_${rest[0]}=${modelsOf([own])[0] ?? ""}`);
    return;
  }
  const [folder, run, file] = rest;
  if (mode !== "more" || folder === undefined || run === undefined || file === undefined) throw new Error("Give cpu <run>, or more <folder> <run> <file>.");
  const job = askedJob(own, modelsIn(folder));
  console.log(job.reason);
  if (job.repeat) writeFileSync(file, `${JSON.stringify({ run, cpu: own, node: process.version, rounds: 0, repeat: true, cases: [] })}\n`);
  output(`measure=${String(job.measure)}`);
}

// A test imports the functions, and only a start of this file reads the runner.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
