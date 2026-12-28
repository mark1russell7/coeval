import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firstArm, type GateRecord, type PairedTime, readGateRecord } from "@mark1russell7/rigor-bench";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFunction, regionsWith } from "../src/regions.ts";
import { closeGate, limitReads } from "./limit-gate.ts";
import { evaluationOf, type HotPart, PARTS, planOf, REGION_GATE, resultsOf } from "./regions.ts";

/** The paired times of each hot part: 8 rounds of one ratio, with a noise of 1 percent. */
const records = (ratioOf: (part: HotPart) => number): PairedTime[] =>
  PARTS.flatMap((part) => Array.from({ length: 8 }, (_, round) => ({ case: part.name, round, first: firstArm(round), a: 10, b: 10 * ratioOf(part) * (1 + (round % 3) / 100) })));

const aa = records(() => 1);
const outcomes = (ratioOf: (part: HotPart) => number): readonly string[] => limitReads(records(ratioOf), aa, PARTS).map((read) => read.outcome);

describe("the speed gate of the regions (D316)", () => {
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

  it("fails when the gain goes: a region with the speed of its closures is beyond each limit", () => {
    expect(outcomes(() => 1)).toEqual(PARTS.map(() => "beyond"));
  });

  it("does not pass a hot part with no times", () => {
    expect(limitReads([], [], PARTS).map((read) => read.outcome)).toEqual(PARTS.map(() => "cannot decide"));
  });
});

describe("the gate record of the regions", () => {
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "region-gate-"));
    vi.stubEnv("GATE_RECORD_DIR", folder);
    // The line of a seeded gate does not go into the summary of the job that runs this test.
    vi.stubEnv("GITHUB_STEP_SUMMARY", "");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });
  /** This function ends the gate on seeded times. It gives the result of the gate and its one record. */
  const close = (pairs: readonly PairedTime[], noise: readonly PairedTime[]): { held: boolean; record: GateRecord } => {
    const held = closeGate(REGION_GATE, limitReads(pairs, noise, PARTS));
    const files = readdirSync(folder);
    expect(files).toHaveLength(1);
    return { held, record: readGateRecord(JSON.parse(readFileSync(join(folder, files[0]!), "utf8"))) };
  };

  it("keeps a pass, with the ratio and the limit of each hot part", () => {
    const { held, record } = close(records((part) => part.limit * 0.5), aa);
    expect(held).toBe(true);
    expect(record).toMatchObject({ gate: "generated-code", outcome: "pass", enforced: true });
    expect(record.cases.map((item) => [item.case, item.limit])).toEqual(PARTS.map((part) => [part.name, part.limit]));
    for (const item of record.cases) expect(item.value).toBeLessThan(item.limit!);
  });

  it("keeps a block when the gain goes", () => {
    const { held, record } = close(records(() => 1), aa);
    expect([held, record.outcome]).toEqual([false, "block"]);
  });

  it("ends the measured gate in the same function", () => {
    const text = readFileSync(new URL("./regions.ts", import.meta.url), "utf8");
    expect(text).toContain("return closeGate(REGION_GATE, reads);");
    expect(text).not.toContain("writeGateLine");
  });

  it("keeps a no read when no part has times", () => {
    const { held, record } = close([], []);
    expect([held, record.outcome]).toEqual([false, "no read"]);
  });
});
