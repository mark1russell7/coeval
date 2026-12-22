// A group of jobs repeats as one unit (D361): the passes, the ends for the jobs after it, the limits, the resume and the graph.
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, test } from "vitest";
import { type ProcedureCall, type RunEntry, type RunStore, type RunnerOptions, WORKFLOW_ATTRIBUTES, doubtsOf, memoryStore, runGraph, workflowRunner } from "./index.ts";
import { passOfKey } from "./job-groups.ts";

const ref = (...path: readonly string[]): unknown => ({ type: "ref", value: ["names", ...path] });
const eq = (a: unknown, b: unknown): unknown => ({ type: ["ops", "eq"], value: [a, b] });
const step = (id: string, value: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "work", id], value }, ...extra } });
const job = (value: Record<string, unknown>): unknown => ({ type: "job", value });
const flow = (jobs: Record<string, unknown>, groups: Record<string, unknown>, extra: Record<string, unknown> = {}): unknown => ({
  type: "workflow",
  value: { name: "Review", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs, groups, ...extra },
});

/** A writer and a critic. The critic accepts the third text, and its notes go to the next pass. */
const REVIEW = (repeat: Record<string, unknown> = {}): unknown =>
  flow(
    {
      ask: job({ steps: [step("ask")] }),
      draft: job({ needs: ["ask"], steps: [step("write", { notes: ref("pass", "carry"), round: ref("pass", "number") })], outputs: { text: ref("steps", "write", "text") } }),
      critic: job({ needs: ["draft"], steps: [step("judge", { text: ref("needs", "draft", "outputs", "text") })], outputs: { ok: ref("steps", "judge", "ok"), notes: ref("steps", "judge", "notes") } }),
      send: job({ needs: ["critic", "draft"], steps: [step("send", { text: ref("needs", "draft", "outputs", "text") })] }),
    },
    { review: { jobs: ["draft", "critic"], repeat: { until: eq(ref("jobs", "critic", "outputs", "ok"), true), carry: ref("jobs", "critic", "outputs", "notes"), ...repeat } } },
    { outputs: { text: ref("jobs", "draft", "outputs", "text") } },
  );

const SCRIPT: Record<string, (inputs: Readonly<Record<string, unknown>>) => unknown> = {
  write: (inputs) => ({ text: `text ${String(inputs["round"])} after ${String(inputs["notes"])}` }),
  judge: (inputs) => ({ ok: String(inputs["text"]).startsWith("text 3"), notes: `notes on ${String(inputs["text"]).slice(0, 6)}` }),
};

function host(overrides: Partial<RunnerOptions> & { readonly at?: number } = {}, script: Record<string, (inputs: Readonly<Record<string, unknown>>, call: ProcedureCall) => unknown> = {}) {
  const { at = 0, ...rest } = overrides;
  const clock = fakeClock(at);
  const calls: string[] = [];
  const store = memoryStore();
  const known = Object.fromEntries(["ask", "write", "judge", "send", "wait"].map((name) => [`work.${name}`, { idempotent: true }]));
  const runner = workflowRunner({
    store,
    clock,
    wall: () => clock.now(),
    holder: "one",
    procedures: known,
    access: () => ({ ok: true, why: "open" }),
    redact: (value) => value,
    call: async (call) => {
      const name = String(call.procedure[1]);
      calls.push(`${name} ${JSON.stringify(call.inputs)}`);
      return (script[name] ?? SCRIPT[name])?.(call.inputs, call) ?? "done";
    },
    ...rest,
  });
  return { runner, clock, calls, store };
}

const start = (doc: unknown): Parameters<ReturnType<typeof workflowRunner>["start"]>[0] => ({ doc, owner: "w", trigger: { kind: "manual", id: "1" } });
const jobEnds = (entries: readonly RunEntry[]): readonly string[] => entries.flatMap((entry) => (entry.type === "job-end" ? [`${entry.instance} ${entry.status}`] : []));

describe("a group of jobs that repeats", () => {
  test("the group repeats until its critic accepts, the notes go to the next pass, and the job after it reads the last pass", async () => {
    const { runner, calls } = host();
    const result = await runner.start(start(REVIEW()));
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((call) => call.split(" ")[0])).toEqual(["ask", "write", "judge", "write", "judge", "write", "judge", "send"]);
    expect(calls[1]).toBe('write {"notes":null,"round":1}');
    expect(calls[3]).toBe('write {"notes":"notes on text 1","round":2}');
    expect(result.outputs).toEqual({ text: "text 3 after notes on text 2" });
    expect(jobEnds(result.entries)).toEqual(["ask", "draft#1", "critic#1", "draft#2", "critic#2", "draft#3", "critic#3", "draft", "critic", "send"].map((id) => `${id} succeeded`));
    expect(result.entries.flatMap((entry) => (entry.type === "pass" ? [[entry.instance, entry.pass, entry.until]] : []))).toEqual([["review", 1, false], ["review", 2, false], ["review", 3, true]]);
  });

  test("a stop at each append gives the same end, the same passes and the same calls after a resume", async () => {
    const whole = await host().runner.start(start(REVIEW()));
    const shape = (entries: readonly RunEntry[]): readonly string[] => entries.flatMap((entry) => (entry.type === "job-end" ? [`${entry.instance} ${entry.status} ${JSON.stringify(entry.outputs)}`] : entry.type === "pass" ? [`pass ${String(entry.pass)} ${JSON.stringify(entry.carry)}`] : []));
    for (let cut = 1; cut < whole.entries.length; cut += 1) {
      const store: RunStore = memoryStore();
      for (const [seq, entry] of whole.entries.slice(0, cut).entries()) await store.append(whole.run, seq, entry);
      const known = whole.entries.slice(0, cut).filter((entry) => entry.type === "effect-end").length;
      const again = host({ store, at: 120_000 });
      const end = await again.runner.resume(whole.run);
      expect(end.status, `cut ${String(cut)}: ${end.why}`).toBe("succeeded");
      expect(shape(end.entries), `cut ${String(cut)}`).toEqual(shape(whole.entries));
      expect(again.calls, `cut ${String(cut)}`).toHaveLength(8 - known);
    }
  });

  test("the group fails after its last pass, each of its jobs fails, and the job after it does not run", async () => {
    const { runner, calls } = host();
    const result = await runner.start(start(REVIEW({ passes: 2 })));
    expect(result.status).toBe("failed");
    expect(jobEnds(result.entries).slice(-3)).toEqual(["draft failed", "critic failed", "send skipped"]);
    expect(JSON.stringify(result.entries)).toContain("The last pass 2 ended, and until is false.");
    expect(calls.some((call) => call.startsWith("send"))).toBe(false);
  });

  test("an answer to a doubt in a pass goes on with the group, and the jobs after it read the last pass", async () => {
    const never = { judge: (inputs: Readonly<Record<string, unknown>>) => (String(inputs["text"]).startsWith("text 2") ? new Promise(() => undefined) : { ok: false, notes: "again" }) };
    const doc = REVIEW({ within: 60 });
    const steps = (doc as { value: { jobs: { critic: { value: { steps: { value: Record<string, unknown> }[] } } } } }).value.jobs.critic.value.steps;
    if (steps[0] !== undefined) steps[0].value["timeout"] = 1;
    const procedures = Object.fromEntries(["ask", "write", "judge", "send"].map((name) => [`work.${name}`, name === "judge" ? {} : { idempotent: true }]));
    const first = host({ procedures }, never);
    const pending = first.runner.start(start(doc));
    for (let i = 0; i < 12; i += 1) await first.clock.advance(1000);
    const doubt = await pending;
    expect(doubt.status, doubt.why).toBe("in-doubt");
    // The draft of the pass 2 ended before the doubt, so the group gave it an end.
    expect(jobEnds(doubt.entries)).toContain("draft succeeded");

    // The answer comes a long time after the limit `within`: the time in doubt does not count.
    const later = host({ procedures, store: first.store, at: 3_600_000 });
    const [open] = doubtsOf(doubt.entries);
    expect(open?.step).toBe("critic#2/judge");
    const result = await later.runner.settle({ run: doubt.run, answers: [{ at: open?.at ?? "", answer: { kind: "happened", outcome: { ok: true, value: { ok: false, notes: "notes of a person" } } } }] });
    expect(result.status, result.why).toBe("succeeded");
    expect(result.outputs).toEqual({ text: "text 3 after notes of a person" });
    expect(later.calls.map((call) => call.split(" ")[0])).toEqual(["write", "judge", "send"]);
    expect(later.calls.at(-1)).toBe('send {"text":"text 3 after notes of a person"}');
    const reopened = result.entries.findIndex((entry) => entry.type === "transition" && entry.machine === "workflow.run" && entry.on === "settle");
    const again = runGraph(result.entries.slice(0, reopened + 1));
    expect(again.nodes.find((node) => node.id === "job:draft")?.status).toBeUndefined();
    expect(runGraph(result.entries).nodes.find((node) => node.id === "job:draft")).toMatchObject({ state: "done", outputs: { text: "text 3 after notes of a person" } });
  });

  test("a job that fails in a pass ends the group", async () => {
    const { runner, calls } = host({}, { judge: () => { throw new Error("The critic is away."); } });
    const result = await runner.start(start(REVIEW()));
    expect(result.status).toBe("failed");
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(result.entries)).toContain("The job critic failed in the pass 1.");
  });

  test("a need of the group that fails skips each job of the group, with no pass", async () => {
    const { runner, calls } = host({}, { ask: () => { throw new Error("No question."); } });
    const result = await runner.start(start(REVIEW()));
    expect(jobEnds(result.entries)).toEqual(["ask failed", "draft skipped", "critic skipped", "send skipped"]);
    expect(calls).toHaveLength(1);
  });

  test("the limit of passes of the run counts the groups and the steps together", async () => {
    const loop = step("wait", {}, { repeat: { until: eq(ref("pass", "number"), 2) } });
    const doc = flow({ a: job({ steps: [loop] }) }, { loop: { jobs: ["a"], repeat: { until: false } } });
    const { runner, calls } = host({ limits: { repeatPasses: 7 } });
    const result = await runner.start(start(doc));
    // Each pass of the group has two passes of the step: three passes for each turn of the group.
    expect(calls).toHaveLength(4);
    expect(result.status).toBe("failed");
    expect(JSON.stringify(result.entries)).toContain("The limit repeatPasses is 7 passes");
  });

  test("the wait of every goes on after a resume, and the time limit within ends the group", async () => {
    const doc = (repeat: Record<string, unknown>): unknown => flow({ a: job({ steps: [step("wait")] }) }, { loop: { jobs: ["a"], repeat: { until: eq(ref("pass", "number"), 3), ...repeat } } });
    const timed = host();
    const pending = timed.runner.start(start(doc({ every: 10 })));
    await timed.clock.advance(9_000);
    expect(timed.calls).toHaveLength(1);
    for (let i = 0; i < 40; i += 1) await timed.clock.advance(1_000);
    expect((await pending).status).toBe("succeeded");
    expect(timed.calls).toHaveLength(3);
    const late = host();
    const ends = late.runner.start(start(doc({ every: 10, within: 15 })));
    for (let i = 0; i < 40; i += 1) await late.clock.advance(1_000);
    expect((await ends).status).toBe("failed");
    expect(late.calls).toHaveLength(2);
    expect(JSON.stringify((await ends).entries)).toContain("The time limit within of the group ended before the pass 3.");
  });

  test("two jobs of a group with no need between them run at the same time in each pass, and a matrix job repeats each row", async () => {
    let open = 0;
    let most = 0;
    const both = async (): Promise<unknown> => {
      open += 1;
      most = Math.max(most, open);
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      open -= 1;
      return "done";
    };
    const matrix = { type: "matrix", value: { axes: { zone: { type: "lit", value: ["a", "b"] } } } };
    const doc = flow({ a: job({ matrix, steps: [step("wait", { zone: ref("matrix", "zone") })] }), b: job({ steps: [step("ask")] }) }, { loop: { jobs: ["a", "b"], repeat: { until: eq(ref("pass", "number"), 2) } } });
    const { runner, calls } = host({}, { wait: both, ask: both });
    const result = await runner.start(start(doc));
    expect(result.status, result.why).toBe("succeeded");
    expect(most).toBe(2);
    expect(calls).toHaveLength(6);
    expect(result.entries.flatMap((entry) => (entry.type === "rows" ? [entry.job] : []))).toEqual(["a#1", "a#2"]);
    expect(runGraph(result.entries).nodes.find((node) => node.id === "job:a")).toMatchObject({ state: "done", rows: 2 });
  });

  test("a group that breaks the rules is invalid, and nothing runs", async () => {
    const doc = flow({ a: job({ steps: [step("ask")] }), b: job({ needs: ["a"], steps: [step("ask")] }), c: job({ needs: ["b"], steps: [step("ask")] }) }, { loop: { jobs: ["a", "c"], repeat: { until: true } } });
    const { runner, calls } = host();
    const result = await runner.start(start(doc));
    expect(result.status).toBe("invalid");
    expect(result.why).toContain("group-cycle");
    expect(calls).toEqual([]);
  });

  test("the graph shows each pass of the group, of its jobs and of their steps, at the end and during the run", async () => {
    const { runner } = host();
    const { entries } = await runner.start(start(REVIEW()));
    const graph = runGraph(entries);
    expect(graph.groups).toMatchObject([{ id: "review", jobs: ["draft", "critic"], state: "done", passes: [{ pass: 1, state: "done", until: false }, { pass: 2, state: "done", until: false }, { pass: 3, state: "done", until: true }] }]);
    const critic = graph.nodes.find((node) => node.id === "job:critic");
    expect(critic).toMatchObject({ state: "done", group: "review", outputs: { ok: true } });
    expect(critic?.passes?.map((pass) => [pass.pass, pass.status, (pass.value as { ok: boolean }).ok])).toEqual([[1, "succeeded", false], [2, "succeeded", false], [3, "succeeded", true]]);
    expect(graph.nodes.find((node) => node.id === "step:draft:0")?.runs.map((run) => [run.instance, run.groupPass])).toEqual([["draft#1/write", 1], ["draft#2/write", 2], ["draft#3/write", 3]]);
    const second = entries.findIndex((entry) => entry.type === "job-end" && entry.instance === "draft#2") + 1;
    const now = runGraph(entries.slice(0, second));
    expect(now.groups).toMatchObject([{ state: "running", passes: [{ pass: 1, state: "done", until: false }, { pass: 2, state: "running" }] }]);
    expect(now.nodes.find((node) => node.id === "job:send")?.state).toBe("waiting");
  });

  test("each pass of a job has its own span with the group and the pass", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      await host().runner.start(start(REVIEW({ passes: 2 })));
      const all = await capture.spans();
      const spans = all.filter((span) => span.attributes[WORKFLOW_ATTRIBUTES.group] !== undefined);
      expect(spans.map((span) => [span.attributes[WORKFLOW_ATTRIBUTES.job], span.attributes[WORKFLOW_ATTRIBUTES.group], span.attributes[WORKFLOW_ATTRIBUTES.groupPass]])).toEqual([["draft", "review", 1], ["critic", "review", 1], ["draft", "review", 2], ["critic", "review", 2]]);
      const run = all.find((span) => span.attributes[WORKFLOW_ATTRIBUTES.trigger] !== undefined);
      expect(JSON.stringify(run?.events)).toContain("The group review failed. The last pass 2 ended, and until is false.");
    } finally {
      unregister();
      await capture.shutdown();
    }
  });

  test("the pass of an instance is the pass of the group, not the pass of a step", () => {
    expect(["draft#2", "draft#2[a1b2]", "draft#2[a1b2]/write", "draft#2/write#3", "draft/write#3", "draft"].map(passOfKey)).toEqual([...Array.from({ length: 4 }, () => ({ job: "draft", pass: 2 })), undefined, undefined]);
  });
});
