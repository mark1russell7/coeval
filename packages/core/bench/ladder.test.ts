import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { BASE, FN_CALLS, FN_WIDTH, STEPS, orderOf } from "./ladder.ts";
import { workflowText } from "./workflow-text.ts";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dir = mkdtempSync(join(tmpdir(), "coeval-ladder-"));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The arms of the ladder, and the passes of its 12 rounds in the flip. */
const ARMS = 55;
const PASSES = Array.from({ length: 60 }, (_, index) => ({ round: Math.floor(index / 5), pass: index % 5 }));

describe("the order of the arms of the ladder (D383)", () => {
  it("measures each arm one time in each pass", () => {
    const all = Array.from({ length: ARMS }, (_, index) => index);
    for (const { round, pass } of PASSES) expect([...orderOf("1", round, pass, ARMS)].sort((a, b) => a - b)).toEqual(all);
  });

  it("is the same for the same run, and another order for a run that replaces it", () => {
    const orders = (run: string): string[] => PASSES.map(({ round, pass }) => orderOf(run, round, pass, ARMS).join());
    expect(orders("1")).toEqual(orders("1"));
    expect(new Set([...orders("1"), ...orders("2"), ...orders("3")]).size).toBe(3 * PASSES.length);
  });

  it("gives no arm the same neighbor in many passes", () => {
    for (const run of ["1", "2", "3"]) {
      const after = new Map<string, number>();
      for (const { round, pass } of PASSES) {
        const order = orderOf(run, round, pass, ARMS);
        for (let at = 1; at < order.length; at += 1) {
          const pair = `${order[at - 1]} then ${order[at]}`;
          after.set(pair, (after.get(pair) ?? 0) + 1);
        }
      }
      // A random order puts one arm after one other arm in about 1 of 60 passes. The order that turned did it in 30.
      expect(Math.max(...after.values()), `run ${run}`).toBeLessThan(10);
    }
  });
});

describe("the wide function of the ladder (D386, D402)", () => {
  const widths = STEPS.map((step) => step * BASE * FN_WIDTH);

  it("keeps the largest hash table of the names small", () => {
    // With 16,000 names, one CPU model read 1.071 to 1.081. With 6000 names, the same model read 1.024 in CI.
    expect(Math.max(...widths)).toBeLessThanOrEqual(6000);
  });

  it("keeps the constant part of a call small at the first rung", () => {
    // With 500 names at the first rung, one CPU model read 0.955 to 0.979, and the band ends at 0.948.
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(750);
  });

  it("fills the same part of the table at each rung", () => {
    const parts = widths.map((width) => width / 2 ** Math.ceil(Math.log2(width)));
    expect(new Set(parts).size).toBe(1);
  });

  it("reads the same count of parameters in each pass, and the count did not go down", () => {
    const read = STEPS.map((step, rung) => (8 / step) * FN_CALLS * (widths[rung] as number));
    expect(read).toEqual(STEPS.map(() => 18_000));
  });
});

/** This function gives the script of the step that measures the three rows of the flip. */
function flipScript(): string {
  const step = workflowText("measure.yml").split("- name: Three walks at one setting\n")[1] ?? "";
  const lines = (step.split(/^ +run: \|\n/m)[1] ?? "").split("\n");
  const indent = /^ */.exec(lines[0] ?? "")?.[0] ?? "";
  const end = lines.findIndex((line) => line !== "" && !line.startsWith(indent));
  return lines.slice(0, end === -1 ? undefined : end).map((line) => line.slice(indent.length)).join("\n");
}

/** A ladder of a test: the slope that it reads for a true slope, and the A/A ratio of each round of one attempt. */
interface FakeLadder {
  readonly slope: string;
  readonly aa: string;
}

/**
 * This function runs the step of the workflow with a `pnpm` that writes the run file of a ladder of a test. The verdicts
 * come from the real `merge` of `ladder.ts`.
 */
function flip(name: string, ladder: FakeLadder): { readonly code: number | null; readonly out: string } {
  const home = join(dir, name);
  mkdirSync(join(home, "bin"), { recursive: true });
  symlinkSync(PACKAGES, join(home, "packages"), "dir");
  const walks = ["refsOf", "walk", "typeCheck of steps", "typeCheck of binders"];
  const pnpm = `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const inject = Number(process.env.LADDER_INJECT);
const attempt = Number(process.env.LADDER_RUN);
const ten = (value) => new Array(10).fill(value);
const slopes = ten(${ladder.slope});
const aa = ten(${ladder.aa});
const walks = ${JSON.stringify(walks)}.map((name) => ({ name, ns: [1, 2, 4, 8], slopes, aa, counts: [1, 2, 4, 8], bytes: [1, 2, 4, 8], byteSlopes: slopes, byteAa: ten(1) }));
writeFileSync(process.env.LADDER_JSON, JSON.stringify({ run: String(attempt), cpu: "a test", node: "a test", levels: [1, 2, 4, 8], rounds: 10, passes: 5, seconds: 1, memorySeconds: 1, baseBytes: 0, walks }));
`;
  writeFileSync(join(home, "bin", "pnpm"), pnpm, { mode: 0o755 });
  const { GITHUB_STEP_SUMMARY: _summary, ...env } = process.env;
  const run = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", flipScript()], {
    cwd: home,
    encoding: "utf8",
    env: { ...env, RUNNER_TEMP: home, PATH: `${join(home, "bin")}${delimiter}${process.env["PATH"] ?? ""}` },
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

describe("the flip step of the ladder (D383)", () => {
  it("passes for a ladder that sees each slope", () => {
    const { code, out } = flip("sees", { slope: "inject", aa: "1" });
    expect(out).toContain("Flip row slope-2: exit code 3, expected 3.");
    expect(out).toContain("Flip row slope-2: 1 runs measured.");
    expect(out).toContain("Flip row linear: 1 of 2 counted runs, thus the row measures a new run.");
    expect(out).toContain("Flip row linear: 2 runs measured.");
    expect(out).toContain("Flip row linear: exit code 0, expected 0|4.");
    expect(code, out).toBe(0);
  }, 60_000);

  it("fails for a ladder that does not see a slope of 2", () => {
    const { code, out } = flip("blind", { slope: "inject === 2 ? 1 : inject", aa: "1" });
    expect(out).toContain("Flip row slope-2: exit code 0, expected 3.");
    expect(out).toContain("Flip row slope-1.3: exit code 3, expected 3.");
    expect(code, out).toBe(1);
  }, 60_000);

  it("fails for a ladder that reads a slope in a linear walk", () => {
    const { code, out } = flip("alarm", { slope: "inject === 1 ? 1.5 : inject", aa: "1" });
    expect(out).toContain("Flip row linear: 2 runs measured.");
    expect(out).toContain("Flip row linear: exit code 3, expected 0|4.");
    expect(code, out).toBe(1);
  }, 60_000);

  it("fails with no read when no run of a row counts", () => {
    const { code, out } = flip("noisy", { slope: "inject", aa: "inject === 2 ? 1.05 : 1" });
    expect(out).toContain("Flip row slope-2: no read. No run of 3 counts.");
    expect(out).toContain("Flip row linear: exit code 0, expected 0|4.");
    expect(code, out).toBe(1);
  }, 60_000);

  it("measures a new run when a run does not count, and reads that run", () => {
    const { code, out } = flip("again", { slope: "inject", aa: "attempt === 1 ? 1.05 : 1" });
    expect(out).toContain("Flip row slope-2: run 1 does not count, thus the row measures a new run.");
    expect(out).toContain("Flip row slope-2: 2 runs measured.");
    expect(code, out).toBe(0);
  }, 60_000);
});

describe("the pull request job of the ladder (D164, D343)", () => {
  it("stays green on a block and on a thin margin, and turns red on each other failure", () => {
    const step = /run: node packages\/core\/bench\/ladder\.ts merge [^|\n]*(\|\|[^\n]*)/.exec(workflowText("measure.yml"))?.[1];
    if (step === undefined) throw new Error("measure.yml has no merge step of the ladder");
    // The shell runs the end of the step after a command that gives the exit code of the gate.
    const green = (code: number): boolean => spawnSync("bash", ["-e", "-o", "pipefail", "-c", `(exit ${code}) ${step}`]).status === 0;
    expect([0, 1, 2, 3, 4, 5].filter(green)).toEqual([0, 3, 4]);
  });
});
