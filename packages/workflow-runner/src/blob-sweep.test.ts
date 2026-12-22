/**
 * The sweep of the blobs that no record names (D365). The blob store is the blob store of the home of backups over a byte
 * store in memory. A test can stop each port call at a gate, and then it runs an append and a sweep in each order of their steps.
 */
import { type ByteStore, blobStore, memoryBytes, sealCodec } from "@mark1russell7/backup";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  BLOB_SWEEP_ATTRIBUTES as A,
  BLOB_SWEEP_FAILURE_EVENT,
  BLOB_SWEEP_GRACE,
  BLOB_SWEEP_METRICS,
  BLOB_SWEEP_SPAN,
  type BlobSweepOptions,
  type RunBlobs,
  type RunEntry,
  type RunStore,
  blobIdsOf,
  blobRecords,
  memoryStore,
  sweepBlobs,
} from "./index.ts";

const big = (name: string): { readonly text: string } => ({ text: `secret ${name} ${"x".repeat(200)}` });
const end = (value: unknown): RunEntry => ({ type: "effect-end", at: "main/s@1/#0", outcome: { ok: true, value }, time: 5 });

/** One host: a record store and a blob store. `gate` runs before each call of a port. */
function hostOf(options: { readonly gate?: () => Promise<void>; readonly look?: boolean; readonly codec?: Parameters<typeof blobStore>[1] } = {}) {
  const gate = options.gate ?? (async () => undefined);
  const inner = memoryBytes();
  const bytes: ByteStore = {
    label: inner.label,
    get: async (key) => (await gate(), inner.get(key)),
    put: async (key, value) => (await gate(), inner.put(key, value)),
    has: async (key) => (await gate(), inner.has(key)),
    delete: async (key) => (await gate(), inner.delete(key)),
    async *keys(prefix) {
      await gate();
      yield* inner.keys(prefix);
    },
  };
  const blobs = blobStore(bytes, options.codec);
  const records = memoryStore();
  const gated: RunStore = { ...records, append: async (run, seq, entry) => (await gate(), records.append(run, seq, entry)), read: async (run) => (await gate(), records.read(run)) };
  const port: RunBlobs = options.look === false ? { put: async (value) => blobs.put(value), get: async (id) => blobs.get(id) } : blobs;
  const store = blobRecords(gated, port, { inlineBytes: 100 });
  const sweep = async (more: Pick<BlobSweepOptions, "now"> & Partial<BlobSweepOptions>) => sweepBlobs({ blobs, bytes, records: { runs: async () => (await gate(), records.runs()), stored: store.stored }, ...more });
  const keys = async (): Promise<string[]> => {
    const list: string[] = [];
    for await (const key of inner.keys("blobs/")) list.push(key);
    return list;
  };
  return { inner, bytes, blobs, records, store, sweep, keys };
}

type Host = ReturnType<typeof hostOf>;

/** This function leaves a blob with no entry: the append stops after its blob. */
async function orphan(host: Host, name: string): Promise<string> {
  const broken = blobRecords({ ...host.records, append: () => Promise.reject(new Error("The process stopped.")) }, host.blobs, { inlineBytes: 100 });
  const before = new Set(await host.keys());
  await expect(broken.append("stopped", 0, end(big(name)))).rejects.toThrow("The process stopped.");
  const [key] = (await host.keys()).filter((one) => !before.has(one));
  return key!;
}

describe("the sweep of the blobs that no record names", () => {
  test("a blob of an append that stopped goes after the grace time, and each named blob stays", async () => {
    const host = hostOf();
    await host.store.append("r", 0, end(big("kept")));
    const [kept] = await host.keys();
    const lost = await orphan(host, "lost");

    const first = await host.sweep({ now: 1000 });
    expect(first).toMatchObject({ state: { orphans: { [lost]: 1000 } }, blobs: 2, removed: [], missing: [] });
    const early = await host.sweep({ now: 1000 + BLOB_SWEEP_GRACE - 1, state: first.state });
    expect(early).toMatchObject({ state: first.state, removed: [] });
    const last = await host.sweep({ now: 1000 + BLOB_SWEEP_GRACE, state: early.state });
    expect(last).toMatchObject({ state: { orphans: {} }, removed: [lost], restored: [] });
    expect(last.bytes).toBeGreaterThan(200);
    expect(await host.keys()).toEqual([kept]);
    expect(await host.store.read("r")).toEqual([end(big("kept"))]);
  });

  test("a blob that a record names again starts a new grace time", async () => {
    const host = hostOf();
    const lost = await orphan(host, "again");
    const { state } = await host.sweep({ now: 0 });
    await host.store.append("r", 0, end(big("again")));
    const named = await host.sweep({ now: BLOB_SWEEP_GRACE, state });
    expect(named).toMatchObject({ state: { orphans: {} }, removed: [] });
    expect(await host.keys()).toEqual([lost]);
  });

  test("with no state, with a clock that goes back or with a grace time of zero, the first sight removes nothing", async () => {
    const host = hostOf();
    const lost = await orphan(host, "lost");
    expect((await host.sweep({ now: 9 * BLOB_SWEEP_GRACE, grace: 0 })).removed).toEqual([]);
    expect((await host.sweep({ now: 10, state: { orphans: { [lost]: 9 * BLOB_SWEEP_GRACE } } })).state.orphans).toEqual({ [lost]: 10 });
  });

  test("one sweep removes at most `max` blobs, and the next one goes on", async () => {
    const host = hostOf();
    for (const name of ["a", "b", "c"]) await orphan(host, name);
    const { state } = await host.sweep({ now: 0 });
    const second = await host.sweep({ now: BLOB_SWEEP_GRACE, state, max: 2 });
    expect(second.removed).toHaveLength(2);
    expect(Object.values(second.state.orphans)).toEqual([0]);
    expect((await host.sweep({ now: BLOB_SWEEP_GRACE, state: second.state })).removed).toHaveLength(1);
    expect(await host.keys()).toEqual([]);
  });

  test("a sealed blob store has other keys than ids, and the sweep keeps its named blobs", async () => {
    const host = hostOf({ codec: await sealCodec(new Uint8Array(32).fill(7)) });
    await host.store.append("r", 0, end(big("kept")));
    const lost = await orphan(host, "lost");
    const { state } = await host.sweep({ now: 0 });
    expect(await host.sweep({ now: BLOB_SWEEP_GRACE, state })).toMatchObject({ removed: [lost], missing: [] });
    expect(await host.store.read("r")).toEqual([end(big("kept"))]);
  });

  test("the report has each blob that a record names and the store does not have", async () => {
    const host = hostOf();
    await host.store.append("r", 0, end(big("gone")));
    const [id] = blobIdsOf(await host.store.stored("r"));
    await host.blobs.delete(id!);
    expect((await host.sweep({ now: 0 })).missing).toEqual([id]);
  });

  test.each(["the second read of the records", "the removal"])("an error at %s puts each blob back", async (place) => {
    const host = hostOf();
    const keys = [await orphan(host, "one"), await orphan(host, "two")].sort();
    const { state } = await host.sweep({ now: 0 });
    let reads = 0;
    let removals = 0;
    const broken = host.sweep({
      now: BLOB_SWEEP_GRACE,
      state,
      records: {
        stored: host.store.stored,
        runs: () => {
          reads += 1;
          if (reads === 2 && place !== "the removal") throw new Error("The port stopped.");
          return host.records.runs();
        },
      },
      bytes: {
        get: host.bytes.get,
        put: host.bytes.put,
        delete: async (key) => {
          removals += 1;
          if (removals === 2 && place === "the removal") throw new Error("The port stopped.");
          return host.bytes.delete(key);
        },
      },
    });
    await expect(broken).rejects.toThrow("The port stopped.");
    expect(await host.keys()).toEqual(keys);
  });
});

describe("an append of another process during a sweep", () => {
  /**
   * This function runs an append and a sweep in each order of their port calls. The value of the append has an old blob
   * that no record names, and its grace time ended. It gives the count of the orders, and of the orders that lost the blob.
   */
  async function eachOrder(look: boolean): Promise<{ readonly orders: number; readonly lost: number; readonly restored: number }> {
    let orders = 0;
    let lost = 0;
    let restored = 0;
    let choices: number[] = [];
    for (;;) {
      let open = true;
      const waiting: (() => void)[] = [];
      const host = hostOf({ look, gate: async () => (open ? undefined : new Promise<void>((resolve) => waiting.push(resolve))) });
      const key = await orphan(host, "old");
      open = false;
      let left = 2;
      const done = (): void => void (left -= 1);
      const append = Promise.resolve(host.store.append("r", 0, end(big("old")))).then(done);
      const sweep = host.sweep({ now: BLOB_SWEEP_GRACE, state: { orphans: { [key]: 0 } } }).then((report) => {
        restored += report.restored.length;
        done();
      });
      const sizes: number[] = [];
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        if (left === 0) break;
        const choice = (choices[sizes.length] ??= 0);
        sizes.push(waiting.length);
        waiting.splice(choice, 1)[0]!();
      }
      await Promise.all([append, sweep]);
      open = true;
      orders += 1;
      if ((await host.keys()).length === 0) lost += 1;
      else expect(await host.store.read("r")).toEqual([end(big("old"))]);
      // The next order: the last step with one more choice.
      choices = choices.slice(0, sizes.length);
      while (choices.length > 0 && choices.at(-1)! + 1 >= sizes[choices.length - 1]!) choices.pop();
      if (choices.length === 0) return { orders, lost, restored };
      choices.push(choices.pop()! + 1);
    }
  }

  test("no order of the steps loses the blob", async () => {
    const seen = await eachOrder(true);
    expect(seen.orders).toBeGreaterThan(100);
    expect(seen.lost).toBe(0);
    // The two protections are used: the second read of the sweep, and the look of the append.
    expect(seen.restored).toBeGreaterThan(0);
  });

  test("without the look of the append, some orders lose the blob", async () => {
    expect((await eachOrder(false)).lost).toBeGreaterThan(0);
  });
});

describe("the telemetry of a sweep", () => {
  const capture = captureTelemetry();
  let unregister: () => void;
  beforeAll(() => {
    unregister = capture.register();
  });
  beforeEach(() => capture.reset());
  afterAll(async () => {
    unregister();
    await capture.shutdown();
  });
  /** The points of each metric since the last collection. */
  const points = async () =>
    Object.fromEntries(
      (await capture.metricReader.collect()).resourceMetrics.scopeMetrics
        .flatMap((scope) => scope.metrics)
        .map((metric) => [metric.descriptor.name, metric.dataPoints.map((one) => ({ attributes: one.attributes, value: one.value as unknown }))]),
    );

  test("a sweep gives one span with its counts, one point and the count of the removed blobs", async () => {
    const host = hostOf();
    const lost = await orphan(host, "lost");
    const report = await host.sweep({ now: BLOB_SWEEP_GRACE, state: { orphans: { [lost]: 0 } } });
    const spans = (await capture.spans()).filter((span) => span.name === BLOB_SWEEP_SPAN);
    expect(spans.map((span) => [span.attributes, span.status.code])).toEqual([
      [{ [A.outcome]: "ok", [A.blobs]: 1, [A.waiting]: 0, [A.removed]: 1, [A.bytes]: report.bytes, [A.restored]: 0, [A.missing]: 0 }, SpanStatusCode.UNSET],
    ]);
    expect(await points()).toMatchObject({
      [BLOB_SWEEP_METRICS.duration]: [{ attributes: { [A.outcome]: "ok" }, value: { count: 1 } }],
      [BLOB_SWEEP_METRICS.removed]: [{ attributes: {}, value: 1 }],
    });
    expect(await capture.logRecords()).toEqual([]);
  });

  test("a missing blob and an error give a log record on the span, with no id and no text of the error", async () => {
    const host = hostOf();
    await host.store.append("r", 0, end(big("gone")));
    const [id] = blobIdsOf(await host.store.stored("r"));
    await host.blobs.delete(id!);
    await host.sweep({ now: 0 });
    await expect(host.sweep({ now: 0, records: { stored: host.store.stored, runs: () => Promise.reject(new Error("secret")) } })).rejects.toThrow("secret");
    const spans = (await capture.spans()).filter((span) => span.name === BLOB_SWEEP_SPAN);
    expect(spans.map((span) => [span.attributes[A.outcome], span.status.code])).toEqual([["missing", SpanStatusCode.ERROR], ["error", SpanStatusCode.ERROR]]);
    const logs = await capture.logRecords();
    expect(logs.map((record) => [record.eventName, record.attributes[A.outcome], record.spanContext?.spanId])).toEqual(
      ["missing", "error"].map((outcome, index) => [BLOB_SWEEP_FAILURE_EVENT, outcome, spans[index]!.spanContext().spanId]),
    );
    const text = JSON.stringify([spans.map((span) => [span.attributes, span.events]), logs.map((record) => [record.body, record.attributes])]);
    expect(text).not.toContain("secret");
    expect(text).not.toContain(id);
  });
});
