import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import { scaled, seedAt } from "../src/corpus.test-support.ts";
import { caseRead, type BenchRun } from "./merge.ts";
import { askedJob, FIRST_JOBS, modelsIn, modelsOf, modelsVerdict, MORE_JOBS, nextJob, ownModel, type JobOutcome, type JobRead } from "./models.ts";
import { costly, twoRuns } from "./two-models.test-support.ts";
import { workflowText } from "./workflow-text.ts";

const SCRIPT = fileURLToPath(new URL("./models.ts", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "coeval-models-"));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** This function gives the reads of a list of jobs, for example `A slower`. */
const reads = (...jobs: readonly string[]): JobRead[] => jobs.map((job) => ({ cpu: job.slice(0, job.indexOf(" ")), outcome: job.slice(job.indexOf(" ") + 1) as JobOutcome }));

describe("a case is slower only when two CPU models read it as slower (D404)", () => {
  it.each([
    [["A slower", "B slower"], "slower", ["A", "B"]],
    [["A slower", "A slower"], "no read", ["A"]],
    [["A slower", "A slower", "A slower", "A slower"], "no read", ["A"]],
    [["A slower", "A slower", "B slower"], "slower", ["A", "B"]],
    [["A slower", "A slower", "B same"], "no read", ["A"]],
    [["A slower", "A cannot decide", "B slower"], "no read", ["B"]],
    [["A slower", "B faster"], "no read", ["A"]],
    [["A slower", "B slower", "C faster"], "slower", ["A", "B"]],
    [["A same", "B same"], "same", []],
    [["A same", "A same"], "no read", []],
    [["A faster", "B faster"], "faster", []],
    [["A same", "B faster"], "no read", []],
    [["unknown slower", "A slower"], "no read", ["A"]],
    [[], "no read", []],
  ])("reads %j as %j", (jobs, verdict, slower) => {
    expect(modelsVerdict(reads(...jobs))).toEqual({ verdict, slower });
  });

  const job: fc.Arbitrary<JobRead> = fc.record({ cpu: fc.constantFrom("A", "B", "C", "unknown"), outcome: fc.constantFrom<JobOutcome>("same", "faster", "slower", "cannot decide") });
  const jobs = fc.array(job, { maxLength: 6 });
  const runs = { numRuns: scaled(300, 2000) };

  it("gives one verdict for each order of the jobs", async () => {
    const law = fc.property(jobs.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length }))), ([list, other]) => {
      expect(modelsVerdict(other)).toEqual(modelsVerdict(list));
    });
    await fc.assert(law, { ...runs, seed: seedAt(404) });
  });

  it("never turns a pass into a fault with one more job that shows no cost", async () => {
    const law = fc.property(jobs, job.filter((item) => item.outcome !== "slower"), (list, more) => {
      if (modelsVerdict(list).verdict !== "slower") expect(modelsVerdict([...list, more]).verdict).not.toBe("slower");
    });
    await fc.assert(law, { ...runs, seed: seedAt(405) });
  });
});

describe("the two rules hold for the measured times of the CI records (D404)", () => {
  const records = twoRuns().flatMap(({ runs }) => runs);
  const names = records[0]?.cases.map((item) => item.name) ?? [];

  // The bootstrap of each case is slow, thus each part has its own time (D96). With 20 runs in each part, the test used 0.0405
  // of the time of all tests, and the limit is 0.0359 (D165).
  it.each([1, 2, 3])("gives one verdict for each order, and a job with equal arms never gives a slower case, part %i of 3", async (part) => {
    const picked = fc.record({ name: fc.constantFrom(...names), cost: fc.constantFrom(0, 0.02, 0.05), list: fc.shuffledSubarray(records, { minLength: 2, maxLength: 3 }), more: fc.constantFrom(...records) });
    const law = fc.property(picked, ({ name, cost, list, more }) => {
      const seen = list.map((run) => costly(run, cost));
      const before = caseRead(name, seen).verdict;
      expect(caseRead(name, seen.toReversed()).verdict).toBe(before);
      // The arms of this job are one arm: its head times are the times of its A/A copy.
      const free: BenchRun = { ...more, run: "5", cases: more.cases.map((item) => ({ ...item, ...(item.aa === undefined ? {} : { head: item.aa }) })) };
      if (before !== "slower") expect(caseRead(name, [...seen, free]).verdict).not.toBe("slower");
    });
    await fc.assert(law, { numRuns: scaled(7, 15), seed: seedAt(406, part) });
  }, 30000);
});

describe("the gate asks for one more job while it has one CPU model (D404)", () => {
  it.each([
    [["A", "B"], false],
    [["A", "A"], true],
    [["A", "A", "A"], true],
    [["A", "A", "B"], false],
    [["A", "A", "A", "A"], false],
    [["A", "unknown"], true],
    [["A"], false],
    [[], false],
  ])("after jobs on %j the answer is %j", (names, ask) => {
    expect(nextJob(names).ask).toBe(ask);
  });

  it("asks for two more jobs at most, and never after a second model", async () => {
    const law = fc.property(fc.array(fc.constantFrom("A", "B", "unknown"), { minLength: 12, maxLength: 12 }), (models) => {
      let count = FIRST_JOBS;
      while (nextJob(models.slice(0, count)).ask) count += 1;
      expect(count).toBeLessThanOrEqual(FIRST_JOBS + MORE_JOBS);
      expect(modelsOf(models.slice(0, count)).length === 2 || count === FIRST_JOBS + MORE_JOBS).toBe(true);
      expect(modelsOf(models.slice(0, count - 1)).length === 2 && count > FIRST_JOBS).toBe(false);
    });
    await fc.assert(law, { numRuns: scaled(300, 2000), seed: seedAt(407) });
  });

  it("measures in an asked job only on a new model, and a job that nobody asked for writes no record", () => {
    expect(askedJob("B", ["A", "A"])).toMatchObject({ measure: true, repeat: false });
    expect(askedJob("A", ["A", "A"])).toMatchObject({ measure: false, repeat: true });
    expect(askedJob("unknown", ["A", "A"])).toMatchObject({ measure: false, repeat: true });
    expect(askedJob("C", ["A", "A", "B"])).toMatchObject({ measure: false, repeat: false });
    expect(nextJob(["A", "A", "A", "A"]).reason).toBe("4 jobs on A: the gate has no second model after 2 more jobs.");
  });

  /** This function starts the script as an asked job with records on the models `names`. */
  function asked(name: string, names: readonly string[]): { readonly status: number | null; readonly output: string; readonly models: string[] } {
    const folder = join(dir, name);
    mkdirSync(folder);
    names.forEach((cpu, index) => { writeFileSync(join(folder, `bench-${String(index + 1)}.json`), JSON.stringify({ cpu })); });
    const output = join(dir, `${name}.output`);
    writeFileSync(output, "");
    const child = spawnSync(process.execPath, [SCRIPT, "more", folder, "3", join(folder, "more-3.json")], { encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: output } });
    return { status: child.status, output: readFileSync(output, "utf8"), models: modelsIn(folder) };
  }

  it("starts as a script: it writes the output of the job, and the record of a repeated model", () => {
    const own = ownModel();
    // A computer that does not know its CPU model does not measure, and it writes a record with no times.
    const known = modelsOf([own]).length === 1;
    expect(asked("new", ["A", "A"])).toEqual({ status: 0, output: `measure=${String(known)}\n`, models: known ? ["A", "A"] : ["A", "A", own] });
    expect(asked("repeat", [own, own])).toEqual({ status: 0, output: "measure=false\n", models: [own, own, own] });
    expect(asked("none", ["A", "B"])).toEqual({ status: 0, output: "measure=false\n", models: ["A", "B"] });
  });
});

describe("the workflow starts the asked jobs (D404)", () => {
  const text = workflowText("bench.yml");
  const more = /^ {2}more:\n(?:(?: {4}.*)?\n)+/m.exec(text)?.[0] ?? "";

  it("has the job more with the limit of the rule, one job at a time", () => {
    const runs = JSON.parse(/^ {8}run: (\[.*\])$/m.exec(more)?.[1] ?? "[]") as number[];
    expect(runs).toEqual(Array.from({ length: MORE_JOBS }, (_, index) => FIRST_JOBS + 1 + index));
    expect(more).toContain("      max-parallel: 1\n");
    expect(more).toContain("needs.bench.outputs.cpu_1 == needs.bench.outputs.cpu_2");
  });

  it("measures only when the script says so, and before the install", () => {
    const steps = more.split(/^ {6}- /m).slice(1);
    const decision = steps.findIndex((step) => step.includes("bench/models.ts more"));
    expect(decision).toBeGreaterThan(0);
    const measured = steps.filter((step) => /pnpm-install|paths\.ts/.test(step));
    expect(measured).toHaveLength(2);
    for (const step of measured) expect(step).toContain("if: steps.ask.outputs.measure == 'true'");
    expect(steps.slice(0, decision).some((step) => /pnpm-install/.test(step))).toBe(false);
  });

  it("gives the records of the asked jobs to the verdict, and a crash of an asked job to the check", () => {
    expect(text).toContain("  verdict:\n    needs: [changes, bench, more]\n");
    expect(text).toMatch(/merge\.ts "\$RUNNER_TEMP\/bench\/bench-1\.json" "\$RUNNER_TEMP\/bench\/bench-2\.json" "\$\{more\[@\]\}"/);
    expect(text).toContain("    needs: [changes, bench, more, query, verdict]\n");
  });
});
