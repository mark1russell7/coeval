// The span tree of a run: the run, its jobs and its steps, each error of a step on its span, and one trace across a workflow call.
import { AsyncLocalStorage } from "node:async_hooks";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { contextValue, contextValues, withContext } from "@mark1russell7/otel-ts/context";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { type PropagationTransport, formatPropagationReport, losingContext, propagationGate } from "@mark1russell7/rigor-testkit/propagation";
import { type Context, type ContextManager, ROOT_CONTEXT, SpanKind, SpanStatusCode, context, trace } from "@opentelemetry/api";
import { plannedIdGenerator } from "@mark1russell7/otel-ts/spans";
import { SimpleSpanProcessor, type SpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createDenyListAttributesProcessor } from "@opentelemetry/sdk-metrics";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { type CallTraces, type ProcedureCall, type RunEntry, type RunStore, type RunnerOptions, type RunnerProcedure, RecordConflict, RunHeld, WORKFLOW_ATTRIBUTES as A, WORKFLOW_CALL_ATTRIBUTES, memoryStore, workflowRunner } from "./index.ts";

const CANARY = "s3cr3t-CANARY-7d1f";

/** The context manager of a Node service, as the start of `@mark1russell7/otel-ts` registers it. */
function asyncContextManager(): ContextManager {
  const storage = new AsyncLocalStorage<Context>();
  const manager: ContextManager = {
    active: () => storage.getStore() ?? ROOT_CONTEXT,
    with: (active, fn, self, ...args) => storage.run(active, () => fn.apply(self as ThisParameterType<typeof fn>, args)),
    bind: (_active, target) => target,
    enable: () => manager,
    disable: () => manager,
  };
  return manager;
}

/** The processor that copies the ids of the context to each span, as the start of otel-ts does. */
const contextIds: SpanProcessor = { onStart: (span, parent) => void span.setAttributes(contextValues(parent)), onEnd: () => undefined, forceFlush: async () => undefined, shutdown: async () => undefined };

// The processors copy the ids of the context to each span and each log record, as the start of otel-ts does. No metric gets an id.
const capture = captureTelemetry({
  spanProcessors: [contextIds],
  views: [{ instrumentName: "*", attributesProcessors: [createDenyListAttributesProcessor(["request.id"])] }],
  logProcessors: [{ onEmit: (record, active) => void record.setAttributes(contextValues(active)), forceFlush: async () => undefined, shutdown: async () => undefined }],
});
let unregister: () => void;
beforeAll(() => {
  unregister = capture.register();
  context.setGlobalContextManager(asyncContextManager());
});
beforeEach(() => capture.reset());
afterAll(async () => {
  unregister();
  context.disable();
  await capture.shutdown();
});

/** A host: each procedure has a function, and a throw is a failure of the call. */
function host(script: Record<string, (call: ProcedureCall) => unknown>, overrides: Partial<RunnerOptions> = {}) {
  const clock = fakeClock(1_000_000);
  const runner = workflowRunner({
    procedures: Object.fromEntries(Object.keys(script).map((name): [string, RunnerProcedure] => [name, { idempotent: true }])),
    call: async (call) => script[call.procedure.join(".")]?.(call),
    access: ({ from, target }) => (from === target ? { ok: true, why: "self" } : { ok: false, why: "no grant" }),
    redact: (value) => JSON.parse(JSON.stringify(value ?? null).split(CANARY).join("***")) as unknown,
    store: memoryStore(),
    clock,
    wall: () => clock.now(),
    holder: "test",
    ...overrides,
  });
  return { runner, clock };
}

const call = (name: string, inputs: Record<string, unknown> = {}) => ({ type: ["procedure", ...name.split(".")], value: inputs });
const step = (id: string, value: Record<string, unknown>) => ({ type: "step", value: { id, ...value } });
const job = (steps: readonly unknown[], more: Record<string, unknown> = {}) => ({ type: "job", value: { steps, ...more } });
const flow = (jobs: Record<string, unknown>, name = "Build", triggers: readonly unknown[] = [{ type: ["trigger", "manual"], value: {} }]) => ({ type: "workflow", value: { name, workspace: "technical", triggers, jobs } });
const manual = (doc: unknown) => ({ doc, owner: "technical", trigger: { kind: "manual", id: "m-1" }, document: "doc-1" });

const THREE = flow({ build: job([step("fetch", { do: call("a.fetch") }), step("test", { do: call("a.test") })]), ship: job([step("publish", { do: call("a.publish") })], { needs: ["build"] }) });
const answers = { "a.fetch": () => 1, "a.test": () => 2, "a.publish": () => 3 };

type Span = Awaited<ReturnType<typeof capture.spans>>[number];

/** This function gives each span as `parent > name`, in the order of the names. A parent that has no span in the capture is `?`. */
function tree(spans: readonly Span[]): readonly string[] {
  const names = new Map(spans.map((span) => [span.spanContext().spanId, span.name]));
  return spans.map((span) => `${span.parentSpanContext === undefined ? "-" : (names.get(span.parentSpanContext.spanId) ?? "?")} > ${span.name}`).sort();
}
const named = (spans: readonly Span[], name: string): Span => {
  const found = spans.filter((span) => span.name === name);
  expect(found, name).toHaveLength(1);
  return found[0]!;
};
/** The error events of a span: the type, the text and the number of the try. */
const errorsOf = (span: Span) => span.events.map((event) => ({ name: event.name, ...event.attributes }));

describe("the span tree of a run", () => {
  test("a run of three steps has one span for the run, each job and each step, with the right parents", async () => {
    const result = await host(answers).runner.start(manual(THREE));
    const spans = await capture.spans();
    expect(tree(spans)).toEqual([
      "- > workflow.run Build",
      "workflow.job build > workflow.step fetch",
      "workflow.job build > workflow.step test",
      "workflow.job ship > workflow.step publish",
      "workflow.run Build > workflow.job build",
      "workflow.run Build > workflow.job ship",
    ]);
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
    expect(named(spans, "workflow.run Build").attributes).toEqual({
      [A.name]: "Build",
      [A.run]: result.run,
      [A.workspace]: "technical",
      [A.document]: "doc-1",
      [A.trigger]: "manual",
      [A.recordBytes]: expect.any(Number),
      [A.resumed]: false,
      [A.status]: "succeeded",
      [A.result]: "success",
    });
    expect(named(spans, "workflow.job ship").attributes).toEqual({ [A.run]: result.run, [A.job]: "ship", [A.status]: "succeeded", [A.jobResult]: "success" });
    expect(named(spans, "workflow.step test").attributes).toEqual({ [A.run]: result.run, [A.job]: "build", [A.step]: "test", [A.instance]: "build/test", [A.tries]: 1, [A.status]: "succeeded" });
    expect(spans.every((span) => span.status.code === SpanStatusCode.UNSET && span.events.length === 0)).toBe(true);
  });

  test("jobs that run at the same time keep their own steps, also with no context manager", async () => {
    const doc = flow({ one: job([step("a", { do: call("a.fetch") }), step("b", { do: call("a.test") })]), two: job([step("c", { do: call("a.fetch") }), step("d", { do: call("a.test") })]) });
    context.disable();
    try {
      await host(answers).runner.start(manual(doc));
    } finally {
      context.setGlobalContextManager(asyncContextManager());
    }
    expect(tree(await capture.spans())).toEqual([
      "- > workflow.run Build",
      "workflow.job one > workflow.step a",
      "workflow.job one > workflow.step b",
      "workflow.job two > workflow.step c",
      "workflow.job two > workflow.step d",
      "workflow.run Build > workflow.job one",
      "workflow.run Build > workflow.job two",
    ]);
  });

  test("the spans of the host are below their own step when jobs run at the same time", async () => {
    const work = (name: string) => () => trace.getTracer("host").startActiveSpan(name, async (span) => {
      await new Promise((resolve) => setImmediate(resolve));
      span.end();
    });
    const doc = flow({ one: job([step("a", { do: call("a.fetch") })]), two: job([step("b", { do: call("a.test") })]) });
    await host({ "a.fetch": work("fetch"), "a.test": work("test") }).runner.start(manual(doc));
    expect(tree(await capture.spans()).filter((line) => line.startsWith("workflow.step"))).toEqual(["workflow.step a > fetch", "workflow.step b > test"]);
  });

  test("each row of a matrix has its step instance, and each pass of a loop is below its step", async () => {
    let passes = 0;
    const doc = flow({
      rows: job([step("test", { do: call("a.test") })], { matrix: { type: "matrix", value: { axes: { version: { type: "list", value: [20, 22] } } } } }),
      poll: job([step("wait", { do: call("a.poll"), repeat: { passes: 3, until: { type: ["ops", "eq"], value: [{ type: "ref", value: ["names", "pass", "value"] }, 2] } } })]),
    });
    const result = await host({ ...answers, "a.poll": () => ++passes }).runner.start(manual(doc));
    expect(result.status, result.why).toBe("succeeded");
    const spans = await capture.spans();
    const rows = spans.filter((span) => span.name === "workflow.step test").map((span) => span.attributes[A.instance]);
    expect(rows).toHaveLength(2);
    expect(new Set(rows)).toEqual(new Set(result.entries.flatMap((entry) => (entry.type === "step-end" && entry.instance.startsWith("rows[") ? [entry.instance] : []))));
    const loop = spans.filter((span) => span.name === "workflow.step wait");
    const whole = loop.find((span) => span.attributes[A.pass] === undefined);
    const each = loop.filter((span) => span !== whole);
    expect(each.map((span) => [span.attributes[A.pass], span.attributes[A.instance], span.parentSpanContext?.spanId])).toEqual([
      [1, "poll/wait#1", whole?.spanContext().spanId],
      [2, "poll/wait#2", whole?.spanContext().spanId],
    ]);
  });

  test("a skipped step and a skipped job have a span with no error", async () => {
    const doc = flow({ build: job([step("no", { if: false, do: call("a.fetch") })]), ship: job([step("publish", { do: call("a.publish") })], { if: false }) });
    await host(answers).runner.start(manual(doc));
    const spans = await capture.spans();
    expect(named(spans, "workflow.step no").attributes).toMatchObject({ [A.status]: "skipped" });
    expect(named(spans, "workflow.job ship").attributes).toMatchObject({ [A.status]: "skipped", [A.jobResult]: "skip" });
    expect(spans.every((span) => span.status.code === SpanStatusCode.UNSET)).toBe(true);
  });

  test("with no provider, the run gives the same record and no trace field", async () => {
    const traced = await host(answers).runner.start(manual(THREE));
    trace.disable();
    let plain: typeof traced;
    try {
      plain = await host(answers).runner.start(manual(THREE));
    } finally {
      unregister();
      unregister = capture.register();
    }
    const bare = (entries: readonly RunEntry[]) => entries.map((entry) => ({ ...entry, nonce: undefined, traceparent: undefined }));
    expect(bare(plain.entries)).toEqual(bare(traced.entries));
    expect(plain.entries[0]).not.toHaveProperty("traceparent");
    expect(traced.entries[0]).toHaveProperty("traceparent");
  });
});

describe("the errors of a step", () => {
  test("each try that fails is an event on the span of its step, with the redacted text", async () => {
    const doc = flow({ build: job([step("test", { do: call("a.test"), retry: { tries: 2, delay: 0 } })]) });
    const { runner } = host({ "a.test": () => Promise.reject(new Error(`token ${CANARY} is bad`)) });
    expect((await runner.start(manual(doc))).status).toBe("failed");
    const spans = await capture.spans();
    const failed = named(spans, "workflow.step test");
    const text = expect.stringContaining("token *** is bad") as string;
    expect(errorsOf(failed)).toEqual([1, 2].map((attempt) => ({ name: "exception", "exception.type": "#CALL!", "exception.message": text, [A.attempt]: attempt })));
    expect(failed.status).toEqual({ code: SpanStatusCode.ERROR, message: text });
    expect(failed.attributes).toMatchObject({ [A.status]: "failed", [A.error]: "#CALL!", [A.tries]: 2 });
    expect(named(spans, "workflow.job build")).toMatchObject({ attributes: { [A.jobResult]: "failure", [A.error]: "failed" }, status: { code: SpanStatusCode.ERROR }, events: [] });
    expect(named(spans, "workflow.run Build")).toMatchObject({ attributes: { [A.result]: "failure", [A.error]: "failed" }, status: { code: SpanStatusCode.ERROR, message: "A job failed." } });
    expect(JSON.stringify(spans.map((span) => [span.name, span.attributes, span.events, span.status]))).not.toContain(CANARY);
  });

  test("a step that succeeds at its second try keeps the error of the first try, and is no error", async () => {
    let tries = 0;
    const doc = flow({ build: job([step("test", { do: call("a.test"), retry: { tries: 2, delay: 0 } })]) });
    await host({ "a.test": () => (++tries === 1 ? Promise.reject(new Error("busy")) : 2) }).runner.start(manual(doc));
    const span = named(await capture.spans(), "workflow.step test");
    expect(errorsOf(span)).toHaveLength(1);
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
    expect(span.attributes).toMatchObject({ [A.status]: "succeeded", [A.tries]: 2 });
    expect(span.attributes).not.toHaveProperty(A.error);
  });

  test("a refusal, a time limit and a bad condition each give an error on the step", async () => {
    const refused = await host({ "a.fetch": () => 1 }, { procedures: { "a.fetch": { workspaces: { write: ["to"] } } } }).runner.start(manual(flow({ build: job([step("write", { do: call("a.fetch", { to: "other" }) })]) })));
    expect(refused.status).toBe("refused");
    let began: () => void = () => undefined;
    const calling = new Promise<void>((resolve) => {
      began = resolve;
    });
    const { runner, clock } = host({
      "a.test": ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("stopped")));
          began();
        }),
    });
    const late = runner.start(manual(flow({ build: job([step("slow", { do: call("a.test"), timeout: 5 })]) })));
    await calling;
    await clock.advance(5000);
    expect((await late).status).toBe("failed");
    await host(answers).runner.start(manual(flow({ build: job([step("odd", { if: call("a.fetch"), do: call("a.test") })]) })));
    const spans = await capture.spans();
    const facts = ["write", "slow", "odd"].map((id) => {
      const span = named(spans, `workflow.step ${id}`);
      return [errorsOf(span).length, span.attributes[A.error], span.status.code];
    });
    expect(facts).toEqual([
      [1, "refused", SpanStatusCode.ERROR],
      [1, "timed-out", SpanStatusCode.ERROR],
      [1, "PartError", SpanStatusCode.ERROR],
    ]);
  });

  test("an invalid document gives an error on the run, and the run has no job span", async () => {
    await host(answers).runner.start(manual(flow({ build: job([step("a", { do: call("a.fetch") })], { needs: ["missing"] }) })));
    const spans = await capture.spans();
    expect(tree(spans)).toEqual(["- > workflow.run Build"]);
    expect(spans[0]).toMatchObject({ attributes: { [A.status]: "invalid", [A.result]: "error" }, status: { code: SpanStatusCode.ERROR } });
  });
});

describe("one trace across processes and workflows", () => {
  /**
   * A parent workflow whose step starts the child workflow on another runner, as a host does. `reached` runs in the step of the child.
   * Each start has new stores, because a second start with the same trigger id gives the recorded end.
   */
  function family(reached: () => unknown) {
    const doc = flow({ inner: job([step("work", { do: call("b.work") })]) }, "Child", [{ type: ["trigger", "call"], value: {} }]);
    return () => {
      const child = host({ "b.work": reached });
      const parent = host({
        "flow.child": async ({ key, workspace, depth, origin }) => {
          const result = await child.runner.start({ doc, owner: "technical", trigger: { kind: "call", id: key, caller: workspace, depth: depth + 1, origin } });
          if (result.status !== "succeeded") throw new Error(result.why);
          return result.run;
        },
      });
      return parent.runner.start(manual(flow({ outer: job([step("call", { do: call("flow.child") })]) }, "Parent")));
    };
  }

  test("a child run is below the step that called it, and the run is below the span of its caller", async () => {
    const start = family(() => trace.getTracer("host").startActiveSpan("work", (span) => span.end()));
    await trace.getTracer("host").startActiveSpan("request", async (span) => {
      expect((await start()).status).toBe("succeeded");
      span.end();
    });
    const spans = await capture.spans();
    expect(tree(spans)).toEqual([
      "- > request",
      "request > workflow.run Parent",
      "workflow.job inner > workflow.step work",
      "workflow.job outer > workflow.step call",
      "workflow.run Child > workflow.job inner",
      "workflow.run Parent > workflow.job outer",
      "workflow.step call > workflow.run Child",
      "workflow.step work > work",
    ]);
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
  });

  /** A host whose runner starts each called workflow itself, through the port `workflow`. */
  function caller(mode: "call" | "start", store: RunStore = memoryStore(), callTraces?: CallTraces, work: () => unknown = () => 1) {
    const inner = flow({ inner: job([step("work", { do: call("b.work") })]) }, "Child", [{ type: ["trigger", "call"], value: {} }]);
    const { runner } = host({ "b.work": work }, {
      store,
      ...(callTraces === undefined ? {} : { callTraces }),
      procedures: { "b.work": { idempotent: true }, "flow.child": { workflow: true } },
      workflow: () => ({ doc: inner, owner: "technical" }),
    });
    return { runner, doc: flow({ outer: job([step("call", { do: call("flow.child"), mode })]) }, "Parent") };
  }

  test.each(["call", "start"] as const)("with the call trace parent, a run that the runner starts for a step in the mode %s is below that step", async (mode) => {
    const store = memoryStore();
    const { runner, doc } = caller(mode, store, { [mode]: "parent" });
    const result = await runner.start(manual(doc));
    expect(result.status, result.why).toBe("succeeded");
    // In the mode `start`, the called run goes on after the end of its caller.
    const child = result.entries.flatMap((entry) => (entry.type === "child" ? [entry.run] : []))[0]!;
    expect((await runner.resume(child)).status).toBe("succeeded");
    const spans = await capture.spans();
    expect(tree(spans)).toEqual([
      "- > workflow.run Parent",
      "workflow.job inner > workflow.step work",
      "workflow.job outer > workflow.step call",
      "workflow.run Child > workflow.job inner",
      "workflow.run Parent > workflow.job outer",
      "workflow.step call > coeval.workflow.call",
      "workflow.step call > workflow.run Child",
    ]);
    expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1);
    const start = (await store.read(child))[0];
    expect(start).toMatchObject({ type: "start", traceparent: expect.stringContaining(named(spans, "workflow.run Child").spanContext().spanId) as string });
  });

  test("with the call trace parent, the recovery after a stop in the wait for a called run stays in the trace of the caller", async () => {
    const full = memoryStore();
    const first = caller("call", full, { call: "parent" });
    const before = await first.runner.start(manual(first.doc));
    const root = named(await capture.spans(), "workflow.run Parent").spanContext();
    const child = before.entries.flatMap((entry) => (entry.type === "child" ? [entry.run] : []))[0]!;
    await capture.reset();
    // The stop: the caller has its entry `child`, and the called run has only its start.
    const store = await stopped(before.run, before.entries.slice(0, before.entries.findIndex((entry) => entry.type === "child") + 1));
    await store.append(child, 0, (await full.read(child))[0]!);
    const again = caller("call", store, { call: "parent" });
    expect((await again.runner.resume(before.run)).status).toBe("succeeded");
    const spans = await capture.spans();
    const runs = spans.filter((span) => span.name.startsWith("workflow.run")).map((span) => [span.name, span.attributes[A.resumed]]);
    expect(runs.sort()).toEqual([["workflow.run Child", true], ["workflow.run Parent", true]]);
    expect(new Set(spans.map((span) => span.spanContext().traceId))).toEqual(new Set([root.traceId]));
  });

  describe("a junction of a called run", () => {
    /** The tracer provider of the junction tests, with the planned ids, as a registration of otel-ts has them. The spans go to the same capture. */
    const planned = new TracerProvider({ idGenerator: plannedIdGenerator(), spanProcessors: [contextIds, new SimpleSpanProcessor({ exporter: capture.spanExporter })] });
    beforeEach(() => {
      trace.disable();
      trace.setGlobalTracerProvider(planned);
    });
    afterEach(() => {
      unregister();
      unregister = capture.register();
      context.setGlobalContextManager(asyncContextManager());
    });
    /** The links of a span as pairs of the span id and the direction. */
    const linksOf = (span: Span) => span.links.map((link) => [link.context.traceId, link.context.spanId, link.attributes?.["junction.link"]]);
    const childOf = (entries: readonly RunEntry[]) => entries.flatMap((entry) => (entry.type === "child" ? [entry.run] : []))[0]!;

    test.each(["call", "start"] as const)("a run that the runner starts for a step in the mode %s has its own trace, with links in the two directions", async (mode) => {
      const store = memoryStore();
      const { runner, doc } = caller(mode, store);
      const result = await runner.start(manual(doc));
      expect(result.status, result.why).toBe("succeeded");
      const child = childOf(result.entries);
      expect((await runner.resume(child)).status).toBe("succeeded");
      const spans = await capture.spans();
      expect(tree(spans)).toEqual([
        "- > workflow.run Child",
        "- > workflow.run Parent",
        "workflow.job inner > workflow.step work",
        "workflow.job outer > workflow.step call",
        "workflow.run Child > workflow.job inner",
        "workflow.run Parent > workflow.job outer",
        "workflow.step call > coeval.workflow.call",
        "workflow.step call > workflow.launch",
      ]);
      const stub = named(spans, "workflow.launch");
      const root = named(spans, "workflow.run Child");
      expect(stub.kind).toBe(SpanKind.PRODUCER);
      expect(root.kind).toBe(SpanKind.CONSUMER);
      expect(stub.attributes).toEqual({ [A.run]: child, [WORKFLOW_CALL_ATTRIBUTES.mode]: mode, "junction.role": "stub" });
      expect(root.attributes).toMatchObject({ [A.run]: child, [A.trigger]: "call", [A.status]: "succeeded", [A.result]: "success", "junction.role": "root" });
      expect(linksOf(stub)).toEqual([[root.spanContext().traceId, root.spanContext().spanId, "forward"]]);
      expect(linksOf(root)).toEqual([[stub.spanContext().traceId, stub.spanContext().spanId, "back"]]);
      expect(stub.spanContext().traceId).toBe(named(spans, "workflow.run Parent").spanContext().traceId);
      expect(named(spans, "workflow.step work").spanContext().traceId).toBe(root.spanContext().traceId);
      expect(root.spanContext().traceId).not.toBe(stub.spanContext().traceId);
      expect((await store.read(child))[0]).toMatchObject({ type: "start", traceparent: expect.stringContaining(root.spanContext().spanId) as string });
    });

    test("each mode has its own shape", async () => {
      const { runner, doc } = caller("call", memoryStore(), { start: "parent" });
      await runner.start(manual(doc));
      expect(tree(await capture.spans())).toContain("workflow.step call > workflow.launch");
    });

    test("the launch ends before the work of the called run ends", async () => {
      let finish: () => void = () => undefined;
      const working = new Promise<void>((resolve) => (finish = resolve));
      let began: () => void = () => undefined;
      const reached = new Promise<void>((resolve) => (began = resolve));
      const { runner, doc } = caller("call", memoryStore(), undefined, () => {
        began();
        return working;
      });
      const pending = runner.start(manual(doc));
      await reached;
      expect((await capture.spans()).map((span) => span.name)).toEqual(["workflow.launch"]);
      finish();
      expect((await pending).status).toBe("succeeded");
    });

    test("with no context manager, the called run is still the root of its own trace", async () => {
      context.disable();
      const { runner, doc } = caller("call");
      await runner.start(manual(doc));
      const spans = await capture.spans();
      expect(tree(spans)).toContain("- > workflow.run Child");
      expect(linksOf(named(spans, "workflow.run Child"))).toHaveLength(1);
      expect(spans.filter((span) => span.name === "workflow.run Child")).toHaveLength(1);
    });

    test("after a stop in the wait for a called run, each run goes on in its own trace, with no second launch", async () => {
      const full = memoryStore();
      const first = caller("call", full);
      const before = await first.runner.start(manual(first.doc));
      const spansBefore = await capture.spans();
      const child = childOf(before.entries);
      await capture.reset();
      const store = await stopped(before.run, before.entries.slice(0, before.entries.findIndex((entry) => entry.type === "child") + 1));
      await store.append(child, 0, (await full.read(child))[0]!);
      expect((await caller("call", store).runner.resume(before.run)).status).toBe("succeeded");
      const spans = await capture.spans();
      for (const name of ["workflow.run Parent", "workflow.run Child"]) {
        expect(named(spans, name).attributes[A.resumed]).toBe(true);
        expect(named(spans, name).spanContext().traceId, name).toBe(named(spansBefore, name).spanContext().traceId);
      }
      expect(spans.some((span) => span.name === "workflow.launch")).toBe(false);
    });

    test("a called run that the store does not take ends its launch with the error", async () => {
      const store = memoryStore();
      const { runner, doc } = caller("call", { ...store, append: async (run, seq, entry) => {
        if (entry.type === "start" && entry.trigger.kind === "call") throw new Error("the disk is full");
        return store.append(run, seq, entry);
      } });
      expect((await runner.start(manual(doc))).status).toBe("failed");
      const spans = await capture.spans();
      expect(named(spans, "workflow.launch").status.code).toBe(SpanStatusCode.ERROR);
      expect(named(spans, "workflow.run Child").status.code).toBe(SpanStatusCode.ERROR);
    });

    test("with no provider, a called run gives the same record and no trace field", async () => {
      trace.disable();
      const store = memoryStore();
      const { runner, doc } = caller("call", store);
      const result = await runner.start(manual(doc));
      expect(result.status, result.why).toBe("succeeded");
      expect((await store.read(childOf(result.entries)))[0]).not.toHaveProperty("traceparent");
    });

    test.each(["call", "start"] as const)("the propagation gate passes the context of the caller into a called run in the mode %s", async (mode) => {
      let handler: () => Promise<void> = async () => undefined;
      const transport: PropagationTransport = {
        name: `workflow ${mode}`,
        call: async (run) => {
          handler = run;
          const { runner, doc } = caller(mode, memoryStore(), undefined, () => handler());
          const result = await runner.start(manual(doc));
          if (result.status !== "succeeded") throw new Error(result.why);
          await runner.resume(childOf(result.entries));
        },
      };
      const gate = (one: PropagationTransport) =>
        propagationGate({ key: "request.id", capture, flip: false, transports: [one], withValue: (key, value, fn) => withContext({ [key]: value }, fn), readValue: (key) => contextValue(key) });
      // The gate asks for one trace, and a junction gives two. Thus the two faults of the trace are correct, and each other fault is not.
      const twoTraces = ["the span of the handler is not in the trace of the client", "the log record of the handler is not in the trace of the client"];
      const report = await gate(transport);
      expect(report.lines.map((line) => line.faults), formatPropagationReport(report)).toEqual([twoTraces]);
      // A copy that loses the context has more faults, so the gate can find a lost id here too.
      const broken = await gate(losingContext(transport));
      expect(broken.lines[0]!.faults.length).toBeGreaterThan(twoTraces.length);
    });
  });

  test("the propagation gate passes across a workflow call", async () => {
    let handler: () => Promise<void> = async () => undefined;
    const start = family(() => handler());
    let count = 0;
    const reached: (string | undefined)[] = [];
    const report = await propagationGate({
      key: "request.id",
      capture,
      withValue: (key, value, fn) => withContext({ [key]: value }, fn),
      readValue: (key) => contextValue(key),
      transports: [
        {
          name: "workflow call",
          call: async (run) => {
            handler = () => {
              reached.push((trace.getActiveSpan() as Span | undefined)?.name);
              return run();
            };
            count += 1;
            const result = await start();
            if (result.status !== "succeeded") throw new Error(result.why);
          },
        },
      ],
    });
    expect(report.lines.map((line) => line.verdict), formatPropagationReport(report)).toEqual(["pass"]);
    // The gate ran the transport and its broken copy, and each one reached the far side in the step of the child run.
    expect(count).toBe(2);
    expect(reached).toEqual(["workflow.step work", "workflow.step work"]);
  });

  /** This function makes a store with the first entries of a record and no lease: the record of a process that stopped. */
  async function stopped(run: string, entries: readonly RunEntry[]): Promise<RunStore> {
    const store = memoryStore();
    for (const [seq, entry] of entries.filter((one) => one.type !== "lease").entries()) await store.append(run, seq, entry);
    return store;
  }

  test("a resume from each prefix stays in the trace, and only the open steps get a span", async () => {
    const full = await host(answers).runner.start(manual(THREE));
    const first = named(await capture.spans(), "workflow.run Build").spanContext();
    for (let cut = 1; cut < full.entries.length; cut++) {
      await capture.reset();
      const before = full.entries.slice(0, cut);
      const { runner } = host(answers, { store: await stopped(full.run, before) });
      const recovery = await trace.getTracer("host").startActiveSpan("recovery", async (span) => {
        expect((await runner.resume(full.run)).status).toBe("succeeded");
        span.end();
        return span.spanContext();
      });
      const spans = await capture.spans();
      const run = named(spans, "workflow.run Build");
      expect(run.spanContext().traceId).toBe(first.traceId);
      expect(run.parentSpanContext?.spanId).toBe(first.spanId);
      expect(run.links.map((link) => link.context.spanId)).toEqual([recovery.spanId]);
      expect(run.attributes[A.resumed]).toBe(true);
      const ended = before.flatMap((entry) => (entry.type === "step-end" ? [entry.instance] : []));
      const open = spans.flatMap((span) => (span.attributes[A.instance] === undefined ? [] : [String(span.attributes[A.instance])]));
      expect([...ended, ...open].sort(), `cut ${String(cut)}`).toEqual(["build/fetch", "build/test", "ship/publish"]);
    }
  });

  test("a step whose record stops before its end gives its error at the resume", async () => {
    const full = await host({ "a.test": () => Promise.reject(new Error("bad")) }).runner.start(manual(flow({ build: job([step("test", { do: call("a.test") })]) })));
    await capture.reset();
    const before = full.entries.slice(0, full.entries.findIndex((entry) => entry.type === "step-end"));
    const { runner } = host({}, { store: await stopped(full.run, before) });
    expect((await runner.resume(full.run)).status).toBe("failed");
    const span = named(await capture.spans(), "workflow.step test");
    expect(errorsOf(span)).toEqual([{ name: "exception", "exception.type": "failed", "exception.message": "The record ended after the last transition of the step." }]);
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
  });

  test("a record with no trace, or with a bad trace, resumes below the active span", async () => {
    const full = await host(answers).runner.start(manual(THREE));
    for (const traceparent of [undefined, "00-bad", 7]) {
      await capture.reset();
      const start = { ...full.entries[0], traceparent } as unknown as RunEntry;
      const { runner } = host(answers, { store: await stopped(full.run, [start]) });
      await trace.getTracer("host").startActiveSpan("recovery", async (span) => {
        await runner.resume(full.run);
        span.end();
      });
      expect(tree(await capture.spans())).toContain("recovery > workflow.run Build");
    }
  });

  test("a run with its end and a run of another runner give no span", async () => {
    const store = memoryStore();
    const { runner } = host(answers, { store });
    const full = await runner.start(manual(THREE));
    await capture.reset();
    await runner.start(manual(THREE));
    const held = await stopped(full.run, full.entries.slice(0, 1));
    await held.append(full.run, 1, { type: "lease", holder: "other", until: 9_000_000, time: 1_000_000 });
    await expect(host(answers, { store: held }).runner.resume(full.run)).rejects.toThrow(RunHeld);
    expect(await capture.spans()).toEqual([]);
  });

  test("a start that another runner wrote first ends its span with the error", async () => {
    const store = memoryStore();
    const append: RunStore["append"] = (run, seq) => {
      throw new RecordConflict(run, seq, 1);
    };
    await expect(host(answers, { store: { ...store, append } }).runner.start(manual(THREE))).rejects.toThrow(RecordConflict);
    const spans = await capture.spans();
    expect(tree(spans)).toEqual(["- > workflow.run Build"]);
    expect(spans[0]).toMatchObject({ attributes: { [A.error]: "RecordConflict", [A.result]: "error" }, status: { code: SpanStatusCode.ERROR } });
  });
});
