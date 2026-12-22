import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { limitReads } from "./limit-gate.ts";
import { columnOf, COLUMNS } from "./positions.ts";

/** The paired times of each rung: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratio: number): PairedTime[] =>
  COLUMNS.flatMap((rung) => Array.from({ length: 8 }, (_, round) => ({ case: rung.name, round, first: firstArm(round), a: 10, b: 10 * ratio * (1 + (round % 3) / 100) })));

describe("the speed gate of one plan at many positions (K17)", () => {
  it("gives the two arms the same column at each rung, with a value in each row", () => {
    for (const rung of COLUMNS) {
      const column = columnOf("each", rung)();
      expect(column).toEqual(columnOf("one", rung)());
      expect(column).toHaveLength(1000);
      expect(column.every((result) => result.ok)).toBe(true);
    }
  });

  it("passes the measured gain, and fails when the gain goes", () => {
    expect(limitReads(records(0.6), records(1), COLUMNS).map((read) => read.outcome)).toEqual(["within", "within"]);
    expect(limitReads(records(1), records(1), COLUMNS).map((read) => read.outcome)).toEqual(["beyond", "beyond"]);
  });
});
