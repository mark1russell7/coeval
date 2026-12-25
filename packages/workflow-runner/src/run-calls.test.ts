// The calls between the runs for a view: the child runs, their parents and the call stack. The records come from the runner.
import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, type RunEntry, memoryStore, workflowRunner } from "./index.ts";
import { type RunCallOptions, type RunHead, callStackOf, calledRunFacts, callsOfRun, callsOutsideGraph, runParentOf, stepOfCall } from "./views.ts";

/** A workflow whose one job has one step for each entry of `calls`: the id of the step and the name of the called workflow. */
const flow = (name: string, calls: Readonly<Record<string, string>>, mode?: "start"): unknown => ({
  type: "workflow",
  value: {
    name,
    workspace: "alpha",
    triggers: [],
    jobs: { build: { type: "job", value: { steps: Object.entries(calls).map(([id, to]) => ({ type: "step", value: { id, do: { type: ["procedure", "flows", to], value: {} }, ...(mode === undefined ? {} : { mode }) } })) } } },
  },
});
const FLOWS: Readonly<Record<string, unknown>> = { top: flow("Top", { first: "middle" }), middle: flow("Middle", { last: "leaf" }), leaf: flow("Leaf", {}), starter: flow("Starter", { first: "leaf" }, "start") };

interface Ran {
  readonly run: string;
  readonly heads: readonly RunHead[];
  readonly entries: (run: string) => readonly RunEntry[];
}

/** This function runs a workflow. A host keeps one document for each run, and these come from the records. */
async function runOf(id: string): Promise<Ran> {
  const store = memoryStore();
  const clock = fakeClock(0);
  const runs: string[] = [];
  const runner = workflowRunner({
    procedures: Object.fromEntries(Object.keys(FLOWS).map((name) => [`flows.${name}`, { workflow: true, idempotent: true }])),
    call: async () => ({}),
    workflow: ({ procedure }) => ({ doc: FLOWS[procedure[1] ?? ""], owner: "alpha", document: procedure.join(".") }),
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    store: { ...store, append: (run, at, entry) => (at === 0 && runs.push(run), store.append(run, at, entry)) },
    clock,
    wall: () => clock.now(),
  });
  const { run, status, why } = await runner.start({ doc: FLOWS[id], owner: "alpha", trigger: { kind: "manual", id: "t1" } });
  expect(status, why).toBe("succeeded");
  const entries = (one: string): readonly RunEntry[] => store.read(one) as readonly RunEntry[];
  // A step in the mode `start` does not wait, thus its run can end later.
  await expect.poll(() => runs.every((one) => entries(one).at(-1)?.type === "end")).toBe(true);
  const heads = runs.map((one): RunHead => {
    const start = entries(one)[0] as RunEntry & { readonly type: "start" };
    const end = entries(one).at(-1) as RunEntry & { readonly type: "end" };
    const name = (start.doc as { readonly value: { readonly name: string } }).value.name;
    return { id: one, workflow: name, status: end.status, trigger: start.trigger.kind, triggerId: start.trigger.id, parent: runParentOf(start, entries, "t".repeat(32)) };
  });
  return { run, heads, entries };
}

describe("a called run and its caller", () => {
  it("gives the calling run, its step, the key and the trace to the document of the called run", async () => {
    const { run, heads } = await runOf("top");
    const headOf = (name: string): RunHead => heads.find((head) => head.workflow === name)!;
    expect(heads).toHaveLength(3);
    expect(headOf("Top").parent).toBeUndefined();
    expect(headOf("Middle").parent).toEqual({ run, step: "build/first", key: headOf("Middle").triggerId, trace: "t".repeat(32) });
    expect(headOf("Leaf").parent).toMatchObject({ run: headOf("Middle").id, step: "build/last", key: headOf("Leaf").triggerId });
  });

  it("gives each call step its run, and the stack above the last run", async () => {
    const { run, heads, entries } = await runOf("top");
    const [middle] = callsOfRun(entries(run), heads);
    expect(middle).toMatchObject({ step: "build/first", procedure: "flows.middle", workflow: "Middle", status: "succeeded" });
    const [leaf] = callsOfRun(entries(middle!.run!), heads);
    expect(leaf).toMatchObject({ step: "build/last", workflow: "Leaf" });
    expect(callsOfRun(entries(leaf!.run!), heads)).toEqual([]);
    expect(callStackOf(entries(run), heads)).toEqual([]);
    expect(callStackOf(entries(leaf!.run!), heads)).toEqual([
      { run, workflow: "Top", step: "build/first", known: true },
      { run: middle!.run, workflow: "Middle", step: "build/last", known: true },
    ]);
    expect(callStackOf([], heads)).toEqual([]);
  });

  it("marks a step that does not wait, and gives no mode for a step that waits", async () => {
    const starter = await runOf("starter");
    expect(callsOfRun(starter.entries(starter.run), starter.heads)).toMatchObject([{ step: "build/first", workflow: "Leaf", mode: "start" }]);
    const top = await runOf("top");
    expect(callsOfRun(top.entries(top.run), top.heads)[0]).not.toHaveProperty("mode");
  });

  it("tells of a run that has no document: a call with no run, and a stack entry that is not known", async () => {
    const { run, heads, entries } = await runOf("top");
    const leaf = heads.find((head) => head.workflow === "Leaf")!;
    const [call] = callsOfRun(entries(run), []);
    expect(call).toMatchObject({ step: "build/first", workflow: "flows.middle" });
    expect(call).not.toHaveProperty("run");
    expect(callStackOf(entries(leaf.id), [leaf])).toEqual([
      { run, workflow: run.slice(0, 12), known: false },
      { run: expect.any(String), workflow: expect.any(String), known: false, step: "build/last" },
    ]);
  });
});

describe("the parts of a call", () => {
  const start = (trigger: unknown): RunEntry & { readonly type: "start" } => ({ type: "start", run: "child", trigger }) as RunEntry & { readonly type: "start" };
  const call = (key: string, at: string, procedure: string, payload: unknown = {}): RunEntry => ({ type: "effect-start", key, at, procedure, payload, try: 1, time: 0 });
  const child = (key: string, run: string): RunEntry => ({ type: "child", key, at: "j/one@1", run, mode: "call", time: 0 }) as RunEntry;
  /** The rule of a host whose workflows are `flows.<id>`, and whose procedure `runs.start` starts one by its id. */
  const RULE: RunCallOptions = {
    called: (procedure, payload) => (procedure === "runs.start" ? String((payload as { readonly workflow?: unknown }).workflow) : procedure.startsWith("flows.") ? procedure.slice(6) : undefined),
  };

  it("finds the step of a call by its key, also in a row of a matrix", () => {
    expect(stepOfCall([call("a", "build[3f]/test@1:0", "flows.sum")], "a")).toBe("build[3f]/test");
    expect(stepOfCall([], "a")).toBeUndefined();
  });

  it("lists only the calls that the run graph does not show with a run to open", () => {
    const entries = [call("a", "j/one@1", "flows.sum"), child("a", "r1"), call("b", "j/two@1", "runs.start", { workflow: "report" }), call("c", "j/three@1", "flows.gone"), child("c", "r3")];
    const heads: readonly RunHead[] = [{ id: "r1", trigger: "call", triggerId: "a", workflow: "Sum" }, { id: "r2", trigger: "call", triggerId: "b", workflow: "Report" }];
    expect(callsOutsideGraph(entries, heads, RULE).map((one) => [one.key, one.run, one.workflow])).toEqual([["b", "r2", "Report"], ["c", undefined, "gone"]]);
    // With no rule of the host, only the calls with an entry `child` count.
    expect(callsOfRun(entries, heads).map((one) => one.key)).toEqual(["a", "c"]);
  });

  it("gives one call for two tries of one key, and leaves out each other procedure", () => {
    const entries = [call("a", "j/one@1", "flows.sum"), call("a", "j/one@2", "flows.sum"), call("b", "j/two@1", "runs.start", { workflow: "report" }), call("c", "j/three@1", "tables.write")];
    expect(callsOfRun(entries, [{ id: "r", trigger: "call", triggerId: "b", workflow: "Report", status: "running" }], RULE)).toEqual([
      { key: "a", step: "j/one", procedure: "flows.sum", workflow: "sum" },
      { key: "b", step: "j/two", procedure: "runs.start", workflow: "Report", run: "r", status: "running" },
    ]);
  });

  it("gives the name and the state of each run to the graph, and a run with no final status is in progress", () => {
    const statuses = ["succeeded", "cancelled", "failed", "refused", "invalid", "in-doubt", "running", undefined, "constructor"];
    const facts = calledRunFacts(statuses.map((status, index) => ({ id: `r${index}`, workflow: "Sum", status })));
    expect(Object.values(facts).map((one) => one.state)).toEqual(["done", "skipped", "failed", "failed", "failed", "failed", "running", "running", "running"]);
    expect(facts["r0"]).toEqual({ name: "Sum", state: "done" });
  });

  it("gives no parent to a run that no step started, and a parent with no step when its record does not read", () => {
    const read = (): readonly RunEntry[] => {
      throw new Error("a page is missing");
    };
    expect(runParentOf(start({ kind: "manual", id: "m" }), read)).toBeUndefined();
    // A person calls a workflow procedure: the trigger is a call with no origin.
    expect(runParentOf(start({ kind: "call", id: "c", caller: "alpha" }), read)).toBeUndefined();
    expect(runParentOf(start({ kind: "call", id: "c", origin: [{ run: "p", workspace: "alpha", document: "d" }] }), read)).toEqual({ run: "p", key: "c" });
  });

  it("has the default lease time of a runner for a reader of the records", () => {
    expect(DEFAULT_LIMITS.lease).toBe(60_000);
  });
});
