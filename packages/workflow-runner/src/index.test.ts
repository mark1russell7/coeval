import { machineProblems } from "@mark1russell7/algebra";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { replay } from "@mark1russell7/algebra/replay";
import { canonicalHash } from "@mark1russell7/rigor-generators";
import { SAMPLE_WORKFLOW } from "@mark1russell7/workflow";
import { describe, expect, test } from "vitest";
import {
  type AccessRequest,
  type ProcedureCall,
  type ReconcileAnswer,
  type ReconcileRequest,
  type RunEntry,
  type RunStore,
  type RunnerOptions,
  type RunnerWarning,
  type RunnerProcedure,
  type StartRequest,
  RUN_MACHINE,
  RunHeld,
  RecordConflict,
  STEP_MACHINE,
  foldRunRecord,
  memoryStore,
  runFold,
  workflowRunner,
} from "./index.ts";
import { runQueue } from "./service.ts";

const CANARY = "s3cr3t-CANARY-7d1f";

/** A scripted host: each procedure gives a fixed answer, and the host counts the calls. */
function host(overrides: Partial<RunnerOptions> = {}, script: Record<string, (call: ProcedureCall) => unknown> = {}) {
  const calls: ProcedureCall[] = [];
  const asked: AccessRequest[] = [];
  const clock = fakeClock(1_000_000);
  const procedures: Record<string, RunnerProcedure> = {
    "git.clone": { idempotent: true },
    "pnpm.test": { idempotent: true },
    "npm.publish": { idempotent: true },
    "repo.write": { workspaces: { write: ["repo"] } },
  };
  const answers: Record<string, (call: ProcedureCall) => unknown> = {
    "git.clone": () => ({ folder: "/work/source" }),
    "pnpm.test": (call) => ({ passed: true, version: call.inputs["version"] }),
    // The host reads the secret and leaks it in its answer: the runner must redact it.
    "npm.publish": (call) => ({ published: "1.0.0", log: `token ${CANARY} used for ${String(call.inputs["tag"])}` }),
    "repo.write": () => ({ written: true }),
    ...script,
  };
  const options: RunnerOptions = {
    procedures,
    call: async (call) => {
      calls.push(call);
      const answer = answers[call.procedure.join(".")];
      if (answer === undefined) throw new Error("no script");
      return answer(call);
    },
    access: (request) => {
      asked.push(request);
      return request.target === request.from ? { ok: true, why: "self" } : { ok: false, why: "no grant" };
    },
    redact: (value) => JSON.parse(JSON.stringify(value ?? null).split(CANARY).join("***")) as unknown,
    store: memoryStore(),
    clock,
    wall: () => clock.now(),
    holder: "test",
    ...overrides,
  };
  return { options, calls, asked, clock, runner: workflowRunner(options) };
}

const manual = (doc: unknown = SAMPLE_WORKFLOW, owner = "technical"): StartRequest => ({ doc, owner, trigger: { kind: "manual", id: "m-1" } });

/**
 * This function copies the entries of a record with no lease entry: the record of a process that stopped, after the end
 * of its lease. A restart then takes the run at once.
 */
function copyRecord(store: RunStore, run: string, entries: readonly RunEntry[]): void {
  entries.filter((e) => e.type !== "lease").forEach((entry, seq) => void store.append(run, seq, entry));
}

function checkTrace(entries: readonly RunEntry[]): void {
  const runs = entries.flatMap((e) => (e.type === "transition" && e.machine === "workflow.run" ? [e] : []));
  const steps = entries.flatMap((e) => (e.type === "transition" && e.machine === "workflow.step" ? [e] : []));
  expect(replay(RUN_MACHINE, runs)).toEqual([]);
  expect(replay(STEP_MACHINE, steps)).toEqual([]);
}

/** A workflow of one job with one step. */
function oneStep(step: Record<string, unknown>, workspace = "technical"): unknown {
  return {
    type: "workflow",
    value: { name: "One", workspace, triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { only: { type: "job", value: { steps: [{ type: "step", value: { id: "s", ...step } }] } } } },
  };
}

describe("the machines", () => {
  test("the run and step machines have no problem", () => {
    expect(machineProblems(RUN_MACHINE)).toEqual([]);
    expect(machineProblems(STEP_MACHINE)).toEqual([]);
  });
});

describe("a run", () => {
  test("the sample runs each matrix row, then the release, and the trace fits the machines", async () => {
    const { runner, calls } = host();
    const result = await runner.start(manual());
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((c) => c.procedure.join("."))).toEqual(["git.clone", "pnpm.test", "git.clone", "pnpm.test", "npm.publish"]);
    expect(calls.filter((c) => c.procedure[1] === "test").map((c) => c.inputs["version"])).toEqual([20, 22]);
    const publish = calls.at(-1);
    expect(publish?.inputs["token"]).toEqual({ secret: "REGISTRY_TOKEN" });
    expect(publish?.inputs["cwd"]).toBe("/work/source");
    expect(publish?.inputs["tag"]).toBe("latest");
    checkTrace(result.entries);
  });

  test("no secret value enters the record", async () => {
    const { runner } = host();
    const result = await runner.start(manual());
    expect(JSON.stringify(result.entries)).not.toContain(CANARY);
    expect(JSON.stringify(result.entries)).toContain("***");
  });

  test("the same event gives the same run, and a second start gives the recorded end with no call", async () => {
    const { runner, calls } = host();
    const first = await runner.start(manual());
    const count = calls.length;
    const second = await runner.start(manual());
    expect(second.run).toBe(first.run);
    expect(second.status).toBe("succeeded");
    expect(calls.length).toBe(count);
  });

  test("a resume from each prefix of the record calls only the effects with no end", async () => {
    const full = await host().runner.start(manual());
    const ends = (entries: readonly RunEntry[]) => entries.filter((e) => e.type === "effect-end").length;
    const total = ends(full.entries);
    for (let cut = 1; cut < full.entries.length; cut++) {
      const store = memoryStore();
      copyRecord(store, full.run, full.entries.slice(0, cut));
      const { runner, calls } = host({ store });
      const resumed = await runner.resume(full.run);
      expect(resumed.status, `cut ${String(cut)}`).toBe("succeeded");
      expect(calls.length, `cut ${String(cut)}`).toBe(total - ends(full.entries.slice(0, cut)));
      checkTrace(resumed.entries);
    }
  });

  test("an open effect of a procedure that does not remove a second call ends the run in doubt, with no call", async () => {
    const doc = oneStep({ do: { type: ["procedure", "repo", "write"], value: { repo: "technical" } } });
    const full = await host().runner.start(manual(doc));
    expect(full.status).toBe("succeeded");
    const open = full.entries.findIndex((e) => e.type === "effect-start");
    const store = memoryStore();
    copyRecord(store, full.run, full.entries.slice(0, open + 1));
    const { runner, calls } = host({ store });
    const resumed = await runner.resume(full.run);
    expect(resumed.status).toBe("in-doubt");
    expect(calls).toEqual([]);
    checkTrace(resumed.entries);
  });
});

describe("the grant check", () => {
  test("a refused grant makes no call and ends the run as refused", async () => {
    const { runner, calls, asked } = host();
    const doc = oneStep({ do: { type: ["procedure", "repo", "write"], value: { repo: "product" } } });
    const result = await runner.start(manual(doc));
    expect(result.status, result.why).toBe("refused");
    expect(calls).toEqual([]);
    expect(asked).toEqual([{ from: "technical", access: "write", target: "product" }]);
    expect(result.entries.find((e) => e.type === "grant")).toMatchObject({ ok: false, target: "product" });
    checkTrace(result.entries);
  });

  test("continue does not mask a refusal", async () => {
    const { runner, calls } = host();
    const doc = oneStep({ continue: true, do: { type: ["procedure", "repo", "write"], value: { repo: "product" } } });
    expect((await runner.start(manual(doc))).status).toBe("refused");
    expect(calls).toEqual([]);
  });

  test("a computed target is asked at the run", async () => {
    const { runner, asked } = host();
    const doc = oneStep({ do: { type: ["procedure", "repo", "write"], value: { repo: { type: "template", value: ["tech", "nical"] } } } });
    expect((await runner.start(manual(doc))).status).toBe("succeeded");
    expect(asked).toEqual([{ from: "technical", access: "write", target: "technical" }]);
  });

  test("an unknown procedure makes no call", async () => {
    const { runner, calls } = host();
    const result = await runner.start(manual(oneStep({ do: { type: ["procedure", "shell", "run"], value: { argv: ["rm"] } } })));
    expect(result.status, result.why).toBe("refused");
    expect(calls).toEqual([]);
  });

  test("the owner of the document decides its workspace", async () => {
    const { runner, calls } = host();
    const result = await runner.start(manual(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }, "product"), "technical"));
    expect(result.status, result.why).toBe("refused");
    expect(calls).toEqual([]);
  });

  test("a call trigger asks whether the caller can write to the owner", async () => {
    const { runner, calls } = host();
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const result = await runner.start({ doc, owner: "technical", trigger: { kind: "call", id: "c-1", caller: "product" } });
    expect(result.status, result.why).toBe("refused");
    expect(calls).toEqual([]);
  });

  test("a condition cannot call a procedure", async () => {
    const { runner, calls } = host();
    const doc = oneStep({ if: { type: ["procedure", "git", "clone"], value: {} }, do: { type: ["procedure", "git", "clone"], value: {} } });
    const result = await runner.start(manual(doc));
    expect(result.status).not.toBe("succeeded");
    expect(calls).toEqual([]);
  });
});

/**
 * The feed of a join workspace (W23). The join `a-b` reads `a` and writes `b`, and it has no other grant. An idea that is
 * ready in `a` starts the feed: one step copies it into the join, and one step sends a notice to `b`.
 */
describe("the feed of a join workspace", () => {
  const JOIN: Record<string, readonly ["read" | "write", string][]> = { "a-b": [["read", "a"], ["write", "b"]] };
  const joinAccess = (request: AccessRequest) =>
    request.target === request.from || (JOIN[request.from] ?? []).some(([access, target]) => access === request.access && target === request.target)
      ? { ok: true, why: "grant" }
      : { ok: false, why: "no grant" };
  const procedures: Record<string, RunnerProcedure> = {
    "record.copy": { workspaces: { read: ["from"], write: ["to"] } },
    "notice.send": { workspaces: { write: ["to"] } },
  };
  const script = { "record.copy": () => ({ copied: true }), "notice.send": () => ({ sent: true }) };
  const idea = { type: "ref", value: ["event", "data", "id"] };

  function feed(copyTo = "a-b", noticeTo = "b", from = "a"): unknown {
    const steps = [
      { type: "step", value: { id: "copy", do: { type: ["procedure", "record", "copy"], value: { from, to: copyTo, id: idea } } } },
      { type: "step", value: { id: "notice", do: { type: ["procedure", "notice", "send"], value: { to: noticeTo, about: idea } } } },
    ];
    return {
      type: "workflow",
      value: { name: "Feed", workspace: "a-b", triggers: [{ type: ["trigger", "feed"], value: { from, collection: "ideas" } }], jobs: { only: { type: "job", value: { steps } } } },
    };
  }
  const ready = (doc: unknown, from = "a", id = "idea-7"): StartRequest => ({ doc, owner: "a-b", trigger: { kind: "feed", id, from, data: { id } } });

  test("a ready idea gives one copy in the join and one notice, and the same event gives no second copy", async () => {
    const { runner, calls } = host({ procedures, access: joinAccess }, script);
    const first = await runner.start(ready(feed()));
    expect(first.status, first.why).toBe("succeeded");
    expect(calls.map((call) => [call.procedure.join("."), call.inputs["id"] ?? call.inputs["about"], call.workspace])).toEqual([
      ["record.copy", "idea-7", "a-b"],
      ["notice.send", "idea-7", "a-b"],
    ]);
    checkTrace(first.entries);
    const again = await runner.start(ready(feed()));
    expect(again.run).toBe(first.run);
    expect(calls).toHaveLength(2);
  });

  test("the join cannot read b, write a or read a workspace that it does not join", async () => {
    const cases: readonly (readonly [unknown, string, readonly string[]])[] = [
      // The notice to a is a write in a: the copy runs, then the run stops before the notice.
      [feed("a-b", "a"), "a", ["record.copy"]],
      [feed("a"), "a", []],
      [feed("a-b", "b", "b"), "b", []],
      [feed("a-b", "b", "c"), "c", []],
    ];
    for (const [doc, from, made] of cases) {
      const { runner, calls } = host({ procedures, access: joinAccess }, script);
      const result = await runner.start(ready(doc, from));
      expect(result.status, result.why).toBe("refused");
      expect(calls.map((call) => call.procedure.join("."))).toEqual(made);
    }
  });

  test("a second workspace that holds the same document gets its own run", async () => {
    const { runner } = host({ procedures, access: joinAccess }, script);
    const a = await runner.start(ready(feed()));
    const other = await runner.start({ ...ready(feed()), owner: "c" });
    expect(other.status).toBe("refused");
    expect(other.run).not.toBe(a.run);
  });
});

describe("a nested workspace input", () => {
  const procedures: Record<string, RunnerProcedure> = { "repo.sync": { workspaces: { write: ["/target/workspace", "/targets/*/workspace"] } } };
  const script = { "repo.sync": () => ({ synced: true }) };
  const sync = (value: unknown) => oneStep({ do: { type: ["procedure", "repo", "sync"], value } });

  test("the runner asks each nested target, and runs the call when each one has a grant", async () => {
    const { runner, calls, asked } = host({ procedures }, script);
    const result = await runner.start(manual(sync({ target: { workspace: "technical" }, targets: [{ workspace: "technical" }] })));
    expect(result.status, result.why).toBe("succeeded");
    expect(asked.map((request) => [request.access, request.target])).toEqual([
      ["write", "technical"],
      ["write", "technical"],
    ]);
    expect(calls).toHaveLength(1);
  });

  test("a nested target with no grant, or with no value, stops the call", async () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [{ target: { workspace: "product" }, targets: [] }, "the input target.workspace"],
      [{ target: { workspace: "technical" }, targets: [{ workspace: "technical" }, { workspace: "product" }] }, "the input targets.1.workspace"],
      [{ targets: [] }, "the input target"],
    ];
    for (const [value, where] of cases) {
      const { runner, calls } = host({ procedures }, script);
      const result = await runner.start(manual(sync(value)));
      expect(result.status).toBe("refused");
      expect(result.why).toContain(where);
      expect(calls).toEqual([]);
    }
  });

  test("a null nested input asks the grant of its default workspace", async () => {
    const defaults = { "/target/workspace": "caller", "/targets/*/workspace": { workspace: "product" } } as const;
    const withDefaults: Record<string, RunnerProcedure> = { "repo.sync": { workspaces: { write: ["/target/workspace", "/targets/*/workspace"], defaults } } };
    const ok = host({ procedures: withDefaults }, script);
    const result = await ok.runner.start(manual(sync({ target: null, targets: [] })));
    expect(result.status, result.why).toBe("succeeded");
    expect(ok.asked.map((request) => [request.access, request.target])).toEqual([["write", "technical"]]);
    const refused = host({ procedures: withDefaults }, script);
    const other = await refused.runner.start(manual(sync({ target: null, targets: [null] })));
    expect(other.status).toBe("refused");
    expect(other.why).toContain("the default of the input targets.0.workspace");
    expect(refused.calls).toEqual([]);
    // Without a default, the same null input stops the call.
    const plain = host({ procedures }, script);
    expect((await plain.runner.start(manual(sync({ target: null, targets: [] })))).status).toBe("refused");
  });
});

describe("the input schema of a procedure (D251)", () => {
  const input = { type: "object", properties: { count: { type: "integer", minimum: 1 }, label: { type: "string" } }, required: ["count"] };
  const procedures: Record<string, RunnerProcedure> = { "item.count": { idempotent: true, input } };
  const script = { "item.count": () => ({ counted: true }) };
  function counting(value: unknown): unknown {
    const doc = oneStep({ do: { type: ["procedure", "item", "count"], value } }) as { value: Record<string, unknown> };
    doc.value["inputs"] = { size: { type: "integer", default: 1 } };
    return doc;
  }
  const size = { type: "ref", value: ["names", "inputs", "size"] };

  test("a computed value that fits the schema runs the call", async () => {
    const { runner, calls } = host({ procedures }, script);
    const result = await runner.start({ ...manual(counting({ count: size })), inputs: { size: 3 } });
    expect(result.status, result.why).toBe("succeeded");
    expect(calls).toHaveLength(1);
  });

  test("a computed value that does not fit the schema stops the step with #INPUT! and makes no call", async () => {
    const { runner, calls } = host({ procedures }, script);
    const result = await runner.start({ ...manual(counting({ count: size, label: "x" })), inputs: { size: 0 } });
    expect(result.status).toBe("failed");
    expect(calls).toEqual([]);
    const end = result.entries.find((entry) => entry.type === "effect-end");
    expect(end).toMatchObject({ outcome: { ok: false, code: "#INPUT!" } });
    expect(JSON.stringify(end)).toContain("count");
    expect(JSON.stringify(end)).toContain("minimum");
  });

  test("a literal value that does not fit the schema makes the run invalid before a call", async () => {
    const { runner, calls } = host({ procedures }, script);
    const result = await runner.start(manual(counting({ count: "three" })));
    expect(result.status).toBe("invalid");
    expect(result.why).toContain("count");
    expect(calls).toEqual([]);
  });

  test("a procedure with no input schema gets no check of its values", async () => {
    const { runner, calls } = host({ procedures: { "item.count": { idempotent: true } } }, script);
    const result = await runner.start({ ...manual(counting({ count: size })), inputs: { size: 0 } });
    expect(result.status, result.why).toBe("succeeded");
    expect(calls).toHaveLength(1);
  });
});

describe("the limits", () => {
  test("a step with no id makes the run invalid", async () => {
    const { runner, calls } = host();
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }) as { value: { jobs: { only: { value: { steps: { value: Record<string, unknown> }[] } } } } };
    delete doc.value.jobs.only.value.steps[0]?.value["id"];
    const result = await runner.start(manual(doc));
    expect(result.status).toBe("invalid");
    expect(result.why).toContain("has no id");
    expect(calls).toEqual([]);
  });

  test("a retry with no tries makes the run invalid", async () => {
    const { runner } = host();
    const result = await runner.start(manual(oneStep({ retry: { delay: 1 }, do: { type: ["procedure", "git", "clone"], value: {} } })));
    expect(result.status).toBe("invalid");
    expect(result.why).toContain("needs tries");
  });

  test("a retry waits on the clock and records its due time", async () => {
    let failures = 2;
    const { runner, calls, clock } = host({}, {
      "git.clone": () => {
        if (failures-- > 0) throw new Error(`flaky ${CANARY}`);
        return { folder: "/w" };
      },
    });
    const pending = runner.start(manual(oneStep({ retry: { tries: 3, delay: 1 }, do: { type: ["procedure", "git", "clone"], value: {} } })));
    for (let i = 0; i < 20; i++) await clock.advance(1000);
    const result = await pending;
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((c) => c.try)).toEqual([1, 2, 3]);
    expect(new Set(calls.map((c) => c.key)).size).toBe(1);
    expect(result.entries.filter((e) => e.type === "transition" && e.on === "retry").every((e) => e.type === "transition" && typeof e.due === "number")).toBe(true);
    expect(JSON.stringify(result.entries)).not.toContain(CANARY);
    checkTrace(result.entries);
  });
});

describe("the time limits", () => {
  const hang = (call: ProcedureCall): Promise<unknown> =>
    new Promise((_resolve, reject) => {
      call.signal.addEventListener("abort", () => {
        reject(new Error("aborted"));
      });
    });

  async function timed(doc: unknown, script: Record<string, (call: ProcedureCall) => unknown>) {
    const { runner, calls, clock } = host({}, script);
    const pending = runner.start(manual(doc));
    for (let i = 0; i < 10; i++) await clock.advance(1000);
    return { result: await pending, calls };
  }

  test("a time limit on an effect that a second call repeats ends the run in doubt", async () => {
    const { result } = await timed(oneStep({ timeout: 2, do: { type: ["procedure", "repo", "write"], value: { repo: "technical" } } }), { "repo.write": hang });
    expect(result.status, result.why).toBe("in-doubt");
    checkTrace(result.entries);
  });

  test("a time limit on an idempotent effect ends the step as timed out", async () => {
    const { result } = await timed(oneStep({ timeout: 2, do: { type: ["procedure", "git", "clone"], value: {} } }), { "git.clone": hang });
    expect(result.status, result.why).toBe("failed");
    expect(result.entries.find((e) => e.type === "step-end")).toMatchObject({ status: "timed-out" });
    checkTrace(result.entries);
  });

  test("the time limit of a job ends its steps", async () => {
    const doc = {
      type: "workflow",
      value: {
        name: "Test",
        workspace: "technical",
        triggers: [{ type: ["trigger", "manual"], value: {} }],
        jobs: {
          only: {
            type: "job",
            value: {
              timeout: 3,
              steps: [
                { type: "step", value: { id: "a", do: { type: ["procedure", "git", "clone"], value: {} } } },
                { type: "step", value: { id: "b", do: { type: ["procedure", "pnpm", "test"], value: {} } } },
              ],
            },
          },
        },
      },
    };
    const { result, calls } = await timed(doc, { "git.clone": hang });
    expect(result.status, result.why).toBe("failed");
    expect(calls.map((c) => c.procedure.join("."))).toEqual(["git.clone"]);
    checkTrace(result.entries);
  });

  // A time limit counts from the recorded start, not from the start of the process: a resume gives no new full limit.
  test.each([
    { name: "a job", matrix: undefined },
    { name: "a job with a matrix", matrix: { type: "matrix", value: { axes: { version: { type: "list", value: [20] } } } } },
  ])("the time limit of $name counts from its recorded start across a resume", async ({ matrix }) => {
    const steps = [
      { type: "step", value: { id: "a", do: { type: ["procedure", "git", "clone"], value: {} } } },
      { type: "step", value: { id: "b", do: { type: ["procedure", "pnpm", "test"], value: {} } } },
    ];
    const doc = {
      type: "workflow",
      value: {
        name: "Test",
        workspace: "technical",
        triggers: [{ type: ["trigger", "manual"], value: {} }],
        jobs: { only: { type: "job", value: { timeout: 3, ...(matrix === undefined ? {} : { matrix }), steps } } },
      },
    };
    const full = await host().runner.start(manual(doc));
    expect(full.status, full.why).toBe("succeeded");
    // The record stops after the end of the step a, and a second process resumes it later.
    const cut = full.entries.findIndex((e) => e.type === "step-end" && e.instance.endsWith("/a")) + 1;
    const resumeAfter = async (ms: number) => {
      const store = memoryStore();
      copyRecord(store, full.run, full.entries.slice(0, cut));
      let wall = (): number => 0;
      const second = host({ store, wall: () => wall() });
      wall = () => second.clock.now() + ms;
      return { result: await second.runner.resume(full.run), calls: second.calls };
    };
    const late = await resumeAfter(10_000);
    expect(late.result.status, late.result.why).toBe("failed");
    expect(late.calls).toEqual([]);
    expect(late.result.entries.find((e) => e.type === "step-end" && e.instance.endsWith("/b"))).toMatchObject({ status: "cancelled" });
    checkTrace(late.result.entries);
    const early = await resumeAfter(1_000);
    expect(early.result.status, early.result.why).toBe("succeeded");
    expect(early.calls.map((c) => c.procedure.join("."))).toEqual(["pnpm.test"]);
  });

  test("a job after a skipped job is skipped", async () => {
    const step = { type: "step", value: { id: "a", do: { type: ["procedure", "git", "clone"], value: {} } } };
    const doc = {
      type: "workflow",
      value: {
        name: "Test",
        workspace: "technical",
        triggers: [{ type: ["trigger", "manual"], value: {} }],
        jobs: {
          first: { type: "job", value: { if: false, steps: [step] } },
          second: { type: "job", value: { needs: ["first"], steps: [step] } },
        },
      },
    };
    const { runner, calls } = host();
    const result = await runner.start(manual(doc));
    expect(result.status, result.why).toBe("succeeded");
    expect(calls).toEqual([]);
    expect(result.entries.filter((e) => e.type === "job-end").map((e) => e.type === "job-end" && e.status)).toEqual(["skipped", "skipped"]);
  });
});

describe("the queue", () => {
  test("a queue refuses a duplicate and a full queue", async () => {
    const { runner } = host();
    const queue = runQueue(runner, 1);
    expect(queue.offer(manual()).accepted).toBe(true);
    expect(queue.offer(manual())).toMatchObject({ accepted: false, why: "duplicate" });
    expect(queue.offer({ ...manual(), trigger: { kind: "manual", id: "m-2" } })).toMatchObject({ accepted: false, why: "full" });
    expect((await queue.next()).status).toBe("succeeded");
    expect(queue.offer({ ...manual(), trigger: { kind: "manual", id: "m-2" } }).accepted).toBe(true);
  });
});

describe("the recovery of open runs", () => {
  /** The record of a run that stopped after its first effect started, with a lease of `holder` until `until`. */
  async function stopped(holder: string, until: number) {
    const full = await host().runner.start(manual());
    const open = full.entries.findIndex((e) => e.type === "effect-start");
    const store = memoryStore();
    const kept = full.entries.slice(0, open).filter((e) => e.type !== "lease");
    [...kept, { type: "lease", holder, until, time: 0 } satisfies RunEntry].forEach((entry, seq) => void store.append(full.run, seq, entry));
    return { run: full.run, store };
  }

  test("a recovery resumes an open run after the end of its lease", async () => {
    const { run, store } = await stopped("old", 1_000_000 - 1);
    const { runner, calls } = host({ store, holder: "new" });
    const report = await runner.recover();
    expect(report.held).toEqual([]);
    expect(report.failed).toEqual([]);
    expect(report.resumed).toEqual([{ run, status: "succeeded", why: "Each job succeeded or was skipped." }]);
    expect(calls.length).toBeGreaterThan(0);
    expect(store.open?.()).toEqual([]);
  });

  test("a live lease of another runner keeps the run from a second runner", async () => {
    const { run, store } = await stopped("other", 1_000_000 + 30_000);
    const { runner, calls } = host({ store, holder: "new" });
    const report = await runner.recover();
    expect(report.resumed).toEqual([]);
    expect(report.held).toEqual([{ run, holder: "other", until: 1_030_000 }]);
    expect(calls).toEqual([]);
    await expect(runner.resume(run)).rejects.toBeInstanceOf(RunHeld);
  });

  test("the holder of a lease with no nonce (an older runner) resumes its run at once after a restart", async () => {
    const { store } = await stopped("same", 1_000_000 + 30_000);
    const report = await host({ store, holder: "same" }).runner.recover();
    expect(report.resumed.map((r) => r.status)).toEqual(["succeeded"]);
  });

  test("a runner renews its lease during a long call, and writes nothing after the end", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { runner, clock } = host({ limits: { lease: 3000 } }, { "git.clone": () => new Promise((resolve) => (finish = resolve)) });
    const pending = runner.start(manual(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } })));
    for (let i = 0; i < 10; i++) await clock.advance(1000);
    finish({ folder: "/w" });
    const result = await pending;
    expect(result.status, result.why).toBe("succeeded");
    const leases = result.entries.filter((e) => e.type === "lease");
    expect(leases.length).toBeGreaterThanOrEqual(4);
    expect(result.entries.at(-1)?.type).toBe("end");
    for (let i = 0; i < 5; i++) await clock.advance(1000);
    expect(result.entries.at(-1)?.type).toBe("end");
    checkTrace(result.entries);
  });

  test("a call trigger deeper than the bound is refused with no call, and each call tells its depth", async () => {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const deep = host();
    const refused = await deep.runner.start({ doc, owner: "technical", trigger: { kind: "call", id: "c-1", caller: "technical", depth: 9 } });
    expect(refused.status).toBe("refused");
    expect(deep.calls).toEqual([]);
    const near = host();
    const ran = await near.runner.start({ doc, owner: "technical", trigger: { kind: "call", id: "c-2", caller: "technical", depth: 2 } });
    expect(ran.status, ran.why).toBe("succeeded");
    expect(near.calls.map((call) => call.depth)).toEqual([2]);
  });

  test("the run budget refuses a loop of runs in one workspace with no call, and not the runs of another workspace", async () => {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const { runner, calls, clock } = host({ limits: { starts: 3, startWindow: 60_000, share: 1 } });
    const feed = (id: string, owner = "technical", body = doc): StartRequest => ({ doc: body, owner, trigger: { kind: "feed", id, from: owner } });
    const first = await Promise.all(["f-1", "f-2", "f-3"].map((id) => runner.start(feed(id))));
    expect(first.map((result) => result.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    const over = await runner.start(feed("f-4"));
    expect(over.status).toBe("refused");
    expect(over.why).toContain("run budget of the workspace technical");
    expect(calls).toHaveLength(3);
    checkTrace(over.entries);
    // A refused run does not count, and the three runs of the window still fill the budget.
    expect((await runner.start(feed("f-5"))).status).toBe("refused");
    const other = await runner.start(feed("p-1", "product", oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }, "product")));
    expect(other.status, other.why).toBe("succeeded");
    await clock.advance(60_001);
    const later = await runner.start(feed("f-6"));
    expect(later.status, later.why).toBe("succeeded");
  });

  test("the run budget admits the earliest runs of a burst, and refuses only the runs over the budget", async () => {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const { runner, calls } = host({ limits: { starts: 3 } });
    const burst = await Promise.all(["b-1", "b-2", "b-3", "b-4", "b-5"].map((id) => runner.start({ doc, owner: "technical", trigger: { kind: "manual", id } })));
    expect(burst.filter((result) => result.status === "succeeded")).toHaveLength(3);
    expect(burst.filter((result) => result.status === "refused")).toHaveLength(2);
    expect(calls).toHaveLength(3);
  });

  test("the run budget counts the runs of each runner of one store, and a store with no count gives the count of the runner", async () => {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const store = memoryStore();
    const call = (id: string): StartRequest => ({ doc, owner: "technical", trigger: { kind: "manual", id } });
    const a = host({ store, holder: "a", limits: { starts: 2 } });
    expect((await a.runner.start(call("m-1"))).status).toBe("succeeded");
    expect((await a.runner.start(call("m-2"))).status).toBe("succeeded");
    const b = host({ store, holder: "b", limits: { starts: 2 } });
    await b.clock.advance(1);
    expect((await b.runner.start(call("m-3"))).status).toBe("refused");
    expect(b.calls).toEqual([]);
    const { starts: _starts, ...uncounted } = store;
    const c = host({ store: uncounted, holder: "c", limits: { starts: 2 } });
    await c.clock.advance(1);
    expect((await c.runner.start(call("m-4"))).status).toBe("succeeded");
    expect((await c.runner.start(call("m-5"))).status).toBe("succeeded");
    expect((await c.runner.start(call("m-6"))).status).toBe("refused");
  });

  test("the share of one document leaves the rest of the budget to the other documents and to a manual run (W37)", async () => {
    const hot = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const cool = oneStep({ id: "t", do: { type: ["procedure", "git", "clone"], value: {} } });
    const { runner } = host({ limits: { starts: 4 } });
    const feed = (id: string, doc = hot): StartRequest => ({ doc, owner: "technical", trigger: { kind: "feed", id, from: "technical" } });
    expect((await runner.start(feed("h-1"))).status).toBe("succeeded");
    expect((await runner.start(feed("h-2"))).status).toBe("succeeded");
    const over = await runner.start(feed("h-3"));
    expect(over.status).toBe("refused");
    expect(over.why).toContain("share of one document is 2 of the 4 runs");
    expect((await runner.start(feed("c-1", cool))).status).toBe("succeeded");
    const person = await runner.start({ doc: hot, owner: "technical", trigger: { kind: "manual", id: "m-1" } });
    expect(person.status, person.why).toBe("succeeded");
    // The budget of the workspace still holds a manual run.
    const full = await runner.start({ doc: hot, owner: "technical", trigger: { kind: "manual", id: "m-2" } });
    expect(full.why).toContain("run budget of the workspace technical is 4 runs");
  });

  test("the share counts the runs by the id of the document from the host, so a change of the document keeps its share", async () => {
    const first = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const edited = oneStep({ id: "t", do: { type: ["procedure", "git", "clone"], value: {} } });
    const { runner } = host({ limits: { starts: 2 } });
    const feed = (id: string, doc: unknown): StartRequest => ({ doc, owner: "technical", document: "docs/one", trigger: { kind: "feed", id, from: "technical" } });
    expect((await runner.start(feed("e-1", first))).status).toBe("succeeded");
    const again = await runner.start(feed("e-2", edited));
    expect(again.status).toBe("refused");
    expect(again.why).toContain("share of one document");
    expect(again.entries[0]).toMatchObject({ type: "start", document: "docs/one" });
  });

  test("the budget port gives the numbers of each workspace, and a throw or a bad field keeps the limits", async () => {
    const doc = (workspace: string) => oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }, workspace);
    const asked: string[] = [];
    const { runner } = host({
      limits: { starts: 3, share: 1 },
      budget: (workspace) => {
        asked.push(workspace);
        if (workspace === "broken") throw new Error("no budget");
        return workspace === "small" ? { starts: 1, startWindow: 5_000 } : { starts: -2, share: 7 };
      },
    });
    const manualOf = (workspace: string, id: string): StartRequest => ({ doc: doc(workspace), owner: workspace, trigger: { kind: "manual", id } });
    expect((await runner.start(manualOf("small", "s-1"))).status).toBe("succeeded");
    const small = await runner.start(manualOf("small", "s-2"));
    expect(small.why).toContain("run budget of the workspace small is 1 runs in 5 seconds");
    for (const workspace of ["broken", "technical"]) {
      const results = await Promise.all(["1", "2", "3", "4"].map((id) => runner.start(manualOf(workspace, `${workspace}-${id}`))));
      expect(results.map((result) => result.status)).toEqual(["succeeded", "succeeded", "succeeded", "refused"]);
    }
    expect(new Set(asked)).toEqual(new Set(["small", "broken", "technical"]));
  });

  test("the trace of the origin goes to each call, and a loop through a feed is refused exactly, before any budget (W37)", async () => {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const { runner, calls } = host({ limits: { loops: 1 } });
    const first = await runner.start({ doc, owner: "technical", document: "docs/loop", trigger: { kind: "manual", id: "o-1" } });
    expect(first.status, first.why).toBe("succeeded");
    expect(calls[0]?.origin).toEqual([{ run: first.run, workspace: "technical", document: "docs/loop" }]);
    // The host gives the origin of the write to the feed event. The run of the feed adds itself to the trace of its calls.
    const fed = await runner.start({ doc, owner: "technical", document: "docs/loop", trigger: { kind: "feed", id: "o-2", from: "technical", origin: calls[0]?.origin ?? [] } });
    expect(fed.status, fed.why).toBe("succeeded");
    expect(calls[1]?.origin.map((one) => one.run)).toEqual([first.run, fed.run]);
    const looped = await runner.start({ doc, owner: "technical", document: "docs/loop", trigger: { kind: "feed", id: "o-3", from: "technical", origin: calls[1]?.origin ?? [] } });
    expect(looped.status).toBe("refused");
    expect(looped.why).toContain(`The document of this run is 2 times in the origin of the run. The limit is 1. A loop goes through the runs ${first.run}, ${fed.run}.`);
    expect(calls).toHaveLength(2);
    checkTrace(looped.entries);
    // The same document in another workspace is not the same loop.
    const other = await runner.start({ doc: oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }, "product"), owner: "product", document: "docs/loop", trigger: { kind: "feed", id: "o-4", from: "product", origin: calls[1]?.origin ?? [] } });
    expect(other.status, other.why).toBe("succeeded");
  });

  test("a trace of a wrong shape or over its limit is refused, and the trace does not change the run id", async () => {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const { runner, calls } = host({ limits: { origin: 2 } });
    const feed = (origin: unknown): StartRequest => ({ doc, owner: "technical", trigger: { kind: "feed", id: "w-1", from: "technical", origin } as StartRequest["trigger"] });
    expect(runner.runIdOf(feed([]))).toBe(runner.runIdOf(feed(undefined)));
    const one = (run: string) => ({ run, workspace: "product", document: "d" });
    const bad = host();
    expect((await bad.runner.start(feed("not a list"))).why).toBe("The origin of the trigger is not a list.");
    const item = host();
    expect((await item.runner.start(feed([one("a"), { run: "b" }]))).why).toContain("The item 1 of the origin of the trigger is not a run.");
    const long = await runner.start(feed([one("a"), one("b"), one("c")]));
    expect(long.why).toBe("The origin of the run holds 3 runs. The limit is 2.");
    expect([...calls, ...bad.calls, ...item.calls]).toEqual([]);
  });

  test("a runner that loses its lease stops its call in flight, and writes nothing more", async () => {
    const store = memoryStore();
    let seen: AbortSignal | undefined;
    const { runner, clock } = host({ store, limits: { lease: 3000 } }, {
      "git.clone": (call) =>
        new Promise((_, reject) => {
          seen = call.signal;
          call.signal.addEventListener("abort", () => reject(call.signal.reason));
        }),
    });
    const pending = runner.start(manual(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } })));
    await clock.advance(10);
    const [run] = (await store.open?.()) ?? [];
    if (run === undefined) throw new Error("no open run");
    const length = (await store.read(run)).length;
    await store.append(run, length, { type: "lease", holder: "other", until: 1_000_000 + 60_000, time: 1_000_010 });
    await clock.advance(1000);
    expect(seen?.aborted).toBe(true);
    await expect(pending).rejects.toBeInstanceOf(RecordConflict);
    const entries = await store.read(run);
    expect(entries.at(-1)).toMatchObject({ type: "lease", holder: "other" });
  });
});

describe("the lease during a long wait and the nonce of a runner (W31)", () => {
  const HOUR = 3_600_000;
  /** A step that fails at its first try, then waits `delay` seconds for its second try. */
  const flaky = (delay: number): unknown => oneStep({ retry: { tries: 2, delay }, do: { type: ["procedure", "git", "clone"], value: {} } });
  /** A script of `git.clone` that fails `failures` times, then succeeds. */
  const failing = (failures: number): Record<string, (call: ProcedureCall) => unknown> => ({
    "git.clone": () => {
      if (failures-- > 0) throw new Error("flaky");
      return { folder: "/w" };
    },
  });
  const leasesOf = (entries: readonly RunEntry[]) => entries.flatMap((e) => (e.type === "lease" ? [e] : []));
  const releasesOf = (entries: readonly RunEntry[]) => leasesOf(entries).filter((e) => e.until === e.time);
  /** This function moves a fake clock by `total` milliseconds in steps of `step`. */
  async function pass(clock: { advance: (ms: number) => Promise<void> }, total: number, step = 60_000): Promise<void> {
    for (let moved = 0; moved < total; moved += step) await clock.advance(step);
  }

  test("a long wait releases the lease and takes it again, so the record holds a bounded count of lease entries", async () => {
    const { runner, clock, calls } = host({}, failing(1));
    const pending = runner.start(manual(flaky(3600)));
    await pass(clock, HOUR + 60_000);
    const result = await pending;
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((c) => c.try)).toEqual([1, 2]);
    const leases = leasesOf(result.entries);
    // The take at the start, the release at the start of the wait, and the take at its end.
    expect(leases).toHaveLength(3);
    expect(releasesOf(result.entries)).toHaveLength(1);
    expect(leases.every((lease) => lease.holder === "test" && typeof lease.nonce === "string")).toBe(true);
    expect(new Set(leases.map((lease) => lease.nonce)).size).toBe(1);
    checkTrace(result.entries);
    // Without the release, the runner renews the lease after each 20 seconds of the hour.
    const held = host({ limits: { releaseWait: 10 * HOUR } }, failing(1));
    const kept = held.runner.start(manual(flaky(3600)));
    await pass(held.clock, HOUR + 60_000);
    const renewed = await kept;
    expect(renewed.status, renewed.why).toBe("succeeded");
    expect(leasesOf(renewed.entries).length).toBeGreaterThan(150);
    expect(releasesOf(renewed.entries)).toEqual([]);
  });

  test("a wait of a day gives the same lease entries, also with a recovery of another runner each 10 minutes", async () => {
    const store = memoryStore();
    const a = host({ store, holder: "a" }, failing(1));
    const first = a.runner.start(manual(flaky(24 * 3600)));
    const b = host({ store, holder: "b" }, failing(0));
    for (let minutes = 0; minutes < 24 * 60 + 10; minutes += 10) {
      await a.clock.advance(600_000);
      await b.clock.advance(600_000);
      if (minutes < 24 * 60 - 10) expect((await b.runner.recover()).resumed).toEqual([]);
    }
    const result = await first;
    expect(result.status, result.why).toBe("succeeded");
    expect(leasesOf(result.entries)).toHaveLength(3);
    expect(b.calls).toEqual([]);
  });

  test("a failure of the store at the take after a wait gets another try, and the run continues", async () => {
    const memory = memoryStore();
    let refusals = 0;
    const store: RunStore = {
      ...memory,
      append: (run, seq, entry) => {
        // The store refuses the first take after the release, once.
        const before = memory.read(run) as readonly RunEntry[];
        const last = before.at(-1);
        if (refusals === 0 && entry.type === "lease" && entry.until > entry.time && last?.type === "lease" && last.until <= last.time) {
          refusals += 1;
          throw new Error("the store is down");
        }
        void memory.append(run, seq, entry);
      },
    };
    const { runner, clock } = host({ store }, failing(1));
    const pending = runner.start(manual(flaky(3600)));
    await pass(clock, HOUR + 120_000);
    const result = await pending;
    expect(refusals).toBe(1);
    expect(result.status, result.why).toBe("succeeded");
    expect(leasesOf(result.entries)).toHaveLength(3);
  });

  test("a throw of the warning port changes nothing", async () => {
    const store = memoryStore();
    const a = host({ store, holder: "same" }, { "git.clone": () => new Promise(() => undefined) });
    void a.runner.start(manual(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } })));
    await a.clock.advance(10);
    const b = host({ store, holder: "same", warn: () => {
      throw new Error("the port fails");
    } });
    const report = await b.runner.recover();
    expect(report.held).toHaveLength(1);
    expect(report.failed).toEqual([]);
  });

  test("two jobs that wait at the same time release the lease once, and both wait for one take", async () => {
    const step = { type: "step", value: { id: "s", retry: { tries: 2, delay: 3600 }, do: { type: ["procedure", "git", "clone"], value: {} } } };
    const job = { type: "job", value: { steps: [step] } };
    const doc = { type: "workflow", value: { name: "Two", workspace: "technical", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { a: job, b: job } } };
    const { runner, clock, calls } = host({}, failing(2));
    const pending = runner.start(manual(doc));
    await pass(clock, HOUR + 60_000);
    const result = await pending;
    expect(result.status, result.why).toBe("succeeded");
    expect(calls).toHaveLength(4);
    expect(leasesOf(result.entries)).toHaveLength(3);
    checkTrace(result.entries);
  });

  test("a short wait keeps the lease and renews it", async () => {
    const { runner, clock } = host({}, failing(1));
    const pending = runner.start(manual(flaky(50)));
    await pass(clock, 60_000, 5_000);
    const result = await pending;
    expect(result.status, result.why).toBe("succeeded");
    expect(releasesOf(result.entries)).toEqual([]);
    expect(leasesOf(result.entries).length).toBeGreaterThanOrEqual(3);
  });

  test("another runner takes a released run during the wait, and the first runner loses it with RecordConflict", async () => {
    const store = memoryStore();
    const a = host({ store, holder: "a" }, failing(1));
    const first = a.runner.start(manual(flaky(3600)));
    const lost = first.then(
      () => undefined,
      (error: unknown) => error,
    );
    await a.clock.advance(1000);
    const [run] = (await store.open?.()) ?? [];
    if (run === undefined) throw new Error("no open run");
    expect(releasesOf(await store.read(run))).toHaveLength(1);
    const release = (await store.read(run)).findLast((e) => e.type === "lease");
    expect(release).toMatchObject({ holder: "a", due: 1_000_000 + HOUR });
    // A recovery of a second runner does not take the run before the end of the wait and one lease time, and it writes nothing.
    const b = host({ store, holder: "b" }, failing(0));
    await b.clock.advance(1000);
    const length = (await store.read(run)).length;
    expect(await b.runner.recover()).toEqual({ resumed: [], held: [], waiting: [{ run, holder: "a", after: 1_000_000 + HOUR + 60_000 }], failed: [] });
    expect(await store.read(run)).toHaveLength(length);
    // The run is free during the wait: a resume of a second runner takes it, and that runner does the rest of the wait.
    const resumed = b.runner.resume(run);
    await pass(b.clock, HOUR);
    const result = await resumed;
    expect(result.status, result.why).toBe("succeeded");
    expect(b.calls.map((c) => c.try)).toEqual([2]);
    await pass(a.clock, HOUR);
    expect(await lost).toBeInstanceOf(RecordConflict);
    expect(a.calls.map((c) => c.try)).toEqual([1]);
    const entries = await store.read(run);
    expect(entries.at(-1)?.type).toBe("end");
    expect(entries.filter((e) => e.type === "effect-end")).toHaveLength(2);
    checkTrace(entries);
  });

  test("a second process with the same holder id does not take a live run, and it warns", async () => {
    const store = memoryStore();
    let finish: (value: unknown) => void = () => undefined;
    const a = host({ store, holder: "same" }, { "git.clone": () => new Promise((resolve) => (finish = resolve)) });
    const first = a.runner.start(manual(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } })));
    await a.clock.advance(10);
    const [run] = (await store.open?.()) ?? [];
    if (run === undefined) throw new Error("no open run");
    const warnings: RunnerWarning[] = [];
    const b = host({ store, holder: "same", warn: (warning) => warnings.push(warning) });
    await expect(b.runner.resume(run)).rejects.toBeInstanceOf(RunHeld);
    const report = await b.runner.recover();
    expect(report.resumed).toEqual([]);
    expect(report.held).toEqual([{ run, holder: "same", until: 1_000_000 + 60_000 }]);
    expect(b.calls).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({ kind: "holder-in-use", run, holder: "same", until: 1_060_000 });
    // A second resume in the first process gives the promise of its run, with no second run.
    expect(a.runner.resume(run)).toBe(a.runner.resume(run));
    finish({ folder: "/w" });
    expect((await first).status).toBe("succeeded");
  });

  test("a runner that loses a released run to a second process with its holder id warns at the take after the wait", async () => {
    const store = memoryStore();
    const warnings: RunnerWarning[] = [];
    const a = host({ store, holder: "same", warn: (warning) => warnings.push(warning) }, failing(1));
    const lost = a.runner.start(manual(flaky(3600))).then(
      () => undefined,
      (error: unknown) => error,
    );
    await a.clock.advance(1000);
    const [run] = (await store.open?.()) ?? [];
    if (run === undefined) throw new Error("no open run");
    // The second process takes the free run, and holds it during the rest of the wait.
    const b = host({ store, holder: "same", limits: { releaseWait: 10 * HOUR } }, failing(0));
    const second = b.runner.resume(run);
    await b.clock.advance(1000);
    await pass(a.clock, HOUR);
    expect(await lost).toBeInstanceOf(RecordConflict);
    await a.clock.advance(1000);
    expect(warnings.map((w) => w.kind)).toEqual(["holder-in-use"]);
    await pass(b.clock, HOUR);
    expect((await second).status).toBe("succeeded");
  });

  test("a restart of one process with a stable holder id takes the run after the end of its old lease", async () => {
    const store = memoryStore();
    const a = host({ store, holder: "same" }, { "git.clone": () => new Promise(() => undefined) });
    void a.runner.start(manual(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } })));
    await a.clock.advance(10);
    const [run] = (await store.open?.()) ?? [];
    if (run === undefined) throw new Error("no open run");
    // The first process stops here. Its last lease ends at 1060000.
    const warnings: RunnerWarning[] = [];
    const b = host({ store, holder: "same", warn: (warning) => warnings.push(warning) });
    expect((await b.runner.recover()).held).toEqual([{ run, holder: "same", until: 1_060_000 }]);
    await b.clock.advance(60_001);
    const report = await b.runner.recover();
    expect(report.resumed.map((r) => r.status)).toEqual(["succeeded"]);
    expect(warnings).toHaveLength(1);
    const leases = leasesOf(await store.read(run));
    expect(new Set(leases.map((lease) => lease.nonce)).size).toBe(2);
  });

  test("a resume of each prefix of a record with a release ends as the full run, and the fold of the record is the same", async () => {
    const { runner, clock } = host({}, failing(1));
    const pending = runner.start(manual(flaky(3600)));
    await pass(clock, HOUR + 60_000);
    const full = await pending;
    expect(full.status, full.why).toBe("succeeded");
    const release = full.entries.findIndex((e) => e.type === "lease" && e.until === e.time);
    expect(release).toBeGreaterThan(0);
    for (const cut of [release, release + 1]) {
      const store = memoryStore();
      full.entries.slice(0, cut).forEach((entry, seq) => void store.append(full.run, seq, entry));
      const next = host({ store, holder: "next" }, failing(0));
      // Before the release, the lease of the first runner is live until 1060000.
      if (cut === release) await next.clock.advance(60_001);
      const resumed = next.runner.resume(full.run);
      await pass(next.clock, HOUR + 60_000);
      const result = await resumed;
      expect(result.status, result.why).toBe("succeeded");
      expect(next.calls.length).toBeLessThanOrEqual(1);
      checkTrace(result.entries);
      const fold = foldRunRecord(runFold(), result.entries);
      expect(fold.end?.status).toBe("succeeded");
      expect(fold.steps["only/s"]?.status).toBe(foldRunRecord(runFold(), full.entries).steps["only/s"]?.status);
    }
  });
});

describe("the source of a trigger (W27)", () => {
  /** A workflow whose job runs only for the event push, and whose step runs only for the type tag. */
  const pushOnly = (): unknown => {
    const doc = oneStep({
      if: { type: ["ops", "eq"], value: [{ type: "ref", value: ["event", "type"] }, "tag"] },
      do: { type: ["procedure", "git", "clone"], value: {} },
    }) as { value: { jobs: { only: { value: Record<string, unknown> } } } };
    doc.value.jobs.only.value["if"] = { type: ["ops", "eq"], value: [{ type: "ref", value: ["event", "event"] }, "push"] };
    return doc;
  };

  test("a run reads the name and the type of its event", async () => {
    const { runner, calls } = host();
    const push = await runner.start({ doc: pushOnly(), owner: "technical", trigger: { kind: "event", id: "d-1", event: "push", type: "tag" } });
    expect(push.status, push.why).toBe("succeeded");
    expect(calls).toHaveLength(1);
    const issue = await runner.start({ doc: pushOnly(), owner: "technical", trigger: { kind: "event", id: "d-2", event: "issue", type: "tag" } });
    expect(issue.status, issue.why).toBe("succeeded");
    expect(calls).toHaveLength(1);
  });

  test("two events or two feeds with one id get two runs, and a trigger with no source keeps its run id", () => {
    const { runner } = host();
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } });
    const id = (trigger: StartRequest["trigger"]) => runner.runIdOf({ doc, owner: "technical", trigger });
    expect(id({ kind: "event", id: "1", event: "push" })).not.toBe(id({ kind: "event", id: "1", event: "issue" }));
    expect(id({ kind: "feed", id: "r1", from: "product", collection: "ideas" })).not.toBe(id({ kind: "feed", id: "r1", from: "product", collection: "notes" }));
    expect(id({ kind: "manual", id: "m-1" })).toBe(canonicalHash({ doc: canonicalHash(doc), owner: "technical", trigger: { kind: "manual", id: "m-1" } }));
  });
});

describe("the retry rule through the check (W27)", () => {
  test("a retry over the limit of tries of the runner makes the run invalid", async () => {
    const { runner, calls } = host({ limits: { tries: 4 } });
    const result = await runner.start(manual(oneStep({ retry: { tries: 5 }, do: { type: ["procedure", "git", "clone"], value: {} } })));
    expect(result.status).toBe("invalid");
    expect(result.why).toContain("at most 4 tries");
    expect(calls).toEqual([]);
  });

  test("a runner with a higher limit takes more than 10 tries", async () => {
    const { runner } = host({ limits: { tries: 20 } });
    const result = await runner.start(manual(oneStep({ retry: { tries: 15 }, do: { type: ["procedure", "git", "clone"], value: {} } })));
    expect(result.status, result.why).toBe("succeeded");
  });

  test("a retry with a negative delay makes the run invalid, with one problem only", async () => {
    const { runner } = host();
    const result = await runner.start(manual(oneStep({ retry: { tries: 2, delay: -1 }, do: { type: ["procedure", "git", "clone"], value: {} } })));
    expect(result.status).toBe("invalid");
    expect(result.why.match(/retry/g)).toHaveLength(2);
  });
});

describe("the reconcile port (W18)", () => {
  const write = (step: Record<string, unknown> = {}): unknown => oneStep({ ...step, do: { type: ["procedure", "repo", "write"], value: { repo: "technical" } } });

  /** The record of a run up to the start of its call, with no outcome: the call is in doubt. */
  async function inDoubt(doc: unknown) {
    const full = await host().runner.start(manual(doc));
    expect(full.status, full.why).toBe("succeeded");
    const open = full.entries.findIndex((e) => e.type === "effect-start");
    const start = full.entries[open];
    if (start?.type !== "effect-start") throw new Error("The run has no effect.");
    const store = memoryStore();
    copyRecord(store, full.run, full.entries.slice(0, open + 1));
    return { run: full.run, store, start };
  }

  const confirm: NonNullable<RunnerOptions["reconcile"]> = () => ({ kind: "happened", outcome: { ok: true, value: { written: true, note: CANARY } } });

  test("a call that the host confirms gives its outcome, the run continues, and the procedure is not called again", async () => {
    const { run, store, start } = await inDoubt(write());
    const asked: ReconcileRequest[] = [];
    const { runner, calls } = host({
      store,
      reconcile: (request) => {
        asked.push(request);
        return confirm(request);
      },
    });
    const result = await runner.resume(run);
    expect(result.status, result.why).toBe("succeeded");
    expect(calls).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ run, step: "only/s", at: start.at, key: start.key, try: 1, procedure: ["repo", "write"], inputs: { repo: "technical" }, workspace: "technical", started: start.time });
    expect(result.entries.find((e) => e.type === "effect-end")).toMatchObject({ reconciled: true, outcome: { ok: true, value: { written: true, note: "***" } } });
    expect(result.entries.find((e) => e.type === "step-end")).toMatchObject({ status: "succeeded", value: { written: true, note: "***" } });
    expect(JSON.stringify(result.entries)).not.toContain(CANARY);
    expect(foldRunRecord(runFold(), result.entries).steps["only/s"]?.effects).toMatchObject([{ at: start.at, reconciled: true, outcome: { ok: true } }]);
    checkTrace(result.entries);
  });

  test("a confirmed call that failed fails its step by the retry rule, with no call", async () => {
    const { run, store } = await inDoubt(write());
    const { runner, calls } = host({ store, reconcile: () => ({ kind: "happened", outcome: { ok: false, code: "#CALL!", why: "The write was refused." } }) });
    const result = await runner.resume(run);
    expect(result.status, result.why).toBe("failed");
    expect(calls).toEqual([]);
    expect(result.entries.find((e) => e.type === "step-end")).toMatchObject({ status: "failed" });
    checkTrace(result.entries);
  });

  test("a call that the host denies fails its try, and the retry rule calls again with the same key", async () => {
    const { run, store, start } = await inDoubt(write({ retry: { tries: 2, delay: 1 } }));
    const { runner, calls, clock } = host({ store, reconcile: () => ({ kind: "not-happened", why: "No call has this key." }) });
    const pending = runner.resume(run);
    for (let i = 0; i < 5; i++) await clock.advance(1000);
    const result = await pending;
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((c) => [c.try, c.key])).toEqual([[2, start.key]]);
    expect(result.entries.find((e) => e.type === "effect-end")).toMatchObject({ at: start.at, reconciled: true, outcome: { ok: false, code: "#LOST!" } });
    checkTrace(result.entries);
  });

  test("a call that the host denies, in a step with no retry, fails the step with no call", async () => {
    const { run, store } = await inDoubt(write());
    const { runner, calls } = host({ store, reconcile: () => ({ kind: "not-happened", why: "No call has this key." }) });
    const result = await runner.resume(run);
    expect(result.status, result.why).toBe("failed");
    expect(calls).toEqual([]);
    checkTrace(result.entries);
  });

  const noAnswer: readonly { readonly name: string; readonly reconcile?: RunnerOptions["reconcile"]; readonly why: string }[] = [
    { name: "no port", why: "does not remove a second call." },
    { name: "an unknown answer", reconcile: () => ({ kind: "unknown", why: `No log for ${CANARY}.` }), why: "The host does not know if the call happened: No log for ***." },
    {
      name: "a throw of the port",
      reconcile: () => {
        throw new Error(`The log store at ${CANARY} is down.`);
      },
      why: "The reconcile port failed: The log store at *** is down.",
    },
    { name: "an answer of a wrong shape", reconcile: () => ({ kind: "happened", outcome: { ok: "yes" } }) as unknown as ReconcileAnswer, why: "an answer of a wrong shape" },
    { name: "an answer with a code of the runner", reconcile: () => ({ kind: "happened", outcome: { ok: false, code: "#GRANT!", why: "" } }), why: "an answer of a wrong shape" },
  ];

  test.each(noAnswer)("$name ends the run in doubt, with no call and no outcome, also with a retry rule", async ({ reconcile, why }) => {
    const { run, store } = await inDoubt(write({ retry: { tries: 3, delay: 1 } }));
    const { runner, calls, clock } = host({ store, ...(reconcile === undefined ? {} : { reconcile }) });
    const pending = runner.resume(run);
    // After a throw, the runner asks again in the limit `reconcile`.
    for (let i = 0; i < 30; i++) await clock.advance(1000);
    const result = await pending;
    expect(result.status).toBe("in-doubt");
    expect(result.why).toContain(why);
    expect(calls).toEqual([]);
    expect(result.entries.some((e) => e.type === "effect-end")).toBe(false);
    expect(JSON.stringify(result.entries)).not.toContain(CANARY);
    checkTrace(result.entries);
  });

  test("a time limit during the question ends the run in doubt, and no retry calls again", async () => {
    const { run, store } = await inDoubt(write({ timeout: 2, retry: { tries: 3, delay: 1 } }));
    const { runner, calls, clock } = host({
      store,
      reconcile: ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    });
    const pending = runner.resume(run);
    for (let i = 0; i < 10; i++) await clock.advance(1000);
    const result = await pending;
    expect(result.status, result.why).toBe("in-doubt");
    expect(calls).toEqual([]);
    checkTrace(result.entries);
  });

  test("the port is not asked for an idempotent procedure, nor after a refused grant", async () => {
    const asked: ReconcileRequest[] = [];
    const reconcile: RunnerOptions["reconcile"] = (request) => {
      asked.push(request);
      return confirm(request);
    };
    const clone = await inDoubt(oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }));
    const again = host({ store: clone.store, reconcile });
    expect((await again.runner.resume(clone.run)).status).toBe("succeeded");
    expect(again.calls).toHaveLength(1);
    const written = await inDoubt(write());
    const refused = await host({ store: written.store, reconcile, access: () => ({ ok: false, why: "The grant ended." }) }).runner.resume(written.run);
    expect(refused.status).toBe("refused");
    // The call can have happened: the refusal writes no outcome for it.
    expect(refused.entries.some((e) => e.type === "effect-end")).toBe(false);
    expect(asked).toEqual([]);
  });

  test("a port with no answer in its limit leaves the effect in doubt, also when it does not read the signal", async () => {
    const { run, store } = await inDoubt(write());
    const { runner, calls, clock } = host({ store, limits: { reconcile: 3000 }, reconcile: () => new Promise<ReconcileAnswer>(() => undefined) });
    const pending = runner.resume(run);
    for (let i = 0; i < 5; i++) await clock.advance(1000);
    const result = await pending;
    expect(result.status).toBe("in-doubt");
    expect(result.why).toContain("no answer in 3 seconds");
    expect(calls).toEqual([]);
  });

  test("an effect with other inputs than its recorded start is not asked about", async () => {
    const { run, store } = await inDoubt(write());
    const entries = (await store.read(run)).map((e) => (e.type === "effect-start" ? { ...e, payload: { repo: "other" } } : e));
    const changed = memoryStore();
    entries.forEach((entry, seq) => void changed.append(run, seq, entry));
    let asked = 0;
    const { runner, calls } = host({
      store: changed,
      reconcile: (request) => {
        asked += 1;
        return confirm(request);
      },
    });
    const result = await runner.resume(run);
    expect(result.status).toBe("in-doubt");
    expect(result.why).toContain("other inputs");
    expect(asked).toBe(0);
    expect(calls).toEqual([]);
  });

  test("a confirmed outcome over the size limit fails the step", async () => {
    const { run, store } = await inDoubt(write());
    const { runner } = host({ store, limits: { outcomeBytes: 10 }, reconcile: () => ({ kind: "happened", outcome: { ok: true, value: "x".repeat(100) } }) });
    const result = await runner.resume(run);
    expect(result.status).toBe("failed");
    expect(result.entries.find((e) => e.type === "effect-end")).toMatchObject({ reconciled: true, outcome: { ok: false, code: "#SIZE!" } });
  });

  test("a crash after the answer and before its record asks again at the next resume", async () => {
    const { run, store } = await inDoubt(write());
    // The process stops after the answer: the store takes no entry from the effect-end on, until a restart.
    let down = false;
    const flaky: typeof store = {
      ...store,
      append(id, seq, entry) {
        if (entry.type === "effect-end") down = true;
        if (down) throw new Error("The process stopped.");
        return store.append(id, seq, entry);
      },
    };
    let asked = 0;
    const reconcile: RunnerOptions["reconcile"] = (request) => {
      asked += 1;
      return confirm(request);
    };
    const stopped = host({ store: flaky, reconcile });
    await expect(stopped.runner.resume(run)).rejects.toThrow("The process stopped.");
    // The restart takes the run after the end of the lease of the stopped process.
    const restarted = host({ store, reconcile });
    await restarted.clock.advance(60_001);
    const result = await restarted.runner.resume(run);
    expect(result.status, result.why).toBe("succeeded");
    expect(asked).toBe(2);
    expect([...stopped.calls, ...restarted.calls]).toEqual([]);
    checkTrace(result.entries);
  });

  test("a replay of the record after a reconcile asks the port no more and gives the same result", async () => {
    const { run, store } = await inDoubt(write());
    const first = await host({ store, reconcile: confirm }).runner.resume(run);
    expect(first.status, first.why).toBe("succeeded");
    const value = first.entries.find((e) => e.type === "step-end");
    const reconciled = first.entries.findIndex((e) => e.type === "effect-end");
    for (let cut = reconciled + 1; cut < first.entries.length; cut++) {
      const again = memoryStore();
      copyRecord(again, run, first.entries.slice(0, cut));
      let asked = 0;
      const { runner, calls } = host({
        store: again,
        reconcile: () => {
          asked += 1;
          return { kind: "unknown", why: "" };
        },
      });
      const result = await runner.resume(run);
      expect(result.status, `cut ${String(cut)}`).toBe("succeeded");
      expect(calls, `cut ${String(cut)}`).toEqual([]);
      expect(asked, `cut ${String(cut)}`).toBe(0);
      expect(result.entries.find((e) => e.type === "step-end"), `cut ${String(cut)}`).toEqual(value);
      checkTrace(result.entries);
    }
  });
});

describe("the outputs of a workflow", () => {
  /** A workflow with one job output and two workflow outputs: one from the job, and one from an input. */
  function withOutputs(output: unknown): unknown {
    const doc = oneStep({ do: { type: ["procedure", "git", "clone"], value: {} } }) as { value: Record<string, unknown> & { jobs: { only: { value: Record<string, unknown> } } } };
    doc.value.jobs.only.value["outputs"] = { folder: { type: "ref", value: ["names", "steps", "s", "folder"] } };
    doc.value["inputs"] = { tag: { type: "string", default: "latest" } };
    doc.value["outputs"] = { folder: output, tag: { type: "ref", value: ["names", "inputs", "tag"] } };
    return doc;
  }

  test("a run that succeeded gives the outputs of the workflow, in its result and in its end entry", async () => {
    const { runner } = host();
    const result = await runner.start({ ...manual(withOutputs({ type: "ref", value: ["names", "jobs", "only", "outputs", "folder"] })), inputs: { tag: "next" } });
    expect(result.status, result.why).toBe("succeeded");
    expect(result.outputs).toEqual({ folder: "/work/source", tag: "next" });
    expect(result.entries.at(-1)).toMatchObject({ type: "end", outputs: { folder: "/work/source", tag: "next" } });
    // A second start of the same event gives the recorded outputs, with no call.
    const again = await runner.start({ ...manual(withOutputs({ type: "ref", value: ["names", "jobs", "only", "outputs", "folder"] })), inputs: { tag: "next" } });
    expect(again.outputs).toEqual(result.outputs);
  });

  test("an output that fails ends the run as failed, with no outputs", async () => {
    const { runner } = host();
    const result = await runner.start(manual(withOutputs({ type: ["ops", "div"], value: [1, { type: "ref", value: ["names", "jobs", "only", "result"] }] })));
    expect(result.status).toBe("failed");
    expect(result.why).toContain("The outputs of the workflow failed");
    expect(result.outputs).toBeUndefined();
  });

  test("the outputs get the redaction of the host", async () => {
    const { runner } = host({}, { "git.clone": () => ({ folder: `/work/${CANARY}` }) });
    const result = await runner.start(manual(withOutputs({ type: "ref", value: ["names", "jobs", "only", "outputs", "folder"] })));
    expect(result.outputs?.["folder"]).toBe("/work/***");
  });
});

describe("the repeat of a step (D254)", () => {
  const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });
  const eq = (a: unknown, b: unknown) => ({ type: ["ops", "eq"], value: [a, b] });
  const NULL = { type: "lit", value: null };
  const clone = (inputs: Record<string, unknown> = {}) => ({ type: ["procedure", "git", "clone"], value: inputs });
  /** Three pages: each page names the cursor of the next page, and the last page has the cursor null. */
  const PAGES: Record<string, { items: number[]; next: string | null }> = { start: { items: [1, 2], next: "p2" }, p2: { items: [3, 4], next: "p3" }, p3: { items: [5], next: null }, pX: { items: [9], next: null } };
  const pages = { "git.clone": (call: ProcedureCall) => PAGES[String(call.inputs["cursor"] ?? "start")] };
  /** A step that reads the pages until the cursor is null, with the cursor as its carry. */
  const reader = (repeat: Record<string, unknown> = {}): unknown =>
    oneStep({ do: clone({ cursor: ref("pass", "carry") }), repeat: { until: eq(ref("pass", "value", "next"), NULL), carry: ref("pass", "value", "next"), ...repeat } });
  const passesOf = (entries: readonly RunEntry[]) => entries.flatMap((e) => (e.type === "pass" ? [e] : []));
  const endOf = (entries: readonly RunEntry[], instance: string) => entries.find((e) => e.type === "step-end" && e.instance === instance);
  const ends = (entries: readonly RunEntry[]) => entries.filter((e) => e.type === "effect-end").length;
  async function advance(clock: { advance: (ms: number) => Promise<void> }, total: number, step = 1000): Promise<void> {
    for (let moved = 0; moved < total; moved += step) await clock.advance(step);
  }

  test("a page loop carries the cursor and ends when the cursor is null", async () => {
    const { runner, calls } = host({}, pages);
    const result = await runner.start(manual(reader()));
    expect(result.status, result.why).toBe("succeeded");
    expect(calls.map((c) => c.inputs["cursor"])).toEqual([null, "p2", "p3"]);
    expect(passesOf(result.entries).map((e) => [e.pass, e.until, e.carry])).toEqual([
      [1, false, "p2"],
      [2, false, "p3"],
      [3, true, null],
    ]);
    // Each pass has its own instance. The step itself has one step-end, with the value of the last pass.
    const instances = result.entries.flatMap((e) => (e.type === "step-end" ? [e.instance] : []));
    expect(instances).toEqual(["only/s#1", "only/s#2", "only/s#3", "only/s"]);
    expect(endOf(result.entries, "only/s")).toMatchObject({ status: "succeeded", value: PAGES["p3"] });
    expect(result.entries.some((e) => e.type === "transition" && e.instance === "only/s")).toBe(false);
    checkTrace(result.entries);
  });

  test("a step with no repeat keeps its old record: no pass entry and no pass instance", async () => {
    const { runner } = host();
    const result = await runner.start(manual(oneStep({ do: clone() })));
    expect(result.status, result.why).toBe("succeeded");
    expect(passesOf(result.entries)).toEqual([]);
    const instances = result.entries.flatMap((e) => (e.type === "transition" && e.machine === "workflow.step") || e.type === "step-end" ? [e.instance] : []);
    expect(new Set(instances)).toEqual(new Set(["only/s"]));
    expect(endOf(result.entries, "only/s")).toMatchObject({ status: "succeeded", value: { folder: "/work/source" } });
  });

  test("until false at the last pass fails the step", async () => {
    const { runner, calls } = host();
    const result = await runner.start(manual(oneStep({ do: clone(), repeat: { until: { type: "lit", value: false }, passes: 3 } })));
    expect(result.status).toBe("failed");
    expect(calls).toHaveLength(3);
    expect(passesOf(result.entries).map((e) => e.until)).toEqual([false, false, false]);
    expect(JSON.stringify(endOf(result.entries, "only/s"))).toContain("The last pass 3 ended, and until is false.");
    checkTrace(result.entries);
  });

  test("the limit repeatPasses stops a loop with no passes, and a document with more passes is invalid", async () => {
    const loop = (repeat: Record<string, unknown>) => oneStep({ do: clone(), repeat: { until: { type: "lit", value: false }, ...repeat } });
    const { runner, calls } = host({ limits: { repeatPasses: 4 } });
    const result = await runner.start(manual(loop({})));
    expect(result.status).toBe("failed");
    expect(calls).toHaveLength(4);
    expect(JSON.stringify(endOf(result.entries, "only/s"))).toContain("The limit repeatPasses is 4");
    checkTrace(result.entries);
    const strict = host({ limits: { repeatPasses: 4 } });
    const invalid = await strict.runner.start(manual(loop({ passes: 5 })));
    expect(invalid.status).toBe("invalid");
    expect(strict.calls).toEqual([]);
  });

  test("the limit repeatPasses counts the passes of each matrix row", async () => {
    const doc = oneStep({ do: clone(), repeat: { until: eq(ref("pass", "number"), 3) } }) as { value: { jobs: { only: { value: Record<string, unknown> } } } };
    doc.value.jobs.only.value["matrix"] = { type: "matrix", value: { axes: { row: { type: "list", value: [1, 2] } } } };
    const { runner, calls } = host({ limits: { repeatPasses: 5 } });
    const result = await runner.start(manual(doc));
    expect(result.status).toBe("failed");
    expect(calls).toHaveLength(5);
    expect(passesOf(result.entries)).toHaveLength(5);
    const ended = result.entries.flatMap((e) => (e.type === "step-end" && !e.instance.includes("#") ? [e] : []));
    expect(ended.map((e) => e.status).sort()).toEqual(["failed", "succeeded"]);
    expect(JSON.stringify(ended)).toContain("no passes left");
    checkTrace(result.entries);
  });

  test("within ends the loop before a pass that starts too late, and during a pass", async () => {
    const late = host();
    const pending = late.runner.start(manual(oneStep({ do: clone(), repeat: { until: { type: "lit", value: false }, every: 10, within: 25 } })));
    await advance(late.clock, 40_000);
    const result = await pending;
    expect(result.status).toBe("failed");
    expect(late.calls).toHaveLength(3);
    expect(passesOf(result.entries).map((e) => e.due! - e.time)).toEqual([10_000, 10_000, 10_000]);
    expect(JSON.stringify(endOf(result.entries, "only/s"))).toContain("ends before the pass 4");
    checkTrace(result.entries);
    const hang = (call: ProcedureCall): Promise<unknown> =>
      new Promise((_resolve, reject) => {
        call.signal.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
    const cut = host({}, { "git.clone": hang });
    const held = cut.runner.start(manual(oneStep({ do: clone(), repeat: { until: { type: "lit", value: true }, within: 2 } })));
    await advance(cut.clock, 5000);
    const during = await held;
    expect(during.status).toBe("failed");
    expect(endOf(during.entries, "only/s#1")).toMatchObject({ status: "timed-out" });
    expect(JSON.stringify(endOf(during.entries, "only/s"))).toContain("ended during the pass 1");
    checkTrace(during.entries);
  });

  test("an error in until fails the step after the pass, and a carry above 10,000 bytes fails it too", async () => {
    const { runner, calls } = host();
    const bad = await runner.start(manual(oneStep({ do: clone(), repeat: { until: { type: ["ops", "add"], value: ["x", { type: "record", value: {} }] } } })));
    expect(bad.status).toBe("failed");
    expect(calls).toHaveLength(1);
    expect(passesOf(bad.entries)).toEqual([]);
    expect(endOf(bad.entries, "only/s#1")).toMatchObject({ status: "succeeded" });
    expect(JSON.stringify(endOf(bad.entries, "only/s"))).toContain("The repeat rule failed after the pass 1");
    checkTrace(bad.entries);
    const big = host({}, { "git.clone": () => ({ text: "x".repeat(20_000) }) });
    const large = await big.runner.start(manual(oneStep({ do: clone(), repeat: { until: { type: "lit", value: false }, carry: ref("pass", "value", "text") } })));
    expect(large.status).toBe("failed");
    expect(big.calls).toHaveLength(1);
    expect(JSON.stringify(endOf(large.entries, "only/s"))).toContain("The limit is 10000");
  });

  test("a resume from each prefix of the record of a loop calls only the effects with no end", async () => {
    const full = await host({}, pages).runner.start(manual(reader()));
    const total = ends(full.entries);
    for (let cut = 1; cut < full.entries.length; cut++) {
      const store = memoryStore();
      copyRecord(store, full.run, full.entries.slice(0, cut));
      const { runner, calls } = host({ store }, pages);
      const resumed = await runner.resume(full.run);
      expect(resumed.status, `cut ${String(cut)}`).toBe("succeeded");
      expect(calls.length, `cut ${String(cut)}`).toBe(total - ends(full.entries.slice(0, cut)));
      expect(passesOf(resumed.entries), `cut ${String(cut)}`).toEqual(passesOf(full.entries).map((e) => ({ ...e, time: expect.any(Number) })));
      checkTrace(resumed.entries);
    }
  });

  test("a resume in the middle of a loop reads the pass entries and does not evaluate until or carry again", async () => {
    const full = await host({}, pages).runner.start(manual(reader()));
    const second = full.entries.findIndex((e) => e.type === "pass" && e.pass === 2);
    // A changed carry: the next pass reads the recorded carry, not a new value of the expression carry.
    const moved = full.entries.slice(0, second + 1).map((e) => (e.type === "pass" && e.pass === 2 ? { ...e, carry: "pX" } : e));
    const store = memoryStore();
    copyRecord(store, full.run, moved);
    const a = host({ store }, pages);
    const resumed = await a.runner.resume(full.run);
    expect(resumed.status, resumed.why).toBe("succeeded");
    expect(a.calls.map((c) => c.inputs["cursor"])).toEqual(["pX"]);
    expect(endOf(resumed.entries, "only/s")).toMatchObject({ value: PAGES["pX"] });
    // A changed until: the loop ends at the recorded pass, with no call and no new evaluation.
    const ended = full.entries.slice(0, second + 1).map((e) => (e.type === "pass" && e.pass === 2 ? { ...e, until: true } : e));
    const other = memoryStore();
    copyRecord(other, full.run, ended);
    const b = host({ store: other }, pages);
    const stopped = await b.runner.resume(full.run);
    expect(stopped.status, stopped.why).toBe("succeeded");
    expect(b.calls).toEqual([]);
    expect(passesOf(stopped.entries)).toHaveLength(2);
    expect(endOf(stopped.entries, "only/s")).toMatchObject({ value: PAGES["p2"] });
    checkTrace(stopped.entries);
  });

  test("a resume during the wait of every waits only the rest of the time", async () => {
    const doc = oneStep({ do: clone(), repeat: { until: eq(ref("pass", "number"), 2), every: 600 } });
    const store = memoryStore();
    const a = host({ store, holder: "a" });
    void a.runner.start(manual(doc));
    await a.clock.advance(1000);
    const [run] = (await store.open?.()) ?? [];
    if (run === undefined) throw new Error("no open run");
    const entries = await store.read(run);
    const [first] = passesOf(entries);
    expect(first).toMatchObject({ pass: 1, until: false, due: 1_000_000 + 600_000 });
    expect(a.calls).toHaveLength(1);
    // A second runner resumes the copy of the record. The wait releases the lease, so the copy has no live lease.
    const copy = memoryStore();
    copyRecord(copy, run, entries);
    const b = host({ store: copy, holder: "b" });
    await b.clock.advance(300_000);
    const resumed = b.runner.resume(run);
    await advance(b.clock, 290_000, 10_000);
    expect(b.calls).toEqual([]);
    await advance(b.clock, 20_000, 10_000);
    const result = await resumed;
    expect(result.status, result.why).toBe("succeeded");
    expect(b.calls).toHaveLength(1);
    expect(passesOf(result.entries).map((e) => e.pass)).toEqual([1, 2]);
    checkTrace(result.entries);
  });
});
