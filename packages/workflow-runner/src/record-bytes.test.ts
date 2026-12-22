// The limit of the bytes of the record of a run (D364): the stop, its reason, the bound of the record, and the same end after a resume.
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, test } from "vitest";
import { type RunEntry, type RunStore, type RunnerOptions, WORKFLOW_ATTRIBUTES, memoryStore, workflowRunner } from "./index.ts";

const ref = (...path: readonly string[]): unknown => ({ type: "ref", value: ["names", ...path] });
const eq = (a: unknown, b: unknown): unknown => ({ type: ["ops", "eq"], value: [a, b] });
const step = (id: string, name: string, extra: Record<string, unknown> = {}): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "work", name], value: {} }, ...extra } });
const job = (value: Record<string, unknown>): unknown => ({ type: "job", value });
const flow = (jobs: Record<string, unknown>): unknown => ({ type: "workflow", value: { name: "Large", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs } });

const LIMIT = 20_000;
const LARGE = 4000;
const sizeOf = (entries: readonly RunEntry[]): number => entries.reduce((sum, entry) => sum + JSON.stringify(entry).length, 0);

function host(overrides: Partial<RunnerOptions> & { readonly at?: number } = {}, limit: number | "default" = LIMIT) {
  const { at = 0, ...rest } = overrides;
  const clock = fakeClock(at);
  const calls: string[] = [];
  const store = memoryStore();
  const runner = workflowRunner({
    store,
    clock,
    wall: () => clock.now(),
    holder: "one",
    procedures: { "work.large": { idempotent: true }, "work.small": { idempotent: true }, "work.bad": { idempotent: true }, "work.once": {} },
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    call: async (call) => {
      const name = String(call.procedure[1]);
      calls.push(name);
      if (name === "bad") throw new Error("x".repeat(LARGE));
      return name === "large" ? { text: "x".repeat(LARGE) } : "done";
    },
    ...(limit === "default" ? {} : { limits: { recordBytes: limit } }),
    ...rest,
  });
  return { runner, clock, calls, store };
}

const start = (doc: unknown): Parameters<ReturnType<typeof workflowRunner>["start"]>[0] => ({ doc, owner: "w", trigger: { kind: "manual", id: "1" } });
const ends = (entries: readonly RunEntry[], type: "job-end" | "step-end"): readonly string[] => entries.flatMap((entry) => (entry.type === type ? [`${entry.instance} ${entry.status}`] : []));
const REASON = /^The record of the run has \d+ bytes\. The limit recordBytes is 20000 bytes, so the run started no more work\.$/;

/** The documents that write a large record, each with another kind of work. */
const LOOP = flow({ loop: job({ steps: [step("poll", "large", { repeat: { until: eq(ref("pass", "number"), 90) } })] }), after: job({ needs: ["loop"], steps: [step("last", "small")] }) });
const MATRIX = flow({ rows: job({ matrix: { type: "matrix", value: { axes: { n: { type: "list", value: Array.from({ length: 60 }, (_, i) => i) } } } }, steps: [step("one", "large"), step("two", "small")] }) });
const CHAIN = flow(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`j${String(i)}`, job({ ...(i === 0 ? {} : { needs: [`j${String(i - 1)}`] }), steps: [step("one", "large")] })])));
const TRIES = flow({ tries: job({ steps: [step("one", "bad", { retry: { tries: 10, delay: 0 } })] }) });

/** One step with ten calls, one after the other: each call has the value of the call before in its inputs. */
const nested = (left: number): unknown => ({ type: ["procedure", "work", "large"], value: left === 0 ? {} : { before: nested(left - 1) } });
const NESTED = flow({ calls: job({ steps: [step("one", "large", { do: nested(9) })] }) });

describe("the limit of the bytes of the record of a run", () => {
  for (const [name, doc, last] of [
    ["the passes of a loop", LOOP, "after cancelled"],
    ["the rows of a matrix", MATRIX, "rows cancelled"],
    ["a chain of jobs", CHAIN, "j11 cancelled"],
    ["the tries of a step", TRIES, "tries failed"],
    ["the calls of one step", NESTED, "calls failed"],
  ] as const) {
    test(`stops ${name} with the two numbers, and the record passes the limit by one outcome only`, async () => {
      const { runner, calls } = host();
      const result = await runner.start(start(doc));
      expect(result.status).toBe("failed");
      expect(result.why).toMatch(REASON);
      expect(calls.length).toBeLessThan(6);
      expect(ends(result.entries, "job-end").at(-1)).toBe(last);
      const full = result.entries.findIndex((_, i) => sizeOf(result.entries.slice(0, i + 1)) >= LIMIT);
      // No effect starts after the limit, and the rest of the record has the small entries of the end.
      expect(result.entries.slice(full + 1).filter((entry) => entry.type === "effect-start")).toEqual([]);
      expect(sizeOf(result.entries)).toBeLessThan(LIMIT + 4 * LARGE);
    });

    test(`gives the same end after a stop at each append: ${name}`, async () => {
      const whole = await host().runner.start(start(doc));
      for (let cut = 1; cut < whole.entries.length; cut += 1) {
        const store: RunStore = memoryStore();
        for (const [seq, entry] of whole.entries.slice(0, cut).entries()) await store.append(whole.run, seq, entry);
        const end = await host({ store, at: 120_000 }).runner.resume(whole.run);
        expect(end.status, `cut ${String(cut)}`).toBe("failed");
        // A stop after the last transition of the run keeps no reason (the rule of each run).
        if (cut < whole.entries.length - 1) expect(end.why, `cut ${String(cut)}`).toMatch(REASON);
        expect(ends(end.entries, "job-end"), `cut ${String(cut)}`).toHaveLength(ends(whole.entries, "job-end").length);
      }
    });
  }

  test("a run whose last step passes the limit has no more work, thus it succeeds", async () => {
    const result = await host({}, 3000).runner.start(start(flow({ one: job({ steps: [step("one", "large")] }) })));
    expect(result.status, result.why).toBe("succeeded");
    expect(sizeOf(result.entries)).toBeGreaterThan(3000);
  });

  test("the default limit does not stop the same loop", async () => {
    const result = await host({}, "default").runner.start(start(LOOP));
    expect(result.status, result.why).toBe("succeeded");
    expect(sizeOf(result.entries)).toBeGreaterThan(90 * LARGE);
  });

  test("an open effect that is not idempotent stays in doubt, also at the limit", async () => {
    const doc = flow({ one: job({ steps: [step("one", "once")] }) });
    const whole = await host({}, "default").runner.start(start(doc));
    const open = whole.entries.findIndex((entry) => entry.type === "effect-start");
    const store: RunStore = memoryStore();
    for (const [seq, entry] of whole.entries.slice(0, open + 1).entries()) await store.append(whole.run, seq, entry);
    const end = await host({ store, at: 120_000 }, 1).runner.resume(whole.run);
    expect(end.status).toBe("in-doubt");
  });

  test("the span of the run has the bytes of the record and an event with the cause", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const result = await host().runner.start(start(LOOP));
      const span = (await capture.spans()).find(({ name }) => name.startsWith("workflow.run"));
      expect(span?.attributes[WORKFLOW_ATTRIBUTES.recordBytes]).toBeGreaterThanOrEqual(LIMIT);
      expect(span?.events.map((event) => [event.attributes?.["exception.type"], event.attributes?.["exception.message"]])).toContainEqual(["record-bytes", expect.stringMatching(REASON)]);
      expect(result.status).toBe("failed");
    } finally {
      unregister();
    }
  });
});
