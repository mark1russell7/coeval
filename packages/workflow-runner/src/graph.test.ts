import { fakeClock } from "@mark1russell7/algebra/clock";
import { SAMPLE_WORKFLOW } from "@mark1russell7/workflow";
import { describe, expect, test } from "vitest";
import { type RunEntry, type RunGraph, type RunGraphNode, foldRunEntry, foldRunRecord, memoryStore, runFold, runGraph, runGraphOf, workflowRunner } from "./index.ts";

// Fixed records of runs. Each one has the shape that the runner writes: the first entry holds the document, a step
// instance is `job/step` or `job[row]/step`, and an effect address is `instance@try/address`.

const step = (id: string, procedure: string) => ({ type: "step", value: { id, do: { type: ["procedure", ...procedure.split(".")], value: {} } } });

const DOC = {
  type: "workflow",
  value: {
    name: "Build and release",
    workspace: "w",
    triggers: [
      { type: ["trigger", "manual"], value: {} },
      { type: ["trigger", "event"], value: { event: "push" } },
    ],
    jobs: {
      build: { type: "job", value: { steps: [step("source", "git.clone"), step("test", "pnpm.test")] } },
      release: { type: "job", value: { needs: ["build"], steps: [step("publish", "npm.publish")] } },
    },
  },
};

const MATRIX_DOC = {
  type: "workflow",
  value: {
    name: "Matrix",
    workspace: "w",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: { build: { type: "job", value: { matrix: { type: "matrix", value: {} }, steps: [step("test", "pnpm.test")] } } },
  },
};

const start = (doc: unknown = DOC): RunEntry => ({ type: "start", run: "r1", docHash: "h", doc, owner: "w", workspace: "w", trigger: { kind: "manual", id: "m-1" }, inputs: { channel: "next" }, time: 100 });
const runMove = (from: string, on: string, to: string, time: number): RunEntry => ({ type: "transition", machine: "workflow.run", instance: "r1", from, on, to, time });
const stepMove = (instance: string, from: string, on: string, to: string, time: number, due?: number): RunEntry => ({
  type: "transition",
  machine: "workflow.step",
  instance,
  from,
  on,
  to,
  time,
  ...(due === undefined ? {} : { due }),
});

/** A step that runs one call and succeeds. */
function okStep(instance: string, procedure: string, t: number, value: unknown): RunEntry[] {
  return [
    stepMove(instance, "pending", "run", "running", t),
    { type: "effect-start", at: `${instance}@1/do`, key: `r1/${instance}/do`, try: 1, procedure, payload: { branch: "main" }, time: t + 1 },
    { type: "effect-end", at: `${instance}@1/do`, outcome: { ok: true, value }, time: t + 2 },
    stepMove(instance, "running", "succeed", "succeeded", t + 3),
    { type: "step-end", instance, status: "succeeded", value, time: t + 3 },
  ];
}

/** The record of a run that succeeds: the build job, then the release job. */
const SUCCESS: readonly RunEntry[] = [
  start(),
  runMove("queued", "start", "running", 101),
  ...okStep("build/source", "git.clone", 110, { folder: "/work" }),
  ...okStep("build/test", "pnpm.test", 120, { passed: true }),
  { type: "job-end", instance: "build", status: "succeeded", outputs: { folder: "/work" }, time: 124 },
  ...okStep("release/publish", "npm.publish", 130, { published: "1.0.0" }),
  { type: "job-end", instance: "release", status: "succeeded", time: 134 },
  runMove("running", "succeed", "succeeded", 135),
  { type: "end", status: "succeeded", why: "Each job succeeded.", time: 135 },
];

function node(graph: RunGraph, id: string): RunGraphNode {
  const found = graph.nodes.find((n) => n.id === id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
}

const states = (graph: RunGraph): Record<string, string> => Object.fromEntries(graph.nodes.map((n) => [n.id, n.state]));

describe("runGraph", () => {
  test("an empty record gives a waiting run with no node", () => {
    const graph = runGraph([]);
    expect(graph).toEqual({ run: { state: "waiting" }, nodes: [], edges: [], layers: [], entries: 0 });
  });

  test("a record with only its first entry gives the graph of the builder, and each node waits", () => {
    const graph = runGraph([start()]);
    expect(graph.run).toEqual({ id: "r1", state: "waiting", started: 100, trigger: { kind: "manual", id: "m-1" }, inputs: { channel: "next" } });
    expect(states(graph)).toEqual({
      "trigger:0": "done",
      "trigger:1": "skipped",
      "job:build": "waiting",
      "step:build:0": "waiting",
      "step:build:1": "waiting",
      "job:release": "waiting",
      "step:release:0": "waiting",
    });
    expect(graph.edges).toContainEqual({ from: "job:build", to: "job:release", kind: "needs" });
    expect(graph.layers).toEqual([["build"], ["release"]]);
  });

  test("a past run that succeeds: each node is done, with its time and its outcome", () => {
    const graph = runGraph(SUCCESS);
    expect(graph.run).toMatchObject({ state: "done", status: "succeeded", started: 100, ended: 135, why: "Each job succeeded." });
    expect(graph.entries).toBe(SUCCESS.length);
    expect(Object.values(states(graph)).filter((s) => s !== "done")).toEqual(["skipped"]);
    expect(node(graph, "job:build")).toMatchObject({ status: "succeeded", started: 110, ended: 124, outputs: { folder: "/work" } });
    expect(node(graph, "trigger:0")).toMatchObject({ started: 100, ended: 100 });
    const source = node(graph, "step:build:0");
    expect(source).toMatchObject({ status: "succeeded", started: 110, ended: 113 });
    expect(source.runs).toEqual([
      {
        instance: "build/source",
        job: "build",
        step: "source",
        state: "done",
        status: "succeeded",
        started: 110,
        ended: 113,
        tries: 1,
        value: { folder: "/work" },
        effects: [{ at: "build/source@1/do", procedure: "git.clone", try: 1, payload: { branch: "main" }, outcome: { ok: true, value: { folder: "/work" } }, started: 111, ended: 112 }],
      },
    ]);
  });

  test("a live run: the graph changes as the record grows, and a step with an open call runs", () => {
    const live = SUCCESS.slice(0, 4);
    const graph = runGraph(live);
    expect(graph.run.state).toBe("running");
    expect(node(graph, "job:build").state).toBe("running");
    const source = node(graph, "step:build:0");
    expect(source.state).toBe("running");
    expect(source.runs[0]?.effects).toEqual([{ at: "build/source@1/do", procedure: "git.clone", try: 1, payload: { branch: "main" }, started: 111 }]);
    expect(node(graph, "step:build:1").state).toBe("waiting");
    expect(node(graph, "job:release").state).toBe("waiting");
  });

  test("a failed step fails its job, the next step is skipped, and the job that needs it is skipped", () => {
    const record: RunEntry[] = [
      start(),
      runMove("queued", "start", "running", 101),
      stepMove("build/source", "pending", "run", "running", 110),
      { type: "effect-start", at: "build/source@1/do", key: "k", try: 1, procedure: "git.clone", payload: {}, time: 111 },
      { type: "effect-end", at: "build/source@1/do", outcome: { ok: false, code: "#CALL!", why: "no network" }, time: 112 },
      stepMove("build/source", "running", "fail", "failed", 113),
      { type: "step-end", instance: "build/source", status: "failed", value: { why: "no network" }, time: 113 },
      stepMove("build/test", "pending", "skip", "skipped", 114),
      { type: "step-end", instance: "build/test", status: "skipped", time: 114 },
      { type: "job-end", instance: "build", status: "failed", outputs: {}, time: 115 },
      { type: "job-end", instance: "release", status: "skipped", outputs: {}, time: 116 },
      runMove("running", "fail", "failed", 117),
      { type: "end", status: "failed", why: "A step failed.", time: 117 },
    ];
    const graph = runGraph(record);
    expect(graph.run).toMatchObject({ state: "failed", status: "failed" });
    expect(node(graph, "step:build:0")).toMatchObject({ state: "failed", status: "failed", ended: 113 });
    expect(node(graph, "step:build:0").runs[0]).toMatchObject({ value: { why: "no network" }, effects: [{ outcome: { ok: false, code: "#CALL!", why: "no network" } }] });
    expect(node(graph, "step:build:1")).toMatchObject({ state: "skipped", status: "skipped", ended: 114 });
    expect(node(graph, "step:build:1")).not.toHaveProperty("started");
    expect(node(graph, "job:build")).toMatchObject({ state: "failed", status: "failed" });
    expect(node(graph, "job:release")).toMatchObject({ state: "skipped", status: "skipped", ended: 116 });
    // A step of a skipped job has no run: it is skipped.
    expect(node(graph, "step:release:0")).toMatchObject({ state: "skipped", runs: [] });
  });

  test("a retry: the step runs while it waits for its next try, and the count of tries grows", () => {
    const record: RunEntry[] = [
      start(),
      runMove("queued", "start", "running", 101),
      stepMove("build/source", "pending", "run", "running", 110),
      { type: "effect-start", at: "build/source@1/do", key: "k", try: 1, procedure: "git.clone", payload: {}, time: 111 },
      { type: "effect-end", at: "build/source@1/do", outcome: { ok: false, code: "#CALL!", why: "busy" }, time: 112 },
      stepMove("build/source", "running", "retry", "waiting", 113, 200),
    ];
    const waiting = node(runGraph(record), "step:build:0");
    expect(waiting.state).toBe("running");
    expect(waiting.runs[0]).toMatchObject({ tries: 1, due: 200, started: 110 });
    const again = node(runGraph([...record, stepMove("build/source", "waiting", "due", "running", 200)]), "step:build:0");
    expect(again.runs[0]).toMatchObject({ tries: 2, started: 110 });
    expect(again.runs[0]).not.toHaveProperty("due");
  });

  test("each status of the record maps to one of the five states", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["succeeded", "done"],
      ["skipped", "skipped"],
      ["cancelled", "skipped"],
      ["failed", "failed"],
      ["timed-out", "failed"],
      ["refused", "failed"],
      ["in-doubt", "failed"],
    ];
    for (const [status, state] of cases) {
      const record: RunEntry[] = [start(), { type: "step-end", instance: "build/source", status: status as "failed", time: 110 }];
      expect(node(runGraph(record), "step:build:0").state, status).toBe(state);
    }
    expect(runGraph([start(), runMove("queued", "cancel", "cancelled", 101), { type: "end", status: "cancelled", why: "A person cancelled it.", time: 101 }]).run.state).toBe("skipped");
    expect(runGraph([start(), runMove("queued", "reject", "invalid", 101)]).run.state).toBe("failed");
  });

  test("a run that ends with an open step and a job with no end shows them as failed, and an untouched job as skipped", () => {
    const record: RunEntry[] = [
      start(),
      runMove("queued", "start", "running", 101),
      stepMove("build/source", "pending", "run", "running", 110),
      { type: "effect-start", at: "build/source@1/do", key: "k", try: 1, procedure: "git.clone", payload: {}, time: 111 },
      runMove("running", "doubt", "in-doubt", 120),
      { type: "end", status: "in-doubt", why: "A call has no outcome.", time: 120 },
    ];
    const graph = runGraph(record);
    expect(node(graph, "step:build:0")).toMatchObject({ state: "failed" });
    expect(node(graph, "step:build:0")).not.toHaveProperty("status");
    expect(node(graph, "step:build:1").state).toBe("skipped");
    expect(node(graph, "job:build").state).toBe("failed");
    expect(node(graph, "job:release").state).toBe("skipped");
  });

  test("a refused grant gives an effect with an outcome and no start", () => {
    const record: RunEntry[] = [
      start(),
      { type: "grant", at: "build/source@1/do", from: "w", access: "write", target: "x", ok: false, why: "no grant", time: 110 },
      { type: "effect-end", at: "build/source@1/do", outcome: { ok: false, code: "#GRANT!", why: "no grant" }, time: 110 },
      { type: "lease", holder: "h", until: 999, time: 110 },
    ];
    const graph = runGraph(record);
    expect(node(graph, "step:build:0").runs[0]?.effects).toEqual([{ at: "build/source@1/do", outcome: { ok: false, code: "#GRANT!", why: "no grant" }, ended: 110 }]);
    expect(graph.entries).toBe(4);
  });

  test("a matrix: the step runs until each row ends, and it gets the worst status of its rows", () => {
    const rows: RunEntry = { type: "rows", job: "build", rows: [{ v: 20 }, { v: 22 }], time: 105 };
    const first = [start(MATRIX_DOC), rows, ...okStep("build[aaaaaaaaaaaa]/test", "pnpm.test", 110, { passed: true })];
    const half = runGraph(first);
    expect(node(half, "job:build")).toMatchObject({ state: "running", rows: 2 });
    expect(node(half, "step:build:0").state).toBe("running");
    expect(node(half, "step:build:0").runs[0]).toMatchObject({ row: "aaaaaaaaaaaa", step: "test", job: "build" });
    const failed: RunEntry[] = [
      ...first,
      stepMove("build[bbbbbbbbbbbb]/test", "pending", "run", "running", 120),
      stepMove("build[bbbbbbbbbbbb]/test", "running", "expire", "timed-out", 130),
      { type: "step-end", instance: "build[bbbbbbbbbbbb]/test", status: "timed-out", time: 130 },
    ];
    const whole = node(runGraph(failed), "step:build:0");
    expect(whole).toMatchObject({ state: "failed", status: "timed-out", started: 110, ended: 130 });
    expect(whole.runs.map((r) => r.row)).toEqual(["aaaaaaaaaaaa", "bbbbbbbbbbbb"]);
    // Before its rows entry, a matrix job has an unknown count of rows: a step with an ended row still runs.
    expect(node(runGraph([start(MATRIX_DOC), ...okStep("build[aaaaaaaaaaaa]/test", "pnpm.test", 110, {})]), "step:build:0").state).toBe("running");
  });

  test("a matrix step whose rows are all skipped is skipped", () => {
    const record: RunEntry[] = [
      start(MATRIX_DOC),
      { type: "rows", job: "build", rows: [1], time: 105 },
      { type: "step-end", instance: "build[cccccccccccc]/test", status: "skipped", time: 110 },
    ];
    expect(node(runGraph(record), "step:build:0")).toMatchObject({ state: "skipped", status: "skipped" });
  });

  test("an entry of an instance that is not a step changes no node", () => {
    const record: RunEntry[] = [
      start(),
      stepMove("not an instance", "pending", "run", "running", 110),
      { type: "step-end", instance: "no-slash", status: "failed", time: 111 },
      { type: "effect-start", at: "bad@1/do", key: "k", try: 1, procedure: "p", payload: {}, time: 112 },
      { type: "effect-end", at: "bad@1/do", outcome: { ok: true, value: 1 }, time: 113 },
    ];
    const fold = foldRunRecord(runFold(), record);
    expect(fold.steps).toEqual({});
    expect(fold.count).toBe(5);
    expect(Object.values(states(runGraphOf(fold))).filter((s) => s === "waiting")).toHaveLength(5);
  });

  test("a document with no envelope gives no node", () => {
    expect(runGraph([start({ jobs: {} })]).nodes).toEqual([]);
    expect(runGraph([start({ type: "workflow", value: { triggers: "none", jobs: { a: { steps: "none" } } } })]).nodes.map((n) => n.id)).toEqual(["job:a"]);
  });
});

describe("the record of the runner", () => {
  test("the graph of a real run of the sample: each matrix row and each step is in the graph", async () => {
    const clock = fakeClock(1_000_000);
    const runner = workflowRunner({
      procedures: { "git.clone": { idempotent: true }, "pnpm.test": { idempotent: true }, "npm.publish": { idempotent: true } },
      call: async (call) => (call.procedure[0] === "git" ? { folder: "/work" } : { ok: true }),
      access: () => ({ ok: true, why: "test" }),
      redact: (value) => value,
      store: memoryStore(),
      clock,
      wall: () => clock.now(),
      holder: "test",
    });
    const result = await runner.start({ doc: SAMPLE_WORKFLOW, owner: "technical", trigger: { kind: "manual", id: "m-1" } });
    expect(result.status, result.why).toBe("succeeded");
    const graph = runGraph(result.entries);
    expect(graph.run).toMatchObject({ id: result.run, state: "done", status: "succeeded" });
    const steps = graph.nodes.filter((n) => n.kind === "step");
    expect(steps.map((n) => [n.id, n.state, n.runs.length])).toEqual([
      ["step:build:0", "done", 2],
      ["step:build:1", "done", 2],
      ["step:release:0", "done", 1],
    ]);
    expect(graph.nodes.filter((n) => n.kind === "job").map((n) => [n.id, n.state, n.rows])).toEqual([
      ["job:build", "done", 2],
      ["job:release", "done", undefined],
    ]);
    expect(steps[0]?.runs.every((r) => r.row !== undefined && r.effects.length === 1 && r.effects[0]?.procedure === "git.clone")).toBe(true);
  });
});

describe("the fold", () => {
  test("live and replay share one fold: a fold of the record in parts equals the fold of the whole record", () => {
    const whole = foldRunRecord(runFold(), SUCCESS);
    let parts = runFold();
    for (let end = 0; end <= SUCCESS.length; end += 3) parts = foldRunRecord(parts, SUCCESS.slice(0, end));
    parts = foldRunRecord(parts, SUCCESS);
    expect(parts).toEqual(whole);
    expect(runGraphOf(parts)).toEqual(runGraph(SUCCESS));
  });

  test("a fold of the same record twice adds nothing, and an entry does not change the fold that it gets", () => {
    const fold = foldRunRecord(runFold(), SUCCESS);
    expect(foldRunRecord(fold, SUCCESS)).toBe(fold);
    const before = JSON.stringify(fold);
    foldRunEntry(fold, { type: "end", status: "failed", why: "x", time: 1 });
    expect(JSON.stringify(fold)).toBe(before);
  });

  test("a replay to each place of the record moves each node forward and never back", () => {
    const order = ["waiting", "running", "done"];
    let last: Record<string, string> = {};
    for (let end = 1; end <= SUCCESS.length; end += 1) {
      const now = states(runGraph(SUCCESS.slice(0, end)));
      for (const [id, state] of Object.entries(now)) if (state !== "skipped" && last[id] !== undefined) expect(order.indexOf(state), `${id} at ${String(end)}`).toBeGreaterThanOrEqual(order.indexOf(last[id] ?? ""));
      last = now;
    }
  });
});

describe("the passes of a repeated step (D254)", () => {
  const REPEAT_DOC = {
    type: "workflow",
    value: {
      name: "Poll",
      workspace: "w",
      triggers: [{ type: ["trigger", "manual"], value: {} }],
      jobs: { build: { type: "job", value: { steps: [{ ...step("test", "pnpm.test"), value: { ...step("test", "pnpm.test").value, repeat: { until: true, every: 10 } } }] } } },
    },
  };
  /** The record of a loop of two passes: the first pass gives until false and a due time, the second gives until true. */
  const LOOP: readonly RunEntry[] = [
    start(REPEAT_DOC),
    runMove("queued", "start", "running", 101),
    ...okStep("build/test#1", "pnpm.test", 110, { ready: false }),
    { type: "pass", instance: "build/test", pass: 1, until: false, due: 10_113, time: 113 },
    ...okStep("build/test#2", "pnpm.test", 10_113, { ready: true }),
    { type: "pass", instance: "build/test", pass: 2, until: true, time: 10_116 },
    { type: "step-end", instance: "build/test", status: "succeeded", value: { ready: true }, time: 10_117 },
    { type: "job-end", instance: "build", status: "succeeded", time: 10_118 },
    runMove("running", "succeed", "succeeded", 10_119),
    { type: "end", status: "succeeded", why: "Each job succeeded.", time: 10_119 },
  ];

  test("an old record with no pass gives runs with no field pass and no instance with #", () => {
    const fold = foldRunRecord(runFold(), SUCCESS);
    expect(Object.keys(fold.steps)).toEqual(["build/source", "build/test", "release/publish"]);
    expect(Object.values(fold.steps).some((run) => run.pass !== undefined)).toBe(false);
  });

  test("the passes fold into the run of their step, with the count of the passes and the effects of each pass", () => {
    const fold = foldRunRecord(runFold(), LOOP);
    expect(Object.keys(fold.steps)).toEqual(["build/test"]);
    const run = fold.steps["build/test"];
    expect(run).toMatchObject({ instance: "build/test", job: "build", step: "test", state: "done", status: "succeeded", pass: 2, tries: 2, started: 110, ended: 10_117, value: { ready: true } });
    expect(run?.effects.map((effect) => effect.at)).toEqual(["build/test#1@1/do", "build/test#2@1/do"]);
    expect(run?.due).toBeUndefined();
    const graph = runGraph(LOOP);
    expect(node(graph, "step:build:0")).toMatchObject({ state: "done", status: "succeeded", started: 110, ended: 10_117 });
  });

  test("between two passes the step runs, with the number of the last pass and the due time of the next pass", () => {
    const place = LOOP.findIndex((entry) => entry.type === "pass") + 1;
    const fold = foldRunRecord(runFold(), LOOP.slice(0, place));
    expect(fold.steps["build/test"]).toMatchObject({ state: "running", pass: 1, due: 10_113 });
    expect(fold.steps["build/test"]?.status).toBeUndefined();
    // The step-end of the first pass does not end the step.
    const afterEnd = foldRunRecord(runFold(), LOOP.slice(0, place - 1));
    expect(afterEnd.steps["build/test"]).toMatchObject({ state: "running", pass: 1 });
    expect(afterEnd.steps["build/test"]?.status).toBeUndefined();
    expect(node(runGraph(LOOP.slice(0, place)), "step:build:0").state).toBe("running");
  });
});
