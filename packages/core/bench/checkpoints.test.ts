import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { replayOf, type Rung, RUNGS } from "./checkpoints.ts";
import { limitReads } from "./limit-gate.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratioOf: (rung: Rung) => number): PairedTime[] =>
  RUNGS.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(rung) * (1 + (round % 3) / 100) })));

const aa = records(() => 1);

describe("the speed gate of the replay from a checkpoint (K320)", () => {
  it("gives the two arms the same document at each rung", () => {
    for (const rung of RUNGS) expect(replayOf("checkpoint", rung)()).toEqual(replayOf("full", rung)());
  });

  it("passes a replay that applies only the diffs after the checkpoint", () => {
    expect(limitReads(records((rung) => (rung.versions === 10 ? 1 : 0.02)), aa, RUNGS).map((read) => read.outcome)).toEqual(["within", "within", "within"]);
  });

  it("fails when the gain goes: a replay that ignores the checkpoints is beyond the limit at 1,000 and 100,000 versions", () => {
    expect(limitReads(records(() => 1), aa, RUNGS).map((read) => read.outcome)).toEqual(["within", "beyond", "beyond"]);
  });

  it("fails when the search for a checkpoint makes a short replay slow", () => {
    expect(limitReads(records((rung) => (rung.versions === 10 ? 2 : 0.02)), aa, RUNGS)[0]?.outcome).toBe("beyond");
  });

  it("does not pass a rung with no times", () => {
    expect(limitReads([], [], RUNGS).map((read) => read.outcome)).toEqual(["cannot decide", "cannot decide", "cannot decide"]);
  });
});
