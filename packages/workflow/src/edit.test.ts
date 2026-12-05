import { describe, expect, it } from "vitest";
import { addJob, addStep, checkWorkflow, freeId, getIn, moveStep, refChoices, removeJob, renameJob, SAMPLE_WORKFLOW, scopeAt, setIn, setNeed } from "./index.ts";

const step = (id: string): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "shell", "run"], value: {} } } });

describe("the edits of a workflow", () => {
  it("sets and removes a value at a path, and keeps the original", () => {
    const doc = { a: [1, { b: 2 }] };
    expect(setIn(doc, ["a", 1, "b"], 3)).toEqual({ a: [1, { b: 3 }] });
    expect(setIn(doc, ["a", 0], undefined)).toEqual({ a: [{ b: 2 }] });
    expect(setIn(doc, ["c", "d"], 1)).toEqual({ a: [1, { b: 2 }], c: { d: 1 } });
    expect(doc).toEqual({ a: [1, { b: 2 }] });
    expect(getIn(doc, ["a", 1, "b"])).toBe(2);
  });

  it("adds a job with a free id, and removes it from the needs", () => {
    expect(freeId(["job", "job-2"], "job")).toBe("job-3");
    const { doc, id } = addJob(SAMPLE_WORKFLOW, "build", [step("one")]);
    expect(id).toBe("build-2");
    const needed = setNeed(doc, "release", id, true);
    expect(needed.ok).toBe(true);
    if (!needed.ok) return;
    expect(getIn(needed.doc, ["value", "jobs", "release", "value", "needs"])).toEqual(["build", "build-2"]);
    expect(getIn(removeJob(needed.doc, id), ["value", "jobs", "release", "value", "needs"])).toEqual(["build"]);
    expect(checkWorkflow(removeJob(needed.doc, id))).toEqual([]);
  });

  it("refuses a need that makes a cycle", () => {
    const result = setNeed(SAMPLE_WORKFLOW, "build", "release", true);
    expect(result).toMatchObject({ ok: false });
    expect(setNeed(SAMPLE_WORKFLOW, "build", "build", true)).toMatchObject({ ok: false });
  });

  it("renames a job, with its needs and the references to it", () => {
    const result = renameJob(SAMPLE_WORKFLOW, "build", "compile");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(getIn(result.doc, ["value", "jobs"]) as object)).toEqual(["compile", "release"]);
    expect(checkWorkflow(result.doc)).toEqual([]);
    expect(JSON.stringify(result.doc)).not.toContain('"needs","build"');
    expect(renameJob(SAMPLE_WORKFLOW, "build", "release")).toMatchObject({ ok: false });
    expect(renameJob(SAMPLE_WORKFLOW, "build", "9x")).toMatchObject({ ok: false });
  });

  it("adds and moves steps, and the check finds a step that reads a later step", () => {
    const added = addStep(SAMPLE_WORKFLOW, "build", step("first"), 0);
    expect(getIn(added, ["value", "jobs", "build", "value", "steps", 0, "value", "id"])).toBe("first");
    const moved = moveStep(SAMPLE_WORKFLOW, "build", 0, 1);
    expect(checkWorkflow(moved).map((issue) => issue.code)).toContain("ref-name");
  });

  it("offers only the values that a position can read", () => {
    const labels = (at: readonly (string | number)[]) => refChoices(SAMPLE_WORKFLOW, at).map((choice) => choice.label);
    const second = ["value", "jobs", "build", "value", "steps", 1, "value", "do"];
    expect(labels(second)).toEqual(expect.arrayContaining(["inputs.channel", "matrix.version", "steps.source.folder"]));
    const first = ["value", "jobs", "build", "value", "steps", 0, "value", "do"];
    expect(labels(first)).not.toContain("steps.source.folder");
    const release = ["value", "jobs", "release", "value", "steps", 0, "value", "do"];
    expect(labels(release)).toContain("needs.build.outputs.folder");
    expect(labels(release)).not.toContain("matrix.version");
    expect(scopeAt(SAMPLE_WORKFLOW, ["value", "triggers", 0])?.names.size).toBe(0);
    for (const choice of refChoices(SAMPLE_WORKFLOW, second)) {
      const doc = setIn(SAMPLE_WORKFLOW, [...second, "value", "probe"], choice.doc);
      expect(checkWorkflow(doc).filter((issue) => issue.code.startsWith("ref")), choice.label).toEqual([]);
    }
  });
});
