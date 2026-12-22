// The end of a run does not depend on a stop: a runner that stops at any append leaves a run that ends as a run with no stop.
import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, test } from "vitest";
import { memoryStore, workflowRunner, type AccessAnswer, type RunStore } from "./index.ts";

const step = (id: string, extra: Record<string, unknown> = {}): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "work", id], value: {} }, ...extra } });
const job = (value: Record<string, unknown>): unknown => ({ type: "job", value });
const flow = (jobs: Record<string, unknown>): unknown => ({ type: "workflow", value: { name: "End", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs } });

/** One runner on a store. After `limit` appends, it stops for good. */
async function drive(doc: unknown, store: ReturnType<typeof memoryStore>, limit: number, access: () => AccessAnswer, at = 0): Promise<{ readonly appends: number; readonly status?: string }> {
  const clock = fakeClock(at);
  let appends = 0;
  let stop: () => void = () => undefined;
  const stopped = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
  });
  const cut: RunStore = {
    read: store.read,
    append: async (run, seq, entry) => {
      if (appends >= limit) return new Promise<never>(() => undefined);
      await store.append(run, seq, entry);
      appends += 1;
      if (appends >= limit) {
        stop();
        return new Promise<never>(() => undefined);
      }
    },
  };
  const procedure = { idempotent: true, workspaces: { read: ["from"] }, required: [] };
  const runner = workflowRunner({
    store: cut,
    holder: "one",
    clock,
    wall: () => clock.now(),
    procedures: { "work.good": { idempotent: true }, "work.bad": { idempotent: true }, "work.closed": procedure },
    access,
    redact: (value) => value,
    call: async (request) => {
      if (request.procedure[1] === "bad") throw new Error("The work is bad.");
      return "done";
    },
  });
  const end = await Promise.race([runner.start({ doc, owner: "w", trigger: { kind: "manual", id: "1" } }), stopped]);
  return { appends, ...(end === undefined ? {} : { status: end.status }) };
}

/** This function gives the end of the run with a stop at each append, one text for each different end. */
async function endsOf(doc: unknown, access: () => AccessAnswer = () => ({ ok: true, why: "open" })): Promise<{ readonly whole: string | undefined; readonly cut: readonly string[] }> {
  const whole = await drive(doc, memoryStore(), Infinity, access);
  const cut: string[] = [];
  for (let limit = 1; limit < whole.appends; limit += 1) {
    const store = memoryStore();
    await drive(doc, store, limit, access);
    // The second start comes after the end of the lease of the first runner.
    const end = await drive(doc, store, Infinity, access, 120_000);
    if (end.status !== whole.status) cut.push(`${String(limit)}: ${String(end.status)}`);
  }
  return { whole: whole.status, cut };
}

describe("the end of a run after a stop at each append", () => {
  test("a run with a failed job ends as failed", async () => {
    const doc = flow({ bad: job({ steps: [step("bad")] }), next: job({ needs: ["bad"], steps: [step("good")] }), other: job({ steps: [step("good")] }) });
    expect(await endsOf(doc)).toEqual({ whole: "failed", cut: [] });
  });

  test("a run with a refused step ends as refused", async () => {
    const closed = step("closed", { do: { type: ["procedure", "work", "closed"], value: { from: "other" } } });
    const doc = flow({ ask: job({ steps: [closed] }), next: job({ needs: ["ask"], steps: [step("good")] }) });
    expect(await endsOf(doc, () => ({ ok: false, why: "closed" }))).toEqual({ whole: "refused", cut: [] });
  });
});
