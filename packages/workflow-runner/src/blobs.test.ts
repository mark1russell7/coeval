import { blobStore, memoryBytes } from "@mark1russell7/backup";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import { describe, expect, test } from "vitest";
import {
  type RetentionRule,
  type RunBlobs,
  type RunEntry,
  type RunFacts,
  BLOB_INLINE_BYTES,
  BlobMissing,
  blobIdsOf,
  blobRecords,
  blobsToRelease,
  memoryStore,
  retentionPlan,
  retentionProblems,
  runFactsOf,
  workflowRunner,
} from "./index.ts";

/** A blob port in memory that counts its puts. It fits the blob store of the home of backups. */
function memoryBlobs(): RunBlobs & { readonly map: Map<string, Uint8Array>; puts: number } {
  const map = new Map<string, Uint8Array>();
  const port = {
    map,
    puts: 0,
    put: async (bytes: Uint8Array) => {
      port.puts += 1;
      const id = sha256Hex(bytes);
      map.set(id, bytes);
      return { id };
    },
    get: async (id: string) => map.get(id),
  };
  return port;
}

const big = (size: number): { readonly text: string } => ({ text: "x".repeat(size) });
const end = (value: unknown): RunEntry => ({ type: "effect-end", at: "main/s@1/#0", outcome: { ok: true, value }, time: 5 });

describe("large values of a record in the blob store", () => {
  test("an append moves a large value, and a read gives the same entry back", async () => {
    const inner = memoryStore();
    const blobs = memoryBlobs();
    const store = blobRecords(inner, blobs, { inlineBytes: 100 });
    await store.append("r", 0, end({ small: 1 }));
    await store.append("r", 1, end(big(500)));
    await store.append("r", 2, { type: "step-end", instance: "main/s", status: "succeeded", value: big(500), time: 6 });
    expect(await store.read("r")).toEqual([end({ small: 1 }), end(big(500)), { type: "step-end", instance: "main/s", status: "succeeded", value: big(500), time: 6 }]);
    const stored = await store.stored("r");
    expect(stored[0]).toEqual(end({ small: 1 }));
    expect(stored[1]).toMatchObject({ outcome: { ok: true, value: null }, blobs: [{ at: "/outcome/value", bytes: 511 }] });
    // The same value is one blob: its id is the SHA-256 of its canonical JSON.
    expect(blobIdsOf(stored)).toHaveLength(1);
    expect(blobs.map.size).toBe(1);
    expect(JSON.stringify(inner.read("r")).length).toBeLessThan(1000);
  });

  test("the canonical JSON gives one blob for one value with another order of keys", async () => {
    const store = blobRecords(memoryStore(), memoryBlobs(), { inlineBytes: 10 });
    await store.append("r", 0, end({ a: "aaaaaaaaaa", b: "bbbbbbbbbb" }));
    await store.append("r", 1, end({ b: "bbbbbbbbbb", a: "aaaaaaaaaa" }));
    expect(blobIdsOf(await store.stored("r"))).toHaveLength(1);
  });

  test("a blob store that gives a wrong id stops the append, and the record gets no entry", async () => {
    const inner = memoryStore();
    const liar: RunBlobs = { put: async () => ({ id: "0".repeat(64) }), get: async () => undefined };
    await expect(blobRecords(inner, liar, { inlineBytes: 10 }).append("r", 0, end(big(50)))).rejects.toThrow(/gave the id 0+ for bytes with the SHA-256/);
    expect(inner.read("r")).toEqual([]);
  });

  test("a read of a missing or a changed blob gives BlobMissing", async () => {
    const blobs = memoryBlobs();
    const store = blobRecords(memoryStore(), blobs, { inlineBytes: 10 });
    await store.append("r", 0, end(big(50)));
    const [id] = blobIdsOf(await store.stored("r"));
    blobs.map.set(String(id), new TextEncoder().encode('"other"'));
    await expect(store.read("r")).rejects.toThrow(/does not have the SHA-256 of its id/);
    blobs.map.clear();
    await expect(store.read("r")).rejects.toBeInstanceOf(BlobMissing);
  });

  test("the blob store of the home of backups fits the port", async () => {
    const home = blobStore(memoryBytes());
    const store = blobRecords(memoryStore(), home, { inlineBytes: 10 });
    await store.append("r", 0, end(big(50)));
    await store.append("r", 1, end(big(50)));
    expect(await store.read("r")).toEqual([end(big(50)), end(big(50))]);
    const [id] = blobIdsOf(await store.stored("r"));
    expect(await home.check(String(id))).toBe("ok");
  });

  test("a run with an outcome over the inline limit succeeds, and its resume reads the blob with no new call", async () => {
    const clock = fakeClock(1_000_000);
    const blobs = memoryBlobs();
    const store = blobRecords(memoryStore(), blobs);
    let calls = 0;
    const options = {
      procedures: { "data.big": { idempotent: true } },
      call: async () => {
        calls += 1;
        return big(3 * BLOB_INLINE_BYTES);
      },
      access: () => ({ ok: false, why: "no grant" }),
      redact: (value: unknown) => value,
      store,
      clock,
      wall: () => clock.now(),
      holder: "test",
      limits: { outcomeBytes: 10 * BLOB_INLINE_BYTES },
    };
    const doc = {
      type: "workflow",
      value: {
        name: "Big",
        workspace: "w",
        triggers: [{ type: ["trigger", "manual"], value: {} }],
        jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "big", do: { type: ["procedure", "data", "big"], value: {} } } }] } } },
      },
    };
    const result = await workflowRunner(options).start({ doc, owner: "w", trigger: { kind: "manual", id: "m-1" } });
    expect(result.status).toBe("succeeded");
    const stored = await store.stored(result.run);
    // The outcome and the value of the step are one blob.
    expect(blobIdsOf(stored)).toHaveLength(1);
    expect(stored.filter((entry) => "blobs" in entry).map((entry) => entry.type)).toEqual(["effect-end", "step-end"]);
    const again = await workflowRunner(options).resume(result.run);
    expect([again.status, calls]).toEqual(["succeeded", 1]);
    expect(again.entries.find((entry) => entry.type === "step-end")).toMatchObject({ value: big(3 * BLOB_INLINE_BYTES) });
  });
});

const facts = (run: string, status: RunFacts["status"], ended: number, more: Partial<RunFacts> = {}): RunFacts => ({
  run,
  workflow: "w",
  owner: "o",
  status,
  started: ended - 1,
  ...(status === "open" ? {} : { ended }),
  ...more,
});
const DAY = 24 * 60 * 60_000;

describe("the retention rules of the run records", () => {
  test("with no rules each run stays, and a run with no end always stays", () => {
    const runs = [facts("a", "succeeded", 1), facts("b", "open", 2)];
    expect(retentionPlan(runs, [], 10 * DAY).remove).toEqual([]);
    expect(retentionPlan(runs, [{ last: 0 }], 10 * DAY)).toEqual({ keep: [{ run: "b", by: "open" }], remove: ["a"] });
  });

  test("a run stays when one rule keeps it: by its age, by its rank in its group, or by a rule with no limit", () => {
    const now = 100 * DAY;
    const runs = [
      facts("new-ok", "succeeded", now - DAY),
      facts("old-ok", "succeeded", now - 40 * DAY),
      facts("older-ok", "succeeded", now - 50 * DAY),
      facts("old-fail", "failed", now - 60 * DAY),
      facts("other", "succeeded", now - 70 * DAY, { workflow: "v" }),
    ];
    const rules: RetentionRule[] = [{ days: 30 }, { status: ["failed"] }, { last: 2, by: "workflow" }];
    const plan = retentionPlan(runs, rules, now);
    expect(plan.keep).toEqual([
      { run: "new-ok", by: 0 },
      { run: "old-ok", by: 2 },
      { run: "old-fail", by: 1 },
      { run: "other", by: 2 },
    ]);
    expect(plan.remove).toEqual(["older-ok"]);
    // The same facts in another order give the same plan.
    expect(retentionPlan([...runs].reverse(), rules, now)).toEqual(plan);
  });

  test("the facts of a run come from its record", () => {
    const start: RunEntry = { type: "start", run: "r", docHash: "h", doc: { type: "workflow", value: { name: "Nightly" } }, owner: "o", workspace: {}, trigger: { kind: "manual", id: "1" }, inputs: {}, time: 10 };
    expect(runFactsOf([start])).toEqual({ run: "r", workflow: "Nightly", owner: "o", status: "open", started: 10 });
    expect(runFactsOf([start, { type: "end", status: "failed", why: "x", time: 20 }])).toMatchObject({ status: "failed", ended: 20 });
    expect(runFactsOf([])).toBeUndefined();
  });

  test("the check of rules as data names each bad field", () => {
    expect(retentionProblems([{ days: 7 }, { status: ["failed"], last: 10, by: "workflow" }])).toEqual([]);
    expect(retentionProblems({})).toEqual(["The retention rules are not a list."]);
    expect(retentionProblems([3, { days: -1, last: 1.5, by: "team", status: ["done"], workflow: 1, more: true }])).toEqual([
      "The retention rule 1 is not a record.",
      "The retention rule 2 has the unknown field more.",
      "The retention rule 2 has a status that is not a final status of a run.",
      "The retention rule 2 has a field workflow that is not a text.",
      "The retention rule 2 has a field days that is not a positive number.",
      "The retention rule 2 has a field last that is not a whole number of 0 or more.",
      "The retention rule 2 has a field by that is not all, workflow or owner.",
    ]);
  });

  test("a removed run releases only the blobs that no kept run names", async () => {
    const store = blobRecords(memoryStore(), memoryBlobs(), { inlineBytes: 10 });
    await store.append("gone", 0, end(big(50)));
    await store.append("gone", 1, end(big(60)));
    await store.append("kept", 0, end(big(60)));
    // The value of 60 characters is in the kept run too, so only the value of 50 characters goes.
    expect(blobsToRelease([await store.stored("gone")], [await store.stored("kept")])).toEqual([sha256Hex(new TextEncoder().encode(canonicalJson(big(50))))]);
    expect(blobsToRelease([await store.stored("gone")], [])).toHaveLength(2);
  });
});
