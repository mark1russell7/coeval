import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Reporter, TestCase, TestSpecification, Vitest } from "vitest/node";

/*
 * The gate of the rules (D312). Each rule of `docs/SPEC.md` has an ID, and the title of a test names the IDs that it
 * tests. A title alone proves nothing: a test can be skipped. Thus this reporter counts an ID only when a test with that
 * ID ran and passed. The config requires an assertion in each test, thus a test that passed also asserted.
 *
 * Only a run of all tests gives a verdict. A run with a filter of files or names does not start each test.
 */

/** The file with the rules. */
const SPECIFICATION = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "SPEC.md");
/** The form of an ID in the title of a test. */
const ID = /\[([A-Z]+\.[A-Z0-9-]+)\]/g;

/**
 * The rules whose only tests need a variable of the environment, with the workflow that sets the variable. The test of
 * such a rule shows as skipped in each other run. `spec.test.ts` makes sure that the workflow sets the variable.
 */
export const RUNS_IN: Readonly<Record<string, { readonly workflow: string; readonly variable: string }>> = {
  "AGREE.LEAN": { workflow: "lean.yml", variable: "COEVAL_LEAN_MODEL" },
};

/**
 * This function reads the IDs of the rules in the text of the specification.
 *
 * @param text - The text of `docs/SPEC.md`.
 * @returns The IDs of the rows.
 */
export function rulesOf(text: string): ReadonlySet<string> {
  return new Set([...text.matchAll(/^\| ([A-Z]+\.[A-Z0-9-]+) \|/gm)].map((match) => match[1] as string));
}

/**
 * This function reads the IDs in the title of a test.
 *
 * @param title - The title, without the names of the groups around the test.
 * @returns The IDs in their order.
 */
export function idsOf(title: string): readonly string[] {
  return [...title.matchAll(ID)].map((match) => match[1] as string);
}

/** One test that the run reported. */
export interface RuleTest {
  readonly title: string;
  readonly state: "passed" | "failed" | "skipped" | "pending";
}

/** The verdict over the rules of one run. */
export interface RuleVerdict {
  /** The rules with no test that ran and passed, without the rules of `RUNS_IN` and the rules with a failed test. */
  readonly untested: readonly string[];
  /** The IDs of tests that the specification does not have. */
  readonly unknown: readonly string[];
  /** The rules with a skipped test, with the count of the skipped tests. */
  readonly skipped: ReadonlyMap<string, number>;
}

/**
 * This function compares the tests of a run with the rules of the specification.
 *
 * @param rules - The IDs of the specification.
 * @param tests - Each test of the run, with its state.
 * @param elsewhere - The rules whose tests run only in another workflow.
 * @returns The verdict.
 */
export function ruleVerdict(rules: ReadonlySet<string>, tests: readonly RuleTest[], elsewhere: Readonly<Record<string, unknown>> = RUNS_IN): RuleVerdict {
  const seen = new Set<string>();
  const unknown = new Set<string>();
  const skipped = new Map<string, number>();
  for (const test of tests) {
    for (const id of idsOf(test.title)) {
      if (!rules.has(id)) unknown.add(id);
      // A failed test turns the run red by itself, thus its rule needs no second message.
      if (test.state === "passed" || test.state === "failed") seen.add(id);
      else skipped.set(id, (skipped.get(id) ?? 0) + 1);
    }
  }
  const named = (id: string): boolean => Object.hasOwn(elsewhere, id) && skipped.has(id);
  return { untested: [...rules].filter((id) => !seen.has(id) && !named(id)), unknown: [...unknown], skipped };
}

/** This reporter fails a run of all tests when a rule has no test that ran, passed and asserted. */
export class RuleReporter implements Reporter {
  private vitest: Vitest | undefined;
  /** True when the run has all test files and no filter of names. */
  private full = false;
  private readonly tests: RuleTest[] = [];

  /** This function keeps the object of the run. */
  onInit(vitest: Vitest): void {
    this.vitest = vitest;
  }

  /** This function finds if the run has all test files and no filter of names. */
  async onTestRunStart(specifications: readonly TestSpecification[]): Promise<void> {
    this.tests.length = 0;
    const vitest = this.vitest;
    if (vitest === undefined) return;
    const all = await vitest.globTestSpecifications();
    this.full = vitest.config.testNamePattern === undefined && specifications.length === all.length;
  }

  /** This function records the state of a test. */
  onTestCaseResult(test: TestCase): void {
    this.tests.push({ title: test.name, state: test.result().state });
  }

  /** This function prints the rules with a skipped test, and fails the run for each rule with no test. */
  onTestRunEnd(): void {
    if (!this.full) return;
    const { untested, unknown, skipped } = ruleVerdict(rulesOf(readFileSync(SPECIFICATION, "utf8")), this.tests);
    const lines = [...skipped].map(([id, count]) => {
      const place = RUNS_IN[id];
      return `  ${id}: ${count} skipped${place === undefined ? "" : `, all in ${place.workflow}`}`;
    });
    if (lines.length > 0) process.stdout.write(`\nThe rules with a skipped test (D312):\n${lines.join("\n")}\n`);
    for (const id of untested) process.stdout.write(`::error::The rule ${id} has no test that ran, passed and asserted (D312).\n`);
    for (const id of unknown) process.stdout.write(`::error::A test names the rule ${id}, and docs/SPEC.md does not have it.\n`);
    if (untested.length > 0 || unknown.length > 0) process.exitCode = 1;
  }
}
