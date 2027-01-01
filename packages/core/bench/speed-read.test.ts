import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readHoldAcceptances, type PairedTime } from "@mark1russell7/rigor-bench";
import { afterAll, describe, expect, it } from "vitest";
import { smallestOf } from "./limits.ts";
import { ACCEPTED_DIR, caseRead, speedState, type BenchCase, type BenchRun, type SpeedCounts } from "./merge.ts";
import { FLIP_FILE, flipRuns, mixedPair, pairVerdict, readBars, SERIES_FILE, type FlipFixture, type Series } from "./series.ts";
import { gateError } from "./speed-read.ts";
import { costly, PLANTED_WITHOUT, plantedRun, relabeled, twoRuns } from "./two-models.test-support.ts";
import { workflowInCi, workflowText } from "./workflow-text.ts";

const SCRIPT = fileURLToPath(new URL("./speed-read.ts", import.meta.url));
const MERGE = fileURLToPath(new URL("./merge.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "coeval-speed-"));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** This function gives the rounds of one case: the base takes 1 ms, and the other arm takes `ratio` times that. */
function pair(name: string, ratio: number, offset: number): PairedTime[] {
  return Array.from({ length: 12 }, (_, index) => ({ case: name, round: offset + index, first: index % 2 === 0 ? "a" : "b", a: 1, b: ratio * (1 + 0.002 * ((index % 5) - 2)) }));
}

/** This function gives one case of a run. */
function benchCase(name: string, ratio: number, offset: number): BenchCase {
  return { name, baseNs: 1e6, headNs: ratio * 1e6, change: (ratio - 1) * 100, noise: 0, head: pair(name, ratio, offset), aa: pair(name, 1, offset) };
}

/** This function writes a run, and gives the path of its file. */
function fileOf(name: string, run: BenchRun): string {
  const file = join(dir, `${name}-${run.run}.json`);
  writeFileSync(file, JSON.stringify(run));
  return file;
}

/** This function writes a run file, and gives its path. The CPU model has the last character of the name: two files give two models (D404). */
function runFile(name: string, cases: readonly BenchCase[], arms: { readonly base: string; readonly head: string } = { base: "a", head: "a" }): string {
  const file = join(dir, `${name}.json`);
  const run: BenchRun = { run: name, cpu: `CPU ${name.at(-1) ?? ""}`, node: "v26", rounds: 12, arms, cases };
  writeFileSync(file, JSON.stringify(run));
  return file;
}

/** This function writes a folder of records (K239) with one file, and gives its path. */
function acceptedDir(name: string, records: unknown): string {
  const folder = join(dir, `accepted-${name}`);
  mkdirSync(folder, { recursive: true });
  if (records !== undefined) writeFileSync(join(folder, "1.json"), typeof records === "string" ? records : JSON.stringify(records));
  return folder;
}

/** This function starts the real script of the verdict, and gives its exit status and the outputs that it writes. `more` has the files of the asked jobs. */
function verdict(name: string, first: string, second: string, accepted: string = acceptedDir(name, undefined), more: readonly string[] = []): { status: number | null; output: string; state: string; reason: string; gate: string; gateAnnotation: string; gateOutcome: string } {
  const output = join(dir, `${name}.output`);
  writeFileSync(output, "");
  const child = spawnSync(process.execPath, [MERGE, first, second, ...more], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: "", BENCH_ACCEPTED: accepted } });
  const text = readFileSync(output, "utf8");
  const field = (key: string): string => new RegExp(`^${key}=(.*)$`, "m").exec(text)?.[1] ?? "";
  return { status: child.status, output: text, state: field("state"), reason: field("reason"), gate: field("gate"), gateAnnotation: field("gate_annotation"), gateOutcome: field("gate_outcome") };
}

/** This function starts the script of the check with a state, a reason and the gate. `text` is the first line of the output. */
function check(state: string, reason: string, gate = "", gateOutcome = "", annotation = "", mode = "report"): { status: number | null; text: string; lines: string[] } {
  const env = { ...process.env, STATE: state, REASON: reason, GATE: gate, GATE_OUTCOME: gateOutcome, GATE_ANNOTATION: annotation, GATE_MODE: mode, GITHUB_STEP_SUMMARY: "" };
  const child = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env });
  const lines = child.stdout.trim().split("\n");
  return { status: child.status, text: lines[0] ?? "", lines };
}

describe("the check shows the line of the report-only gate (K225, D181, K242)", () => {
  const LINE = "Speed gate (D163): no read for 1 of 2 cases: x. Jobs on 1 CPU model: A (2 jobs). A no read is not a pass.";
  const WARNING = `::warning title=Speed gate (D163)%3A no read (report only)%2C 1 no read::${LINE}`;

  it("prints the line of a pass with no warning", () => {
    const read = check("same", "the reason", "Speed gate (D163): pass for 2 of 2 cases. Jobs on 1 CPU model: A (2 jobs).", "pass");
    expect(read.status).toBe(0);
    expect(read.lines).toEqual(["Speed OK: same. the reason", "Speed gate (D163): pass for 2 of 2 cases. Jobs on 1 CPU model: A (2 jobs)."]);
  });

  it("prints the warning of the job verdict on a gate no read, and the check stays green while the gate is report only", () => {
    const read = check("same", "the reason", LINE, "no read", WARNING);
    expect(read.status).toBe(0);
    expect(read.lines).toEqual(["Speed OK: same. the reason", LINE, WARNING]);
  });

  it("gives the fixed warning on a missing line, and on a block or a no read with no warning", () => {
    const missing = ["Speed gate (D163): no read. The job verdict wrote no line of the gate.", "::warning title=Speed gate (D163)%3A no read (report only)::The job verdict wrote no line of the gate. A no read is not a pass."];
    expect(check("same", "r").lines.slice(1)).toEqual(missing);
    expect(check("same", "r", "", "pass").lines.slice(1)).toEqual(missing);
    expect(check("same", "r", LINE, "block").lines.slice(1)).toEqual(missing);
  });
});

describe("the mode of the gate tells if it turns the check red (K225, D327)", () => {
  it.each([
    ["report", "block", undefined],
    ["report", "no read", undefined],
    ["block", "pass", undefined],
    ["block", "no read", undefined],
    ["block", "block", 'block. The mode "block" of the gate does not permit this.'],
    ["block", "", 'no outcome. The mode "block" of the gate does not permit this.'],
    ["strict", "pass", undefined],
    ["strict", "no read", 'no read. The mode "strict" of the gate does not permit this.'],
    ["strict", "block", 'block. The mode "strict" of the gate does not permit this.'],
    ["on", "pass", 'the mode "on" is unknown. Use report, block or strict.'],
  ])("in the mode %j with the outcome %j", (mode, outcome, text) => {
    expect(gateError(mode, outcome)).toBe(text === undefined ? undefined : `::error::Speed gate (D163): ${text}`);
  });

  it("turns the check red on a slowdown of 10 % in the mode block, and leaves it green on equal times", () => {
    const equal = { base: "a", head: "a" };
    const slow = verdict("mode-slow", runFile("mode-slow-1", [benchCase("x", 1.1, 0)], equal), runFile("mode-slow-2", [benchCase("x", 1.1, 12)], equal));
    expect(slow).toMatchObject({ state: "slower", gateOutcome: "block" });
    const red = check(slow.state, slow.reason, slow.gate, slow.gateOutcome, slow.gateAnnotation, "block");
    expect(red.status).toBe(1);
    expect(red.lines.at(-1)).toMatch(/^::error::Speed gate \(D163\): block\./);
    expect(check(slow.state, slow.reason, slow.gate, slow.gateOutcome, slow.gateAnnotation).status).toBe(0);
    expect(check("same", "r", "Speed gate (D163): pass.", "pass", "", "block").status).toBe(0);
  });

  it("is report only in the workflow until the owner of the gate changes it", () => {
    expect(workflowText("bench.yml")).toMatch(/^ {10}GATE_MODE: report$/m);
  });
});

describe("the check goes red on the smallest slowdown that the series states (K225, D400)", () => {
  const fixtures = JSON.parse(readFileSync(FLIP_FILE, "utf8")) as FlipFixture[];
  const { typical, rows } = JSON.parse(readFileSync(SERIES_FILE, "utf8")) as Series;
  const smallest = readBars(rows).find((bar) => bar.rule === "hold" && bar.rounds === 12)?.unitPower ?? Number.NaN;

  /** The jobs of the typical unit on one CPU model, or of the typical unit on two, with a slower head arm. */
  const jobsOf = (mixed: boolean, multiple: number): BenchRun[] => flipRuns(fixtures.find((item) => item.unit === typical.find((unit) => unit.mixed === mixed)?.unit) as FlipFixture, multiple);

  /** This function starts the verdict and the check on the records of jobs. A CI job takes 5 to 7 s for the 16 cases. */
  function speedOk(name: string, runs: readonly BenchRun[]): { state: string; status: number | null; text: string } {
    const [first = "", second = "", ...more] = runs.map((run) => fileOf(name, run));
    const read = verdict(name, first, second, undefined, more);
    return { state: read.state, ...check(read.state, read.reason, read.gate, read.gateOutcome, read.gateAnnotation) };
  }

  it("has a typical unit for two jobs on one CPU model, and for two jobs on two", () => {
    expect(typical.map(({ mixed, slower }) => [mixed, slower])).toEqual([[false, 15], [true, 5]]);
    expect(smallest).toBe(1);
  });

  it("holds the change on two CPU models with the slowdown in, and the check exits with 1", () => {
    const read = speedOk("flip-two", jobsOf(true, smallest));
    expect(read).toMatchObject({ state: "held", status: 1 });
    // The count is the median of the units. A smaller count shows a rule that lost power, before the check stays green.
    expect(read.text).toContain("5 slower");
  }, 30000);

  // The rule before D404 held these two jobs with 15 slower cases. Now the third job is the job that the gate asks for.
  it("holds the change on one CPU model only after an asked job on a second model", () => {
    const jobs = jobsOf(false, smallest);
    const alone = speedOk("flip-one", jobs);
    expect(alone).toMatchObject({ state: "no case read", status: 0 });
    expect(alone.text).toContain("the gate needs one more job on another model.");
    const asked = relabeled(jobsOf(true, smallest)[0] as BenchRun, 3);
    expect(jobs.map((job) => job.cpu)).not.toContain(asked.cpu);
    expect(speedOk("flip-asked", [...jobs, asked])).toMatchObject({ state: "held", status: 1 });
  }, 60000);

  it.each([[false, "no case read"], [true, "no decision"]])("passes the same record with no slowdown: two CPU models %j", (mixed, state) => {
    const read = speedOk(`flip-none-${String(mixed)}`, jobsOf(mixed, 0));
    expect(read).toMatchObject({ state, status: 0 });
    expect(read.text).toContain("0 slower");
  }, 30000);

  // Each case alone has the smallest slowdown that limits.json states for it. The other 15 cases have none (D410).
  it("reads a case as slower at its smallest slowdown, in 10 of the 11 cases with a size", () => {
    const jobs = jobsOf(true, 0);
    const sized = (jobs[0]?.cases ?? []).flatMap(({ name }) => { const size = smallestOf(name); return typeof size === "number" ? [{ name, size }] : []; });
    expect(sized).toHaveLength(11);
    expect(sized.filter(({ name }) => caseRead(name, jobs).verdict === "slower")).toEqual([]);
    // A size holds for 95 % of the pairs of jobs. This record is one pair, and it misses one case.
    expect(sized.filter(({ name, size }) => caseRead(name, jobs.map((job) => costly(job, size, name))).verdict !== "slower").map(({ name }) => name)).toEqual(["PLAN.FOLD a record of 20 literals"]);
  }, 60000);

  it("holds the change when one case alone has its smallest slowdown, and the check exits with 1", () => {
    const name = "PLAN.FIXED a path of four steps from a fixed name";
    const read = speedOk("flip-smallest", jobsOf(true, 0).map((job) => costly(job, smallestOf(name) ?? 0, name)));
    expect(read).toMatchObject({ state: "held", status: 1 });
    expect(read.text).toContain("1 slower");
    expect(read.text).toContain(`Held: ${name} is slower`);
    expect(read.text).toContain("Smallest slowdown that 95 % of the runs with 12 rounds block (D410)");
  }, 30000);

  // The records of a real dispatch from main, where each case with a size had its size at the same time (D410).
  it("holds the run that CI planted with the smallest slowdown of each case, and the check exits with 1", () => {
    const jobs = plantedRun();
    const names = (jobs[0]?.cases ?? []).map((item) => item.name);
    const planted = names.filter((name) => !PLANTED_WITHOUT.includes(name));
    expect(planted).toHaveLength(11);
    const slower = names.filter((name) => caseRead(name, jobs).verdict === "slower");
    // One model alone reads the envelope as slower. No case with no slowdown is slower.
    expect(slower).toEqual(planted.filter((name) => name !== "a reference through an envelope"));
    expect(slower).toHaveLength(10);
    const read = speedOk("planted-smallest", jobs);
    expect(read).toMatchObject({ state: "held", status: 1 });
    expect(read.text).toContain("10 slower, 6 no read");
    for (const name of slower) expect(read.text).toContain(`Held: ${name} is slower`);
  }, 30000);

  // A job that does not get the input measures no slowdown, and its green check then says nothing.
  it("gives the input slow of a dispatch to each job that measures, in the workflow that CI starts (D410)", () => {
    const text = workflowInCi("bench.yml");
    expect(text.split("\njobs:\n")[0]).toMatch(/^ {6}slow:$/m);
    const steps = text.split(/^ {6}- /m).filter((step) => step.includes("packages/core/bench/paths.ts \"$RUNNER_TEMP"));
    expect(steps).toHaveLength(2);
    for (const step of steps) expect(step).toContain("\n          BENCH_SLOW: ${{ inputs.slow || '' }}\n");
  });

  // This test reads the file that CI starts, and not a patch that waits. With the setting, a job that fails leaves the check green.
  it("has no continue-on-error in the workflow that CI starts (K225, D409)", () => {
    const text = workflowInCi("bench.yml");
    expect(text).toMatch(/^ {2}verdict:$/m);
    expect(text).not.toContain("continue-on-error");
  });
});

describe("the two Speed runs with one pair of arms and two answers (D404)", () => {
  const [oneModel, twoModels] = twoRuns();
  /** The case that made the check red on the first run and green on the second. */
  const LIST = "the same formula, with a list of reads";
  /** The case that each model of the second run reads as slower. */
  const ENVELOPE = "a reference through an envelope";
  const jobs = [...(oneModel?.runs ?? []), ...(twoModels?.runs ?? [])];
  const names = jobs[0]?.cases.map((item) => item.name) ?? [];

  /** This function starts the verdict and the check, with the committed records or with none. */
  function speedOk(name: string, runs: readonly BenchRun[], accepted?: string): ReturnType<typeof verdict> & { readonly check: number | null } {
    const [first = "", second = "", ...more] = runs.map((run) => fileOf(name, run));
    const read = verdict(name, first, second, accepted, more);
    return { ...read, check: check(read.state, read.reason).status };
  }

  it("has the models of the two runs", () => {
    expect([oneModel?.id, twoModels?.id]).toEqual(["52322741091", "52325969429"]);
    expect(jobs.map((job) => job.cpu)).toEqual(["AMD EPYC 7763 64-Core Processor", "AMD EPYC 7763 64-Core Processor", "AMD EPYC 9V45 96-Core Processor", "Intel(R) Xeon(R) 6975P-C"]);
  });

  it("gives no read to the case in dispute in the two runs, and the check gives one answer with the record of the pull request", () => {
    const pairs = [jobs.slice(0, 2), jobs.slice(2)];
    const item = (run: BenchRun | undefined): BenchCase | undefined => run?.cases.find((each) => each.name === LIST);
    // The rule before D404 gave two answers.
    expect(pairs.map((pair) => pairVerdict(item(pair[0]), item(pair[1]), ["1", "2"], mixedPair(pair) !== undefined))).toEqual(["slower", "no read"]);
    const reads = pairs.map((pair) => caseRead(LIST, pair));
    expect(reads.map((read) => read.verdict)).toEqual(["no read", "no read"]);
    expect(reads[0]?.slower).toEqual(["AMD EPYC 7763 64-Core Processor"]);
    expect([speedOk("two-runs-1", jobs.slice(0, 2), ACCEPTED_DIR), speedOk("two-runs-2", jobs.slice(2), ACCEPTED_DIR)].map((read) => [read.state, read.check])).toEqual([["no case read", 0], ["accepted", 0]]);
  }, 60000);

  // One of the 16 cases has a cost on two models. The run on one model cannot show it, and it asks for one more job.
  it("differs in one case: the second run has a cost that its two models show, and it needs the record", () => {
    expect(names).toHaveLength(16);
    expect(names.filter((name) => caseRead(name, jobs.slice(0, 2)).verdict !== caseRead(name, jobs.slice(2)).verdict)).toEqual([ENVELOPE]);
    expect(caseRead(ENVELOPE, jobs.slice(2)).slower).toHaveLength(2);
    const bare = speedOk("two-runs-bare", jobs.slice(2));
    expect(bare).toMatchObject({ state: "held", check: 1 });
    expect(bare.reason).toContain(`Held: ${ENVELOPE} is slower`);
  }, 30000);

  it("has no slower case when a job of the second run is the asked job of the first run", () => {
    for (const asked of jobs.slice(2)) expect(names.filter((name) => caseRead(name, [...jobs.slice(0, 2), asked]).verdict === "slower")).toEqual([]);
  }, 30000);

  it("holds a cost of 5 % on each of two models, and the check exits with 1", () => {
    const read = speedOk("planted", jobs.slice(2).map((job) => costly(job, 0.05)));
    expect(read).toMatchObject({ state: "held", check: 1 });
    expect(Number(/^(\d+) slower/.exec(read.reason)?.[1])).toBe(15);
  }, 30000);

  it("holds a cost of 5 % on two jobs of one model after an asked job on a second model", () => {
    const slow = jobs.map((job) => costly(job, 0.05));
    expect(speedOk("planted-one", slow.slice(0, 2))).toMatchObject({ state: "no case read", check: 0 });
    expect(speedOk("planted-asked", slow.slice(0, 3))).toMatchObject({ state: "held", check: 1 });
  }, 60000);

  it("gives the verdict of the two jobs when the asked job has a repeated model and no times", () => {
    const repeat: BenchRun = { run: "3", cpu: jobs[0]?.cpu ?? "", node: "26", rounds: 0, repeat: true, cases: [] };
    const read = speedOk("planted-repeat", [...jobs.slice(0, 2), repeat]);
    expect(read).toMatchObject({ status: 0, state: "no case read", check: 0 });
    expect(read.reason).toContain("3 jobs on AMD EPYC 7763 64-Core Processor: the gate needs one more job");
  }, 30000);
});

describe("the check reads the state of the verdict (K235, D167)", () => {
  it.each([
    ["same", 0, "Speed OK: same. the reason"],
    ["no decision", 0, "Speed OK: no decision for some cases. the reason"],
    ["no case read", 0, "::warning title=Speed (D117) no case read::Speed OK: no case read. This is not a pass. the reason"],
    ["slower", 0, "Speed OK: slower, report only. the reason"],
    ["accepted", 0, "Speed OK: slower, accepted by a record. the reason"],
    ["held", 1, "::error::Speed OK: held. A slower case on different arms has no record in bench/accepted. the reason"],
    ["no read", 1, "::error::Speed OK: no read. the reason"],
    ["different results", 1, "::error::Speed OK: different results. the reason"],
    ["", 1, "::error::Speed OK: the job verdict wrote no state, so it crashed or it did not run."],
    ["other", 1, "::error::Speed OK: the job verdict wrote the unknown state other."],
  ])("gives for the state %j the exit status %i and the reason", (state, status, text) => {
    const read = check(state, "the reason");
    expect(read.status).toBe(status);
    expect(read.text.trim()).toBe(text);
  });
});

describe("the verdict writes its state and a reason (K235, D167)", () => {
  const whole = [benchCase("x", 1, 0), benchCase("y", 1, 0)];
  const second = [benchCase("x", 1, 12), benchCase("y", 1, 12)];

  it("writes same on two whole runs, and it exits 0", () => {
    const read = verdict("same", runFile("same-1", whole), runFile("same-2", second));
    expect(read).toMatchObject({ status: 0, state: "same" });
    expect(read.reason).toContain("0 slower");
  });

  // Each test starts the script one time, because a start takes approximately 1.5 s and the test time has a budget (CI 42460573497).
  it("writes the line of a gate pass with the CPU models (K225, D181, K242)", () => {
    const pass = verdict("gate-pass", runFile("gate-pass-1", whole), runFile("gate-pass-2", second));
    expect(pass).toMatchObject({ gateOutcome: "pass", gateAnnotation: "" });
    expect(pass.gate).toBe("Speed gate (D163): pass for 2 of 2 cases. Jobs on 2 CPU models: CPU 1 (1 job), CPU 2 (1 job).");
  });

  it("writes the line and the warning of gateLine of rigor-bench for a gate no read (K225, D181, K242)", () => {
    const split = verdict("gate-split", runFile("gate-split-1", [benchCase("x", 1.1, 0), benchCase("y", 1, 0)]), runFile("gate-split-2", second));
    const line = "Speed gate (D163): no read for 1 of 2 cases: x. Jobs on 2 CPU models: CPU 1 (1 job), CPU 2 (1 job). A no read is not a pass.";
    expect(split).toMatchObject({ gateOutcome: "no read", gate: line, gateAnnotation: `::warning title=Speed gate (D163)%3A no read (report only)%2C 1 no read::${line}` });
    expect(split.state).not.toBe("no read");
    // The check prints the line and the warning that the verdict wrote.
    expect(check("same", "r", split.gate, split.gateOutcome, split.gateAnnotation).lines.slice(1)).toEqual([line, split.gateAnnotation]);
  });

  it("writes no case read when no case has its times, and the check gives a warning (D203, D327)", () => {
    const old = (offset: number): BenchCase => ({ ...benchCase("x", 1, offset), head: [], aa: [] });
    const read = verdict("blind", runFile("blind-1", [old(0)]), runFile("blind-2", [old(12)]));
    expect(read).toMatchObject({ status: 0, state: "no case read" });
    expect(read.reason).toMatch(/^0 slower, 1 of 1 cases with no decision\. CPU models \(D404\): CPU 1 \+ CPU 2\./);
  });

  it("writes slower on a slower case, and it exits 0, because this stays report only", () => {
    const read = verdict("slow", runFile("slow-1", [benchCase("x", 1.1, 0)]), runFile("slow-2", [benchCase("x", 1.1, 12)]));
    expect(read).toMatchObject({ status: 0, state: "slower" });
    expect(read.reason).toContain("1 slower");
    expect(read.reason).toContain("no hold");
  });

  // The three cases of a hold (K239, D173): no hold, a hold with a record, and a hold with no record.
  const HEAD = "abcdef0123456789abcdef0123456789";
  const differ = { base: "0123456789abcdef0123456789abcdef", head: HEAD };
  const slowRuns = (name: string): [string, string] => [runFile(`${name}-1`, [benchCase("x", 1.1, 0)], differ), runFile(`${name}-2`, [benchCase("x", 1.1, 12)], differ)];
  const record = { case: "x", head: HEAD.slice(0, 12), cost: "+10 %", reason: "a test of K239", owner: "coeval" };

  it("writes held on a slower case on different arms with no record, and the check is red", () => {
    const read = verdict("held", ...slowRuns("held"));
    expect(read).toMatchObject({ status: 0, state: "held" });
    expect(read.reason).toContain("Hold (D117): hold. 1 slower, and the arms differ.");
    expect(read.reason).toContain("Held: x is slower, and no record accepts its cost on the head abcdef012345.");
    expect(check(read.state, read.reason).status).toBe(1);
  });

  it("writes accepted on a hold when a record names the case and the head, and the check names the record", () => {
    const read = verdict("accepted", ...slowRuns("accepted"), acceptedDir("accepted", [record]));
    expect(read).toMatchObject({ status: 0, state: "accepted" });
    expect(read.reason).toContain("Accepted: x, +10 %, by coeval: a test of K239 (1.json).");
    const answer = check(read.state, read.reason);
    expect(answer.status).toBe(0);
    expect(answer.text).toContain("(1.json)");
  });

  it("writes held when the record has the hash of another head, so a record on main accepts no later change", () => {
    const read = verdict("other-head", ...slowRuns("other-head"), acceptedDir("other-head", [{ ...record, head: "ffffffffffff" }]));
    expect(read.state).toBe("held");
  });

  it("writes held when the record names another case", () => {
    const read = verdict("other-case", ...slowRuns("other-case"), acceptedDir("other-case", [{ ...record, case: "y" }]));
    expect(read.state).toBe("held");
  });

  it("reads each committed record of bench/accepted with no fault (K240, D325)", () => {
    const read = readHoldAcceptances(ACCEPTED_DIR);
    expect(read.faults).toEqual([]);
    expect(read.records.length).toBeGreaterThan(0);
  });

  it("writes no read when a record has an empty field", () => {
    const read = verdict("empty", ...slowRuns("empty"), acceptedDir("empty", [{ ...record, owner: " " }]));
    expect(read).toMatchObject({ status: 1, state: "no read" });
    expect(read.reason).toContain("The record 1 of 1.json has no owner.");
  });

  it("keeps a slower case on equal arms report only, with no record (D166)", () => {
    const same = { base: HEAD, head: HEAD };
    const read = verdict("equal", runFile("equal-1", [benchCase("x", 1.1, 0)], same), runFile("equal-2", [benchCase("x", 1.1, 12)], same));
    expect(read.state).toBe("slower");
    expect(check(read.state, read.reason).status).toBe(0);
  });

  it("writes no read on a missing run", () => {
    const missing = join(dir, "no-such-run.json");
    const read = verdict("missing", runFile("missing-1", whole), missing);
    expect(read).toMatchObject({ status: 1, state: "no read" });
    expect(read.reason).toContain(`The run file ${missing} is missing.`);
  });

  it("writes no read when both runs are missing, and names the absence of cases", () => {
    const read = verdict("both", join(dir, "none-1.json"), join(dir, "none-2.json"));
    expect(read).toMatchObject({ status: 1, state: "no read" });
    expect(read.reason).toContain("The run files have no cases.");
  });

  it("writes no read on a short run", () => {
    const read = verdict("short", runFile("short-1", whole), runFile("short-2", [benchCase("x", 1, 12)]));
    expect(read).toMatchObject({ status: 1, state: "no read" });
    expect(read.reason).toContain("has 1 of 2 cases.");
  });

  it("writes its own state on different results, and not no read", () => {
    const read = verdict("different", runFile("different-1", [{ ...benchCase("x", 1, 0), different: "1 and 2" }]), runFile("different-2", [benchCase("x", 1, 12)]));
    expect(read).toMatchObject({ status: 1, state: "different results" });
    expect(read.reason).toBe("1 cases read different results. The arms are equal, so this is a fault of determinism.");
  });

  it("names a changed result as a cause on different arms, as K236 read", () => {
    const arms = { base: "a", head: "b" };
    const read = verdict("changed", runFile("changed-1", [{ ...benchCase("x", 1, 0), different: "1 and 2" }], arms), runFile("changed-2", [benchCase("x", 1, 12)], arms));
    expect(read).toMatchObject({ status: 1, state: "different results" });
    expect(read.reason).toBe("1 cases read different results. The arms differ or have no hashes, so a changed result can explain this.");
  });

  it("writes no state at all on a run file that is not JSON, so the check is red", () => {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "not JSON");
    const read = verdict("bad", runFile("bad-1", whole), bad);
    expect(read.status).not.toBe(0);
    expect(read.output).toBe("");
    expect(check(read.state, read.reason).status).toBe(1);
  });

  it("gives a fault before a slower case, and a reason on one line", () => {
    const counts = (slower: number, noRead: number): SpeedCounts => ({ cases: 4, slower, noRead });
    expect(speedState(counts(3, 0), "a hold", ["The first\nfault.", "The second."])).toEqual({ state: "no read", reason: "The first fault. The second." });
    expect(speedState(counts(1, 2), "a hold", []).reason).toBe("1 slower, 2 no read. a hold");
    expect(speedState(counts(0, 0), "a hold", [])).toEqual({ state: "same", reason: "0 slower, 0 of 4 cases with no decision." });
    expect(speedState(counts(0, 1), "a hold", [], 0, false, undefined, "CPU models (D404): a + b.")).toEqual({ state: "no decision", reason: "0 slower, 1 of 4 cases with no decision. CPU models (D404): a + b." });
    expect(speedState(counts(0, 4), "a hold", [])).toEqual({ state: "no case read", reason: "0 slower, 4 of 4 cases with no decision." });
    expect(speedState(counts(3, 0), "a hold", ["A short run."], 2)).toEqual({ state: "different results", reason: "2 cases read different results. The arms differ or have no hashes, so a changed result can explain this. A short run." });
  });
});
