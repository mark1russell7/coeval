// The laws of the reads of a run record, for generated records: the large values, the calls between runs and the wait of a lease.
import { seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type LeaseEntry, type RunEntry, leaseOf, waitEndOf } from "./index.ts";
import { type RunHead, callsOfRun, callsOutsideGraph, runBlobsOf } from "./views.ts";

const [SEED = 397] = seedsFrom(process.env["COEVAL_SEED"], [397]);
const OPTIONS = { seed: SEED, numRuns: 300 };

describe("the laws of the large values of a run", () => {
  const ref = fc.oneof({ weight: 9, arbitrary: fc.record({ id: fc.constantFrom("a", "b", "c", "d"), bytes: fc.constant(9), at: fc.constantFrom("/inputs", "/outcome/value", "/value", "") }) }, { weight: 1, arbitrary: fc.constant(null) });
  const entry = fc.record(
    { type: fc.constantFrom("start", "effect-end", "step-end", "toString"), at: fc.constant("build/test@2/do"), instance: fc.constant("build/test"), blobs: fc.array(ref, { maxLength: 3 }) },
    { requiredKeys: ["type", "at", "instance"] },
  );

  it("each id is in the list one time, in the order of its first place, and no place occurs two times", async () => {
    await fc.assert(
      fc.property(fc.array(entry, { maxLength: 8 }), (entries) => {
        const ids = entries.flatMap((one) => one.blobs ?? []).flatMap((one) => (one === null ? [] : [one.id]));
        const list = runBlobsOf(entries);
        expect(list.map((one) => one.id)).toEqual([...new Set(ids)]);
        for (const { places } of list) {
          expect(places.length).toBeGreaterThan(0);
          expect(new Set(places).size).toBe(places.length);
          for (const place of places) expect(place).not.toContain("@");
        }
      }),
      OPTIONS,
    );
  });
});

describe("the laws of the calls between runs", () => {
  const KEYS = ["k1", "k2", "k3", "k4"];
  const entry = fc
    .record({ key: fc.constantFrom(...KEYS), attempt: fc.integer({ min: 1, max: 3 }), child: fc.boolean(), mode: fc.constantFrom("call", "start"), procedure: fc.constantFrom("flows.leaf", "mail.send") })
    .map(({ key, attempt, child, mode, procedure }): RunEntry => {
      const at = `build/${key}@${String(attempt)}/do`;
      return child ? ({ type: "child", at, key, run: `run-${key}`, mode, time: 0 } as RunEntry) : { type: "effect-start", at, key, try: 1, procedure, payload: {}, time: 0 };
    });
  const called = (procedure: string): string | undefined => (procedure.startsWith("flows.") ? procedure.slice(6) : undefined);

  it("each call is in the graph with a run to open, or in the list of the calls outside the graph", async () => {
    await fc.assert(
      fc.property(fc.array(entry, { maxLength: 10 }), fc.subarray(KEYS), (entries, known) => {
        const heads = known.map((key): RunHead => ({ id: `run-${key}`, workflow: "Leaf", trigger: "call", triggerId: key }));
        for (const options of [{}, { called }]) {
          const [all, outside] = [callsOfRun(entries, heads, options), callsOutsideGraph(entries, heads, options)];
          expect(new Set(all.map((call) => call.key)).size).toBe(all.length);
          const inGraph = all.filter((call) => call.run !== undefined && entries.some((one) => one.type === "child" && one.key === call.key));
          expect(outside).toEqual(all.filter((call) => !inGraph.includes(call)));
          for (const call of all) expect(call.step).toBe(`build/${call.key}`);
        }
      }),
      OPTIONS,
    );
  });
});

const LEASE: RunEntry = { type: "lease", holder: "one", time: 1, until: 99 };
const END: RunEntry = { type: "end", status: "in-doubt", why: "", time: 9 };
const SETTLE: RunEntry = { type: "transition", machine: "workflow.run", id: "r", from: "in-doubt", on: "settle", to: "running", time: 9 } as unknown as RunEntry;

describe("the laws of the wait of a released lease", () => {
  // The end of a called run: a time, `open` for a run with no end, or `empty` for a run with no record.
  const state = fc.oneof(fc.integer({ min: 2, max: 500 }), fc.constantFrom("open" as const, "empty" as const));

  it("the wait ends at the smallest end of a called run or at the due time, and a longer lease time never ends it earlier", async () => {
    await fc.assert(
      fc.asyncProperty(fc.option(fc.array(state, { maxLength: 3 }), { nil: undefined }), fc.option(fc.integer({ min: 100, max: 600 }), { nil: undefined }), async (states, due) => {
        const children = states?.map((_, at) => `run-${String(at)}`);
        const lease: LeaseEntry = { type: "lease", holder: "one", time: 100, until: 100, ...(due === undefined ? {} : { due }), ...(children === undefined ? {} : { children }) };
        const read = (run: string): readonly RunEntry[] => {
          const now = states?.[children?.indexOf(run) ?? -1] ?? "empty";
          if (now === "empty") return [];
          return [{ type: "lease", holder: "x", time: 1, until: 999 }, ...(now === "open" ? [] : [{ type: "end", status: "succeeded", why: "", time: now } as const])];
        };
        const ends = (states ?? []).map((one) => (one === "open" ? Infinity : one));
        const expected = (due === undefined && states === undefined) || ends.includes("empty") ? 0 : Math.min(due ?? Infinity, ...(ends as number[])) + 50;
        expect(await waitEndOf(lease, { read, lease: 50 })).toBe(expected);
        expect(await waitEndOf(lease, { read, lease: 80 })).toBeGreaterThanOrEqual(expected);
        expect(await waitEndOf(lease, { read, lease: 50, holder: "one" })).toBeLessThanOrEqual(expected);
      }),
      OPTIONS,
    );
  });

  it("an end ends the lease, and a settle opens the run with no lease", async () => {
    const entry = fc.oneof({ weight: 3, arbitrary: fc.constant(LEASE) }, fc.constant(END), fc.constant(SETTLE));
    await fc.assert(
      fc.property(fc.array(entry, { maxLength: 6 }), (entries) => {
        let [lease, ended]: [RunEntry | undefined, boolean] = [undefined, false];
        for (const one of entries) {
          if (one.type === "lease") lease = one;
          else [lease, ended] = one.type === "end" ? [lease, true] : [undefined, false];
        }
        expect(leaseOf(entries)).toBe(ended ? undefined : lease);
      }),
      OPTIONS,
    );
  });
});
