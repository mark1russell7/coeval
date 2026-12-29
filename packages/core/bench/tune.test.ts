import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { limitReads } from "./limit-gate.ts";
import { FLAGS } from "./settings.ts";
import { FORMULAS, tunedOf, workOf } from "./tune.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratio: number): PairedTime[] =>
  FORMULAS.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratio * (1 + (round % 3) / 100) })));

describe("the speed gate of a plan that tunes itself (K16)", () => {
  it("gives the two arms the same rows at each rung, and the tuned arm has its faster plan", () => {
    for (const rung of FORMULAS) {
      const [tuned, plain] = [workOf("tuned", rung), workOf("plain", rung)];
      const rows = tuned.column();
      expect(rows).toEqual(plain.column());
      expect(tuned.timed()).toEqual(plain.timed());
      expect(rows).toHaveLength(1000);
      expect(rows.every((result) => result.ok)).toBe(true);
    }
    expect(FORMULAS.map((rung) => tunedOf(rung)).map((plan) => [plan.stage, plan.profile().fixed])).toEqual([["tuned", ["rate", "tax"]], ["tuned", []], ["tuned", ["member"]]]);
    expect(FORMULAS.map((rung) => tunedOf(rung).profile().regions)).toEqual([0, 0, 1]);
  });

  it("times each row of the generated code, and keeps no result of a row (D408)", () => {
    const rung = FORMULAS.find((each) => each.generated === true) as (typeof FORMULAS)[number];
    const { timed, column } = workOf("tuned", rung);
    expect(timed()).toBe(column().reduce((total, result) => total + (result.ok ? (result.value as number) : Number.NaN), 0));
  });

  // The timer refuses a factor below 1. Thus a refused factor shows which arm gets `TUNE_SLOW`, with no clock.
  it("gives the planted loss of TUNE_SLOW to the tuned arm only, at each rung (D408)", () => {
    const child = (arm: string, rung: number, slow: string): boolean => {
      const args = [...FLAGS, fileURLToPath(new URL("./tune.ts", import.meta.url)), "child", arm, String(rung)];
      const { status, stderr } = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, TUNE_SLOW: slow } });
      if (status !== 0) expect(stderr).toContain("RangeError");
      return status === 0;
    };
    expect(FORMULAS.map((_, rung) => [child("tuned", rung, "0.5"), child("plain", rung, "0.5"), child("tuned", rung, "")])).toEqual(FORMULAS.map(() => [false, true, true]));
  }, 60_000);

  it("passes the measured ratios, and fails when the gain goes or when the cost grows", () => {
    expect(limitReads(records(0.24), records(1), FORMULAS).map((read) => read.outcome)).toEqual(["within", "within", "within"]);
    expect(limitReads(records(1), records(1), FORMULAS).map((read) => read.outcome)).toEqual(["beyond", "within", "beyond"]);
    expect(limitReads(records(1.3), records(1), FORMULAS).map((read) => read.outcome)).toEqual(["beyond", "beyond", "beyond"]);
  });
});
