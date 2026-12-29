/*
 * The reading of generated code does not change with the place of a collection (D408).
 *
 * Each child empties the young heap, allocates a set count of kilobytes, and then runs a fixed count of calls with the flags
 * of the gate. Thus the next collection comes at another place of the first columns. `--trace-gc` prints one line for each
 * collection, and the test counts the full collections. It reads no clock.
 *
 * A work that keeps its column has 5 full collections or more in a window of 448 kilobytes, and 1 at each other place. V8 then
 * makes the result objects in the old heap. The steps of 256 kilobytes cannot miss that window.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { FLAGS } from "./settings.ts";

const CALLS = 1500;
/** The kilobytes before the first column of each start. They cover the distance between two collections of the young heap. */
const PLACES = Array.from({ length: 18 }, (_, index) => index * 256);

const CHILD = `
const [, , url, calls, kilobytes, work] = process.argv;
const { FORMULAS, workOf } = await import(url);
const run = workOf("tuned", FORMULAS.find((rung) => rung.generated === true))[work];
let kept;
gc({ type: "minor" });
gc({ type: "minor" });
for (let count = 0; count < Number(kilobytes) * 16; count += 1) kept = { a: count, b: count, c: count, d: count, e: count };
for (let count = 0; count < Number(calls); count += 1) kept = run();
console.log("The work ended.");
`;

describe("the heap of the timed work of generated code (D408)", () => {
  const dir = mkdtempSync(join(tmpdir(), "coeval-heap-"));
  const child = join(dir, "child.mjs");
  writeFileSync(child, CHILD);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** This function gives the count of the full collections of one start, for the timed work or for the kept column. */
  const fullCollections = async (kilobytes: number, work: "timed" | "column"): Promise<number> => {
    const args = [...FLAGS, "--expose-gc", "--trace-gc", child, new URL("./tune.ts", import.meta.url).href, String(CALLS), String(kilobytes), work];
    const { stdout } = await promisify(execFile)(process.execPath, args, { maxBuffer: 2 ** 26 });
    expect(stdout).toContain("The work ended.");
    // Without the lines of the young collections, a count of 0 full collections says nothing.
    expect(stdout).toContain("Scavenge");
    return stdout.split("\n").filter((line) => line.includes("Mark-Compact")).length;
  };

  it("has no place of the first collection that sends the results to the old heap", async () => {
    const counts: number[] = [];
    for (const kilobytes of PLACES) counts.push(await fullCollections(kilobytes, "timed"));
    expect(Math.max(...counts), `the full collections of each start: ${counts.join(" ")}`).toBeLessThanOrEqual(2);
  }, 60_000);

  // When this test fails after an update of Node.js, V8 has no such state, or it comes at other places. The test above then proves nothing.
  it("finds a place that sends the results of a kept column to the old heap", async () => {
    let most = 0;
    for (const kilobytes of PLACES) if (most <= 2) most = Math.max(most, await fullCollections(kilobytes, "column"));
    expect(most).toBeGreaterThan(2);
  }, 60_000);
});
