import { firstArm, type PairedTime } from "@mark1russell7/rigor-bench";
import { describe, expect, it } from "vitest";
import { makeFunction, regionsWith } from "../src/regions.ts";
import { rungReads } from "./checkpoints.ts";
import { evaluationOf, type HotPart, PARTS, planOf, resultsOf } from "./regions.ts";

/** The paired times of each hot part: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratioOf: (part: HotPart) => number): PairedTime[] =>
  PARTS.flatMap((part) => Array.from({ length: 8 }, (_, round) => ({ case: part.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(part) * (1 + (round % 3) / 100) })));

const aa = records(() => 1);
const outcomes = (ratioOf: (part: HotPart) => number): readonly string[] => rungReads(records(ratioOf), aa, PARTS).map((read) => read.outcome);

describe("the speed gate of the regions (D280)", () => {
  it("gives the two arms the same results for each hot part, and each result is a value", () => {
    for (const part of PARTS) {
      expect(resultsOf("regions", part)).toBe(resultsOf("closures", part));
      expect(resultsOf("regions", part)).not.toContain('"ok":false');
      const [closures, regions] = [evaluationOf("closures", part), evaluationOf("regions", part)];
      for (let turn = 0; turn < 10; turn += 1) expect(regions()).toEqual(closures());
    }
  });

  it("measures generated code: each hot part gives one function in the arm of the regions, and none in the arm of the closures", () => {
    for (const part of PARTS) {
      let made = 0;
      const counted = regionsWith((names, text) => {
        const fn = makeFunction(names, text);
        made += 1;
        return fn;
      });
      planOf("closures", part, counted);
      expect(made).toBe(0);
      planOf("regions", part, counted);
      expect(made).toBe(1);
    }
  });

  it("passes when each region is faster than its limit", () => {
    expect(outcomes((part) => part.limit * 0.5)).toEqual(PARTS.map(() => "within"));
  });

  it("fails when the gain goes: a region with the speed of its closures is beyond each limit below 1, and no part passes", () => {
    expect(outcomes(() => 1)).toEqual(PARTS.map((part) => (part.limit < 1 ? "beyond" : "cannot decide")));
  });

  it("does not pass a hot part with no times", () => {
    expect(rungReads([], [], PARTS).map((read) => read.outcome)).toEqual(PARTS.map(() => "cannot decide"));
  });
});
