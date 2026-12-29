// The laws of the change algebra of a workflow document: the diff, the inverse and the drop of a change.
import { decide, rebaseOf } from "@mark1russell7/coeval/versions";
import { canonicalJson, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type WorkflowChange, applyWorkflowChanges, diffWorkflow, inverseOf, isWorkflowChange, workflowChangePlace, workflowChangeText, workflowChanges } from "./index.ts";

/** The seed of the laws: `COEVAL_SEED`, or a fixed seed. Thus each local run makes the same documents, and each night makes new ones. */
const [SEED = 87] = seedsFrom(process.env["COEVAL_SEED"], [87]);
const OPTIONS = { seed: SEED, numRuns: 500 };

const step = (id: string, value: unknown = 1): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "echo"], value: { value } } } });
const job = (steps: readonly unknown[], more: Record<string, unknown> = {}): unknown => ({ type: "job", value: { ...more, steps } });
const flow = (jobs: Record<string, unknown>, more: Record<string, unknown> = {}): unknown => ({ type: "workflow", value: { workspace: "alpha", ...more, jobs } });

const done = (doc: unknown, changes: readonly WorkflowChange[]): unknown => {
  const result = applyWorkflowChanges(doc, changes);
  if (result.tag === "err") throw new Error(result.error.join(" "));
  return result.value;
};

const id = fc.constantFrom("a", "b", "c", "d", "e");
const value = fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constantFrom("x", "y", null), fc.record({ type: fc.constant("ref"), value: fc.array(id, { maxLength: 2 }) }));
const steps = fc.oneof(
  fc.uniqueArray(fc.record({ id, value }), { maxLength: 5, selector: (one) => one.id }).map((list) => list.map((one) => step(one.id, one.value))),
  fc.array(value, { maxLength: 3 }),
);
const jobs = fc.dictionary(
  id,
  fc.oneof(
    { weight: 6, arbitrary: fc.record({ steps, needs: fc.uniqueArray(id, { maxLength: 2 }), title: value }, { requiredKeys: ["steps"] }).map(({ steps: list, ...more }) => job(list, more)) },
    { weight: 1, arbitrary: value },
  ),
  { maxKeys: 4 },
);
const docs = fc.record({ jobs, name: value, triggers: fc.array(value, { maxLength: 2 }) }, { requiredKeys: ["jobs"] }).map(({ jobs: all, ...more }) => flow(all, more));

describe("the laws of the changes of a workflow", () => {
  it("the diff of two documents gives the second one, also after a write to a file", async () => {
    await fc.assert(
      fc.property(docs, docs, (before, after) => {
        const changes = JSON.parse(JSON.stringify(diffWorkflow(before, after))) as WorkflowChange[];
        expect(changes.every(isWorkflowChange)).toBe(true);
        expect(canonicalJson(done(before, changes))).toBe(canonicalJson(after));
      }),
      OPTIONS,
    );
  });

  it("the inverse of the changes gives the first document again", async () => {
    await fc.assert(
      fc.property(docs, docs, (before, after) => {
        const changes = diffWorkflow(before, after);
        const inverse = inverseOf(before, changes);
        expect(inverse.tag === "ok" && canonicalJson(done(done(before, changes), inverse.value))).toBe(canonicalJson(before));
      }),
      OPTIONS,
    );
  });

  it("each document has no change from itself", async () => {
    await fc.assert(fc.property(docs, (doc) => { expect(diffWorkflow(doc, structuredClone(doc))).toEqual([]); }), OPTIONS);
  });
});

describe("a dropped change", () => {
  it("leaves each kept change of the steps in place, for random steps and random decisions", async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(id, { maxLength: 5 }), fc.uniqueArray(fc.tuple(id, value), { maxLength: 5, selector: ([one]) => one }), fc.iterator(fc.boolean(), { minLength: Number.POSITIVE_INFINITY }), (old, next, picks) => {
        const [from, to] = [flow({ j: job(old.map((one) => step(one))) }), flow({ j: job(next.map(([one, now]) => step(one, now))) })];
        const changes = diffWorkflow(from, to);
        // A new order of the steps is one change of the whole list.
        fc.pre(changes.every((change) => change.op !== "set"));
        const keep = changes.flatMap((_change, at) => (picks.next().value === true ? [at] : []));
        const result = decide(workflowChanges("alpha"), { version: 1, doc: from }, { base: 1, changes }, keep);
        if (result.tag === "err") throw new Error(JSON.stringify(result.error));
        const expected = new Map<string, unknown>(old.map((one) => [one, step(one)]));
        for (const at of keep) {
          const change = changes[at] as Exclude<WorkflowChange, { op: "set" | "setText" | "renameJob" | "removeJob" }>;
          if (change.op === "removeStep") expected.delete(change.id);
          else expected.set((change.step as { value: { id: string } }).value.id, change.step);
        }
        const list = (result.value.doc as { value: { jobs: { j: { value: { steps: readonly { value: { id: string } }[] } } } } }).value.jobs.j.value.steps;
        expect(new Map(list.map((one) => [one.value.id, one]))).toEqual(expected);
        expect(result.value.decisions).toEqual(changes.map((_change, at) => (keep.includes(at) ? "kept" : "dropped")));
      }),
      OPTIONS,
    );
  });

  const before = flow({ build: job([step("get"), step("make"), step("send")]), old: job([step("one")]) }, { name: "Build" });

  it("leaves the place of the other new steps and the other edits", () => {
    const after = flow({ build: job([step("first"), step("get"), step("test"), step("lint"), step("make", 2)]), old: job([step("one")]) }, { name: "Build" });
    const changes = diffWorkflow(before, after);
    expect(changes.map(workflowChangeText)).toEqual([
      "The step make of the job build changes: the input value from 1 to 2",
      "The step first is new in the job build",
      "The step test is new in the job build",
      "The step lint is new in the job build",
      "The step send of the job build goes",
    ]);
    // With no `test`, the step `lint` comes after `get`. The edit of `make` finds its step by its id, although a new step moved it.
    const kept = changes.filter((change) => workflowChangePlace(change).step !== "test");
    expect(done(before, kept)).toEqual(flow({ build: job([step("first"), step("get"), step("lint"), step("make", 2)]), old: job([step("one")]) }, { name: "Build" }));
    expect(done(before, kept.toReversed())).toEqual(done(before, kept));
  });

  it("does not write over a later edit of a person", () => {
    const changes = diffWorkflow(before, flow({ build: job([step("get", 5), step("make"), step("send")]), old: job([step("one")]) }, { name: "Build" }));
    const now = flow({ build: job([step("get", 7), step("make"), step("send")]), old: job([step("one")]) }, { name: "Build" });
    expect(applyWorkflowChanges(now, changes)).toEqual({ tag: "err", error: ["The step get of the job build is not as it was at the time of the proposal."] });
  });

  it("does not make a part of a new job that a person dropped", () => {
    expect(applyWorkflowChanges(before, [{ op: "set", at: ["value", "jobs", "gone", "value", "title"], value: "x" }])).toEqual({ tag: "err", error: ["The workflow has no job gone."] });
    expect(applyWorkflowChanges(before, [{ op: "addStep", job: "gone", after: [], step: step("x") }])).toMatchObject({ tag: "err" });
  });
});

describe("the words and the places of the changes", () => {
  it("names the job, the field and the values", () => {
    const before = flow({ a: job([step("one")], { needs: ["b"] }), b: job([]) }, { name: "Old", keep: 1 });
    const after = flow({ a: job([step("one")], { title: "A" }), c: job([step("x"), step("y")]) }, { name: "New", summary: "Text" });
    const changes = diffWorkflow(before, after);
    expect(changes.map(workflowChangeText)).toEqual([
      "The field name changes from “Old” to “New”",
      "The field summary is new: “Text”",
      "The field keep goes. It was 1",
      "The job c is new, with 2 steps",
      "The field title of the job a is new: “A”",
      "The field needs of the job a goes. It was [\"b\"]",
      "The job b goes, with each need of it",
    ]);
    expect(changes.map(workflowChangePlace)).toEqual([{}, {}, {}, { job: "c" }, { job: "a" }, { job: "a" }, { job: "b" }]);
  });

  it("names the fields that change in a step, and counts the fields after the third one", () => {
    const text = (before: unknown, after: unknown): string => workflowChangeText({ op: "editStep", job: "a", id: "x", before, step: after });
    const make = (fields: Record<string, unknown>, input: Record<string, unknown>, type: readonly string[] = ["procedure", "echo"]): unknown => ({ type: "step", value: { id: "x", ...fields, do: { type, value: input } } });
    expect(text(make({}, { a: 1 }), make({ if: { type: "ref", value: ["b"] } }, {}, ["procedure", "log"]))).toBe(
      'The step x of the job a changes: the procedure from ["procedure","echo"] to ["procedure","log"], the input a goes, it was 1, the field if is new, {"type":"ref","value":["b"]}',
    );
    expect(text(make({}, { p: { q: 1 } }), make({}, { p: { q: 2 } }))).toBe("The step x of the job a changes: the input p.q from 1 to 2");
    expect(text(make({}, {}), make({}, { a: 1, b: 2, c: 3, d: 4, e: 5 }))).toMatch(/the input c is new, 3, and 2 more fields$/);
  });

  it("refuses a value that is no change, and tells the words against a later edit", () => {
    const head = { version: 2, doc: flow({}, { name: "Mine" }) };
    const changes = diffWorkflow(flow({}, { name: "Old" }), flow({}, { name: "New" }));
    expect(decide(workflowChanges(), head, { base: 1, changes: [{ op: "constructor" } as unknown as WorkflowChange] }, [0])).toMatchObject({ tag: "err", error: { problems: ["The list has a value that is not a change of a workflow."] } });
    expect(decide(workflowChanges(), head, { base: 1, changes }, [0])).toMatchObject({ tag: "err", error: { problems: ["The field name is not as it was at the time of the proposal."] } });
    expect(rebaseOf(workflowChanges(), head, { base: 1, changes })?.words).toEqual(["The field name changes from “Old” to “New”"]);
    expect(workflowChanges().empty()).toEqual({ type: "workflow", value: {} });
  });

  it("gives the algebra of a workspace: the empty workflow, and a read that refuses another document", () => {
    const algebra = workflowChanges("alpha");
    expect(algebra.empty()).toEqual({ type: "workflow", value: { workspace: "alpha" } });
    expect(algebra.read({ type: "view", value: {} }).tag).toBe("err");
    expect(done(algebra.empty(), algebra.diff(algebra.empty(), flow({ a: job([step("one")]) })))).toEqual(flow({ a: job([step("one")]) }));
    expect([{ op: "set", at: [] }, { op: "move" }, { op: "addStep", job: "a", step: {} }, 1].some(isWorkflowChange)).toBe(false);
  });
});
