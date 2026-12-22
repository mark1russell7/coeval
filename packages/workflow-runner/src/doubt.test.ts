import { fakeClock } from "@mark1russell7/algebra/clock";
import { replay } from "@mark1russell7/algebra/replay";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { describe, expect, test } from "vitest";
import {
  type ProcedureCall,
  type ReconcileAnswer,
  type ReconcileRequest,
  type RunEntry,
  type RunResult,
  type RunStore,
  type RunnerOptions,
  type RunnerProcedure,
  type StartRequest,
  RECONCILE_ANSWERS,
  RECONCILE_ATTRIBUTES,
  RUN_MACHINE,
  STEP_MACHINE,
  WORKFLOW_ATTRIBUTES,
  WORKFLOW_SPANS,
  doubtsOf,
  isOpenRun,
  memoryStore,
  runGraph,
  workflowRunner,
} from "./index.ts";

type Script = Readonly<Record<string, (call: ProcedureCall) => unknown>>;

/** A scripted host. `repo.write` does not remove a second call, and each other procedure does. */
function host(overrides: Partial<RunnerOptions> = {}, script: Script = {}) {
  const calls: ProcedureCall[] = [];
  const clock = fakeClock(1_000_000);
  const procedures: Record<string, RunnerProcedure> = { "git.clone": { idempotent: true }, "pnpm.test": { idempotent: true }, "repo.write": { workspaces: { write: ["repo"] } } };
  const options: RunnerOptions = {
    procedures,
    call: async (call) => {
      calls.push(call);
      const answer = script[call.procedure.join(".")];
      return answer === undefined ? { done: call.procedure.join(".") } : answer(call);
    },
    access: (request) => (request.target === request.from ? { ok: true, why: "self" } : { ok: false, why: "no grant" }),
    redact: (value) => value,
    store: memoryStore(),
    clock,
    wall: () => clock.now(),
    holder: "test",
    ...overrides,
  };
  return { calls, clock, options, runner: workflowRunner(options) };
}

const call = (name: string, inputs: Readonly<Record<string, unknown>> = {}): unknown => ({ type: ["procedure", ...name.split(".")], value: inputs });
const write = call("repo.write", { repo: "technical" });
const step = (id: string, fields: Readonly<Record<string, unknown>>): unknown => ({ type: "step", value: { id, ...fields } });
const job = (steps: readonly unknown[], fields: Readonly<Record<string, unknown>> = {}): unknown => ({ type: "job", value: { ...fields, steps } });

function request(jobs: Readonly<Record<string, unknown>>): StartRequest {
  const doc = { type: "workflow", value: { name: "Doubt", workspace: "technical", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs } };
  return { doc, owner: "technical", trigger: { kind: "manual", id: "m-1" } };
}

/** This function gives a store with the first entries of a record and with no lease: the record of a process that stopped long ago. */
function stopped(run: string, entries: readonly RunEntry[]): RunStore {
  const store = memoryStore();
  entries.filter((entry) => entry.type !== "lease").forEach((entry, seq) => void store.append(run, seq, entry));
  return store;
}

function checkTrace(entries: readonly RunEntry[]): void {
  const of = (machine: string) => entries.flatMap((entry) => (entry.type === "transition" && entry.machine === machine ? [entry] : []));
  expect(replay(RUN_MACHINE, of("workflow.run"))).toEqual([]);
  expect(replay(STEP_MACHINE, of("workflow.step"))).toEqual([]);
}

describe("a resume after the end of a step or a job that did not succeed", () => {
  const down = (): never => {
    throw new Error("The store did not answer.");
  };
  const cases: readonly { readonly status: string; readonly request: StartRequest; readonly overrides?: Partial<RunnerOptions>; readonly script?: Script }[] = [
    { status: "failed", request: request({ a: job([step("s", { do: call("git.clone") })]), b: job([step("t", { do: call("pnpm.test") })], { needs: ["a"] }) }), script: { "git.clone": down } },
    { status: "refused", request: request({ a: job([step("s", { do: call("repo.write", { repo: "other" }) })]), b: job([step("t", { do: call("pnpm.test") })]) }) },
    { status: "in-doubt", request: request({ a: job([step("s", { timeout: 1, do: write })]), b: job([step("t", { do: call("pnpm.test") })], { needs: ["a"] }) }), script: { "repo.write": () => new Promise(() => undefined) } },
  ];

  test.each(cases)("each prefix of a run that ended as $status gives the same status and the same reason", async ({ status, request: given, overrides, script }) => {
    const first = host(overrides, script);
    const pending = first.runner.start(given);
    for (let i = 0; i < 5; i++) await first.clock.advance(1000);
    const full = await pending;
    expect(full.status, full.why).toBe(status);
    // The first answer of the step is in the record from this entry on.
    const known = full.entries.findIndex((entry) => entry.type === "effect-end" || (entry.type === "transition" && entry.to === status));
    for (let cut = known + 1; cut < full.entries.length; cut++) {
      const again = host({ ...overrides, store: stopped(full.run, full.entries.slice(0, cut)) }, script);
      const result = await again.runner.resume(full.run);
      expect(result.status, `cut ${String(cut)}: ${JSON.stringify(full.entries[cut - 1])}`).toBe(status);
      checkTrace(result.entries);
    }
  });
});

/** This function moves the clock in steps of one second until a promise settles, or for the most seconds. */
async function during<T>(clock: { readonly advance: (ms: number) => Promise<unknown> }, pending: Promise<T>, seconds = 120): Promise<T> {
  let done = false;
  const mark = (): void => {
    done = true;
  };
  pending.then(mark, mark);
  for (let i = 0; i < seconds && !done; i++) await clock.advance(1000);
  return pending;
}

const happened = (value: unknown = { written: true }): ReconcileAnswer => ({ kind: "happened", outcome: { ok: true, value } });
const hang = (): Promise<never> => new Promise(() => undefined);
const endsOf = (entries: readonly RunEntry[]) => entries.flatMap((entry) => (entry.type === "effect-end" ? [entry] : []));
const statusOf = (entries: readonly RunEntry[], instance: string): string | undefined => entries.flatMap((entry) => (entry.type === "step-end" && entry.instance === instance ? [entry.status] : [])).at(-1);
const single = (fields: Readonly<Record<string, unknown>> = {}): StartRequest => request({ a: job([step("s", { do: write, ...fields })]) });

/** The record of a run up to the start of its call, with no outcome. */
async function openCall(given: StartRequest): Promise<{ readonly run: string; readonly store: RunStore }> {
  const { runner, clock } = host();
  const full = await during(clock, runner.start(given));
  const open = full.entries.findIndex((entry) => entry.type === "effect-start" && entry.procedure === "repo.write");
  return { run: full.run, store: stopped(full.run, full.entries.slice(0, open + 1)) };
}

/** A port that gives the answers of a list in their order, and then the last answer. A function in the list can throw. */
function port(answers: readonly (ReconcileAnswer | (() => ReconcileAnswer))[]) {
  const asked: ReconcileRequest[] = [];
  const reconcile = (one: ReconcileRequest): ReconcileAnswer => {
    asked.push(one);
    const answer = answers[Math.min(asked.length, answers.length) - 1];
    return typeof answer === "function" ? answer() : (answer ?? { kind: "unknown", why: "" });
  };
  return { asked, reconcile };
}

const broken = (): never => {
  throw new Error("The log is down.");
};

describe("the questions after a resume (D323)", () => {
  test("a throw of the port gets a second question, and the run continues", async () => {
    const { run, store } = await openCall(single());
    const { asked, reconcile } = port([broken, broken, happened()]);
    const { runner, calls, clock } = host({ store, reconcile });
    const result = await during(clock, runner.resume(run));
    expect(result.status, result.why).toBe("succeeded");
    expect(asked).toHaveLength(3);
    expect(calls).toEqual([]);
    checkTrace(result.entries);
  });

  test("a port that always throws gets questions in its limit only", async () => {
    const { run, store } = await openCall(single());
    const { asked, reconcile } = port([broken]);
    const { runner, clock } = host({ store, reconcile, limits: { reconcile: 5000 } });
    const before = clock.now();
    const result = await during(clock, runner.resume(run));
    expect(result.status).toBe("in-doubt");
    expect(result.why).toContain("The reconcile port failed: The log is down.");
    expect(asked).toHaveLength(3);
    expect(clock.now() - before).toBeLessThanOrEqual(5000);
  });

  test("an answer running gets a second question after its wait, also past the limit of one question", async () => {
    const { run, store } = await openCall(single());
    const { asked, reconcile } = port([{ kind: "running", why: "", after: 20_000 }, { kind: "running", why: "", after: 20_000 }, { kind: "running", why: "" }, happened()]);
    const { runner, calls, clock } = host({ store, reconcile });
    const before = clock.now();
    const result = await during(clock, runner.resume(run));
    expect(result.status, result.why).toBe("succeeded");
    expect(asked).toHaveLength(4);
    expect(clock.now() - before).toBeGreaterThan(40_000);
    expect(calls).toEqual([]);
  });

  test("a call that did not happen gets a second call in the same try, with its own address and the same key", async () => {
    const { run, store } = await openCall(single());
    const { reconcile } = port([{ kind: "not-happened", why: "No call has this key.", again: true }]);
    const { runner, calls } = host({ store, reconcile });
    const result = await runner.resume(run);
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((one) => [one.try, one.call])).toEqual([[1, 2]]);
    const starts = result.entries.flatMap((entry) => (entry.type === "effect-start" ? [entry] : []));
    expect(starts.map((entry) => [entry.at, entry.call])).toEqual([["a/s@1/#0", undefined], ["a/s@1/#0~2", 2]]);
    expect(new Set(starts.map((entry) => entry.key)).size).toBe(1);
    expect(endsOf(result.entries)).toMatchObject([{ at: "a/s@1/#0", again: true, outcome: { ok: false, code: "#LOST!" } }, { at: "a/s@1/#0~2", outcome: { ok: true } }]);
    // The graph shows the two calls, and one try.
    expect(runGraph(result.entries).nodes.find((node) => node.kind === "step")?.runs[0]).toMatchObject({ tries: 1, effects: [{ again: true }, { call: 2, outcome: { ok: true } }] });
    checkTrace(result.entries);

    // Each prefix after the second call gives the same value with no more call.
    const second = result.entries.findIndex((entry) => entry.type === "effect-end" && entry.at.endsWith("~2"));
    for (let cut = second + 1; cut < result.entries.length; cut++) {
      const again = host({ store: stopped(run, result.entries.slice(0, cut)), reconcile });
      expect((await again.runner.resume(run)).status, `cut ${String(cut)}`).toBe("succeeded");
      expect(again.calls).toEqual([]);
    }
    // A stop during the second call gives a question about the second call.
    const { asked, reconcile: later } = port([happened()]);
    const stop = result.entries.findIndex((entry) => entry.type === "effect-start" && entry.call === 2);
    const third = host({ store: stopped(run, result.entries.slice(0, stop + 1)), reconcile: later });
    expect((await third.runner.resume(run)).status).toBe("succeeded");
    expect(asked).toMatchObject([{ at: "a/s@1/#0~2", try: 1, call: 2, moment: "resume" }]);
  });

  test("the limit of tries bounds the calls in one try", async () => {
    const { run, store } = await openCall(single());
    const { reconcile } = port([{ kind: "not-happened", why: "", again: true }]);
    const { runner, calls } = host({ store, reconcile, limits: { tries: 1 } });
    const result = await runner.resume(run);
    expect(result.status).toBe("failed");
    expect(calls).toEqual([]);
  });
});

describe("the time limit of a step (D323)", () => {
  test("a call that happened gives its value after the time limit, and the next step runs", async () => {
    const { asked, reconcile } = port([happened({ written: "yes" })]);
    const { runner, calls, clock } = host({ reconcile }, { "repo.write": hang });
    const result = await during(clock, runner.start(request({ a: job([step("s", { timeout: 2, do: write }), step("t", { do: call("pnpm.test") })]) })));
    expect(result.status, result.why).toBe("succeeded");
    expect(asked).toMatchObject([{ moment: "limit", at: "a/s@1/#0", try: 1, call: 1 }]);
    expect(calls.map((one) => one.procedure.join("."))).toEqual(["repo.write", "pnpm.test"]);
    expect(endsOf(result.entries)[0]).toMatchObject({ reconciled: true, outcome: { ok: true, value: { written: "yes" } } });
    checkTrace(result.entries);
  });

  test("a call that failed fails the step, and a call that did not happen gives the time limit and the retry", async () => {
    const failed = host(port([{ kind: "happened", outcome: { ok: false, code: "#CALL!", why: "The write was refused." } }]), { "repo.write": hang });
    const one = await during(failed.clock, failed.runner.start(single({ timeout: 2 })));
    expect([one.status, statusOf(one.entries, "a/s")]).toEqual(["failed", "failed"]);
    // The answer `again` starts no second call after the time limit of the try.
    const { reconcile } = port([{ kind: "not-happened", why: "", again: true }]);
    const lost = host({ reconcile }, { "repo.write": hang });
    const two = await during(lost.clock, lost.runner.start(single({ timeout: 2 })));
    expect([two.status, statusOf(two.entries, "a/s")]).toEqual(["failed", "timed-out"]);
    expect(lost.calls).toHaveLength(1);
    const retried = host({ reconcile }, { "repo.write": (given) => (given.try === 1 ? hang() : { written: true }) });
    const three = await during(retried.clock, retried.runner.start(single({ timeout: 2, retry: { tries: 2, delay: 1 } })));
    expect(three.status, three.why).toBe("succeeded");
    expect(retried.calls.map((given) => given.try)).toEqual([1, 2]);
    for (const result of [one, two, three]) checkTrace(result.entries);
  });

  test("an unknown answer, no answer and an answer running leave the call in doubt after the grace time", async () => {
    const cases: readonly { readonly reconcile: RunnerOptions["reconcile"]; readonly seconds: number }[] = [
      { reconcile: () => ({ kind: "unknown", why: "" }), seconds: 2 },
      { reconcile: () => hang(), seconds: 7 },
      { reconcile: () => ({ kind: "running", why: "" }), seconds: 7 },
      { reconcile: broken, seconds: 7 },
    ];
    for (const { reconcile, seconds } of cases) {
      const { runner, clock } = host({ ...(reconcile === undefined ? {} : { reconcile }) }, { "repo.write": hang });
      const before = clock.now();
      const result = await during(clock, runner.start(single({ timeout: 2, retry: { tries: 3 } })));
      expect(result.status).toBe("in-doubt");
      expect(clock.now() - before).toBeLessThanOrEqual(seconds * 1000);
      expect(endsOf(result.entries)).toEqual([]);
      checkTrace(result.entries);
    }
  });

  test("the call itself can give its outcome in the grace time, and the grace time 0 asks nothing", async () => {
    const slow = (clock: () => ReturnType<typeof fakeClock>) => () => new Promise((resolve) => void clock().after(4000, () => resolve({ written: "late" })));
    let clock = fakeClock();
    const waits = host({ reconcile: () => hang() }, { "repo.write": slow(() => clock) });
    clock = waits.clock;
    const result = await during(clock, waits.runner.start(single({ timeout: 2 })));
    expect(result.status, result.why).toBe("succeeded");
    expect(endsOf(result.entries)).toMatchObject([{ outcome: { ok: true, value: { written: "late" } } }]);
    expect(endsOf(result.entries)[0]).not.toHaveProperty("reconciled");
    const { asked, reconcile } = port([happened()]);
    const none = host({ reconcile, limits: { reconcileGrace: 0 } }, { "repo.write": hang });
    expect((await during(none.clock, none.runner.start(single({ timeout: 2 })))).status).toBe("in-doubt");
    expect(asked).toEqual([]);
  });

  test("an outcome of the call after the answer of the host changes nothing: the first outcome wins", async () => {
    let clock = fakeClock();
    const both = host({ reconcile: () => happened("the host") }, { "repo.write": () => new Promise((resolve) => void clock.after(4000, () => resolve("the call"))), "git.clone": () => new Promise((resolve) => void clock.after(9000, () => resolve("slow"))) });
    clock = both.clock;
    // The job b keeps the run open until after the late outcome.
    const result = await during(clock, both.runner.start(request({ a: job([step("s", { timeout: 2, do: write })]), b: job([step("t", { do: call("git.clone") })]) })));
    expect(result.status, result.why).toBe("succeeded");
    expect(endsOf(result.entries).filter((entry) => entry.at === "a/s@1/#0")).toMatchObject([{ outcome: { ok: true, value: "the host" } }]);
  });

  // The host has a fence: it gives `not-happened` and then refuses the late arrival of that call.
  test("a late call of a host with a fence writes nothing, and the record has one outcome for each call", async () => {
    const written: string[] = [];
    const fenced = new Set<string>();
    const name = (one: { readonly key: string; readonly try: number; readonly call: number }): string => `${one.key} ${String(one.try)} ${String(one.call)}`;
    let clock = fakeClock();
    const late = host({
      reconcile: (one) => {
        fenced.add(name(one));
        return { kind: "not-happened", why: "The fence is closed for this call." };
      },
    }, {
      "repo.write": (one) =>
        new Promise((resolve, reject) => {
          clock.after(one.try === 1 ? 3500 : 500, () => {
            if (fenced.has(name(one))) reject(new Error("The fence refused a late call."));
            else {
              written.push(name(one));
              resolve({ written: true });
            }
          });
        }),
    });
    clock = late.clock;
    const result = await during(clock, late.runner.start(request({ a: job([step("s", { timeout: 2, retry: { tries: 2, delay: 1 }, do: write })]), b: job([step("t", { retry: { tries: 3, delay: 5 }, do: call("git.clone") })]) })));
    await clock.advance(10_000);
    expect(result.status, result.why).toBe("succeeded");
    expect(written).toHaveLength(1);
    const ends = endsOf(result.entries).filter((entry) => entry.at.startsWith("a/"));
    expect(ends.map((entry) => entry.at)).toEqual(["a/s@1/#0", "a/s@2/#0"]);
  });
});

/** A run that ended in doubt at the time limit of its step `a/s`. The step `a/t`, the job `b` and the job `c` wait for the answer. */
async function inDoubt(overrides: Partial<RunnerOptions> = {}, fields: Readonly<Record<string, unknown>> = {}) {
  const jobs = { a: job([step("s", { timeout: 2, do: write, ...fields }), step("t", { do: call("pnpm.test") })]), b: job([step("u", { do: call("git.clone") })], { needs: ["a"] }), c: job([step("v", { do: call("git.clone") })], { needs: ["b"] }) };
  const first = host(overrides, { "repo.write": (given) => (given.try === 1 && given.call === 1 ? hang() : { written: "second" }) });
  const result = await during(first.clock, first.runner.start(request(jobs)));
  expect(result.status, result.why).toBe("in-doubt");
  return { ...first, run: result.run, before: result };
}

describe("a later answer ends the doubt of a run (D323)", () => {
  test("the answer of a person opens the run again, and each job of the run gives its result", async () => {
    const { runner, calls, clock, options, run, before } = await inDoubt();
    const [doubt] = doubtsOf(before.entries);
    expect(doubtsOf(before.entries)).toMatchObject([{ at: "a/s@1/#0", step: "a/s", try: 1, call: 1, procedure: "repo.write", payload: { repo: "technical" } }]);
    await clock.advance(3_600_000);
    const result = await runner.settle({ run, answers: [{ at: doubt?.at ?? "", answer: happened({ written: "seen" }) }], by: "operator-7" });
    expect(result.status, result.why).toBe("succeeded");
    expect(result.doubts).toBeUndefined();
    expect(calls.map((one) => one.procedure.join("."))).toEqual(["repo.write", "pnpm.test", "git.clone", "git.clone"]);
    expect(endsOf(result.entries)[0]).toMatchObject({ reconciled: true, by: "operator-7", outcome: { ok: true, value: { written: "seen" } } });
    expect(["a/s", "a/t", "b/u", "c/v"].map((instance) => statusOf(result.entries, instance))).toEqual(["succeeded", "succeeded", "succeeded", "succeeded"]);
    // The record keeps the first end, and it only grows.
    expect(result.entries.slice(0, before.entries.length)).toEqual(before.entries);
    checkTrace(result.entries);
    const graph = runGraph(result.entries);
    expect(graph.run).toMatchObject({ state: "done", status: "succeeded" });
    expect(graph.nodes.filter((node) => node.kind !== "trigger").map((node) => node.state)).toEqual(graph.nodes.filter((node) => node.kind !== "trigger").map(() => "done"));
    expect(graph.nodes.find((node) => node.runs[0]?.instance === "a/s")?.runs[0]).toMatchObject({ tries: 1, status: "succeeded", effects: [{ by: "operator-7" }] });
    // A resume and a second settle give the new end.
    expect((await runner.resume(run)).status).toBe("succeeded");
    expect((await runner.settle({ run })).status).toBe("succeeded");
    expect(await options.store.open?.()).toEqual([]);
  });

  test("the port answers with no given answer. An unknown answer changes nothing, and the result gives the open calls", async () => {
    const { asked, reconcile } = port([{ kind: "unknown", why: "No log yet." }, { kind: "running", why: "It runs." }, broken, happened()]);
    const { run, before, options } = await inDoubt();
    const { runner, calls } = host({ store: options.store, holder: "other", reconcile });
    for (const why of ["No log yet.", "It runs.", "The log is down."]) {
      const still = await runner.settle({ run });
      expect(still).toMatchObject({ status: "in-doubt", doubts: [{ at: "a/s@1/#0" }] });
      expect(still.doubts?.[0]?.why).toContain(why);
      expect(await options.store.read(run)).toEqual(before.entries);
    }
    const result = await runner.settle({ run });
    expect(result.status, result.why).toBe("succeeded");
    expect(asked).toHaveLength(4);
    expect(asked[0]).toMatchObject({ run, step: "a/s", moment: "settle", try: 1, call: 1, inputs: { repo: "technical" }, workspace: "technical" });
    expect(calls.map((one) => one.procedure.join("."))).toEqual(["pnpm.test", "git.clone", "git.clone"]);
  });

  test("a call that did not happen uses the retry rule, and with again it gets a second call in the same try", async () => {
    const answer = (again: boolean): ReconcileAnswer => ({ kind: "not-happened", why: "", ...(again ? { again } : {}) });
    const none = await inDoubt();
    const failed = await none.runner.settle({ run: none.run, answers: [{ at: "a/s@1/#0", answer: answer(false) }] });
    expect([failed.status, statusOf(failed.entries, "b/u")]).toEqual(["failed", undefined]);
    expect(failed.entries.findLast((entry) => entry.type === "job-end" && entry.instance === "b")).toMatchObject({ status: "skipped" });
    const retry = await inDoubt({}, { retry: { tries: 2, delay: 1 } });
    const retried = await during(retry.clock, retry.runner.settle({ run: retry.run, answers: [{ at: "a/s@1/#0", answer: answer(false) }] }));
    expect(retried.status, retried.why).toBe("succeeded");
    expect(retry.calls.filter((one) => one.procedure[0] === "repo").map((one) => [one.try, one.call])).toEqual([[1, 1], [2, 1]]);
    const second = await inDoubt();
    const called = await second.runner.settle({ run: second.run, answers: [{ at: "a/s@1/#0", answer: answer(true) }] });
    expect(called.status, called.why).toBe("succeeded");
    expect(second.calls.filter((one) => one.procedure[0] === "repo").map((one) => [one.try, one.call])).toEqual([[1, 1], [1, 2]]);
    for (const result of [failed, retried, called]) checkTrace(result.entries);
  });

  test("a stop at each write of a settle keeps the run in doubt or open, and a second settle ends it with no more call of the write", async () => {
    const { run, before } = await inDoubt();
    const answers = [{ at: "a/s@1/#0", answer: happened() }];
    const whole = await host({ store: stopped(run, before.entries) }).runner.settle({ run, answers });
    const marker = whole.entries.findIndex((entry) => entry.type === "transition" && entry.machine === "workflow.run" && entry.on === "settle");
    const from = before.entries.filter((entry) => entry.type !== "lease").length;
    expect(marker).toBeGreaterThan(from);
    for (let cut = from; cut <= marker + 3; cut++) {
      const inner = stopped(run, before.entries);
      const store: RunStore = {
        ...inner,
        append(id, seq, entry) {
          if (seq >= cut) throw new Error("The process stopped.");
          return inner.append(id, seq, entry);
        },
      };
      await expect(host({ store }).runner.settle({ run, answers })).rejects.toThrow("The process stopped.");
      const entries = await inner.read(run);
      expect(entries).toHaveLength(cut);
      expect(isOpenRun(entries), `cut ${String(cut)}`).toBe(cut > marker);
      expect(await inner.open?.()).toEqual(cut > marker ? [run] : []);
      // The other runner starts after the lease of the stopped runner.
      const later = host({ store: inner, holder: "later" });
      await later.clock.advance(120_000);
      const result = await later.runner.settle({ run, answers });
      expect(result.status, `cut ${String(cut)}: ${result.why}`).toBe("succeeded");
      expect(later.calls.some((one) => one.procedure[0] === "repo")).toBe(false);
      expect(endsOf(result.entries).filter((entry) => entry.at === "a/s@1/#0")).toHaveLength(1);
      checkTrace(result.entries);
    }
  });

  test("two settles at the same time give one outcome for the call", async () => {
    const { run, options } = await inDoubt();
    const one = host({ store: options.store, holder: "one" });
    const two = host({ store: options.store, holder: "two" });
    const settled = await Promise.allSettled([
      one.runner.settle({ run, answers: [{ at: "a/s@1/#0", answer: happened("one") }], by: "one" }),
      two.runner.settle({ run, answers: [{ at: "a/s@1/#0", answer: happened("two") }], by: "two" }),
    ]);
    // The runner that did not open the run gets the lease of the other, or the same end.
    const results = settled.flatMap((each): readonly RunResult[] => (each.status === "fulfilled" ? [each.value] : []));
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) expect(result.status).toBe("succeeded");
    const entries = await options.store.read(run);
    expect(endsOf(entries).filter((entry) => entry.at === "a/s@1/#0")).toHaveLength(1);
    expect(one.calls.length + two.calls.length).toBe(3);
    checkTrace(entries);
  });

  test("the time in doubt does not count for the time limit of a job", async () => {
    const { runner, clock, options } = host({}, { "repo.write": hang });
    const first = await during(clock, runner.start(request({ a: job([step("s", { timeout: 2, do: write }), step("t", { do: call("pnpm.test") })], { timeout: 10 }) })));
    expect(first.status).toBe("in-doubt");
    await clock.advance(86_400_000);
    const result = await workflowRunner(options).settle({ run: first.run, answers: [{ at: "a/s@1/#0", answer: happened() }] });
    expect([result.status, statusOf(result.entries, "a/t")], result.why).toEqual(["succeeded", "succeeded"]);
  });

  test("a pass of a repeated step goes on after an answer, and a matrix runs the rows that the doubt cancelled", async () => {
    const repeat = { passes: 3, until: { type: ["ops", "ge"], value: [{ type: "ref", value: ["names", "pass", "number"] }, 2] } };
    const loop = host({}, { "repo.write": (given) => (given.inputs["n"] === 1 ? hang() : { written: true }) });
    const doc = request({ a: job([step("s", { timeout: 2, repeat, do: call("repo.write", { repo: "technical", n: { type: "ref", value: ["names", "pass", "number"] } }) })]) });
    const first = await during(loop.clock, loop.runner.start(doc));
    expect(first.status, first.why).toBe("in-doubt");
    const [doubt] = doubtsOf(first.entries);
    const result = await loop.runner.settle({ run: first.run, answers: [{ at: doubt?.at ?? "", answer: happened() }] });
    expect(result.status, result.why).toBe("succeeded");
    expect(loop.calls.map((one) => one.inputs["n"])).toEqual([1, 2]);
    checkTrace(result.entries);

    const matrix = { type: "matrix", value: { axes: { n: { type: "list", value: [1, 2] } } } };
    const rows = host({}, { "repo.write": (given) => (given.inputs["n"] === 1 ? hang() : { written: true }) });
    const before = await during(rows.clock, rows.runner.start(request({ a: job([step("s", { timeout: 2, do: call("repo.write", { repo: "technical", n: { type: "ref", value: ["names", "matrix", "n"] } }) })], { matrix }) })));
    expect(before.status, before.why).toBe("in-doubt");
    const after = await rows.runner.settle({ run: before.run, answers: [{ at: doubtsOf(before.entries)[0]?.at ?? "", answer: happened() }] });
    expect(after.status, after.why).toBe("succeeded");
    expect(rows.calls.map((one) => one.inputs["n"])).toEqual([1, 2]);
    checkTrace(after.entries);
  });

  test("a workspace with no grant gets no question, and a wrong request changes nothing", async () => {
    const { run, before, options } = await inDoubt();
    const { asked, reconcile } = port([happened()]);
    const refused = await host({ store: options.store, reconcile, access: () => ({ ok: false, why: "The grant ended." }) }).runner.settle({ run });
    expect(refused).toMatchObject({ status: "in-doubt", doubts: [{ at: "a/s@1/#0" }] });
    expect(refused.doubts?.[0]?.why).toContain("The grant ended.");
    expect(asked).toEqual([]);
    const { runner } = host({ store: options.store });
    expect((await runner.settle({ run })).doubts?.[0]?.why).toContain("no reconcile port");
    const wrong = { kind: "happened", outcome: { ok: "yes" } } as unknown as ReconcileAnswer;
    expect((await runner.settle({ run, answers: [{ at: "a/s@1/#0", answer: wrong }] })).doubts?.[0]?.why).toContain("wrong shape");
    await expect(runner.settle({ run, answers: [{ at: "a/s@9/#0", answer: happened() }] })).rejects.toThrow("has no call at the address a/s@9/#0");
    await expect(runner.settle({ run: "none" })).rejects.toThrow("has no record");
    expect(await options.store.read(run)).toEqual(before.entries);
  });

  test("the answers give a span, events and points of a counter, with no text of an answer", async () => {
    const t = captureTelemetry();
    const unregister = t.register();
    try {
      const { reconcile } = port([{ kind: "unknown", why: "CANARY-text" }, happened("CANARY-value")]);
      const { runner, run } = await inDoubt({ reconcile });
      expect((await runner.settle({ run })).status).toBe("succeeded");
      const spans = await t.spans();
      const settle = spans.find((span) => span.name === `${WORKFLOW_SPANS.settle} Doubt`);
      expect(settle?.attributes).toMatchObject({ [WORKFLOW_ATTRIBUTES.run]: run, [WORKFLOW_ATTRIBUTES.doubts]: 1, [WORKFLOW_ATTRIBUTES.status]: "succeeded" });
      expect(settle?.links).toHaveLength(1);
      expect(settle?.events.map((event) => event.attributes)).toEqual([{ [RECONCILE_ATTRIBUTES.answer]: "happened", [RECONCILE_ATTRIBUTES.moment]: "settle" }]);
      const limit = spans.find((span) => span.name === `${WORKFLOW_SPANS.step} s` && span.attributes[WORKFLOW_ATTRIBUTES.status] === "in-doubt");
      expect(limit?.events.map((event) => event.attributes)).toContainEqual({ [RECONCILE_ATTRIBUTES.answer]: "unknown", [RECONCILE_ATTRIBUTES.moment]: "limit" });
      const points = (await t.metricPoints()).filter((point) => point.name === RECONCILE_ANSWERS).map((point) => point.attributes);
      expect(points).toEqual(expect.arrayContaining([
        { [RECONCILE_ATTRIBUTES.answer]: "unknown", [RECONCILE_ATTRIBUTES.moment]: "limit" },
        { [RECONCILE_ATTRIBUTES.answer]: "happened", [RECONCILE_ATTRIBUTES.moment]: "settle" },
      ]));
      expect(JSON.stringify([settle?.events, points])).not.toContain("CANARY");
    } finally {
      unregister();
      await t.shutdown();
    }
  });
});
