import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestCase, TestSpecification, Vitest } from "vitest/node";
import { idsOf, RuleReporter, rulesOf, ruleVerdict, RUNS_IN, type RuleTest } from "../vitest.rules.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");

/** This function reads the IDs in the titles of the test files. A quick index: the reporter tells which tests ran. */
function titleIds(): Set<string> {
  const out = new Set<string>();
  for (const file of readdirSync(here).filter((name) => name.endsWith(".test.ts") && name !== "spec.test.ts")) {
    const text = readFileSync(join(here, file), "utf8");
    for (const match of text.matchAll(/\bit(?:\.skipIf\([^\n]*?\))?\("((?:[^"\\]|\\.)*)"/g)) for (const id of idsOf(match[1] ?? "")) out.add(id);
  }
  return out;
}

describe("the specification", () => {
  it("has a title of a test for each requirement ID, and each ID of a title is in the specification", () => {
    const spec = rulesOf(readFileSync(join(root, "docs", "SPEC.md"), "utf8"));
    const titles = titleIds();
    expect([...spec].filter((id) => !titles.has(id)), "IDs without a test").toEqual([]);
    expect([...titles].filter((id) => !spec.has(id)), "IDs of tests that are not in SPEC.md").toEqual([]);
    expect(spec.size).toBeGreaterThan(90);
  });

  it("names a workflow that sets the variable, for each rule that needs one", () => {
    expect(Object.keys(RUNS_IN).length).toBeGreaterThan(0);
    for (const [id, { workflow, variable }] of Object.entries(RUNS_IN)) {
      const text = readFileSync(join(root, ".github", "workflows", workflow), "utf8");
      expect(text, id).toMatch(new RegExp(`^ +${variable}: \\S`, "m"));
    }
  });
});

describe("the gate of the rules", () => {
  const rules = rulesOf("| ID | Rule |\n| --- | --- |\n| A.ONE | One. |\n| B.TWO | Two. |\nA text that names C.THREE.\n");

  it("reads the rows of the specification and the IDs of a title", () => {
    expect([...rules]).toEqual(["A.ONE", "B.TWO"]);
    expect(idsOf("[A.ONE] [B.TWO] a list [1] and (C.THREE)")).toEqual(["A.ONE", "B.TWO"]);
  });

  it("does not count a rule whose tests did not run", () => {
    const verdict = ruleVerdict(rules, [{ title: "[A.ONE] ran", state: "passed" }, { title: "[B.TWO] did not run", state: "skipped" }], {});
    expect(verdict.untested).toEqual(["B.TWO"]);
    expect([...verdict.skipped]).toEqual([["B.TWO", 1]]);
  });

  it("counts a rule with one skipped test and one test that passed, and still shows the skipped test", () => {
    const verdict = ruleVerdict(rules, [{ title: "[A.ONE] [B.TWO] ran", state: "passed" }, { title: "[B.TWO] did not run", state: "skipped" }], {});
    expect(verdict.untested).toEqual([]);
    expect([...verdict.skipped]).toEqual([["B.TWO", 1]]);
  });

  it("accepts a rule of another workflow only when its test shows as skipped", () => {
    const elsewhere = { "B.TWO": {} };
    const ran: RuleTest = { title: "[A.ONE] ran", state: "passed" };
    expect(ruleVerdict(rules, [ran, { title: "[B.TWO] needs a variable", state: "skipped" }], elsewhere).untested).toEqual([]);
    expect(ruleVerdict(rules, [ran], elsewhere).untested).toEqual(["B.TWO"]);
  });

  it("finds the ID of a test that the specification does not have", () => {
    expect(ruleVerdict(rules, [{ title: "[C.THREE] ran", state: "passed" }], {}).unknown).toEqual(["C.THREE"]);
  });

  describe("the reporter", () => {
    const code = process.exitCode;
    let output = "";
    beforeEach(() => {
      output = "";
      process.exitCode = undefined;
      vi.spyOn(process.stdout, "write").mockImplementation((text) => ((output += String(text)), true));
    });
    afterEach(() => {
      vi.restoreAllMocks();
      process.exitCode = code;
    });

    /** This function gives the reporter a passed test for each rule of `SPEC.md` but one, and gives the exit code. */
    async function report(missing: string, options: { filter?: boolean; skip?: boolean } = {}): Promise<number | string | null | undefined> {
      const reporter = new RuleReporter();
      const specifications = [{}] as unknown as TestSpecification[];
      const vitest = { config: { testNamePattern: options.filter === true ? /x/ : undefined }, globTestSpecifications: () => Promise.resolve(specifications) };
      reporter.onInit(vitest as unknown as Vitest);
      await reporter.onTestRunStart(specifications);
      for (const id of rulesOf(readFileSync(join(root, "docs", "SPEC.md"), "utf8"))) {
        if (id === missing && options.skip !== true) continue;
        const state = id === missing || Object.hasOwn(RUNS_IN, id) ? "skipped" : "passed";
        reporter.onTestCaseResult({ name: `[${id}] a test`, result: () => ({ state }) } as unknown as TestCase);
      }
      reporter.onTestRunEnd();
      return process.exitCode;
    }

    it("passes a run in which each rule has a test that passed, and names the rules with a skipped test", async () => {
      expect(await report("NO.RULE")).toBeUndefined();
      expect(output).toContain("AGREE.LEAN: 1 skipped, all in lean.yml");
      expect(output).not.toContain("::error::");
    });

    it("fails a run of all tests when the test of a rule is absent or skipped", async () => {
      expect(await report("DOC.EQUALS")).toBe(1);
      expect(output).toContain("::error::The rule DOC.EQUALS has no test that ran, passed and asserted");
      process.exitCode = undefined;
      expect(await report("DOC.EQUALS", { skip: true })).toBe(1);
    });

    it("gives no verdict for a run with a filter", async () => {
      expect(await report("DOC.EQUALS", { filter: true })).toBeUndefined();
      expect(output).toBe("");
    });
  });
});
