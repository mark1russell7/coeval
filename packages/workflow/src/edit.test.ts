import { describe, expect, it } from "vitest";
import { addJob, addStep, checkWorkflow, freeId, getIn, moveStep, refChoices, removeJob, renameJob, SAMPLE_WORKFLOW, scopeAt, setIn, setNeed, MANIFEST_FORMAT, catalogOfManifest, proceduresOfCatalog, typeFits, typeOfInput } from "./index.ts";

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

describe("the typed values in scope (WF-43)", () => {
  const catalog = catalogOfManifest({
    format: MANIFEST_FORMAT,
    procedures: [
      {
        path: ["git", "clone"],
        output: {
          type: "object",
          properties: { folder: { type: "string" }, head: { type: "object", properties: { sha: { type: "string" }, parents: { type: "array", items: { type: "string" } } }, required: ["sha"] } },
          required: ["folder"],
          additionalProperties: false,
        },
      },
    ],
  });
  const second = ["value", "jobs", "build", "value", "steps", 1, "value", "do"];

  it("each value has its type, and the catalog gives each field of the output of an earlier step", () => {
    const choices = refChoices(SAMPLE_WORKFLOW, second, [], catalog);
    const typeOf = (label: string) => choices.find((choice) => choice.label === label)?.type;
    expect(typeOf("inputs.channel")).toEqual({ kind: "choice", choices: ["latest", "next"] });
    expect(typeOf("steps.source.folder")).toEqual({ kind: "text" });
    expect(typeOf("steps.source.head.sha")).toEqual({ kind: "text" });
    expect(typeOf("steps.source.head.parents")).toEqual({ kind: "list", items: { kind: "text" } });
    expect(typeOf("steps.source")?.kind).toBe("record");
    expect(choices.filter((choice) => choice.label === "steps.source.folder")).toHaveLength(1);
    for (const choice of choices) {
      const doc = setIn(SAMPLE_WORKFLOW, [...second, "value", "probe"], choice.doc);
      expect(checkWorkflow(doc).filter((issue) => issue.code.startsWith("ref")), choice.label).toEqual([]);
    }
  });

  it("without a catalog, a step offers only its known reads, with no type", () => {
    const choices = refChoices(SAMPLE_WORKFLOW, second);
    expect(choices.filter((choice) => choice.group === "steps").map((choice) => [choice.label, choice.type])).toEqual([["steps.source.folder", undefined]]);
  });

  it("the first step reads no step output, also with a catalog", () => {
    const first = ["value", "jobs", "build", "value", "steps", 0, "value", "do"];
    expect(refChoices(SAMPLE_WORKFLOW, first, [], catalog).some((choice) => choice.group === "steps")).toBe(false);
  });

  it("the check finds a read of a field that the output does not have, and an input of the wrong kind", () => {
    const withInputs = catalogOfManifest({
      format: MANIFEST_FORMAT,
      procedures: [
        { path: ["git", "clone"], output: { type: "object", properties: { folder: { type: "string" }, count: { type: "integer" } }, additionalProperties: false } },
        { path: ["pnpm", "test"], input: { type: "object", properties: { cwd: { type: "string" }, version: {}, flag: { type: "boolean" } } } },
      ],
    });
    const procedures = proceduresOfCatalog(withInputs);
    const codes = (doc: unknown) => checkWorkflow(doc, { procedures }).filter((issue) => issue.code === "ref-output" || issue.code === "ref-type");
    expect(codes(SAMPLE_WORKFLOW)).toEqual([]);
    const input = [...second, "value"];
    const wrongField = setIn(SAMPLE_WORKFLOW, [...input, "cwd"], { type: "ref", value: ["names", "steps", "source", "dir"] });
    expect(codes(wrongField).map((issue) => [issue.code, issue.level, issue.message])).toEqual([["ref-output", "error", "The output of the step source has no field dir."]]);
    const wrongKind = setIn(SAMPLE_WORKFLOW, [...input, "flag"], { type: "ref", value: ["names", "steps", "source", "count"] });
    expect(codes(wrongKind).map((issue) => [issue.code, issue.level, issue.message])).toEqual([["ref-type", "warning", "The input flag of pnpm.test has the kind boolean. The value has the type integer."]]);
    const choiceToText = setIn(SAMPLE_WORKFLOW, [...input, "cwd"], { type: "ref", value: ["names", "inputs", "channel"] });
    expect(codes(choiceToText)).toEqual([]);
  });

  it("an input declaration gives its type", () => {
    expect(typeOfInput({ type: "boolean" })).toEqual({ kind: "boolean" });
    expect(typeOfInput({ type: "string" })).toEqual({ kind: "text" });
    expect(typeOfInput({})).toEqual({ kind: "any" });
    expect(typeFits({ kind: "integer" }, "number")).toBe(true);
    expect(typeFits({ kind: "number" }, "integer")).toBe(false);
    expect(typeFits({ kind: "choice", choices: ["a", 1] }, "text")).toBe(false);
    expect(typeFits({ kind: "text" }, "choice")).toBe(true);
    expect(typeFits({ kind: "list", items: { kind: "text" } }, "record")).toBe(false);
  });
});
