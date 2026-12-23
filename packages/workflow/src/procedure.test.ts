import { describe, expect, test } from "vitest";
import { SAMPLE_WORKFLOW, procedureOfWorkflow } from "./index.ts";

/** A small workflow with the given fields. */
const doc = (fields: Record<string, unknown>): unknown => ({
  type: "workflow",
  value: { name: "Small", workspace: "alpha", triggers: [{ type: ["trigger", "call"], value: {} }], jobs: {}, ...fields },
});

describe("the procedure of a workflow", () => {
  test("the sample gives its path, its workspace and an input schema of its inputs", () => {
    const result = procedureOfWorkflow(SAMPLE_WORKFLOW, { id: "release-1" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.procedure.path).toEqual(["workflow", "technical", "release-1"]);
    expect(result.procedure.workspace).toBe("technical");
    expect(result.procedure.input).toEqual({
      type: "object",
      properties: { channel: { enum: ["latest", "next"], description: "The channel of the release.", default: "latest" }, release: { type: "boolean", description: "Release after the build. A push gives false.", default: true } },
      additionalProperties: false,
    });
  });

  test("the path uses the id and the prefix, not the name", () => {
    const result = procedureOfWorkflow(doc({ name: "A new name" }), { id: "w-7", prefix: ["wf"] });
    expect(result.ok && result.procedure.path).toEqual(["wf", "alpha", "w-7"]);
    expect(result.ok && result.procedure.name).toBe("A new name");
  });

  test("each input type gives its schema, and a required input with no default is required", () => {
    const result = procedureOfWorkflow(
      doc({
        inputs: {
          text: { type: "string", required: true },
          count: { type: "number", default: 2 },
          flag: { type: "boolean", required: true, default: false },
          stage: { type: "environment" },
          free: {},
        },
      }),
      { id: "w" },
    );
    expect(result.ok && result.procedure.input).toEqual({
      type: "object",
      properties: { text: { type: "string" }, count: { type: "number", default: 2 }, flag: { type: "boolean", default: false }, stage: { type: "string" }, free: {} },
      required: ["text"],
      additionalProperties: false,
    });
  });

  test("each output of the workflow takes each value, and a record envelope gives the same fields", () => {
    const outputs = { folder: { type: "ref", value: ["names", "jobs", "build", "outputs", "folder"] }, size: 3 };
    const plain = procedureOfWorkflow(doc({ outputs }), { id: "w" });
    const wrapped = procedureOfWorkflow(doc({ outputs: { type: "record", value: outputs } }), { id: "w" });
    expect(plain.ok && plain.procedure.output).toEqual({ type: "object", properties: { folder: {}, size: {} }, additionalProperties: false });
    expect(wrapped).toEqual(plain);
  });

  test("a document that is not a workflow, a workflow with no name and a bad path segment give problems", () => {
    expect(procedureOfWorkflow({ type: "job", value: {} }, { id: "w" })).toMatchObject({ ok: false, problems: ["The document is not a workflow.", "The workflow has no name.", "The path segment \"\" is not 1 to 128 letters, digits, \"_\" or \"-\"."] });
    const unnamed = procedureOfWorkflow(doc({ name: "" }), { id: "w" });
    expect(unnamed.ok ? [] : unnamed.problems).toEqual(["The workflow has no name."]);
    const bad = procedureOfWorkflow(doc({ workspace: "a b" }), { id: "../x" });
    expect(bad.ok ? 0 : bad.problems.length).toBe(2);
  });
});
