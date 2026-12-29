// The laws of the reads of a run record, for records from a seed: the large values, the calls between runs and the wait of a lease.
import { type Random, random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { type LeaseEntry, type RunEntry, leaseOf, waitEndOf } from "./index.ts";
import { type RunHead, callsOfRun, callsOutsideGraph, runBlobsOf } from "./views.ts";

/** The seed of the laws: `COEVAL_SEED`, or a fixed seed. */
const [SEED = 397] = seedsFrom(process.env["COEVAL_SEED"], [397]);
const RUNS = 300;

/** This function starts a law for each generated case. The message of a failure has the seed and the number of the case. */
async function forCases(name: string, law: (rng: Random) => void | Promise<void>): Promise<void> {
  for (let at = 0; at < RUNS; at++) {
    try {
      await law(random(SEED).fork(`${name}/${String(at)}`));
    } catch (error) {
      throw new Error(`The case ${String(at)} of the seed ${String(SEED)} does not hold the law.`, { cause: error });
    }
  }
}
const listOf = <T>(rng: Random, most: number, make: () => T): T[] => Array.from({ length: rng.int(0, most) }, make);

describe("the laws of the large values of a run", () => {
  it("each id is in the list one time, in the order of its first place, and no place occurs two times", async () => {
    await forCases("blobs", (rng) => {
      const refs = () => listOf(rng, 3, () => (rng.chance(0.1) ? null : { id: rng.pick(["a", "b", "c", "d"]), bytes: 9, at: rng.pick(["/inputs", "/outcome/value", "/value", ""]) }));
      const entries = listOf(rng, 8, () => ({ type: rng.pick(["start", "effect-end", "step-end", "toString"]), at: "build/test@2/do", instance: "build/test", ...(rng.chance(0.8) ? { blobs: refs() } : {}) }));
      const ids = entries.flatMap((entry) => ("blobs" in entry ? (entry.blobs ?? []) : [])).flatMap((ref) => (ref === null ? [] : [ref.id]));
      const list = runBlobsOf(entries);
      expect(list.map((one) => one.id)).toEqual([...new Set(ids)]);
      for (const { places } of list) {
        expect(places.length).toBeGreaterThan(0);
        expect(new Set(places).size).toBe(places.length);
        for (const place of places) expect(place).not.toContain("@");
      }
    });
  });
});

describe("the laws of the calls between runs", () => {
  it("each call is in the graph with a run to open, or in the list of the calls outside the graph", async () => {
    await forCases("calls", (rng) => {
      const keys = ["k1", "k2", "k3", "k4"];
      const entries = listOf(rng, 10, (): RunEntry => {
        const key = rng.pick(keys);
        const at = `build/${key}@${String(rng.int(1, 3))}/do`;
        if (rng.chance(0.4)) return { type: "child", at, key, run: `run-${key}`, mode: rng.pick(["call", "start"] as const), time: 0 } as RunEntry;
        return { type: "effect-start", at, key, try: 1, procedure: rng.pick(["flows.leaf", "mail.send"]), payload: {}, time: 0 };
      });
      const heads = keys.filter(() => rng.chance(0.5)).map((key): RunHead => ({ id: `run-${key}`, workflow: "Leaf", trigger: "call", triggerId: key }));
      const called = (procedure: string): string | undefined => (procedure.startsWith("flows.") ? procedure.slice(6) : undefined);
      for (const options of [{}, { called }]) {
        const [all, outside] = [callsOfRun(entries, heads, options), callsOutsideGraph(entries, heads, options)];
        expect(new Set(all.map((call) => call.key)).size).toBe(all.length);
        const inGraph = all.filter((call) => call.run !== undefined && entries.some((entry) => entry.type === "child" && entry.key === call.key));
        expect(outside).toEqual(all.filter((call) => !inGraph.includes(call)));
        for (const call of all) expect(call.step).toBe(`build/${call.key}`);
      }
    });
  });
});

const LEASE: RunEntry = { type: "lease", holder: "one", time: 1, until: 99 };
const END: RunEntry = { type: "end", status: "in-doubt", why: "", time: 9 };
const SETTLE: RunEntry = { type: "transition", machine: "workflow.run", id: "r", from: "in-doubt", on: "settle", to: "running", time: 9 } as unknown as RunEntry;

describe("the laws of the wait of a released lease", () => {
  it("the wait ends at the smallest end of a called run or at the due time, and a longer lease time never ends it earlier", async () => {
    await forCases("wait", async (rng) => {
      const records = new Map(["a", "b", "c"].map((run): [string, RunEntry[]] => {
        const open: RunEntry = { type: "lease", holder: "x", time: 1, until: 999 };
        const kind = rng.below(4);
        return [run, kind === 0 ? [] : kind === 1 ? [open] : [open, { type: "end", status: "succeeded", why: "", time: rng.int(2, 500) }]];
      }));
      const due = rng.chance(0.5) ? rng.int(100, 600) : undefined;
      const children = rng.chance(0.8) ? [...records.keys()].filter(() => rng.chance(0.6)) : undefined;
      const lease: LeaseEntry = { type: "lease", holder: "one", time: 100, until: 100, ...(due === undefined ? {} : { due }), ...(children === undefined ? {} : { children }) };
      const read = (run: string): readonly RunEntry[] => records.get(run) ?? [];
      const ends = (children ?? []).map((run) => (read(run).length === 0 ? -50 : (read(run).flatMap((entry) => (entry.type === "end" ? [entry.time] : []))[0] ?? Infinity)));
      const none = due === undefined && children === undefined;
      const expected = none ? 0 : ends.includes(-50) ? 0 : Math.min(due ?? Infinity, ...ends) + 50;
      expect(await waitEndOf(lease, { read, lease: 50 })).toBe(expected);
      expect(await waitEndOf(lease, { read, lease: 80 })).toBeGreaterThanOrEqual(expected);
      expect(await waitEndOf(lease, { read, lease: 50, holder: "one" })).toBeLessThanOrEqual(expected);
    });
  });

  it("an end ends the lease, and a settle opens the run with no lease", async () => {
    await forCases("lease", (rng) => {
      const entries = listOf(rng, 6, (): RunEntry => rng.pick([LEASE, LEASE, LEASE, END, SETTLE]));
      let [lease, ended]: [RunEntry | undefined, boolean] = [undefined, false];
      for (const entry of entries) {
        if (entry.type === "lease") lease = entry;
        else [lease, ended] = entry.type === "end" ? [lease, true] : [undefined, false];
      }
      expect(leaseOf(entries)).toBe(ended ? undefined : lease);
    });
  });
});
