import { seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import { type WorkflowOfSet, checkWorkflow, procedureOfWorkflow, recursionDepthOf, workflowCallCycles, workflowDependents } from "./index.ts";

/** The seed of the property tests: `COEVAL_SEED`, or a fixed seed. Thus each local run makes the same sets, and each night makes new ones. */
const [SEED = 53] = seedsFrom(process.env["COEVAL_SEED"], [53]);

const ref = (...path: readonly unknown[]) => ({ type: "ref", value: ["names", ...path] });
const call = (id: string, value: Readonly<Record<string, unknown>> = {}) => ({ type: ["procedure", "workflow", "team", id], value });
const step = (fields: Readonly<Record<string, unknown>>) => ({ type: "step", value: fields });
const job = (steps: readonly unknown[], fields: Readonly<Record<string, unknown>> = {}) => ({ type: "job", value: { steps, ...fields } });
const flow = (id: string, jobs: Readonly<Record<string, unknown>>, fields: Readonly<Record<string, unknown>> = {}): WorkflowOfSet => ({
  id,
  doc: { type: "workflow", value: { name: id, workspace: "team", triggers: [], jobs, ...fields } },
});
/** A workflow that calls each given workflow in its own step, and reads no output. */
const caller = (id: string, ...targets: readonly string[]): WorkflowOfSet => flow(id, { main: job(targets.map((target, index) => step({ id: `s${String(index)}`, do: call(target) }))) });

describe("the workflows that call a workflow", () => {
  test("each caller comes with the outputs that its steps and its job outputs read, in the order of the set", () => {
    const set = [
      flow("late", { main: job([step({ id: "b", do: call("build") }), step({ id: "n", if: ref("steps", "b", "ready"), do: { type: ["procedure", "mail", "send"], value: { text: { type: "template", value: ["In ", ref("steps", "b", "folder")] } } }, env: { SIZE: ref("steps", "b", "size") } })]) }),
      caller("build"),
      caller("other", "late"),
      flow("early", { main: job([step({ id: "b", do: call("build") })], { outputs: { out: ref("steps", "b", "folder"), deep: ref("steps", "b", "report", "lines") } }) }),
      caller("silent", "build"),
    ];
    expect(workflowDependents(set, "build")).toEqual([
      { id: "late", outputs: ["folder", "ready", "size"], whole: false },
      { id: "early", outputs: ["folder", "report"], whole: false },
      { id: "silent", outputs: [], whole: false },
    ]);
  });

  test("a step id belongs to its job, and a read of a later step or of another call is not a read of this workflow", () => {
    const set = [
      caller("build"),
      caller("pack"),
      flow("two", {
        one: job([step({ id: "x", do: call("pack", { early: ref("steps", "y", "early") }) }), step({ id: "y", do: call("build") })], { outputs: { a: ref("steps", "x", "packed"), b: ref("steps", "y", "built") } }),
        two: job([step({ id: "x", do: call("build") })], { outputs: { c: ref("steps", "x", "second") } }),
      }),
    ];
    expect(workflowDependents(set, "build")).toEqual([{ id: "two", outputs: ["built", "second"], whole: false }]);
    expect(workflowDependents(set, "pack")).toEqual([{ id: "two", outputs: ["packed"], whole: false }]);
  });

  test("a read of all the outputs is whole: a reference with no output, the name steps alone and a call in an input", () => {
    const reader = (id: string, value: unknown) => flow(id, { main: job([step({ id: "b", do: call("build") }), step({ id: "s", do: { type: ["procedure", "mail", "send"], value: { value } } })]) });
    const nested = flow("nested", { main: job([step({ id: "s", do: { type: ["procedure", "mail", "send"], value: { value: call("build") } } })]) });
    const literal = flow("literal", { main: job([step({ id: "s", do: { type: ["procedure", "mail", "send"], value: { value: { type: "lit", value: call("build") } } } })]) });
    const set = [caller("build"), reader("step", ref("steps", "b")), reader("steps", ref("steps")), nested, literal];
    expect(workflowDependents(set, "build")).toEqual(["step", "steps", "nested"].map((id) => ({ id, outputs: [], whole: true })));
  });

  test("a step in the mode start reads the id of the run, not an output, and it is still a call", () => {
    const run = job([step({ id: "b", mode: "start", do: call("build") })], { outputs: { id: ref("steps", "b", "run"), all: ref("steps", "b") } });
    expect(workflowDependents([caller("build"), flow("starter", { main: run })], "build")).toEqual([{ id: "starter", outputs: [], whole: false }]);
    expect(workflowCallCycles([flow("a", { main: job([step({ id: "s", mode: "start", do: call("a") })]) })])).toEqual([{ workflows: ["a"], path: ["a", "a"] }]);
  });

  test("the repeat rule of a step reads the outputs of its own call through pass.value", () => {
    const repeat = { until: ref("pass", "value", "done"), carry: ref("pass", "value", "cursor"), passes: 5 };
    const set = [caller("poll"), flow("loop", { main: job([step({ id: "p", do: call("poll", { from: ref("pass", "carry") }), repeat })]) })];
    expect(workflowDependents(set, "poll")).toEqual([{ id: "loop", outputs: ["cursor", "done"], whole: false }]);
  });

  test("a workflow that calls itself is its own caller, and an unknown id has no callers", () => {
    expect(workflowDependents([caller("a", "a")], "a")).toEqual([{ id: "a", outputs: [], whole: false }]);
    expect(workflowDependents([caller("a", "gone")], "gone")).toEqual([]);
  });

  test("the path of a call has the prefix and the workspace of the called workflow, as procedureOfWorkflow gives them", () => {
    const target = caller("b");
    const made = procedureOfWorkflow(target.doc, { id: "b", prefix: ["wf", "v1"] });
    const path = made.ok ? made.procedure.path : [];
    const set = [target, flow("a", { main: job([step({ id: "s", do: { type: ["procedure", ...path], value: {} } })]) }), caller("old", "b")];
    expect(workflowDependents(set, "b", { prefix: ["wf", "v1"] }).map((one) => one.id)).toEqual(["a"]);
    expect(workflowDependents(set, "b").map((one) => one.id)).toEqual(["old"]);
    expect(workflowDependents([{ id: "b", doc: { type: "workflow", value: { workspace: "elsewhere" } } }, caller("old", "b")], "b")).toEqual([]);
  });
});

describe("the cycles of calls", () => {
  test("a call to itself, a cycle of two and a cycle of three are groups, and a chain is not", () => {
    const set = [caller("start", "a"), caller("a", "b"), caller("b", "c"), caller("c", "a", "end"), caller("end"), caller("x", "y"), caller("y", "x"), caller("self", "self", "x")];
    expect(workflowCallCycles(set)).toEqual([
      { workflows: ["a", "b", "c"], path: ["a", "b", "c", "a"] },
      { workflows: ["x", "y"], path: ["x", "y", "x"] },
      { workflows: ["self"], path: ["self", "self"] },
    ]);
    expect(workflowCallCycles([caller("start", "a"), caller("a", "b"), caller("b")])).toEqual([]);
  });

  test("the path is a shortest cycle through the first workflow of the group", () => {
    const set = [caller("a", "b", "d"), caller("b", "c"), caller("c", "a"), caller("d", "a")];
    expect(workflowCallCycles(set)).toEqual([{ workflows: ["a", "b", "c", "d"], path: ["a", "d", "a"] }]);
  });

  test("the first workflow with an id counts, thus the edited document goes before the saved ones", () => {
    const saved = [caller("a", "b"), caller("b")];
    expect(workflowCallCycles(saved)).toEqual([]);
    expect(workflowCallCycles([caller("b", "a"), ...saved])).toEqual([{ workflows: ["b", "a"], path: ["b", "a", "b"] }]);
  });

  test("a call in an input makes a cycle, and documents of another form make none and do not throw", () => {
    const nested = flow("a", { main: job([step({ id: "s", do: { type: ["procedure", "mail", "send"], value: { text: call("a") } } })]) });
    expect(workflowCallCycles([nested])).toEqual([{ workflows: ["a"], path: ["a", "a"] }]);
    const odd: readonly unknown[] = [undefined, null, 7, "text", [], {}, { type: "workflow" }, { type: "workflow", value: { jobs: { j: 1, k: { type: "job", value: { steps: [2, { type: "step", value: { do: 3, repeat: 4 } }] } } } } }, { type: "job", value: { jobs: {} } }];
    const set = odd.map((doc, index) => ({ id: `o${String(index)}`, doc }));
    expect(workflowCallCycles(set)).toEqual([]);
    expect(set.flatMap(({ id }) => workflowDependents(set, id))).toEqual([]);
  });
});

describe("on random sets of workflows", () => {
  /** A random graph of calls: for each workflow, the indices of the workflows that it calls. An index past the end is a call of an unknown workflow. */
  const graphs = fc.integer({ min: 0, max: 7 }).chain((n) => fc.array(fc.uniqueArray(fc.nat(n), { maxLength: 3 }), { minLength: n, maxLength: n }));
  const nameOf = (index: number): string => `w${String(index)}`;
  const setOf = (graph: readonly (readonly number[])[]): readonly WorkflowOfSet[] => graph.map((targets, index) => caller(nameOf(index), ...targets.map(nameOf)));

  test("the groups are the workflows that reach each other, and each path is a shortest closed walk of calls", async () => {
    await fc.assert(
      fc.property(graphs, (graph) => {
        const n = graph.length;
        // The oracle: the count of calls of the shortest walk of one call or more between each two workflows (Floyd and Warshall).
        const far = graph.map((targets) => Array.from({ length: n }, (_, to) => (targets.includes(to) ? 1 : Infinity)));
        const at = (from: number, to: number): number => far[from]?.[to] ?? Infinity;
        for (let via = 0; via < n; via += 1) for (let from = 0; from < n; from += 1) for (let to = 0; to < n; to += 1) (far[from] as number[])[to] = Math.min(at(from, to), at(from, via) + at(via, to));
        const all = graph.map((_, index) => index);
        const groups = all.filter((i) => at(i, i) < Infinity && !all.some((j) => j < i && at(i, j) + at(j, i) < Infinity)).map((i) => all.filter((j) => at(i, j) + at(j, i) < Infinity));

        const cycles = workflowCallCycles(setOf(graph));
        expect(cycles.map((cycle) => cycle.workflows)).toEqual(groups.map((group) => group.map(nameOf)));
        cycles.forEach(({ path }, index) => {
          const steps = path.map((name) => Number(name.slice(1)));
          const first = groups[index]?.[0] as number;
          expect([steps[0], steps.at(-1), steps.length - 1]).toEqual([first, first, at(first, first)]);
          for (let hop = 1; hop < steps.length; hop += 1) expect(graph[steps[hop - 1] as number]).toContain(steps[hop]);
        });
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  test("the callers of a workflow are the workflows with a call of it, with each output that they read", async () => {
    const names = fc.uniqueArray(fc.constantFrom("folder", "size", "Zeta", "a.b"), { maxLength: 3 });
    const sets: fc.Arbitrary<Record<string, string[]>[]> = fc.array(fc.dictionary(fc.constantFrom("w0", "w1", "w2", "w3"), names, { maxKeys: 3 }), { maxLength: 4 });
    await fc.assert(
      fc.property(sets, (reads) => {
        const set = reads.map((targets, index) => {
          const calls = Object.entries(targets);
          const outputs = Object.fromEntries(calls.flatMap(([id, outs]) => outs.map((out) => [`${id}-${out}`, ref("steps", id, out)])));
          return flow(nameOf(index), { main: job(calls.map(([id]) => step({ id, do: call(id) })), { outputs }) });
        });
        for (const { id } of set) {
          const callers = reads.flatMap((targets, index) => (targets[id] === undefined ? [] : [{ id: nameOf(index), outputs: [...targets[id]].sort(), whole: false }]));
          expect(workflowDependents(set, id)).toEqual(callers);
        }
      }),
      { seed: SEED, numRuns: 300 },
    );
  });
});

describe("a workflow that states a recursion limit", () => {
  /** This function gives a workflow with a recursion rule. */
  const limited = ({ id, doc }: WorkflowOfSet, recursion: unknown = { depth: 3 }): WorkflowOfSet => ({ id, doc: { type: "workflow", value: { ...(doc as { readonly value: object }).value, recursion } } });

  test("the reader gives the depth, and a value of another form states no limit", () => {
    expect(recursionDepthOf(limited(caller("a")).doc)).toBe(3);
    expect(recursionDepthOf(caller("a").doc)).toBeUndefined();
    for (const bad of [null, 3, {}, { depth: 0 }, { depth: 1.5 }, { depth: "3" }]) expect(recursionDepthOf(limited(caller("a"), bad).doc)).toBeUndefined();
    expect(recursionDepthOf("text")).toBeUndefined();
    expect(recursionDepthOf({ type: "job", value: { recursion: { depth: 3 } } })).toBeUndefined();
  });

  test("the check refuses a bad rule, and a depth above the limit of the runner", () => {
    const found = (recursion: unknown, maxRecursion?: number) => checkWorkflow(limited(caller("a", "b"), recursion).doc, maxRecursion === undefined ? {} : { maxRecursion }).filter((issue) => issue.code !== "triggers-none").map((issue) => [issue.level, issue.code, issue.at.join("/")]);
    expect(found({ depth: 3 })).toEqual([]);
    expect(found({ depth: 8 }, 8)).toEqual([]);
    expect(found({ depth: 9 }, 8)).toEqual([["error", "recursion-depth", "value/recursion/depth"]]);
    for (const bad of [{ depth: 0 }, { depth: 1.5 }, {}, { depth: 2, more: 1 }, true]) expect(found(bad).map(([level]) => level)).toContain("error");
  });

  test("with the option unlimited, a limit takes away only the cycles through its workflow", () => {
    const set = [limited(caller("a", "b")), caller("b", "a", "c"), caller("c", "b")];
    expect(workflowCallCycles(set)).toEqual([{ workflows: ["a", "b", "c"], path: ["a", "b", "a"] }]);
    // The cycle of b and c does not go through a, thus it has no limit.
    expect(workflowCallCycles(set, { unlimited: true })).toEqual([{ workflows: ["b", "c"], path: ["b", "c", "b"] }]);
    expect(workflowCallCycles([limited(caller("a", "a"))], { unlimited: true })).toEqual([]);
  });

  test("the cycles with no limit are the cycles of the set without the workflows that state a limit", async () => {
    const sets = fc.array(fc.record({ targets: fc.uniqueArray(fc.nat({ max: 5 }), { maxLength: 3 }), limit: fc.boolean() }), { maxLength: 6 });
    await fc.assert(
      fc.property(sets, (rows) => {
        const set = rows.map(({ targets, limit }, index) => {
          const one = caller(`w${String(index)}`, ...targets.map((target) => `w${String(target)}`));
          return limit ? limited(one) : one;
        });
        expect(workflowCallCycles(set, { unlimited: true })).toEqual(workflowCallCycles(set.filter((_, index) => rows[index]?.limit === false)));
      }),
      { seed: SEED, numRuns: 300 },
    );
  });
});
