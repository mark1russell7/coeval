import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { changeOf, type Rung, RUNGS } from "./incremental.ts";
import { limitReads } from "./limit-gate.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratioOf: (rung: Rung) => number): PairedTime[] =>
  RUNGS.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(rung) * (1 + (round % 3) / 100) })));

const aa = records(() => 1);

describe("the speed gate of a kept query with a join (K323)", () => {
  it("gives the two arms the same result after each change", () => {
    const rung = RUNGS[0]!;
    const [plan, full] = [changeOf("plan", rung), changeOf("full", rung)];
    const results = [0, 3, 9].map((cost) => {
      const result = plan(cost);
      expect(result).toEqual(full(cost));
      return JSON.stringify(result);
    });
    expect(new Set(results).size).toBe(3);
  });

  it("passes a change that reads only its groups", () => {
    expect(limitReads(records((rung) => 4 / rung.rows), aa, RUNGS).map((read) => read.outcome)).toEqual(["within", "within"]);
  });

  it("fails when the gain goes: a change that reads all the rows is beyond each limit", () => {
    expect(limitReads(records(() => 1), aa, RUNGS).map((read) => read.outcome)).toEqual(["beyond", "beyond"]);
  });

  it("does not pass a rung with no times", () => {
    expect(limitReads([], [], RUNGS).map((read) => read.outcome)).toEqual(["cannot decide", "cannot decide"]);
  });
});
