// A step that calls a workflow: the two modes, the durable wait, its recovery and its telemetry.
import { SpanStatusCode } from "@opentelemetry/api";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { replay } from "@mark1russell7/algebra/replay";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import {
  type ProcedureCall,
  type RunEntry,
  type RunStore,
  type RunnerOptions,
  type StartRequest,
  type WorkflowOfCall,
  type WorkflowRunner,
  RUN_MACHINE,
  STEP_MACHINE,
  WORKFLOW_CALL_ATTRIBUTES,
  WORKFLOW_CALL_DURATION,
  WORKFLOW_CALL_FAILURE_EVENT,
  WORKFLOW_CALL_SPAN,
  foldRunRecord,
  memoryStore,
  runFold,
  workflowRunner,
} from "./index.ts";

type Rec = Record<string, unknown>;
const LEASE = 60_000;
const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });
const step = (value: Rec) => ({ type: "step", value });
const job = (steps: readonly unknown[], more: Rec = {}) => ({ type: "job", value: { steps, ...more } });
const call = (path: string, value: Rec = {}) => ({ type: ["procedure", ...path.split(".")], value });
const flow = (name: string, jobs: Rec, more: Rec = {}) => ({ type: "workflow", value: { name, workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs, ...more } });

/** The called workflow: one call of the procedure `work.do`, whose answer is the output `made`. */
const CHILD = flow(
  "Child",
  { main: job([step({ id: "work", do: call("work.do", { item: ref("inputs", "item") }) })], { outputs: { made: ref("steps", "work", "made") } }) },
  { inputs: { item: { type: "string" } }, outputs: { made: ref("jobs", "main", "outputs", "made") } },
);
/** A workflow between the two: it calls the child and gives its output. */
const MIDDLE = flow("Middle", { main: job([step({ id: "sub", do: call("flow.child", { item: "deep" }) })], { outputs: { made: ref("steps", "sub", "made") } }) }, { outputs: { made: ref("jobs", "main", "outputs", "made") } });

/** A calling workflow: one step calls a workflow, and a later step reads its value. */
const parent = (target = "flow.child", more: Rec = {}, read: readonly string[] = ["made"]) =>
  flow(
    "Parent",
    { main: job([step({ id: "sub", do: call(target, target === "flow.child" ? { item: "a" } : {}), ...more }), step({ id: "after", do: call("note.add", { text: ref("steps", "sub", ...read) }) })], { outputs: { got: ref("steps", "sub", ...read) } }) },
    { outputs: { got: ref("jobs", "main", "outputs", "got") } },
  );
const manual = (doc: unknown): StartRequest => ({ doc, owner: "w", trigger: { kind: "manual", id: "m-1" } });

/** The parts that each process of one test shares: the store, the time and the calls of the procedures. */
function world() {
  return { store: memoryStore(), clock: fakeClock(1_000_000), calls: [] as string[], script: {} as Record<string, (call: ProcedureCall) => unknown>, docs: { "flow.child": CHILD, "flow.middle": MIDDLE } as Record<string, unknown> };
}
type World = ReturnType<typeof world>;

/**
 * One process with a runner. After `limit` appends, the process stops: each later read, append and timer of it does
 * nothing, as after a kill. The records of the store stay.
 */
function processOf(shared: World, { holder = "one", limit = Infinity, overrides = {} }: { holder?: string; limit?: number; overrides?: Partial<RunnerOptions> } = {}) {
  const state = { appends: 0, dead: limit <= 0 };
  const never = (): Promise<never> => new Promise<never>(() => undefined);
  const { store: base } = shared;
  const store: RunStore = {
    append: async (run, seq, entry) => {
      if (state.dead) return never();
      await base.append(run, seq, entry);
      state.appends += 1;
      if (state.appends >= limit) {
        state.dead = true;
        return never();
      }
    },
    read: async (run) => (state.dead ? never() : base.read(run)),
    open: async () => (state.dead ? never() : (base.open?.() ?? [])),
    starts: async (owner, since) => (state.dead ? never() : (base.starts?.(owner, since) ?? [])),
  };
  const runner: WorkflowRunner = workflowRunner({
    procedures: {
      "flow.child": { workflow: true, idempotent: true },
      "flow.middle": { workflow: true, idempotent: true },
      "work.do": { idempotent: true },
      "note.add": { idempotent: true },
    },
    call: async (request) => {
      if (state.dead) return never();
      const name = request.procedure.join(".");
      shared.calls.push(`${name} ${JSON.stringify(request.inputs)}`);
      const answer = shared.script[name];
      if (answer !== undefined) return answer(request);
      return name === "work.do" ? { made: `made ${String(request.inputs["item"])}` } : { ok: true };
    },
    workflow: (request): WorkflowOfCall | undefined => {
      const doc = shared.docs[request.procedure.join(".")];
      return doc === undefined ? undefined : { doc, owner: "w", document: request.procedure.join(".") };
    },
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    store,
    clock: {
      ...shared.clock,
      now: () => shared.clock.now(),
      after: (ms, fire) =>
        shared.clock.after(ms, () => {
          if (!state.dead) fire();
        }),
    },
    wall: () => shared.clock.now(),
    holder,
    warn: () => undefined,
    ...overrides,
  });
  return { runner, state, kill: () => void (state.dead = true) };
}

/** This function lets each promise of the runners go on until no more work is ready. */
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** This function starts a run and does not wait: a stopped process gives no answer. */
function launch(runner: WorkflowRunner, request: StartRequest): string {
  runner.start(request).catch(() => undefined);
  return runner.runIdOf(request);
}

const entriesOf = (shared: World, run: string): readonly RunEntry[] => shared.store.read(run) as readonly RunEntry[];
const endsOf = (shared: World, run: string) => entriesOf(shared, run).filter((entry) => entry.type === "end");
const releasesOf = (shared: World, run: string) => entriesOf(shared, run).filter((entry) => entry.type === "lease" && entry.until === entry.time);
const childrenOf = (shared: World, run: string) => entriesOf(shared, run).flatMap((entry) => (entry.type === "child" ? [entry.run] : []));

function checkTrace(entries: readonly RunEntry[]): void {
  expect(replay(RUN_MACHINE, entries.flatMap((e) => (e.type === "transition" && e.machine === "workflow.run" ? [e] : [])))).toEqual([]);
  expect(replay(STEP_MACHINE, entries.flatMap((e) => (e.type === "transition" && e.machine === "workflow.step" ? [e] : [])))).toEqual([]);
}

/** This function checks that each run of the store ended one time with success, and that the parent has the right outputs. */
function checkWhole(shared: World, run: string, outputs: Rec, runs: number, at: string): void {
  expect(shared.store.runs(), at).toHaveLength(runs);
  for (const one of shared.store.runs()) {
    expect(endsOf(shared, one).map((entry) => entry.type === "end" && entry.status), `${at}: the ends of ${one === run ? "the parent" : "a called run"}`).toEqual(["succeeded"]);
    checkTrace(entriesOf(shared, one));
  }
  expect(endsOf(shared, run)[0], at).toMatchObject({ outputs });
}

/** This function runs recoveries of new processes until no run is open, with the end of a lease between two of them. */
async function recoverAll(shared: World, holders: readonly string[], rounds = 5): Promise<void> {
  const live = holders.map((holder) => processOf(shared, { holder }));
  for (let round = 0; round < rounds && (shared.store.open?.() as readonly string[]).length > 0; round += 1) {
    for (const { runner } of live) runner.recover().catch(() => undefined);
    await turns();
    await shared.clock.advance(LEASE + 1);
    await turns();
  }
}

/** The count of the appends of a run with no stop. Each of them is a point at which the fault test stops the runner. */
async function appendsOf(doc: unknown): Promise<number> {
  const shared = world();
  const { runner, state } = processOf(shared);
  await runner.start(manual(doc));
  await turns();
  return state.appends;
}

describe("the mode call", () => {
  test("the step waits for the called run, and its value is the outputs of the run", async () => {
    const shared = world();
    const result = await processOf(shared).runner.start(manual(parent()));
    expect(result.status, result.why).toBe("succeeded");
    expect(result.outputs).toEqual({ got: "made a" });
    expect(shared.calls).toEqual(['work.do {"item":"a"}', 'note.add {"text":"made a"}']);
    checkWhole(shared, result.run, { got: "made a" }, 2, "no stop");
  });

  test("the called run has the caller, the depth and the origin of the call, and the record names the run before its start", async () => {
    const shared = world();
    const order: string[] = [];
    const { append } = shared.store;
    shared.store = { ...shared.store, append: (run, seq, entry) => (order.push(entry.type === "child" || entry.type === "start" ? `${entry.type} ${entry.run}` : entry.type), append(run, seq, entry)) };
    const { run } = await processOf(shared).runner.start(manual(parent()));
    const [child] = childrenOf(shared, run) as [string];
    const key = `${run}/main/sub/${entriesOf(shared, run).flatMap((e) => (e.type === "effect-start" ? [e.at] : []))[0]!.split("/").slice(2).join("/")}`;
    expect(entriesOf(shared, child)[0]).toMatchObject({ type: "start", owner: "w", document: "flow.child", inputs: { item: "a" }, trigger: { kind: "call", id: key, caller: "w", depth: 1, origin: [{ run, workspace: "w" }] } });
    expect(order.indexOf(`child ${child}`)).toBeGreaterThan(0);
    expect(order.indexOf(`child ${child}`)).toBeLessThan(order.indexOf(`start ${child}`));
  });

  test("a parent that waits has a released lease and no timer, and it goes on at the end of the called run", async () => {
    const shared = world();
    let finish: ((value: unknown) => void) | undefined;
    shared.script["work.do"] = () => new Promise((resolve) => (finish = resolve));
    const { runner } = processOf(shared);
    const pending = runner.start(manual(parent()));
    await turns();
    const run = runner.runIdOf(manual(parent()));
    const [child] = childrenOf(shared, run) as [string];
    expect(entriesOf(shared, run).at(-1)).toMatchObject({ type: "lease", children: [child] });
    expect(releasesOf(shared, run)).toHaveLength(1);
    expect(entriesOf(shared, run).at(-1)).not.toHaveProperty("due");
    // The one timer is the renewal of the lease of the called run. The record of the parent does not grow in an hour.
    expect(shared.clock.pending).toBe(1);
    const length = entriesOf(shared, run).length;
    for (let i = 0; i < 180; i += 1) await shared.clock.advance(20_000);
    expect(entriesOf(shared, run)).toHaveLength(length);
    finish?.({ made: "late" });
    expect((await pending).outputs).toEqual({ got: "late" });
    expect(shared.clock.pending).toBe(0);
  });

  test("a parent keeps its lease while another job works, and releases it after that job", async () => {
    const shared = world();
    const open = new Map<string, (value: unknown) => void>();
    for (const name of ["work.do", "note.add"]) shared.script[name] = () => new Promise((resolve) => open.set(name, resolve));
    const doc = flow("Two", { a: job([step({ id: "sub", do: call("flow.child", { item: "a" }) })]), b: job([step({ id: "other", do: call("note.add") })]) });
    const { runner } = processOf(shared);
    const pending = runner.start(manual(doc));
    await turns();
    const run = runner.runIdOf(manual(doc));
    expect(releasesOf(shared, run)).toEqual([]);
    open.get("note.add")?.({});
    await turns();
    expect(releasesOf(shared, run)).toHaveLength(1);
    open.get("work.do")?.({ made: "x" });
    expect((await pending).status).toBe("succeeded");
  });

  test("a called run that failed fails the step, and a second try gives the same run", async () => {
    const shared = world();
    shared.script["work.do"] = () => {
      throw new Error("no work");
    };
    const { runner } = processOf(shared);
    const pending = runner.start(manual(parent("flow.child", { retry: { tries: 2, delay: 1 } })));
    for (let i = 0; i < 3; i += 1) {
      await turns();
      await shared.clock.advance(1000);
    }
    const result = await pending;
    expect(result.status).toBe("failed");
    const ends = result.entries.flatMap((e) => (e.type === "effect-end" ? [e.outcome] : []));
    expect(ends).toHaveLength(2);
    expect(ends[0]).toMatchObject({ ok: false, code: "#CALL!" });
    expect(JSON.stringify(ends[0])).toContain("ended as failed");
    expect(shared.store.runs()).toHaveLength(2);
    expect(shared.calls).toHaveLength(1);
  });

  test("the time limit of the step ends the wait, and the called run goes on", async () => {
    const shared = world();
    let finish: ((value: unknown) => void) | undefined;
    shared.script["work.do"] = () => new Promise((resolve) => (finish = resolve));
    const { runner } = processOf(shared);
    const pending = runner.start(manual(parent("flow.child", { timeout: 600 })));
    await turns();
    const run = runner.runIdOf(manual(parent("flow.child", { timeout: 600 })));
    const release = entriesOf(shared, run).at(-1);
    expect(release).toMatchObject({ type: "lease", children: childrenOf(shared, run) });
    expect(release?.type === "lease" && (release.due ?? 0) - release.time).toBe(600_000);
    for (let i = 0; i < 31; i += 1) await shared.clock.advance(20_000);
    const result = await pending;
    expect(result.status).toBe("failed");
    expect(result.entries.flatMap((e) => (e.type === "step-end" ? [e.status] : []))[0]).toBe("timed-out");
    checkTrace(result.entries);
    finish?.({ made: "late" });
    await turns();
    expect(endsOf(shared, childrenOf(shared, run)[0]!)).toMatchObject([{ status: "succeeded" }]);
  });

  test("two calls in one step wait together, and each one gives its value", async () => {
    const shared = world();
    const doc = flow(
      "Both",
      { main: job([step({ id: "both", do: call("note.add", { x: call("flow.child", { item: "x" }), y: call("flow.child", { item: "y" }) }) })]) },
    );
    const result = await processOf(shared).runner.start(manual(doc));
    expect(result.status, result.why).toBe("succeeded");
    expect(shared.calls.at(-1)).toBe('note.add {"x":{"made":"made x"},"y":{"made":"made y"}}');
    expect(shared.store.runs()).toHaveLength(3);
  });

  test("a chain of calls over the limit of the depth ends as refused, and the caller fails", async () => {
    const shared = world();
    shared.docs["flow.child"] = flow("Loop", { main: job([step({ id: "again", do: call("flow.child") })]) });
    const result = await processOf(shared, { overrides: { limits: { callDepth: 2 } } }).runner.start(manual(parent()));
    expect(result.status).toBe("failed");
    expect(shared.store.runs().map((run) => endsOf(shared, run).map((e) => e.type === "end" && e.status))).toEqual([["failed"], ["failed"], ["failed"], ["refused"]]);
  });

  test("without the workflow port, the port call gets the call as before", async () => {
    const shared = world();
    const runner = workflowRunner({
      procedures: { "flow.child": { workflow: true, idempotent: true }, "note.add": { idempotent: true } },
      call: async (request) => (request.procedure[0] === "flow" ? { made: "by the host" } : {}),
      access: () => ({ ok: true, why: "open" }),
      redact: (value) => value,
      store: shared.store,
      clock: shared.clock,
      wall: () => shared.clock.now(),
    });
    expect((await runner.start(manual(parent()))).outputs).toEqual({ got: "by the host" });
    const started = await runner.start(manual(parent("flow.child", { mode: "start" }, ["run"])));
    expect(started.status).toBe("invalid");
    expect(started.why).toContain("no port");
  });
});

describe("the mode start", () => {
  const doc = parent("flow.child", { mode: "start" }, ["run"]);

  test("the step gives the id of the run at once, and the called run ends by itself", async () => {
    const shared = world();
    let finish: ((value: unknown) => void) | undefined;
    shared.script["work.do"] = () => new Promise((resolve) => (finish = resolve));
    const result = await processOf(shared).runner.start(manual(doc));
    expect(result.status, result.why).toBe("succeeded");
    const [child] = childrenOf(shared, result.run) as [string];
    expect(result.outputs).toEqual({ got: child });
    expect(releasesOf(shared, result.run)).toEqual([]);
    expect(endsOf(shared, child)).toEqual([]);
    finish?.({ made: "later" });
    await turns();
    expect(endsOf(shared, child)).toMatchObject([{ status: "succeeded", outputs: { made: "later" } }]);
    expect(endsOf(shared, result.run)).toHaveLength(1);
  });

  test("a mode on a step that calls no workflow is an error of the document", async () => {
    const result = await processOf(world()).runner.start(manual(flow("Bad", { main: job([step({ id: "s", mode: "start", do: call("note.add") })]) })));
    expect(result.status).toBe("invalid");
    expect(result.why).toContain("step-mode");
  });
});

describe("a stop of the runner at each point of a call", () => {
  // [name, document, the count of the runs, the outputs of the parent]
  const cases: readonly (readonly [string, unknown, number, (shared: World, run: string) => Rec])[] = [
    ["one call", parent(), 2, () => ({ got: "made a" })],
    ["a call in a call", parent("flow.middle"), 3, () => ({ got: "made deep" })],
    ["the mode start", parent("flow.child", { mode: "start" }, ["run"]), 2, (shared, run) => ({ got: childrenOf(shared, run).at(-1) })],
  ];

  test.each(cases)("%s: after a restart, the parent ends one time with the right outputs", async (_name, doc, runs, outputs) => {
    const total = await appendsOf(doc);
    expect(total).toBeGreaterThan(20);
    // The same holder id is a restart of this runner. Another holder id is a second host that takes the runs.
    for (const holders of [["one"], ["two"]]) {
      for (let cut = 1; cut <= total; cut += 1) {
        const shared = world();
        const run = launch(processOf(shared, { limit: cut }).runner, manual(doc));
        await turns();
        await shared.clock.advance(LEASE + 1);
        await recoverAll(shared, holders);
        checkWhole(shared, run, outputs(shared, run), runs, `the stop after ${String(cut)} appends, then ${String(holders)}`);
      }
    }
  });

  test("a second stop in the recovery, and two hosts that recover at the same time, give one end too", async () => {
    const doc = parent();
    const total = await appendsOf(doc);
    for (let cut = 1; cut <= total; cut += 1) {
      for (const second of [1, 2, 3, 5, 8, 13]) {
        const shared = world();
        const run = launch(processOf(shared, { limit: cut }).runner, manual(doc));
        await turns();
        await shared.clock.advance(LEASE + 1);
        processOf(shared, { limit: second }).runner.recover().catch(() => undefined);
        await turns();
        await shared.clock.advance(LEASE + 1);
        await recoverAll(shared, ["two", "three"], 8);
        checkWhole(shared, run, { got: "made a" }, 2, `the stops after ${String(cut)} and ${String(second)} appends`);
      }
    }
  });

  test("the stop during the work of the called run: the end of that run wakes the parent in the same recovery", async () => {
    const shared = world();
    shared.script["work.do"] = () => new Promise(() => undefined);
    const first = processOf(shared);
    const run = launch(first.runner, manual(parent()));
    await turns();
    first.kill();
    delete shared.script["work.do"];
    const [child] = childrenOf(shared, run) as [string];
    const next = processOf(shared);
    // The lease of the called run is live, and the parent waits for it: nobody takes the two.
    expect(await next.runner.recover()).toMatchObject({ resumed: [], held: [{ run: child }], waiting: [{ run, children: [child] }], failed: [] });
    await shared.clock.advance(LEASE + 1);
    const report = await next.runner.recover();
    expect(report.resumed.map((one) => [one.run, one.status])).toEqual([[child, "succeeded"], [run, "succeeded"]]);
    expect(report.waiting).toEqual([]);
    expect(endsOf(shared, run)).toMatchObject([{ outputs: { got: "made a" } }]);
  });

  test("a live host keeps its parent when another host recovers at each minute of the wait", async () => {
    const shared = world();
    let finish: ((value: unknown) => void) | undefined;
    shared.script["work.do"] = () => new Promise((resolve) => (finish = resolve));
    const pending = processOf(shared).runner.start(manual(parent()));
    const other = processOf(shared, { holder: "two" });
    for (let minute = 0; minute < 30; minute += 1) {
      await turns();
      for (let i = 0; i < 3; i += 1) await shared.clock.advance(20_000);
      expect((await other.runner.recover()).resumed).toEqual([]);
    }
    finish?.({ made: "late" });
    await turns();
    const result = await pending;
    expect(result.outputs).toEqual({ got: "late" });
    expect(other.state.appends).toBe(0);
    expect(endsOf(shared, result.run)).toHaveLength(1);
  });

  test("a stop between the last transition of a run and its end keeps the outputs of the run", async () => {
    const shared = world();
    const { run, entries, outputs } = await processOf(shared).runner.start(manual(parent()));
    const late = world();
    entries.filter((entry) => entry.type !== "lease" && entry.type !== "end").forEach((entry, seq) => void late.store.append(run, seq, entry));
    expect(await processOf(late).runner.resume(run)).toMatchObject({ status: "succeeded", outputs });
    expect(endsOf(late, run)).toMatchObject([{ outputs: { got: "made a" } }]);
  });

  test("a changed document of the called workflow does not change the run that the parent waits for", async () => {
    const shared = world();
    shared.script["work.do"] = () => new Promise(() => undefined);
    const first = processOf(shared);
    const run = launch(first.runner, manual(parent()));
    await turns();
    first.kill();
    delete shared.script["work.do"];
    shared.docs["flow.child"] = flow("Other", { main: job([step({ id: "other", do: call("note.add") })]) });
    await shared.clock.advance(LEASE + 1);
    await recoverAll(shared, ["one"]);
    checkWhole(shared, run, { got: "made a" }, 2, "the changed document");
  });

  test("another live host runs the called run: the parent looks at the record and goes on after the end", async () => {
    const shared = world();
    let finish: ((value: unknown) => void) | undefined;
    shared.script["work.do"] = () => new Promise((resolve) => (finish = resolve));
    const first = processOf(shared);
    const run = launch(first.runner, manual(parent()));
    await turns();
    const [child] = childrenOf(shared, run) as [string];
    first.kill();
    await shared.clock.advance(LEASE + 1);
    const other = processOf(shared, { holder: "two" });
    other.runner.resume(child).catch(() => undefined);
    await turns();
    const again = processOf(shared).runner.resume(run);
    await turns();
    finish?.({ made: "by two" });
    await turns();
    await shared.clock.advance(LEASE / 3);
    expect((await again).outputs).toEqual({ got: "by two" });
    expect(endsOf(shared, run)).toHaveLength(1);
  });
});

describe("the telemetry of a call of a workflow", () => {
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
  /** The points of the histogram since the last collection, with their values. */
  const callPoints = async () =>
    (await capture.metricReader.collect()).resourceMetrics.scopeMetrics
      .flatMap((scope) => scope.metrics)
      .filter((metric) => metric.descriptor.name === WORKFLOW_CALL_DURATION)
      .flatMap((metric) => metric.dataPoints.map((one) => ({ attributes: one.attributes, value: one.value })));
  const callSpans = async () => (await capture.spans()).filter((span) => span.name === WORKFLOW_CALL_SPAN);

  test("one span and one point for each call, with the mode, the outcome and the time of the wait", async () => {
    const shared = world();
    let finish: ((value: unknown) => void) | undefined;
    shared.script["work.do"] = () => new Promise((resolve) => (finish = resolve));
    const { runner } = processOf(shared);
    const pending = runner.start(manual(parent()));
    await turns();
    await shared.clock.advance(5000);
    finish?.({ made: "secret value" });
    const { run } = await pending;
    const spans = await callSpans();
    const point = { [WORKFLOW_CALL_ATTRIBUTES.mode]: "call", [WORKFLOW_CALL_ATTRIBUTES.outcome]: "succeeded" };
    expect(spans.map((span) => [span.attributes, span.status.code])).toEqual([[{ ...point, [WORKFLOW_CALL_ATTRIBUTES.run]: childrenOf(shared, run)[0] }, SpanStatusCode.UNSET]]);
    expect(JSON.stringify(spans[0]!.attributes)).not.toContain("secret");
    const points = await callPoints();
    expect(points).toMatchObject([{ value: { count: 1, sum: 5 } }]);
    expect(points[0]!.attributes).toEqual(point);
  });

  test("a called run that failed gives an error span and a log record with no text of the error", async () => {
    const shared = world();
    shared.script["work.do"] = () => {
      throw new Error("secret reason");
    };
    await processOf(shared).runner.start(manual(parent()));
    const [span] = await callSpans();
    expect(span).toMatchObject({ attributes: { [WORKFLOW_CALL_ATTRIBUTES.outcome]: "failed" }, status: { code: SpanStatusCode.ERROR } });
    const [log, ...more] = await capture.logRecords();
    expect(more).toEqual([]);
    expect(log).toMatchObject({ eventName: WORKFLOW_CALL_FAILURE_EVENT, attributes: { [WORKFLOW_CALL_ATTRIBUTES.outcome]: "failed" } });
    expect(String(log!.body)).not.toContain("secret");
  });

  test("a wait across a restart gives one span, from the time of the call in the record", async () => {
    const shared = world();
    shared.script["work.do"] = () => new Promise(() => undefined);
    const first = processOf(shared);
    launch(first.runner, manual(parent()));
    await turns();
    first.kill();
    delete shared.script["work.do"];
    await shared.clock.advance(LEASE + 1);
    await recoverAll(shared, ["one"]);
    const spans = await callSpans();
    expect(spans).toHaveLength(1);
    expect(await callPoints()).toMatchObject([{ value: { count: 1, sum: (LEASE + 1) / 1000 } }]);
  });
});

test("the fold of the record reads the new entry as the called run of its step, and nothing else changes", async () => {
  const shared = world();
  const { run } = await processOf(shared).runner.start(manual(parent()));
  const entries = entriesOf(shared, run);
  const others = entries.filter((entry) => entry.type !== "child");
  expect(others).toHaveLength(entries.length - 1);
  const { steps, ...fold } = foldRunRecord(runFold(), entries);
  expect(steps["main/sub"]?.calls).toHaveLength(1);
  const plain = Object.fromEntries(Object.entries(steps).map(([id, { calls: _calls, ...run }]) => [id, run]));
  expect({ ...fold, steps: plain, count: 0 }).toEqual({ ...foldRunRecord(runFold(), others), count: 0 });
});

/** A workflow that calls itself: each run starts the next one, and it states the recursion limit `depth`. */
const recursive = (depth?: number) =>
  flow("Loop", { main: job([step({ id: "work", do: call("note.add", {}) }), step({ id: "again", do: call("flow.loop", {}) })]) }, depth === undefined ? {} : { recursion: { depth } });
const LOOP = { "flow.loop": { workflow: true, idempotent: true }, "note.add": { idempotent: true } } as const;

/** This function starts the workflow that calls itself, and gives the records of its runs in the order of their starts. */
async function loopOf(depth: number | undefined, limits: NonNullable<RunnerOptions["limits"]> = {}) {
  const shared = world();
  shared.docs["flow.loop"] = recursive(depth);
  const first = await processOf(shared, { overrides: { limits, procedures: LOOP } }).runner.start({ ...manual(shared.docs["flow.loop"]), document: "flow.loop" });
  const runs: (readonly RunEntry[])[] = [];
  for (let id: string | undefined = first.run; id !== undefined; ) {
    const entries = entriesOf(shared, id);
    runs.push(entries);
    id = entries.flatMap((entry) => (entry.type === "child" ? [entry.run] : []))[0];
  }
  return { shared, first, runs };
}

describe("a workflow that states a recursion limit", () => {
  test.each([1, 2, 5])("with the depth %i, the first run and that many recursive runs do their work, and the next one is refused with #RECURSION!", async (depth) => {
    const { shared, runs } = await loopOf(depth);
    // One call past the limit makes a record, and that run does no work.
    expect(shared.calls).toHaveLength(depth + 1);
    expect(runs).toHaveLength(depth + 2);
    expect(runs.at(-1)?.at(-1)).toMatchObject({ type: "end", status: "refused", code: "#RECURSION!", why: expect.stringContaining(`states the recursion limit ${String(depth)}, and ${String(depth + 1)} runs of it are above this run`) });
    // The step that made the call gets the same code, so its record tells the cause.
    expect(runs.at(-2)?.find((entry) => entry.type === "effect-end" && !entry.outcome.ok)).toMatchObject({ outcome: { code: "#RECURSION!" } });
  });

  test("a workflow that states the most that the runner gives also gets the code, not the loop limit of the runner", async () => {
    const { shared, runs } = await loopOf(3, { loops: 3 });
    expect(shared.calls).toHaveLength(4);
    expect(runs.at(-1)?.at(-1)).toMatchObject({ status: "refused", code: "#RECURSION!", why: expect.stringContaining("states the recursion limit 3") });
  });

  test("the span of the refused run and the span of the step above it have the code as the class of the error", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const { runs } = await loopOf(1);
      const refused = runs.at(-1)?.[0];
      const spans = (await capture.spans()).filter((span) => span.attributes["error.type"] === "#RECURSION!");
      expect(spans.map((span) => span.attributes["cicd.pipeline.run.id"] ?? span.attributes["workflow.step.id"])).toContain(refused?.type === "start" ? refused.run : "no start");
      expect(spans.map((span) => span.attributes["workflow.step.id"])).toContain("again");
      for (const span of spans) expect(span.status.code).toBe(SpanStatusCode.ERROR);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });

  test("a limit above the limits of the runner is a problem of the check, and the first run does no work", async () => {
    const { shared, first } = await loopOf(3, { callDepth: 2 });
    expect(first.status).toBe("invalid");
    expect(first.why).toContain("recursion-depth: The runner gives at most 2 runs");
    expect(shared.calls).toEqual([]);
  });

  test("the run budget of the workspace stops a recursion below its limit", async () => {
    const { shared, runs } = await loopOf(5, { starts: 3, share: 1 });
    expect(shared.calls).toHaveLength(3);
    expect(runs.at(-1)?.at(-1)).toMatchObject({ status: "refused", why: expect.stringContaining("run budget of the workspace w is 3 runs") });
  });
});
