// The reaction kit (L3, D288): an event starts a run, a change of data does not repeat a run, and fresh runs agree.
import { type Context as SpanContext, type ContextManager, ROOT_CONTEXT, SpanStatusCode, context as spanContext, trace } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Effect, type Json, type Perform, type Result, STD_MACHINE, context, fail, ok, schedule } from "./index.ts";
import {
  type ReactionEngine,
  type ReactionEngineFactory,
  type ReactionEvent,
  type ReactionsOptions,
  REACTION_ATTRIBUTES,
  REACTION_DURATION,
  REACTION_FAILURE_EVENT,
  REACTION_REPEATS,
  REACTION_SPAN,
  agreeReactions,
  reactions,
} from "./reactions.ts";

const ref = (...path: Json[]): Json => ({ type: "ref", value: path });
const log = (...parts: Json[]): Json => ({ type: "log", value: parts });

/** This function makes a schedule with one text node and a node that logs it, and the kit with a list of the payloads. */
function setup(options: ReactionsOptions = {}) {
  const payloads: unknown[] = [];
  const perform: Perform = (effect: Effect) => {
    payloads.push(effect.payload);
    return payloads.length;
  };
  const nodes = schedule(STD_MACHINE, { context: context({ caps: ["log"] }) });
  nodes.set("t", { type: "text", value: "one" });
  nodes.set("save", log(ref("world", "t")));
  nodes.set("tell", log(ref("event", "data", "by")));
  const kit = reactions(nodes, { perform, ...options });
  kit.set("save", { on: "saved", run: "save" });
  return { nodes, kit, payloads };
}

const text = (value: string): Json => ({ type: "text", value });
const saved = (id: string): ReactionEvent => ({ kind: "saved", id });

describe("the reaction kit", () => {
  it("[REACT.EVENT] an event starts one run of the document of each reaction to its kind, in order, with the whole event at the root event", async () => {
    const { kit, payloads } = setup();
    kit.set("tell", { on: "saved", run: "tell" });
    kit.set("other", { on: "opened", run: "tell" });
    kit.set("whole", { on: "whole", run: "whole" });
    expect(payloads).toEqual([]);
    const answer = kit.emit({ kind: "saved", data: { by: "a host" } });
    // The part of each run before its first wait happens in the call.
    expect(payloads).toEqual(["one", "a host"]);
    expect(await answer).toEqual([
      { reaction: "save", node: "save", result: ok(1), repeated: false },
      { reaction: "tell", node: "tell", result: ok(2), repeated: false },
    ]);
    // A kind without a reaction starts nothing, and a node that the schedule does not have gives #N/A.
    expect(await kit.emit({ kind: "closed" })).toEqual([]);
    expect(await kit.emit({ kind: "whole" })).toEqual([{ reaction: "whole", node: "whole", result: fail("#N/A", "The schedule has no node whole."), repeated: false }]);
    // Without an id, each call is a new event.
    await kit.emit({ kind: "saved", data: { by: "b" } });
    expect(payloads).toEqual(["one", "a host", "one", "b"]);
    expect(kit.counts).toEqual({ events: 4, runs: 5, repeats: 0 });
  });

  it("[REACT.EVENT] a run reads the kind, the id and the data of its event, and each run of one event has its own effects", async () => {
    const { nodes, kit, payloads } = setup();
    nodes.set("save", log(ref("event")));
    const event = { kind: "saved", id: "e1", data: [1] };
    await kit.emit(event);
    expect(payloads).toEqual([event]);
    // The host code of one call wins over the host code of the kit.
    const other: unknown[] = [];
    expect(await kit.emit({ kind: "saved" }, { perform: (effect) => other.push(effect.payload) })).toMatchObject([{ result: ok(1) }]);
    expect(other).toEqual([{ kind: "saved" }]);
    expect(payloads).toHaveLength(1);
  });

  it("[REACT.DATA] a change of data, an edit, a new machine and a demand start no run, and the next event reads the new data", async () => {
    const { nodes, kit, payloads } = setup();
    await kit.emit(saved("e1"));
    nodes.changeData();
    nodes.changeData(context({ caps: ["log"], names: { x: 1 } }));
    nodes.set("t", text("two"));
    nodes.changeMachine({ ...STD_MACHINE });
    nodes.read("t");
    nodes.read("save");
    await Promise.resolve();
    expect(payloads).toEqual(["one"]);
    await kit.emit(saved("e2"));
    expect(payloads).toEqual(["one", "two"]);
  });

  it("[REACT.ONCE] an event that comes again gives the kept answers, also after a change of data, after a failed run and during the run", async () => {
    const { nodes, kit, payloads } = setup();
    const first = await kit.emit(saved("e1"));
    nodes.set("t", text("two"));
    expect(await kit.emit(saved("e1"))).toEqual(first.map((answer) => ({ ...answer, repeated: true })));
    expect(payloads).toEqual(["one"]);
    // The same id of another kind is another event.
    kit.set("open", { on: "opened", run: "save" });
    await kit.emit({ kind: "opened", id: "e1" });
    expect(payloads).toEqual(["one", "two"]);
    expect(kit.counts).toEqual({ events: 3, runs: 2, repeats: 1 });
    // A failed run is not repeated, because some of its effects can be done.
    nodes.set("save", { type: "seq", value: [log(text("before")), log({ type: "add", value: [text("a")] })] });
    const failed = await kit.emit(saved("e3"));
    expect(failed[0]?.result).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [1, 0], reason: "Part 0 of add is not a number." } });
    expect((await kit.emit(saved("e3")))[0]?.result).toBe(failed[0]?.result);
    expect(payloads).toEqual(["one", "two", "before"]);
  });

  it("[REACT.ONCE] a second call during the run waits for the same run, and an effect that emits its own event starts no second run", async () => {
    let release: (value: unknown) => void = () => undefined;
    const waits: Promise<unknown> = new Promise((resolve) => (release = resolve));
    const inner: Promise<unknown>[] = [];
    let calls = 0;
    const made = setup({
      perform: () => {
        calls += 1;
        inner.push(made.kit.emit(saved("e1")));
        return waits;
      },
    });
    const one = made.kit.emit(saved("e1"));
    const two = made.kit.emit(saved("e1"));
    release("done");
    expect(await one).toMatchObject([{ result: ok("done"), repeated: false }]);
    expect(await two).toMatchObject([{ result: ok("done"), repeated: true }]);
    expect(await Promise.all(inner)).toMatchObject([[{ result: ok("done"), repeated: true }]]);
    expect(calls).toBe(1);
  });

  it("[REACT.EDIT] a new reaction runs for an earlier event only when it comes again, an edit keeps the answers, and remove drops them", async () => {
    const { kit, payloads } = setup();
    await kit.emit(saved("e1"));
    kit.set("tell", { on: "saved", run: "tell" });
    await Promise.resolve();
    expect(payloads).toEqual(["one"]);
    const event = { ...saved("e1"), data: { by: "x" } };
    expect(await kit.emit(event)).toMatchObject([{ reaction: "save", repeated: true }, { reaction: "tell", repeated: false }]);
    expect(payloads).toEqual(["one", "x"]);
    // An edit keeps the answer and the node of the run.
    kit.set("save", { on: "saved", run: "tell" });
    expect(await kit.emit(event)).toMatchObject([{ reaction: "save", node: "save", repeated: true }, { reaction: "tell", repeated: true }]);
    expect(kit.remove("save")).toBe(true);
    expect(kit.remove("save")).toBe(false);
    expect(await kit.emit(event)).toMatchObject([{ reaction: "tell", repeated: true }]);
    kit.set("save", { on: "saved", run: "save" });
    expect(await kit.emit(event)).toMatchObject([{ reaction: "tell", repeated: true }, { reaction: "save", repeated: false }]);
    expect(payloads).toEqual(["one", "x", "one"]);
  });

  it("[REACT.KEEP] forget runs an event again, and with the option keep the kit forgets the oldest event whose runs ended", async () => {
    const { kit, payloads } = setup({ keep: 2 });
    await kit.emit(saved("e1"));
    expect(kit.forget({ kind: "saved", id: "e1" })).toBe(true);
    expect(kit.forget({ kind: "saved", id: "e1" })).toBe(false);
    await kit.emit(saved("e1"));
    expect(payloads).toHaveLength(2);
    // An event without a reaction takes no place.
    await kit.emit({ kind: "closed", id: "e0" });
    expect(kit.forget({ kind: "closed", id: "e0" })).toBe(false);
    await kit.emit(saved("e2"));
    await kit.emit(saved("e1"));
    expect(payloads).toHaveLength(3);
    await kit.emit(saved("e3"));
    expect(kit.forget({ kind: "saved", id: "e1" })).toBe(false);
    expect(kit.forget({ kind: "saved", id: "e2" })).toBe(true);
    // A run in progress keeps its event, also with no place.
    let release: (value: unknown) => void = () => undefined;
    let calls = 0;
    const slow = setup({ keep: 0, perform: () => ((calls += 1), new Promise((resolve) => (release = resolve))) });
    const one = slow.kit.emit(saved("e1"));
    const two = slow.kit.emit(saved("e1"));
    release(1);
    await Promise.all([one, two]);
    expect(calls).toBe(1);
    expect(slow.kit.forget({ kind: "saved", id: "e1" })).toBe(false);
    expect(() => setup({ keep: -1 })).toThrow(RangeError);
  });

  it("[REACT.STOP] a signal stops the runs that its call starts, and the event keeps the answer #ABORT", async () => {
    const stop = new AbortController();
    const { kit } = setup({ perform: () => new Promise(() => undefined) });
    const answer = kit.emit(saved("e1"), { signal: stop.signal });
    stop.abort();
    expect((await answer)[0]?.result).toMatchObject({ ok: false, error: { code: "#ABORT" } });
    expect((await kit.emit(saved("e1")))[0]).toMatchObject({ repeated: true, result: { ok: false, error: { code: "#ABORT" } } });
  });
});

/** This function makes the engine of the kernel for the harness: a schedule with the reaction kit. */
const engine: ReactionEngineFactory = (machine, start) => {
  const nodes = schedule(machine, start);
  const kit = reactions(nodes, { perform: start.perform });
  return { set: nodes.set, remove: nodes.remove, changeData: nodes.changeData, changeMachine: nodes.changeMachine, read: nodes.read, react: kit.set, emit: kit.emit };
};

/** This function makes a wrong engine from the engine of the kernel. */
const wrong = (change: (right: ReactionEngine, seen: Map<string, ReactionEvent>) => Partial<ReactionEngine>): ReactionEngineFactory => (machine, start) => {
  const right = engine(machine, start);
  const seen = new Map<string, ReactionEvent>();
  return { ...right, emit: (event) => (seen.set(event.kind, event), right.emit(event)), ...change(right, seen) };
};

describe("one meaning for the reactions across schedules", () => {
  it("[REACT.AGREES] after random changes, each reaction gives the result and the effects of a fresh run, and an event that comes again does nothing", async () => {
    const outcome = await agreeReactions(engine, { count: 60, steps: 40 });
    expect(outcome.ok ? "" : `${outcome.reason} seed ${outcome.seed} step ${outcome.step} ${JSON.stringify([...outcome.docs])}`).toBe("");
    const { counts } = outcome;
    for (const name of ["events", "fresh", "repeats", "effects", "data", "edits", "machines", "reads"] as const) expect(counts[name], `${name} in ${JSON.stringify(counts)}`).toBeGreaterThan(60);
    expect(counts.unrepeatableRuns).toBeLessThan(counts.fresh / 10);
  }, 60_000);

  it("[REACT.AGREES] the harness finds an engine that repeats a run at a change of data, one that repeats an event, and one that runs with old data", async () => {
    // A run as an effect of a signal library: it starts again after each change of data.
    const effect = wrong((right, seen) => ({
      changeData(next) {
        right.changeData(next);
        // oxlint-disable-next-line typescript/no-floating-promises -- A signal library starts its effects and does not wait for them.
        for (const event of seen.values()) void right.emit({ kind: event.kind, data: event.data });
      },
    }));
    expect(await agreeReactions(effect, { count: 20 })).toMatchObject({ ok: false, event: undefined, reason: "The engine does an effect at a command that is not an event." });
    const twice = wrong((right) => ({ emit: (event) => right.emit({ kind: event.kind, data: event.data }) }));
    expect(await agreeReactions(twice, { count: 20 })).toMatchObject({ ok: false, reason: "The engine does 2 effects that no fresh run does." });
    // The result of a repeated event is the old result, but its effects occur again.
    const old: ReactionEngineFactory = (machine, start) => {
      const right = engine(machine, start);
      const stale = engine(machine, start);
      return { ...right, set: (id, doc) => (right.set(id, doc), stale.set(id, doc)), remove: (id) => (stale.remove(id), right.remove(id)), react: stale.react, emit: stale.emit };
    };
    expect(await agreeReactions(old, { count: 20 })).toMatchObject({ ok: false, reason: "The result of the reaction first is not the result of a fresh run." });
    // The same seed gives the same disagreement.
    const [one, two] = [await agreeReactions(twice, { count: 20 }), await agreeReactions(twice, { count: 20 })];
    expect(one).toEqual(two);
  }, 60_000);
});

/** A context manager for code without a wait. A host gives one that follows the promises. */
function plainContext(): ContextManager {
  let now: SpanContext = ROOT_CONTEXT;
  const manager: ContextManager = {
    active: () => now,
    with(next, run, self, ...args) {
      const before = now;
      now = next;
      try {
        return run.call(self as ThisParameterType<typeof run>, ...args);
      } finally {
        now = before;
      }
    },
    bind: (_context, target) => target,
    enable: () => manager,
    disable: () => manager,
  };
  return manager;
}

describe("the telemetry of a reaction", () => {
  const capture = captureTelemetry();
  let unregister: () => void;
  beforeAll(() => {
    unregister = capture.register();
    spanContext.setGlobalContextManager(plainContext());
  });
  beforeEach(async () => {
    await capture.reset();
  });
  afterAll(async () => {
    unregister();
    spanContext.disable();
    await capture.shutdown();
  });

  it("[REACT.TELEMETRY] each run has one span, one point and, after a failure, one log record, with no name and no value of the host", async () => {
    const { nodes, kit } = setup();
    const event = { kind: "saved", id: "secret-id", data: { by: "secret value" } };
    await kit.emit(event);
    await kit.emit(event);
    nodes.changeData(context());
    await kit.emit({ kind: "saved" });
    const spans = await capture.spans();
    expect(spans.map((span) => ({ name: span.name, attributes: span.attributes, status: span.status.code }))).toEqual([
      { name: REACTION_SPAN, attributes: { [REACTION_ATTRIBUTES.outcome]: "done" }, status: SpanStatusCode.UNSET },
      { name: REACTION_SPAN, attributes: { [REACTION_ATTRIBUTES.outcome]: "error", [REACTION_ATTRIBUTES.error]: "#CAP!" }, status: SpanStatusCode.ERROR },
    ]);
    const points = await capture.metricPoints();
    const attributes = (name: string) => points.filter((point) => point.name === name).map((point) => point.attributes);
    expect(attributes(REACTION_DURATION)).toHaveLength(2);
    expect(attributes(REACTION_REPEATS)).toEqual([{}]);
    const records = await capture.logRecords();
    expect(records.map((record) => record.eventName)).toEqual([REACTION_FAILURE_EVENT]);
    expect(records[0]?.spanContext?.spanId).toBe(spans[1]?.spanContext().spanId);
    expect(JSON.stringify([spans.map((span) => [span.name, span.attributes, span.events]), points, records.map((record) => [record.body, record.attributes])])).not.toMatch(/secret|saved|save\b/);
  });

  it("[REACT.TELEMETRY] the span is active while the run starts, and an exception of the target ends the span and goes to the host", async () => {
    let inside: string | undefined;
    const { kit } = setup({ perform: () => ((inside = trace.getActiveSpan()?.spanContext().spanId), 1) });
    await kit.emit(saved("e1"));
    const target = { run: (): Promise<Result> => Promise.reject(new RangeError("secret")) };
    const broken = reactions(target);
    broken.set("a", { on: "saved", run: "x" });
    await expect(broken.emit(saved("e1"))).rejects.toThrow("secret");
    await expect(broken.emit(saved("e1"))).rejects.toThrow("secret");
    const spans = await capture.spans();
    expect(spans).toHaveLength(2);
    expect(inside).toBe(spans[0]?.spanContext().spanId);
    expect(spans[1]?.attributes).toEqual({ [REACTION_ATTRIBUTES.outcome]: "error", [REACTION_ATTRIBUTES.error]: "RangeError" });
  });
});
