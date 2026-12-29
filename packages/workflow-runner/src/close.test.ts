import { fakeClock } from "@mark1russell7/algebra/clock";
import { replay } from "@mark1russell7/algebra/replay";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { describe, expect, test } from "vitest";
import {
  type ProcedureCall,
  type RunEntry,
  type RunStore,
  type RunnerOptions,
  type RunnerProcedure,
  type RunnerWarning,
  type StartRequest,
  LEASE_ATTRIBUTES,
  LEASE_EVENTS,
  RUN_MACHINE,
  RecordConflict,
  RunMoved,
  RunnerClosed,
  STEP_MACHINE,
  WORKFLOW_ATTRIBUTES,
  WORKFLOW_SPANS,
  memoryStore,
  workflowRunner,
} from "./index.ts";

type Script = Readonly<Record<string, (call: ProcedureCall) => unknown>>;
type FakeClock = ReturnType<typeof fakeClock>;

const T0 = 1_000_000;
const HOUR = 3_600_000;

/** A scripted host. `repo.write` does not remove a second call, and `git.clone` does. Each host of one test shares the clock. */
function host(clock: FakeClock, store: RunStore, holder: string, script: Script = {}, overrides: Partial<RunnerOptions> = {}) {
  const calls: ProcedureCall[] = [];
  const procedures: Record<string, RunnerProcedure> = { "git.clone": { idempotent: true }, "repo.write": {}, "flow.run": { workflow: true } };
  const runner = workflowRunner({
    procedures,
    call: async (call) => {
      calls.push(call);
      const answer = script[call.procedure.join(".")];
      return answer === undefined ? { done: call.procedure.join(".") } : answer(call);
    },
    access: (request) => (request.target === request.from ? { ok: true, why: "self" } : { ok: false, why: "no grant" }),
    redact: (value) => value,
    store,
    clock,
    wall: () => clock.now(),
    holder,
    ...overrides,
  });
  return { calls, runner };
}

const doing = (name: string): unknown => ({ type: ["procedure", ...name.split(".")], value: {} });
const step = (id: string, fields: Readonly<Record<string, unknown>>): unknown => ({ type: "step", value: { id, ...fields } });
const job = (...steps: readonly unknown[]): unknown => ({ type: "job", value: { steps } });

function request(jobs: Readonly<Record<string, unknown>>, id = "m-1"): StartRequest {
  const doc = { type: "workflow", value: { name: "Close", workspace: "technical", triggers: [{ type: ["trigger", "manual"], value: {} }, { type: ["trigger", "call"], value: {} }], jobs } };
  return { doc, owner: "technical", trigger: { kind: "manual", id } };
}

/** A call that ends when the test tells it. */
function pending(): { readonly answer: () => Promise<unknown>; finish: (value: unknown) => void } {
  const out = { answer: () => new Promise((resolve) => (out.finish = resolve)), finish: (_: unknown): void => undefined };
  return out;
}

/** This function gives the outcome of a promise, so a rejection is never without a reader. */
const settled = <T>(promise: Promise<T>): Promise<T | Error> => promise.catch((error: unknown) => error as Error);

const readAll = async (store: RunStore, run: string): Promise<readonly RunEntry[]> => store.read(run);
const leasesOf = (entries: readonly RunEntry[]) => entries.flatMap((entry) => (entry.type === "lease" ? [entry] : []));
const flaky = (delay: number): unknown => step("s", { retry: { tries: 2, delay }, do: doing("git.clone") });
const fails = (times: number): Script => ({
  "git.clone": () => {
    if (times-- > 0) throw new Error("flaky");
    return { folder: "/w" };
  },
});

function checkTrace(entries: readonly RunEntry[]): void {
  const of = (machine: string) => entries.flatMap((entry) => (entry.type === "transition" && entry.machine === machine ? [entry] : []));
  expect(replay(RUN_MACHINE, of("workflow.run"))).toEqual([]);
  expect(replay(STEP_MACHINE, of("workflow.step"))).toEqual([]);
}

describe("the close of a runner before a planned restart (D324)", () => {
  test("a close waits for the live call, releases the lease, and the next runner goes on at once with no second call", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const write = pending();
    const a = host(clock, store, "a", { "repo.write": write.answer });
    const asked = request({ build: job(step("write", { do: doing("repo.write") }), step("after", { do: doing("git.clone") })) });
    const run = a.runner.runIdOf(asked);
    const first = settled(a.runner.start(asked));
    await clock.advance(10);
    const closing = a.runner.close();
    await clock.advance(1000);
    // The call is live, thus the lease stays.
    expect(leasesOf(await readAll(store, run))).toHaveLength(1);
    write.finish({ id: 41 });
    await clock.advance(1);
    expect(await closing).toEqual({ released: [run], kept: [] });
    expect(await first).toBeInstanceOf(RunnerClosed);
    const entries = await readAll(store, run);
    expect(entries.at(-1)).toMatchObject({ type: "lease", holder: "a", until: T0 + 1010, time: T0 + 1010 });
    expect(entries.at(-1)).not.toHaveProperty("due");
    expect(entries).toContainEqual(expect.objectContaining({ type: "effect-end", outcome: { ok: true, value: { id: 41 } } }));
    // The second step started no call after the close.
    expect(a.calls.map((call) => call.procedure.join("."))).toEqual(["repo.write"]);
    const b = host(clock, store, "b");
    const report = await b.runner.recover();
    expect(report).toEqual({ resumed: [{ run, status: "succeeded", why: "Each job succeeded or was skipped." }], held: [], waiting: [], failed: [] });
    expect(b.calls.map((call) => [call.procedure.join("."), call.try])).toEqual([["git.clone", 1]]);
    checkTrace(await readAll(store, run));
  });

  test("a call that does not end keeps the lease of its run. An idempotent call gets the abort signal, and its lease goes", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const write = pending();
    const signals: AbortSignal[] = [];
    const a = host(clock, store, "a", {
      "repo.write": write.answer,
      "git.clone": (call) => {
        signals.push(call.signal);
        return new Promise(() => undefined);
      },
    });
    const slow = request({ build: job(step("write", { do: doing("repo.write") })) }, "m-1");
    const safe = request({ build: job(step("clone", { do: doing("git.clone") })) }, "m-2");
    const [slowRun, safeRun] = [a.runner.runIdOf(slow), a.runner.runIdOf(safe)];
    const slowEnd = settled(a.runner.start(slow));
    const safeEnd = settled(a.runner.start(safe));
    await clock.advance(10);
    const closing = a.runner.close({ within: 5000 });
    await clock.advance(4000);
    expect(signals[0]?.aborted).toBe(false);
    await clock.advance(1000);
    expect(await closing).toEqual({ released: [safeRun], kept: [{ run: slowRun, until: T0 + 60_000, calls: ["build/write@1/#0"] }] });
    expect(signals[0]?.aborted).toBe(true);
    expect(await safeEnd).toBeInstanceOf(RunnerClosed);
    // The process still lives: the lease of the kept run is renewed, and it goes at the end of the call.
    await clock.advance(20_000);
    const b = host(clock, store, "b");
    expect((await b.runner.recover()).held).toEqual([{ run: slowRun, holder: "a", until: T0 + 80_000 }]);
    write.finish({ id: 1 });
    expect(await slowEnd).toBeInstanceOf(RunnerClosed);
    expect((await b.runner.recover()).resumed).toMatchObject([{ run: slowRun, status: "succeeded" }]);
    expect(b.calls.map((call) => call.procedure.join("."))).toEqual(["git.clone"]);
  });

  test("a run in a long wait goes to the next recovery at once, and that runner does the rest of the wait", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const a = host(clock, store, "a", fails(1));
    const asked = request({ build: job(flaky(3600)) });
    const run = a.runner.runIdOf(asked);
    const first = settled(a.runner.start(asked));
    await clock.advance(1000);
    expect(leasesOf(await readAll(store, run)).at(-1)).toMatchObject({ due: T0 + HOUR });
    expect(await a.runner.close()).toEqual({ released: [run], kept: [] });
    expect(await first).toBeInstanceOf(RunnerClosed);
    expect(clock.pending).toBe(0);
    const b = host(clock, store, "b", fails(0));
    const next = b.runner.recover();
    await clock.advance(HOUR - 2000);
    expect(b.calls).toEqual([]);
    await clock.advance(2000);
    expect((await next).resumed).toMatchObject([{ run, status: "succeeded" }]);
    expect(b.calls.map((call) => call.try)).toEqual([2]);
  });

  test("a step that the close kept from its call does not time out: the next runner goes on in the same try", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const write = pending();
    const a = host(clock, store, "a", { "repo.write": write.answer }, {
      // The grant check of the second job answers after the close.
      procedures: { "repo.write": {}, "git.clone": { idempotent: true, workspaces: { read: ["from"] } } },
      access: () => new Promise((resolve) => void clock.after(100, () => resolve({ ok: true, why: "late" }))),
    });
    const clone = { type: ["procedure", "git", "clone"], value: { from: "technical" } };
    const asked = request({ one: job(step("write", { do: doing("repo.write") })), two: job(step("clone", { timeout: 1, do: clone })) });
    const run = a.runner.runIdOf(asked);
    const first = settled(a.runner.start(asked));
    await clock.advance(10);
    const closing = a.runner.close();
    await clock.advance(5000);
    write.finish(1);
    await clock.advance(1);
    expect(await closing).toEqual({ released: [run], kept: [] });
    expect(await first).toBeInstanceOf(RunnerClosed);
    const entries = await readAll(store, run);
    expect(entries.filter((entry) => entry.type === "transition" && entry.instance === "two/clone").map((entry) => entry.type === "transition" && entry.to)).toEqual(["running"]);
    const b = host(clock, store, "b");
    expect((await b.runner.recover()).resumed).toMatchObject([{ status: "succeeded" }]);
    expect(b.calls.map((call) => [call.procedure.join("."), call.try])).toEqual([["git.clone", 1]]);
  });

  test("a caller and its called run both go to the next runner", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const child = request({ child: job(flaky(3600)) }).doc;
    const workflow = () => ({ doc: child, owner: "technical" });
    const a = host(clock, store, "a", fails(1), { workflow });
    const asked = request({ parent: job(step("call", { do: doing("flow.run") })) });
    const first = settled(a.runner.start(asked));
    await clock.advance(1000);
    const open = await store.open?.();
    expect(open).toHaveLength(2);
    const report = await a.runner.close();
    expect([...report.released].sort()).toEqual([...(open ?? [])].sort());
    expect(await first).toBeInstanceOf(RunnerClosed);
    const b = host(clock, store, "b", fails(0), { workflow });
    const next = b.runner.recover();
    for (let minutes = 0; minutes < 62; minutes += 1) await clock.advance(60_000);
    expect((await next).resumed.map((one) => one.status)).toEqual(["succeeded", "succeeded"]);
    expect(b.calls).toHaveLength(1);
  });

  test("a closed runner starts no work, writes nothing and gives one report", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const a = host(clock, store, "a");
    const asked = request({ build: job(step("clone", { do: doing("git.clone") })) });
    const closing = a.runner.close();
    expect(a.runner.close({ within: 1 })).toBe(closing);
    await expect(a.runner.start(asked)).rejects.toBeInstanceOf(RunnerClosed);
    await expect(a.runner.resume("r")).rejects.toBeInstanceOf(RunnerClosed);
    await expect(a.runner.recover()).rejects.toBeInstanceOf(RunnerClosed);
    await expect(a.runner.settle({ run: "r" })).rejects.toBeInstanceOf(RunnerClosed);
    expect(await closing).toEqual({ released: [], kept: [] });
    expect(store.runs()).toEqual([]);
    expect(clock.pending).toBe(0);
  });

  test("a close during the start of a run leaves an open record that the next recovery takes at once", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    let letGo: () => void = () => undefined;
    // The first read of the resume hangs until the close.
    let reads = 0;
    const store: RunStore = { ...memory, read: async (run) => {
      reads += 1;
      if (reads === 2) await new Promise<void>((resolve) => (letGo = resolve));
      return memory.read(run);
    } };
    const a = host(clock, store, "a");
    const first = settled(a.runner.start(request({ build: job(step("clone", { do: doing("git.clone") })) })));
    await clock.advance(1);
    const closing = a.runner.close();
    letGo();
    expect(await first).toBeInstanceOf(RunnerClosed);
    expect(await closing).toEqual({ released: [], kept: [] });
    expect(a.calls).toEqual([]);
    expect((await host(clock, memory, "b").runner.recover()).resumed).toMatchObject([{ status: "succeeded" }]);
  });

  test("a store that refuses the release gives the run in kept, and the old lease ends in its time", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    let down = false;
    const store: RunStore = { ...memory, append: (run, seq, entry) => {
      if (down) throw new Error("the store is down");
      return memory.append(run, seq, entry);
    } };
    const write = pending();
    const a = host(clock, store, "a", { "repo.write": write.answer });
    const asked = request({ build: job(step("write", { do: doing("repo.write") }), step("after", { do: doing("git.clone") })) });
    const run = a.runner.runIdOf(asked);
    const first = settled(a.runner.start(asked));
    await clock.advance(10);
    const closing = a.runner.close();
    down = true;
    write.finish(1);
    await clock.advance(1);
    expect(await closing).toEqual({ released: [], kept: [{ run, until: T0 + 60_000, calls: [] }] });
    expect(await first).toBeInstanceOf(Error);
    expect(clock.pending).toBe(0);
  });

  test("a store that does not answer the release does not hold the close", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    let hangs = false;
    const store: RunStore = { ...memory, append: (run, seq, entry) => (hangs ? new Promise<void>(() => undefined) : memory.append(run, seq, entry)) };
    const a = host(clock, store, "a", fails(1));
    const asked = request({ build: job(flaky(3600)) });
    void settled(a.runner.start(asked));
    await clock.advance(1000);
    hangs = true;
    let report: unknown;
    void a.runner.close({ within: 5000 }).then((given) => {
      report = given;
    });
    await clock.advance(5000);
    expect(report).toBeUndefined();
    await clock.advance(20_000);
    expect(report).toMatchObject({ released: [], kept: [{ run: a.runner.runIdOf(asked), calls: [] }] });
  });

  test("a close at each moment of a run gives a record that the next runner ends with the same outcome and no second write", async () => {
    const asked = request({ one: job(step("write", { do: doing("repo.write") }), flaky(120)), two: job(step("clone", { do: doing("git.clone") })) });
    // The runs of the full time have about 130 seconds. The close comes at each append of the full run.
    for (let cut = 1; cut < 40; cut += 1) {
      const clock = fakeClock(T0);
      const memory = memoryStore();
      const box: { closing?: Promise<unknown> } = {};
      let appends = 0;
      const store: RunStore = { ...memory, append: (run, seq, entry) => {
        void memory.append(run, seq, entry);
        appends += 1;
        if (appends === cut) box.closing = a.runner.close();
      } };
      const slow: Script = { "repo.write": () => new Promise((resolve) => void clock.after(50, () => resolve({ id: 1 }))), ...fails(2) };
      const a = host(clock, store, "a", slow);
      const first = settled(a.runner.start(asked));
      for (let i = 0; i < 40; i += 1) await clock.advance(5000);
      await first;
      await box.closing;
      const b = host(clock, memory, "b", slow);
      const next = b.runner.recover();
      for (let i = 0; i < 40; i += 1) await clock.advance(5000);
      const report = await next;
      expect(report.held, `cut ${String(cut)}`).toEqual([]);
      expect(report.failed, `cut ${String(cut)}`).toEqual([]);
      const run = a.runner.runIdOf(asked);
      const entries = await readAll(memory, run);
      expect(entries.filter((entry) => entry.type === "end"), `cut ${String(cut)}`).toHaveLength(1);
      expect([...a.calls, ...b.calls].filter((call) => call.procedure[1] === "write"), `cut ${String(cut)}`).toHaveLength(1);
      checkTrace(entries);
      if (box.closing === undefined) return;
    }
    throw new Error("The cuts did not reach the end of the run.");
  });
});

describe("a recovery that tries again at the end of a lease (D324)", () => {
  test("a held run resumes at the end of its lease, also while another run of the recovery still works", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const dead = host(clock, store, "dead", { "git.clone": () => new Promise(() => undefined) });
    const asked = request({ build: job(step("clone", { do: doing("git.clone") })) });
    const run = dead.runner.runIdOf(asked);
    void dead.runner.start(asked);
    await clock.advance(10);
    // The clock of the dead process stops here: a copy of its record has no more renewals.
    const later = fakeClock(clock.now());
    const copy = memoryStore();
    for (const [seq, entry] of (await readAll(store, run)).entries()) void copy.append(run, seq, entry);
    const once = host(later, copy, "once");
    expect((await once.runner.recover()).held).toEqual([{ run, holder: "dead", until: T0 + 60_000 }]);
    // A second open run with no lease works for a long time in the same recovery.
    const write = pending();
    const long = request({ build: job(step("write", { do: doing("repo.write") })) }, "m-2");
    const longRun = dead.runner.runIdOf(long);
    const start: RunEntry & { type: "start" } = { type: "start", run: longRun, docHash: "h", doc: long.doc, owner: "technical", workspace: "technical", trigger: long.trigger, inputs: {}, time: T0 };
    void copy.append(longRun, 0, start);
    const next = host(later, copy, "next", { "repo.write": write.answer });
    const recovery = next.runner.recover({ within: 120_000 });
    const names = () => next.calls.map((call) => call.procedure.join("."));
    await later.advance(59_989);
    expect(names()).toEqual(["repo.write"]);
    await later.advance(1);
    expect(names()).toEqual(["repo.write", "git.clone"]);
    write.finish(1);
    const report = await recovery;
    expect(report.resumed.map((one) => [one.run, one.status])).toEqual([[run, "succeeded"], [longRun, "succeeded"]]);
    expect([report.held, report.waiting, report.failed]).toEqual([[], [], []]);
    expect(later.pending).toBe(0);
  });

  test("a run in waiting resumes at its time after, and a time after the limit is in the report at once", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const asked = request({ build: job(flaky(600)) });
    const a = host(clock, store, "a", fails(1));
    const run = a.runner.runIdOf(asked);
    void settled(a.runner.start(asked));
    await clock.advance(10);
    const later = fakeClock(clock.now());
    const copy = memoryStore();
    for (const [seq, entry] of (await readAll(store, run)).entries()) void copy.append(run, seq, entry);
    const b = host(later, copy, "b", fails(0));
    expect((await b.runner.recover({ within: 60_000 })).waiting).toEqual([{ run, holder: "a", after: T0 + 660_000 }]);
    const recovery = b.runner.recover({ within: HOUR });
    await later.advance(660_000);
    expect((await recovery).resumed).toMatchObject([{ run, status: "succeeded" }]);
  });

  test("a live runner renews its lease, and the recovery gives the run in held at the end of its time", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const a = host(clock, store, "a", { "git.clone": () => new Promise(() => undefined) });
    const asked = request({ build: job(step("clone", { do: doing("git.clone") })) });
    void a.runner.start(asked);
    await clock.advance(10);
    const b = host(clock, store, "b");
    const recovery = b.runner.recover({ within: 200_000 });
    for (let i = 0; i < 11; i += 1) await clock.advance(20_000);
    const report = await recovery;
    expect(report.held).toMatchObject([{ run: a.runner.runIdOf(asked), holder: "a" }]);
    expect(report.resumed).toEqual([]);
    expect(b.calls).toEqual([]);
  });

  test("a close ends the wait of a recovery, and the report has the run", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const a = host(clock, store, "a", { "git.clone": () => new Promise(() => undefined) });
    void a.runner.start(request({ build: job(step("clone", { do: doing("git.clone") })) }));
    await clock.advance(10);
    const b = host(clock, store, "b");
    const recovery = b.runner.recover({ within: HOUR });
    await clock.advance(10);
    expect(await b.runner.close()).toEqual({ released: [], kept: [] });
    expect((await recovery).held).toHaveLength(1);
  });
});

describe("a run that moved to another runner (D324)", () => {
  test("the first runner learns it before the end of the wait, with the holder and the time of the lease", async () => {
    const clock = fakeClock(T0);
    const store = memoryStore();
    const warnings: RunnerWarning[] = [];
    const a = host(clock, store, "a", fails(1), { warn: (warning) => warnings.push(warning) });
    const asked = request({ build: job(flaky(24 * 3600)) });
    const run = a.runner.runIdOf(asked);
    let moved: Error | undefined;
    const first = settled(a.runner.start(asked)).then((end) => {
      if (end instanceof Error) moved = end;
    });
    await clock.advance(1000);
    const b = host(clock, store, "b", fails(0));
    const second = settled(b.runner.resume(run));
    await clock.advance(1000);
    for (let minutes = 0; minutes < 3; minutes += 1) await clock.advance(60_000);
    await first;
    expect(moved).toBeInstanceOf(RunMoved);
    expect(moved).toBeInstanceOf(RecordConflict);
    expect(moved).toMatchObject({ name: "RunMoved", run, holder: "b", message: `The run ${run} moved to the runner b. It goes on there.` });
    expect(warnings).toEqual([]);
    for (let hours = 0; hours < 25; hours += 1) await clock.advance(HOUR);
    expect(await second).toMatchObject({ status: "succeeded" });
    // The answer of the first runner tells the caller to read the end from the record.
    expect(await a.runner.resume(run)).toMatchObject({ status: "succeeded" });
  });

  test("a wait of a day looks at the record a bounded number of times", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    let reads = 0;
    const store: RunStore = { ...memory, read: (run) => {
      reads += 1;
      return memory.read(run);
    } };
    const a = host(clock, store, "a", fails(1));
    const first = a.runner.start(request({ build: job(flaky(24 * 3600)) }));
    await clock.advance(1000);
    const before = reads;
    for (let minutes = 0; minutes <= 24 * 60; minutes += 1) await clock.advance(60_000);
    expect((await first).status).toBe("succeeded");
    expect(reads - before).toBeGreaterThan(100);
    expect(reads - before).toBeLessThan(150);
    expect(clock.pending).toBe(0);
  });
});

describe("an append with a failed reply (D324)", () => {
  /** A store that writes the entry `at` and then fails to answer. The other appends are normal. */
  function lossy(memory: ReturnType<typeof memoryStore>, at: number): RunStore & { lost: number } {
    let appends = 0;
    const store = { ...memory, lost: 0, append: (run: string, seq: number, entry: RunEntry) => {
      void memory.append(run, seq, entry);
      appends += 1;
      if (appends === at) {
        store.lost += 1;
        throw new Error("The reply did not come.");
      }
    } };
    return store;
  }

  test("each append of a run can lose its reply: the run ends as before, with one call of each step", async () => {
    const asked = request({ build: job(step("write", { do: doing("repo.write") }), flaky(120)) });
    for (let at = 1; ; at += 1) {
      const clock = fakeClock(T0);
      const memory = memoryStore();
      const store = lossy(memory, at);
      const a = host(clock, store, "a", fails(1));
      const first = settled(a.runner.start(asked));
      for (let i = 0; i < 20; i += 1) await clock.advance(20_000);
      const end = await first;
      expect(end, `append ${String(at)}`).toMatchObject({ status: "succeeded" });
      expect(a.calls.map((call) => call.procedure.join(".")), `append ${String(at)}`).toEqual(["repo.write", "git.clone", "git.clone"]);
      const entries = await readAll(memory, a.runner.runIdOf(asked));
      checkTrace(entries);
      expect((end as { entries?: unknown }).entries).toEqual(JSON.parse(JSON.stringify(entries)));
      if (store.lost === 0) {
        expect(at).toBeGreaterThan(15);
        return;
      }
    }
  });

  test("an entry that the store writes after its error goes into the record of the runner, and the next entry follows it", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    let late: RunEntry | undefined;
    const store: RunStore = { ...memory, append: (run, seq, entry) => {
      const renewal = entry.type === "lease" && entry.time > T0;
      if (renewal && late === undefined) {
        // The store takes the renewal later than its error.
        late = entry;
        clock.after(1000, () => void memory.append(run, seq, entry));
        throw new Error("The store did not answer.");
      }
      void memory.append(run, seq, entry);
    } };
    const clone = pending();
    const a = host(clock, store, "a", { "git.clone": clone.answer });
    const asked = request({ build: job(step("clone", { do: doing("git.clone") })) });
    const first = settled(a.runner.start(asked));
    await clock.advance(20_000);
    await clock.advance(2000);
    clone.finish({ folder: "/w" });
    await clock.advance(1);
    const end = await first;
    expect(end).toMatchObject({ status: "succeeded" });
    const entries = await readAll(memory, a.runner.runIdOf(asked));
    expect(late).toBeDefined();
    expect(entries).toContainEqual(late);
    expect((end as { entries?: unknown }).entries).toEqual(entries);
  });

  test("an answer to settle whose reply did not come is not lost", async () => {
    const asked = request({ build: job(step("write", { do: doing("repo.write"), timeout: 1 })) });
    for (let at = 1; ; at += 1) {
      const clock = fakeClock(T0);
      const memory = memoryStore();
      const a = host(clock, memory, "a", { "repo.write": () => new Promise(() => undefined) });
      const first = a.runner.start(asked);
      await clock.advance(1000);
      expect((await first).status).toBe("in-doubt");
      const store = lossy(memory, at);
      const b = host(clock, store, "b");
      const end = await b.runner.settle({ run: a.runner.runIdOf(asked), answers: [{ at: "build/write@1/#0", answer: { kind: "happened", outcome: { ok: true, value: 7 } } }] });
      expect(end.status, `append ${String(at)}`).toBe("succeeded");
      expect(b.calls).toEqual([]);
      if (store.lost === 0) return;
    }
  });

  test("an outcome that lands after its error leaves no call in doubt: settle opens the run with no question", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    let failed = false;
    const store: RunStore = { ...memory, append: (run, seq, entry) => {
      if (entry.type === "effect-end" && !failed) {
        failed = true;
        // The entry lands after the read that follows the error.
        void Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => memory.append(run, seq, entry));
        throw new Error("The store did not answer.");
      }
      return memory.append(run, seq, entry);
    } };
    const a = host(clock, store, "a", { "repo.write": () => ({ id: 41 }) });
    const asked = request({ build: job(step("write", { do: doing("repo.write") }), step("after", { do: doing("git.clone") })) });
    const run = a.runner.runIdOf(asked);
    const first = await a.runner.start(asked);
    expect(first.status).toBe("in-doubt");
    expect(first.entries).toContainEqual(expect.objectContaining({ type: "effect-end", outcome: { ok: true, value: { id: 41 } } }));
    const end = await a.runner.settle({ run });
    expect(end.status, end.why).toBe("succeeded");
    expect(a.calls.map((call) => call.procedure.join("."))).toEqual(["repo.write", "git.clone"]);
    checkTrace(end.entries);
  });

  test("a store that is down and holds no entry gives its error, and the run does not go on", async () => {
    const clock = fakeClock(T0);
    const memory = memoryStore();
    const store: RunStore = { ...memory, append: (run, seq, entry) => {
      if (seq === 3) throw new Error("the store is down");
      return memory.append(run, seq, entry);
    } };
    const a = host(clock, store, "a");
    await expect(a.runner.start(request({ build: job(step("clone", { do: doing("git.clone") })) }))).rejects.toThrow("the store is down");
    expect(a.calls).toEqual([]);
  });
});

describe("the telemetry of the leases", () => {
  test("a close gives a span with its counts, and each event of a lease gives a point and an event on a span", async () => {
    const t = captureTelemetry();
    const unregister = t.register();
    try {
      const clock = fakeClock(T0);
      const store = memoryStore();
      const a = host(clock, store, "a", fails(2));
      const one = request({ build: job(flaky(3600)) }, "m-1");
      const two = request({ build: job(flaky(3600)) }, "m-2");
      const first = settled(a.runner.start(one));
      const second = settled(a.runner.start(two));
      await clock.advance(1000);
      // Another runner takes the first run during its wait.
      const b = host(clock, store, "b", { "git.clone": () => new Promise(() => undefined) });
      void settled(b.runner.resume(a.runner.runIdOf(one)));
      for (let minutes = 0; minutes < 3; minutes += 1) await clock.advance(60_000);
      expect(await first).toBeInstanceOf(RunMoved);
      await a.runner.close();
      await second;
      const spans = await t.spans();
      const close = spans.find((span) => span.name === WORKFLOW_SPANS.close);
      expect(close?.attributes).toMatchObject({ [WORKFLOW_ATTRIBUTES.released]: 1, [WORKFLOW_ATTRIBUTES.kept]: 0 });
      expect(close?.events.map((event) => event.name)).toEqual([LEASE_EVENTS]);
      const points = (await t.metricPoints()).filter((point) => point.name === LEASE_EVENTS).map((point) => point.attributes[LEASE_ATTRIBUTES.event]);
      expect(points).toContain("moved");
      expect(points).toContain("released");
      const moved = spans.find((span) => span.name.startsWith(`${WORKFLOW_SPANS.run} `) && span.attributes[WORKFLOW_ATTRIBUTES.error] === "RunMoved");
      expect(moved?.events.map((event) => event.name)).toContain(LEASE_EVENTS);
      // A close is no error of the run.
      const closed = spans.find((span) => span.name.startsWith(`${WORKFLOW_SPANS.run} `) && span.attributes[WORKFLOW_ATTRIBUTES.run] === a.runner.runIdOf(two));
      expect(closed?.attributes).toMatchObject({ [WORKFLOW_ATTRIBUTES.result]: "cancellation" });
      expect(closed?.attributes).not.toHaveProperty(WORKFLOW_ATTRIBUTES.error);
    } finally {
      unregister();
      await t.shutdown();
    }
  });
});
