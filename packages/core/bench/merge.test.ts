import type { PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { caseRead, describeRun, familyLines, gateCases, gateLines, gateRead, modelsLine, outcomeOf, roundsAsCases, type BenchCase, type BenchRun, type Verdict } from "./merge.ts";

/** A small fixed spread of the ratios of the rounds: from -0.4 % to +0.4 %. */
const jitter = (round: number): number => 1 + 0.002 * ((round % 5) - 2);

/** This function gives the pair of one case: the base takes 1 ms, and the other arm takes `ratio` times that. */
function pair(name: string, ratio: number, rounds = 12, offset = 0): PairedTime[] {
  return Array.from({ length: rounds }, (_, index) => ({ case: name, round: offset + index, first: index % 2 === 0 ? "a" : "b", a: 1, b: ratio * jitter(index + 1) }));
}

function benchCase(ratio: number, offset = 0): BenchCase {
  return { name: "x", baseNs: 1e6, headNs: ratio * 1e6, change: (ratio - 1) * 100, noise: 0, head: pair("x", ratio, 12, offset), aa: pair("x", 1, 12, offset) };
}

describe("the verdict of the bench core for each case (K212, D114)", () => {
  it("gives each round of a case the name of a case of its own", () => {
    expect(roundsAsCases(pair("x", 1, 2)).map((record) => record.case)).toEqual(["x (round 0)", "x (round 1)"]);
  });

  it("calls a case same, slower or faster with the rule difference and the margin of 1.5 %", () => {
    expect(outcomeOf(benchCase(1.003))).toBe("same");
    expect(outcomeOf(benchCase(1.1))).toBe("slower");
    expect(outcomeOf(benchCase(0.9))).toBe("faster");
  });

  it("cannot decide a case without paired times, as a record from before K212", () => {
    expect(outcomeOf({ name: "x", baseNs: 1, headNs: 1, change: 0, noise: 0 })).toBe("cannot decide");
  });

  it("gives no verdict to a case with different results or with one run", () => {
    expect(verdictOf(["A", { ...benchCase(1), different: "1 and 2" }], ["B", benchCase(1, 12)])).toBe("different results");
    expect(verdictOf(["A", benchCase(1)])).toBe("one run only");
    expect(caseRead("x", [benchRun("1", benchCase(1)), undefined]).verdict).toBe("one run only");
    expect(caseRead("y", [benchRun("1", benchCase(1)), benchRun("2", benchCase(1, 12))]).verdict).toBe("one run only");
  });
});

/** This function gives the verdict of the case `x` over jobs, each with its CPU model. */
function verdictOf(...jobs: readonly (readonly [cpu: string, item: BenchCase])[]): Verdict {
  return caseRead("x", jobs.map(([cpu, item], index) => ({ ...benchRun(String(index + 1), item), cpu }))).verdict;
}

describe("the verdict of a case comes from the jobs on two CPU models (K225, D183, D404)", () => {
  it("keeps a verdict that two models give", () => {
    expect(verdictOf(["A", benchCase(1.1)], ["B", benchCase(1.1, 12)])).toBe("slower");
    expect(verdictOf(["A", benchCase(1.003)], ["B", benchCase(1.002, 12)])).toBe("same");
    expect(verdictOf(["A", benchCase(0.9)], ["B", benchCase(0.9, 12)])).toBe("faster");
  });

  it("gives no read when the jobs do not agree, or when a job cannot decide", () => {
    expect(verdictOf(["A", benchCase(1.1)], ["B", benchCase(1.003, 12)])).toBe("no read");
    expect(verdictOf(["A", benchCase(1.1)], ["B", benchCase(0.9, 12)])).toBe("no read");
    expect(verdictOf(["A", benchCase(1.1)], ["B", { name: "x", baseNs: 1, headNs: 1, change: 0, noise: 0 }])).toBe("no read");
  });

  it("gives no read to a cost that one model shows, and reads it as slower after an asked job on a second model shows it", () => {
    const two = [["A", benchCase(1.1)], ["A", benchCase(1.1, 12)]] as const;
    expect(verdictOf(...two)).toBe("no read");
    expect(verdictOf(...two, ["B", benchCase(1.1, 24)])).toBe("slower");
    expect(verdictOf(...two, ["B", benchCase(1.003, 24)])).toBe("no read");
  });

  it("names the models, the cases that one model alone reads as slower, and the cases with no read", () => {
    const run = (cpu: string): BenchRun => ({ run: "1", cpu, node: "26", rounds: 12, cases: [] });
    const rule = "A case is slower only when two models read it as slower.";
    expect(modelsLine([run("A"), run("B")], [], [], 3)).toBe(`CPU models (D404): A + B. ${rule} Slower on one model only: 0. No read: 0.`);
    expect(modelsLine([run("A"), run("B")], ["x, y"], ["x, y", "z"], 3)).toBe(`CPU models (D404): A + B. ${rule} Slower on one model only: 1 (x, y). No read: 2 (x, y; z).`);
    expect(modelsLine([run("A"), run("A")], [], ["x", "z"], 2)).toBe(`CPU models (D404): A. 2 jobs on A: the gate asks for one more job on another model. ${rule} Slower on one model only: 0. No read: 2 (each case).`);
  });

  it("describes an asked job that did not measure", () => {
    expect(describeRun({ run: "3", cpu: "A", node: "26", rounds: 0, repeat: true, cases: [] }, 2)).toBe("Run 3: A. The gate asked for this job, and it had this CPU model before. Thus the job did not measure (D404).");
  });
});

/** This function gives one run of the bench with one case. */
function benchRun(run: string, item: BenchCase): BenchRun {
  return { run, cpu: "x", node: "26", rounds: 12, cases: [item] };
}

describe("the gate of the claim not slower is report only (K225, D163)", () => {
  it("flips to a block with an injected slowdown of 10 %, and the copy with no fault passes", () => {
    const copy = gateRead([benchRun("1", benchCase(1)), benchRun("2", benchCase(1))]);
    const fault = gateRead([benchRun("1", benchCase(1.1)), benchRun("2", benchCase(1.1))]);
    expect(copy.outcome).toBe("pass");
    expect(fault.outcome).toBe("block");
    expect(fault.blocks).toEqual(["x"]);
  });

  it("does not block on one slow run: the claim needs its bound in each of 2 jobs", () => {
    const gate = gateRead([benchRun("1", benchCase(1.1)), benchRun("2", benchCase(1))]);
    expect(gate.outcome).toBe("no read");
    expect(gate.noRead).toEqual(["x"]);
  });

  it("does not count an absent run as a read", () => {
    const gate = gateRead([benchRun("1", benchCase(1)), undefined]);
    expect(gate.outcome).toBe("no read");
    expect(gateRead([undefined, undefined]).outcome).toBe("no read");
  });

  it("does not count a record without paired times as a read", () => {
    const old: BenchCase = { name: "x", baseNs: 1, headNs: 1, change: 0, noise: 0 };
    expect(gateRead([benchRun("1", old), benchRun("2", old)]).outcome).toBe("no read");
  });

  it("prints one line of counts, then the reason of each slower case", () => {
    const pass = gateLines(gateRead([benchRun("1", benchCase(1)), benchRun("2", benchCase(1))]));
    expect(pass).toEqual(["Gate (report only, D163): pass. 1 not slower, 0 slower, 0 no read."]);
    const block = gateLines(gateRead([benchRun("1", benchCase(1.1)), benchRun("2", benchCase(1.1))]));
    expect(block[0]).toBe("Gate (report only, D163): block. 0 not slower, 1 slower, 0 no read.");
    expect(block).toHaveLength(2);
  });

  it("gives the gate record the ratio of the slowest job and the margin as a ratio", () => {
    const [block] = gateCases(gateRead([benchRun("1", benchCase(1.1)), benchRun("2", benchCase(1.2))]));
    expect(block).toMatchObject({ case: "x", outcome: "beyond", unit: "ratio" });
    expect(block?.value).toBeCloseTo(1.2, 2);
    expect(block?.limit).toBeGreaterThan(1);
    expect(block?.limit).toBeLessThan(1.1);
    const [pass] = gateCases(gateRead([benchRun("1", benchCase(1)), benchRun("2", benchCase(1))]));
    expect(pass?.outcome).toBe("within");
    expect(pass?.value).toBeLessThan(pass?.limit ?? 0);
  });

  it("gives the gate record no value for a case without paired times", () => {
    const old: BenchCase = { name: "x", baseNs: 1, headNs: 1, change: 0, noise: 0 };
    for (const item of gateCases(gateRead([benchRun("1", old), benchRun("2", old)]))) expect([item.outcome, "value" in item]).toEqual(["cannot decide", false]);
    expect(gateCases(gateRead([undefined, undefined]))).toEqual([]);
  });
});

/** This function gives one run of the bench with the cases of `ratios`, by name. */
function runOf(run: string, ratios: Readonly<Record<string, number>>, offset = 0): BenchRun {
  const cases = Object.entries(ratios).map(([name, ratio]): BenchCase => ({ ...benchCase(ratio, offset), name, head: pair(name, ratio, 12, offset), aa: pair(name, 1, 12, offset) }));
  return { run, cpu: "x", node: "26", rounds: 12, cases };
}

describe("the family read of the cases is report only (K225, D176)", () => {
  it("counts the same slower cases as the verdicts with no correction, and names the cases that Holm changes", () => {
    const runs = [runOf("1", { a: 1.1, b: 1, c: 1.003 }), runOf("2", { a: 1.1, b: 1, c: 1.002 }, 12)];
    const lines = familyLines(runs, ["a", "b", "c"]);
    expect(lines[0]).toMatch(/^Family read \(report only\): 3 cases\. Slower: 1, with Holm 1, with each job 1, with each job and Holm 1\. /);
    expect(["a", "b", "c"].map((name) => caseRead(name, runs.map((run, index) => ({ ...run, cpu: String(index) }))).verdict)).toEqual(["slower", "same", "same"]);
    expect(lines.some((line) => line.startsWith("3 of 3 cases have no p"))).toBe(false);
  });

  it("leaves out a case with different results or with one run", () => {
    const second = runOf("2", { a: 1, b: 1 }, 12);
    const different = { ...second, cases: second.cases.map((item) => (item.name === "a" ? { ...item, different: "1 and 2" } : item)) };
    expect(familyLines([runOf("1", { a: 1, b: 1 }), different], ["a", "b"])[0]).toContain("1 cases.");
    expect(familyLines([runOf("1", { a: 1, b: 1 }), undefined], ["a", "b"])[0]).toContain("0 cases.");
  });

  it("reads each job: a case that only one run reads slower is cannot decide in the read of each job", () => {
    const lines = familyLines([runOf("1", { a: 1.1 }), runOf("2", { a: 1.003 }, 12)], ["a"]);
    expect(lines[0]).toContain("Slower: 1, with Holm 1, with each job 0, with each job and Holm 0.");
    expect(lines).toContain('The case "a" reads slower, and a job alone does not read slower.');
  });
});
