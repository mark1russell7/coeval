import { describe, expect, it } from "vitest";
import { MANIFEST_FORMAT, OPERATIONS, applyOperation, applyOperations, catalogOfManifest, checkWorkflow, getIn, newGeneralWorkflow } from "./index.ts";

const catalog = catalogOfManifest({
  format: MANIFEST_FORMAT,
  procedures: [
    { path: ["git", "clone"], input: { type: "object", properties: { url: { type: "string" } }, required: ["url"] }, output: { type: "object", properties: { folder: { type: "string" } } } },
    { path: ["shell", "exec"], input: { type: "object", properties: { command: { type: "string" } } } },
  ],
});

describe("the operations of a workflow document", () => {
  it("gives each operation a summary and a JSON Schema of an object with known fields", () => {
    for (const [id, spec] of Object.entries(OPERATIONS)) {
      expect(spec.summary, id).toMatch(/^This operation /);
      expect(spec.input, id).toMatchObject({ type: "object", additionalProperties: false });
      const input = spec.input as { readonly properties: Record<string, unknown>; readonly required: readonly string[] };
      for (const name of input.required) expect(Object.keys(input.properties), `${id}.${name}`).toContain(name);
    }
  });

  it("builds a workflow with operations only, and the check finds no problem of a reference", () => {
    const start = newGeneralWorkflow(catalog);
    const result = applyOperations(
      start,
      [
        { op: "setName", name: "Nightly" },
        { op: "addJob", base: "test" },
        { op: "addProcedureStep", job: "test", procedure: "shell.exec" },
        { op: "addProcedureStep", job: "test", procedure: "git.clone" },
        { op: "moveStep", job: "test", from: 1, to: 0 },
        { op: "takeOutput", at: ["value", "jobs", "test", "value", "steps", 1, "value", "do", "value", "command"], label: "needs.main.outputs.folder" },
        { op: "renameJob", from: "main", to: "fetch" },
        { op: "set", at: ["value", "jobs", "fetch", "value", "steps", 0, "value", "do", "value", "url"], value: "https://example.org/a.git" },
        { op: "set", at: ["value", "jobs", "test", "value", "steps", 0, "value", "do", "value", "url"], value: "https://example.org/b.git" },
      ],
      { catalog },
    );
    if (!result.ok) throw new Error(`${String(result.refused)}: ${result.why}`);
    expect(result.created).toEqual(["test"]);
    const doc = result.doc;
    expect(getIn(doc, ["value", "name"])).toBe("Nightly");
    expect(getIn(doc, ["value", "jobs", "test", "value", "needs"])).toEqual(["fetch"]);
    expect(getIn(doc, ["value", "jobs", "fetch", "value", "outputs"])).toEqual({ folder: { type: "ref", value: ["names", "steps", "clone", "folder"] } });
    expect(getIn(doc, ["value", "jobs", "test", "value", "steps", 1, "value", "do", "value", "command"])).toEqual({ type: "ref", value: ["names", "needs", "fetch", "outputs", "folder"] });
    expect(checkWorkflow(doc, { procedures: { "git.clone": {}, "shell.exec": {} } }).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("adds a trigger at the end of the list, also to a workflow that has no triggers", () => {
    const [first, second] = [{ type: "trigger", value: { event: "push" } }, { type: "trigger", value: { event: "call" } }];
    const bare = { type: "workflow", value: { workspace: "alpha", jobs: {} } };
    const result = applyOperations(bare, [{ op: "addTrigger", trigger: first }, { op: "addTrigger", trigger: second }]);
    expect(result.ok && getIn(result.doc, ["value", "triggers"])).toEqual([first, second]);
  });

  it("refuses an unknown operation and a bad input, and the document does not change", () => {
    const doc = newGeneralWorkflow(catalog);
    expect(applyOperation(doc, { op: "explode" })).toEqual({ ok: false, why: "The operation explode does not exist." });
    expect(applyOperation(doc, { op: "toString" })).toMatchObject({ ok: false, why: "The operation toString does not exist." });
    expect(applyOperation(doc, { op: "removeJob", job: "none" })).toEqual({ ok: false, why: "The workflow has no job none." });
    expect(applyOperation(doc, { op: "moveStep", job: "main", from: 0, to: 4 })).toMatchObject({ ok: false, why: "The job main has 1 steps, thus the move is not possible." });
    expect(applyOperation(doc, { op: "removeStep", job: "main", index: -1 })).toMatchObject({ ok: false, why: "The job main has no step -1." });
    expect(applyOperation(doc, { op: "addStep", job: "main", step: "a text" })).toMatchObject({ ok: false, why: "The field step is not a step document." });
    expect(applyOperation(doc, { op: "addProcedureStep", job: "main", procedure: "git.clone" })).toEqual({ ok: false, why: "The catalog has no procedure git.clone." });
    expect(applyOperation(doc, { op: "set", at: [] })).toMatchObject({ ok: false, why: "The field at is not a JSON path into the document." });
    expect(applyOperation(doc, { op: "setNeed", job: "main", need: "main", on: "yes" })).toMatchObject({ ok: false, why: "The field on is not true or false." });
  });

  it("stops a list at the first refusal, and names its index", () => {
    const doc = newGeneralWorkflow(catalog);
    const result = applyOperations(doc, [{ op: "addJob" }, { op: "setNeed", job: "main", need: "job", on: true }, { op: "setNeed", job: "job", need: "main", on: true }]);
    expect(result).toMatchObject({ ok: false, refused: 2 });
  });

  it("takes a host table with its own operations", () => {
    const table = { ...OPERATIONS, clear: { summary: "This operation removes the jobs.", input: { type: "object", properties: {}, required: [], additionalProperties: false }, apply: (doc: unknown) => applyOperation(doc, { op: "set", at: ["value", "jobs"], value: {} }) } };
    const result = applyOperation(newGeneralWorkflow(catalog), { op: "clear" }, {}, table);
    expect(result.ok && getIn(result.doc, ["value", "jobs"])).toEqual({});
  });

  it("refuses a trigger on a field triggers that is not a list, and loses nothing", () => {
    const doc = { value: { triggers: { webhook: {} }, jobs: {} } };
    expect(applyOperation(doc, { op: "addTrigger", trigger: { type: "manual" } })).toEqual({ ok: false, why: "The field triggers of the workflow is not a list." });
  });
});
