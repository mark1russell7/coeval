import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, test } from "vitest";
import { type CalledRun, type LeaseEntry, type RunEntry, foldRunRecord, isRelease, leaseOf, memoryStore, runFold, runGraph, waitEndOf, workflowRunner } from "./index.ts";

// The runs that a step called, in the graph of a run, and the end of the wait for them. The records come from the runner.

const call = (path: string) => ({ type: ["procedure", ...path.split(".")], value: {} });
const flow = (name: string, steps: readonly Record<string, unknown>[]) => ({
  type: "workflow",
  value: { name, workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { main: { type: "job", value: { steps: steps.map((value) => ({ type: "step", value })) } } } },
});

/** This function runs a workflow with one step that calls the workflow `flow.child`. The work of the child fails `faults` times. */
async function runOfCaller(more: Record<string, unknown>, faults = 0): Promise<{ readonly entries: readonly RunEntry[]; readonly child: string }> {
  const store = memoryStore();
  const clock = fakeClock(1_000_000);
  let left = faults;
  const runner = workflowRunner({
    procedures: { "flow.child": { workflow: true, idempotent: true }, "work.do": { idempotent: true } },
    call: async () => {
      if (left-- > 0) throw new Error("no work");
      return {};
    },
    workflow: () => ({ doc: flow("Child", [{ id: "work", do: call("work.do") }]), owner: "w", document: "flow.child" }),
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    store,
    clock,
    wall: () => clock.now(),
  });
  const { run } = await runner.start({ doc: flow("Parent", [{ id: "sub", do: call("flow.child"), ...more }]), owner: "w", trigger: { kind: "manual", id: "m-1" } });
  const entries = store.read(run) as readonly RunEntry[];
  return { entries, child: entries.flatMap((entry) => (entry.type === "child" ? [entry.run] : []))[0] ?? "no child" };
}

const callsOf = (entries: readonly RunEntry[]): readonly CalledRun[] | undefined => foldRunRecord(runFold(), entries).steps["main/sub"]?.calls;

describe("the runs that a step called, in the fold of its record", () => {
  test("a called run runs from the entry child to the outcome of the call", async () => {
    const { entries, child } = await runOfCaller({});
    const at = entries.findIndex((entry) => entry.type === "child");
    expect(callsOf(entries.slice(0, at))).toBeUndefined();
    expect(callsOf(entries.slice(0, at + 1))).toMatchObject([{ run: child, mode: "call", state: "running" }]);
    expect(callsOf(entries)).toMatchObject([{ run: child, mode: "call", state: "done", ended: expect.any(Number) }]);
    // The node of the step in the graph has the same run.
    expect(runGraph(entries).nodes.find((node) => node.id === "step:main:0")?.runs[0]?.calls?.map((one) => one.run)).toEqual([child]);
  });

  test("a called run that failed gives the state failed", async () => {
    const { entries, child } = await runOfCaller({}, 1);
    expect(callsOf(entries)).toMatchObject([{ run: child, state: "failed" }]);
  });

  test("a run of the mode start has no state, because the record does not have its end", async () => {
    const { entries, child } = await runOfCaller({ mode: "start" });
    expect(callsOf(entries)?.map(({ run, mode, state, ended }) => ({ run, mode, state, ended }))).toEqual([{ run: child, mode: "start", state: undefined, ended: undefined }]);
  });

  test("a later try of the call waits for the same run again", async () => {
    const { entries, child } = await runOfCaller({}, 1);
    const start = entries.find((entry) => entry.type === "effect-start")!;
    const again: RunEntry = { ...start, at: "main/sub@2/do", try: 2, time: start.time + 10 };
    const end: RunEntry = { type: "effect-end", at: "main/sub@2/do", outcome: { ok: true, value: {} }, time: start.time + 20 };
    expect(callsOf([...entries, again])?.map(({ run, state, ended }) => ({ run, state, ended }))).toEqual([{ run: child, state: "running", ended: undefined }]);
    expect(callsOf([...entries, again, end])).toMatchObject([{ run: child, state: "done", ended: start.time + 20 }]);
  });

  test("a changed document gives another run for one call, and the new run takes the place of the earlier one", async () => {
    const { entries } = await runOfCaller({});
    const at = entries.findIndex((entry) => entry.type === "child");
    const second = { ...entries[at], run: "another" } as RunEntry;
    expect(callsOf([...entries.slice(0, at + 1), second])?.map((one) => one.run)).toEqual(["another"]);
  });
});

describe("the end of the wait of a released lease", () => {
  const release = (more: Partial<LeaseEntry>): LeaseEntry => ({ type: "lease", holder: "one", time: 100, until: 100, ...more });
  const end = (time: number): RunEntry => ({ type: "end", status: "succeeded", why: "", time });
  const wait = (lease: LeaseEntry, records: Readonly<Record<string, readonly RunEntry[]>>, holder?: string) => waitEndOf(lease, { read: (run) => records[run] ?? [], lease: 50, ...(holder === undefined ? {} : { holder }) });
  const open: readonly RunEntry[] = [release({ until: 900 })];

  test("a release is a lease that ends at its start, and the end of a run ends its lease", () => {
    expect([isRelease(release({})), isRelease(release({ until: 101 }))]).toEqual([true, false]);
    expect(leaseOf([release({ until: 900 }), release({})])).toEqual(release({}));
    expect([leaseOf([]), leaseOf([release({}), end(200)])]).toEqual([undefined, undefined]);
  });

  test("the first end of a called run or the due time ends the wait, and one lease time comes after it", async () => {
    expect(await wait(release({}), {})).toBe(0);
    expect(await wait(release({ due: 400 }), {})).toBe(450);
    expect(await wait(release({ children: ["a", "b"] }), { a: open, b: open })).toBe(Infinity);
    expect(await wait(release({ children: ["a", "b"] }), { a: [end(300)], b: [end(200)] })).toBe(250);
    expect(await wait(release({ children: ["a"], due: 400 }), { a: open })).toBe(450);
  });

  test("a called run with no record ends the wait, and the holder of the wait needs no extra time", async () => {
    expect(await wait(release({ children: ["gone"] }), {})).toBe(0);
    expect(await wait(release({ children: ["a"] }), { a: [end(300)] }, "one")).toBe(0);
    expect(await wait(release({ children: ["a"] }), { a: [end(300)] }, "two")).toBe(350);
  });
});
