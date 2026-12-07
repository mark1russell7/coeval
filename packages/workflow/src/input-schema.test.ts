import { describe, expect, test } from "vitest";
import { type ProcedureInfo, checkWorkflow } from "./check.ts";
import { inputProblems, knownInputs } from "./input-schema.ts";
import { MANIFEST_FORMAT, catalogOfManifest } from "./catalog.ts";
import { catalogDiff, catalogHash } from "./stamp.ts";

const input = {
  type: "object",
  description: "The inputs of a count.",
  properties: { count: { type: "integer", minimum: 1 }, label: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
  required: ["count"],
};
const info: ProcedureInfo = { required: ["count"], input };

/** This function gives a workflow with one step that calls `item.count` with the value. */
function withStep(value: unknown): unknown {
  return {
    type: "workflow",
    value: {
      name: "Count",
      workspace: "w",
      triggers: [{ type: ["trigger", "manual"], value: {} }],
      jobs: { only: { type: "job", value: { steps: [{ type: "step", value: { id: "s", do: { type: ["procedure", "item", "count"], value } } }] } } },
    },
  };
}
const issuesOf = (value: unknown, facts: ProcedureInfo = info) => checkWorkflow(withStep(value), { procedures: { "item.count": facts } });

describe("the check of the inputs against the input schema", () => {
  test("values that fit give no problem, and a procedure with no schema gives no problem", () => {
    expect(inputProblems(info, { count: 2, label: "a" })).toEqual({ problems: [] });
    expect(inputProblems({}, { count: "x" })).toEqual({ problems: [] });
    expect(inputProblems(undefined, 3)).toEqual({ problems: [] });
  });

  test("a value of a wrong type and a missing field give one problem each, at their paths, with no value in the message", () => {
    const { problems } = inputProblems(info, { label: 7, tags: ["a", "secret-value", 4] });
    expect(problems.map((problem) => [problem.at, problem.keyword])).toEqual(
      expect.arrayContaining([
        [["count"], "required"],
        [["label"], "type"],
        [["tags", 2], "type"],
      ]),
    );
    for (const problem of problems) expect(problem.message).not.toContain("secret-value");
    expect(problems.find((problem) => problem.keyword === "required")?.message).toBe("The input needs a value at count (the keyword required).");
  });

  test("a computed place drops each problem on its path, and only there", () => {
    const { problems } = inputProblems(info, { count: null, label: 7 }, [["count"]]);
    expect(problems.map((problem) => problem.at)).toEqual([["label"]]);
    // A computed record drops the problems of each field inside it.
    expect(inputProblems(info, null, [[]]).problems).toEqual([]);
  });

  test("a schema that the checker cannot read gives its problem and no bad field", () => {
    const checked = inputProblems({ input: { type: "no-such-type" } }, { count: 1 });
    expect(checked.problems).toEqual([]);
    expect(checked.schemaProblem).toEqual(expect.any(String));
  });

  test("the known inputs keep a literal document and mark each other document as computed", () => {
    const known = knownInputs({ count: { type: "lit", value: 3 }, label: { type: "ref", value: ["names", "inputs", "x"] }, tags: ["a", { type: "secret", value: "k" }] });
    expect(known.value).toEqual({ count: 3, label: null, tags: ["a", null] });
    expect(known.computed).toEqual([["label"], ["tags", 1]]);
  });
});

describe("the static check of the step values", () => {
  test("a literal of a wrong type is an error input-schema at its field", () => {
    const issues = issuesOf({ count: "three" }).filter((issue) => issue.code === "input-schema");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.level).toBe("error");
    expect(issues[0]?.at.slice(-2)).toEqual(["value", "count"]);
  });

  test("a missing required input gives the error input-missing only, not a second error", () => {
    const codes = issuesOf({}).map((issue) => issue.code);
    expect(codes).toContain("input-missing");
    expect(codes).not.toContain("input-schema");
  });

  test("a computed value gets no error, and a schema that the check cannot read gives a warning", () => {
    expect(issuesOf({ count: { type: "ref", value: ["names", "inputs", "n"] } }).filter((issue) => issue.code === "input-schema")).toEqual([]);
    const unread = issuesOf({ count: 1 }, { input: { type: "no-such-type" } });
    expect(unread.find((issue) => issue.code === "input-schema-unread")?.level).toBe("warning");
  });
});

describe("the input schema in the stamp of a catalog", () => {
  const manifest = (schema: unknown) => catalogOfManifest({ format: MANIFEST_FORMAT, procedures: [{ path: ["item", "count"], input: schema }] });

  test("a change of a description keeps the hash, and a change of a type changes it with one line in the diff", () => {
    const base = manifest(input);
    const described = manifest({ ...input, description: "Other words.", properties: { ...input.properties, label: { type: "string", title: "Label" } } });
    const retyped = manifest({ ...input, properties: { ...input.properties, count: { type: "integer", minimum: 2 } } });
    expect(catalogHash(described)).toBe(catalogHash(base));
    expect(catalogHash(retyped)).not.toBe(catalogHash(base));
    expect(catalogDiff(base, retyped)).toEqual([
      { key: "item.count", kind: "changed", what: ["The input schema changed. Look at the values of each step that calls the procedure."] },
    ]);
  });
});
