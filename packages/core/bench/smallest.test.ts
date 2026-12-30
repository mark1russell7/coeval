import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LIMITS_FILE, limitsOf, limitsRecord, limitsText, percentOf, smallestOf, type SmallestCase } from "./limits.ts";
import { smallestCell, smallestLine } from "./merge.ts";
import { modelsVerdict } from "./models.ts";
import { askedJobs, finds, measuredJobs, outcomeAt, readsAt, type CaseInterval } from "./power.ts";
import { designFor, DESIGNS, extraMinutes, gateThreshold, jobThreshold, recordedSize, ROUNDS, SHARE, simulatedSize, sizeOf, smallestRecords, thresholdsOf } from "./smallest.ts";

const { names, units, control } = smallestRecords();
const kept = limitsRecord().smallest;
/** The cases with a size, and the cases with none. */
const sized = names.filter((name) => typeof smallestOf(name) === "number");
const without = names.filter((name) => smallestOf(name) === null);

/** This function counts the recorded pairs that the gate blocks, when one case alone has a slowdown. It uses the rule itself, and not the threshold. */
function blocked(name: string, slowdown: number): number {
  return units.filter((unit, index) => finds("after", unit, unit.pool === undefined ? [] : askedJobs(units, index), name, slowdown)).length;
}

describe("the smallest slowdown that the Speed gate finds in each case (D410)", () => {
  it("has a size for 11 of the 16 cases, and no size for the formula family and three references", () => {
    expect([kept?.share, kept?.rounds, kept?.pairs, kept?.runs]).toEqual([SHARE, ROUNDS, 204, 168]);
    expect(Object.keys(kept?.cases ?? {})).toEqual(names);
    expect(sized).toHaveLength(11);
    expect(without).toEqual(["FORMULA.SPEED formula", "the same formula, with a list of reads", "a reference of five steps", "a reference into a host thing with resolve", "a reference with a step document"]);
  });

  it.each(sized)("blocks the size of the case %s in 95 of 100 recorded pairs, and a smaller slowdown in fewer", (name) => {
    const size = smallestOf(name) ?? 0;
    expect(blocked(name, size) / units.length).toBeGreaterThanOrEqual(SHARE);
    expect(blocked(name, size - 0.001) / units.length).toBeLessThan(SHARE);
    // The rule gives no block at no slowdown, thus the size does not come from a gate that blocks each change.
    expect(blocked(name, 0)).toBe(0);
  });

  it.each(without)("does not block the case %s often enough, also when it takes two times the time", (name) => {
    expect(blocked(name, 1) / units.length).toBeLessThan(SHARE);
    expect(blocked(name, 0)).toBe(0);
  });

  it("has two causes for a pair that finds no slowdown: a noisy job, and one pair with no second CPU model", () => {
    const alone = units.flatMap((unit, index) => (unit.pool !== undefined && measuredJobs(unit, askedJobs(units, index)).length === 0 ? [index] : []));
    expect(alone).toHaveLength(1);
    const never = names.map((name) => thresholdsOf(units, name).flatMap((threshold, index) => (threshold === Number.POSITIVE_INFINITY ? [index] : [])));
    for (const list of never) expect(list).toEqual(expect.arrayContaining(alone));
    // More than 10 of the 204 pairs give no size. The fourth case has 11, thus the pair with one model decides it.
    expect(never.map((list) => list.length)).toEqual([52, 66, 12, 11, 8, 14, 8, 3, 1, 1, 1, 2, 5, 4, 3, 3]);
  });

  // D410 compares these counts with a planted run of CI. New records change them, and then the decision is old.
  it("keeps the counts of slower cases that a planted run must agree with", () => {
    const middle = (list: readonly number[]): number[] => { const sorted = [...list].sort((a, b) => a - b); return [0.05, 0.5, 0.95].map((share) => sorted[Math.ceil(share * sorted.length) - 1] ?? -1); };
    expect(middle(readsAt(units, "after", [1]).map((read) => read.hold.slower))).toEqual([1, 5, 11]);
    const found = units.map((unit, index) => sized.filter((name) => finds("after", unit, unit.pool === undefined ? [] : askedJobs(units, index), name, smallestOf(name) ?? 0)).length);
    expect(found.filter((count) => count >= 10)).toHaveLength(185);
  });

  it("keeps the sizes, the intervals and the noisy jobs that the recorded pairs give", () => {
    for (const name of names) {
      const { designs: _, ...record } = kept?.cases[name] as SmallestCase;
      expect({ name, ...recordedSize(units, name) }).toEqual({ name, ...record });
    }
  }, 60000);

  // The bootstrap ignores an infinite value. Without the limit NEVER, a case with no size had an upper end of 6.2 %.
  it("gives no upper end to a case with no size, and an interval around each size", () => {
    for (const name of without) expect([name, kept?.cases[name]?.interval[1]]).toEqual([name, null]);
    for (const name of sized) {
      const [low, high] = kept?.cases[name]?.interval ?? [];
      expect(low ?? 1).toBeLessThanOrEqual(smallestOf(name) ?? 0);
      expect(high ?? 1).toBeGreaterThanOrEqual(smallestOf(name) ?? 0);
    }
  });

  it("keeps a size of the simulation that the control jobs give again with the same seed", () => {
    const name = "FORMULA.SPEED formula";
    const design = { rounds: 12, processes: 4 };
    const row = kept?.cases[name]?.designs.find((item) => item.rounds === design.rounds && item.processes === design.processes);
    expect({ ...design, ...simulatedSize(control, names.indexOf(name), name, design) }).toEqual(row);
  }, 120000);

  it("gives the threshold where the rule over two CPU models starts to block", async () => {
    const interval = fc.record({ low: fc.double({ min: 0.9, max: 1.1, noNaN: true }), wide: fc.double({ min: 0, max: 0.1, noNaN: true }), valid: fc.boolean() }).map(({ low, wide, valid }): CaseInterval => ({ low, high: low + wide, valid }));
    const job = fc.record({ cpu: fc.constantFrom("A", "B", "C"), interval });
    await fc.assert(
      fc.property(fc.array(job, { minLength: 2, maxLength: 4 }), fc.constantFrom(0.0149, 0.0218), fc.double({ min: -0.05, max: 0.3, noNaN: true }), (jobs, margin, slowdown) => {
        const threshold = gateThreshold(jobs.map((item) => ({ cpu: item.cpu, threshold: jobThreshold(item.interval, margin) })));
        // At the threshold itself, the rounding of the logarithm decides.
        fc.pre(Math.abs(Math.log1p(slowdown) - threshold) > 1e-9);
        const read = modelsVerdict(jobs.map((item) => ({ cpu: item.cpu, outcome: outcomeAt(item.interval, margin, slowdown) })));
        expect(read.verdict === "slower").toBe(Math.log1p(slowdown) > threshold);
      }),
      { seed: 410, numRuns: 2000 },
    );
  });

  it("gives no size when more than 5 % of the pairs find no slowdown, and a size when 5 % or fewer do", () => {
    const pairs = (none: number): number[] => Array.from({ length: 100 }, (_, index) => (index < none ? Number.POSITIVE_INFINITY : 0.02));
    expect([sizeOf(pairs(6)), sizeOf(pairs(5))]).toEqual([null, 0.021]);
  });

  it("names the cheapest design with a size of two margins or less, and its CI minutes", () => {
    const found = Object.fromEntries(names.map((name) => { const design = designFor(name, kept?.cases[name] as SmallestCase); return [name, design === undefined ? "none" : `${String(design.rounds)}x${String(design.processes)}`]; }));
    expect(found).toMatchObject({ "FORMULA.SPEED formula": "24x4", "a reference into a host thing with resolve": "12x4", "PLAN.PATH the same path, without the declaration": "24x1", "PLAN.FOLD a record of 20 literals": "none" });
    // More rounds alone do not repair the formula family, because its A/A noise stays above the cap.
    for (const name of without.slice(0, 2)) expect(kept?.cases[name]?.designs.filter((item) => item.processes === 1).map((item) => item.size)).toEqual([null, null, null]);
    expect(DESIGNS.map((design) => Number(extraMinutes(design).toFixed(1)))).toEqual([0, 0.2, 0.7, 0.7, 1.2, 1.7]);
  });

  it("has the text that the scripts write, thus a new run changes only the numbers", () => {
    expect(limitsText(limitsRecord())).toBe(readFileSync(LIMITS_FILE, "utf8"));
  });
});

describe("the verdict states the smallest slowdowns (D410)", () => {
  it("gives the range, and the names of the cases with no size", () => {
    const line = smallestLine(names);
    expect(line).toBe(`Smallest slowdown that 95 % of the runs with 12 rounds block (D410): 4.3 % to 8.1 % in 11 of 16 cases. No size, because too many runs give no read at each slowdown: 5 (${without.join("; ")}).`);
    expect([names[0], names[4], "a new case"].map((name) => smallestCell(name ?? ""))).toEqual(["none", "7.0 %", "not known"]);
    expect(smallestLine(["a new case"])).toBe("Smallest slowdown that 95 % of the runs with 12 rounds block (D410): no case has a size. Not known: 1 (a new case).");
  });

  it("says that the sizes are not known after new limits", () => {
    const { smallest: _, ...record } = limitsRecord();
    expect(smallestLine(names, record)).toContain("not known for the limits of today");
    expect(smallestCell("a tree with an equation", record)).toBe("not known");
  });

  it("has each size above two margins, thus 12 rounds do not hold a slowdown of the margin in one case", () => {
    expect(sized.filter((name) => Math.log1p(smallestOf(name) ?? 0) <= 2 * (limitsOf(name).options.margin ?? 0))).toEqual([]);
    expect(percentOf(limitsOf("a tree with an equation").options.margin ?? 0)).toBe("2.20 %");
  });
});
