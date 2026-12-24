import { decide, rebaseOf } from "@mark1russell7/coeval/versions";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { OPERATIONS, type Operation, SAMPLE_WORKFLOW, getIn, setIn, workflowChanges } from "./index.ts";

const algebra = workflowChanges();
const JOB = ["value", "jobs", "build", "value"] as const;
const words = (before: unknown, after: unknown): readonly string[] => algebra.diff(before, after).map((change) => algebra.changeText(change, before));

/** A workflow with random jobs, needs, triggers and steps. A step has one input, a condition or no more fields. */
const stepArb = fc.record({ id: fc.constantFrom("a", "b", "c", "d", "e"), proc: fc.constantFrom("git", "npm"), input: fc.option(fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constant({ type: "ref", value: ["names", "inputs", "x"] })), { nil: undefined }) });
const stepsArb = fc.uniqueArray(stepArb, { selector: (step) => step.id, maxLength: 5 }).map((steps) =>
  steps.map(({ id, proc, input }) => ({ type: "step", value: { id, do: { type: ["procedure", proc], value: input === undefined ? {} : { input } } } })),
);
const jobArb = fc.record({ steps: stepsArb, name: fc.option(fc.constantFrom("One", "Two"), { nil: undefined }), needs: fc.option(fc.subarray(["j", "k", "l"], { minLength: 1 }), { nil: undefined }) });
const docArb = fc
  .record({ name: fc.constantFrom("W", "V"), triggers: fc.array(fc.constantFrom("push", "manual").map((kind) => ({ type: ["trigger", kind], value: {} })), { maxLength: 3 }), jobs: fc.dictionary(fc.constantFrom("j", "k", "l"), jobArb, { maxKeys: 3 }) })
  .map(({ name, triggers, jobs }) => ({ type: "workflow", value: { name, triggers, jobs: Object.fromEntries(Object.entries(jobs).map(([id, value]) => [id, { type: "job", value }])) } }))
  .map((doc) => JSON.parse(JSON.stringify(doc)) as unknown);

const stepsOf = (doc: unknown, job: string): readonly unknown[] => (getIn(doc, ["value", "jobs", job, "value", "steps"]) as unknown[] | undefined) ?? [];
const idsOf = (doc: unknown, job: string): readonly unknown[] => stepsOf(doc, job).map((step) => getIn(step, ["value", "id"]));

describe("the changes of a workflow document", () => {
  it("applies the changes of a diff and gives the second document, for random documents", () => {
    fc.assert(
      fc.property(docArb, docArb, (before, after) => {
        const changes = algebra.diff(before, after);
        expect(changes.every((change) => algebra.isChange?.(change))).toBe(true);
        // A change is JSON data: a host stores it and sends it.
        const result = algebra.apply(before, JSON.parse(JSON.stringify(changes)) as Operation[]);
        expect(result).toMatchObject({ tag: "ok" });
        if (result.tag === "ok") expect(result.value).toEqual(after);
        expect(algebra.diff(after, after)).toEqual([]);
      }),
    );
  });

  it("keeps the target of each step change when a person drops any other change", () => {
    fc.assert(
      fc.property(stepsArb, stepsArb, fc.infiniteStream(fc.boolean()), (old, next, picks) => {
        const docOf = (steps: unknown): unknown => ({ type: "workflow", value: { jobs: { j: { type: "job", value: { steps } } } } });
        const [before, after] = [docOf(old), docOf(next)];
        const changes = algebra.diff(before, after);
        const keep = changes.flatMap((_change, at) => (picks.next().value === true ? [at] : []));
        const kept = keep.map((at) => changes[at] as Operation);
        const result = decide(algebra, { version: 1, doc: before }, { base: 1, changes }, keep);
        if (result.tag === "err") throw new Error(JSON.stringify(result.error));
        if (changes.some((change) => (change["at"] as unknown[] | undefined)?.length === 5)) return;
        const removed = kept.filter((change) => change.op === "removeStep").map((change) => idsOf(before, "j")[change["index"] as number]);
        const added = kept.filter((change) => change.op === "addStep").map((change) => getIn(change["step"], ["value", "id"]));
        expect(new Set(idsOf(result.value.doc, "j"))).toEqual(new Set([...idsOf(before, "j").filter((id) => !removed.includes(id)), ...added]));
        // A kept change of a field is in its step, and a dropped one is not.
        const target = (at: readonly (string | number)[]): unknown => stepsOf(before, "j")[at[5] as number];
        for (const [at, change] of changes.entries()) {
          if (change.op !== "set") continue;
          const path = change["at"] as (string | number)[];
          const id = getIn(target(path), ["value", "id"]);
          const now = getIn(stepsOf(result.value.doc, "j").find((step) => getIn(step, ["value", "id"]) === id), path.slice(6));
          expect(now).toEqual(keep.includes(at) ? change["value"] : getIn(target(path), path.slice(6)));
        }
      }),
    );
  });

  it("keeps a dropped change out of the document", () => {
    const named = setIn(SAMPLE_WORKFLOW, ["value", "name"], "Ship it");
    const after = setIn(named, [...JOB, "steps", 0, "value", "do", "value", "branch"], "next");
    const changes = algebra.diff(SAMPLE_WORKFLOW, after);
    expect(changes).toHaveLength(2);
    const result = decide(algebra, { version: 1, doc: SAMPLE_WORKFLOW }, { base: 1, changes }, [changes.findIndex((change) => change["value"] === "next")]);
    if (result.tag === "err") throw new Error(JSON.stringify(result.error));
    expect(result.value.doc).toEqual(setIn(SAMPLE_WORKFLOW, [...JOB, "steps", 0, "value", "do", "value", "branch"], "next"));
    expect(getIn(result.value.doc, ["value", "name"])).toBe("Build and release");
  });

  it("gives one change for a value of an input, a new order of steps, a removed job and a new trigger", () => {
    const steps = getIn(SAMPLE_WORKFLOW, [...JOB, "steps"]) as unknown[];
    const ref = [...JOB, "steps", 1, "value", "do", "value", "cwd"];
    expect(algebra.diff(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, ref, { type: "ref", value: ["names", "inputs", "x"] }))).toEqual([{ op: "set", at: ref, value: { type: "ref", value: ["names", "inputs", "x"] } }]);
    expect(algebra.diff(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, [...JOB, "steps"], [...steps].reverse()))).toEqual([{ op: "set", at: [...JOB, "steps"], value: [...steps].reverse() }]);
    const trigger = { type: ["trigger", "manual"], value: { id: "again" } };
    const triggers = getIn(SAMPLE_WORKFLOW, ["value", "triggers"]) as unknown[];
    expect(algebra.diff(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, ["value", "triggers"], [...triggers, trigger]))).toEqual([{ op: "addTrigger", trigger }]);
    const removed = algebra.apply(SAMPLE_WORKFLOW, [{ op: "removeJob", job: "build" }]);
    if (removed.tag === "err") throw new Error(removed.error.join());
    // The need of the other job goes with the job, thus it is not a change of its own.
    expect(algebra.diff(SAMPLE_WORKFLOW, removed.value)).toEqual([{ op: "removeJob", job: "build" }]);
  });

  it("gives words that name the step, the job, the old value and the new value", () => {
    const branch = [...JOB, "steps", 0, "value", "do", "value", "branch"];
    expect(words(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, branch, "next"))).toEqual(["Change the input “branch” of the step “Get the source” of the job “build” from \"main\" to \"next\""]);
    expect(words(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, branch, undefined))).toEqual(["Remove the input “branch” of the step “Get the source” of the job “build”, now \"main\""]);
    expect(words(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, ["value", "name"], "x".repeat(200)))[0]).toMatch(/^Change “name” of the workflow from "Build and release" to "x{78}…$/);
    expect(words(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, [...JOB, "name"], "Make"))).toEqual(["Change “name” of the job “build” from \"Build\" to \"Make\""]);
    expect(words(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, [...JOB, "steps", 1], undefined))).toEqual(["Remove the step “Test” of the job “build”"]);
  });

  it("gives words for each operation of the table, and the summary for an operation of a host", () => {
    const table = { ...OPERATIONS, mine: { summary: "This operation is of a host.", input: {}, apply: (doc: unknown) => ({ ok: true as const, doc }) } };
    const own = workflowChanges({ table });
    const inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>> = { set: { at: ["value", "name"], value: "N" }, setNeed: { job: "release", need: "build", on: true }, moveStep: { job: "build", from: 1, to: 0 }, removeStep: { job: "build", index: 1 } };
    for (const op of Object.keys(table)) {
      const text = own.changeText({ op, job: "build", from: "build", to: "b", name: "N", workspace: "w", label: "l", output: "o", procedure: "p", ...inputs[op] }, SAMPLE_WORKFLOW);
      expect(text, op).toMatch(op === "mine" ? /^mine: This operation is of a host\.$/ : /^(?:[A-Z][a-z]+ )/);
      expect(text, op).not.toContain("undefined");
    }
  });

  it("refuses a change that is not an operation, a change that does not fit and data that is no workflow", () => {
    const head = { version: 1, doc: SAMPLE_WORKFLOW };
    for (const bad of [null, {}, { op: "toString" }, { op: 3 }]) {
      expect(algebra.isChange?.(bad)).toBe(false);
      expect(decide(algebra, head, { base: 1, changes: [bad as unknown as Operation] }, [0])).toMatchObject({ tag: "err", error: { kind: "misfit" } });
    }
    expect(decide(algebra, head, { base: 1, changes: [{ op: "removeJob", job: "none" }] }, [0])).toMatchObject({ tag: "err", error: { kind: "misfit", problems: ["The workflow has no job none."] } });
    expect(decide(algebra, head, { base: 1, changes: [{ op: "set", at: ["type"], value: "other" }] }, [0])).toMatchObject({ tag: "err", error: { problems: ["The data is not a workflow document."] } });
    expect(algebra.read(algebra.empty())).toMatchObject({ tag: "ok" });
  });

  it("tells the words against the head document when the workflow has later edits", () => {
    const changes = algebra.diff(SAMPLE_WORKFLOW, setIn(SAMPLE_WORKFLOW, ["value", "name"], "Ship it"));
    const head = { version: 2, doc: setIn(SAMPLE_WORKFLOW, ["value", "name"], "Mine") };
    expect(rebaseOf(algebra, head, { base: 1, changes })?.words).toEqual(["Change “name” of the workflow from \"Mine\" to \"Ship it\""]);
  });
});
