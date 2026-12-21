// The field `mode` of a step: the call of a workflow with a wait for its outputs, or the start of a run.
import { describe, expect, test } from "vitest";
import { MANIFEST_FORMAT, STARTED_RUN, type WorkflowIssue, catalogOfManifest, checkWorkflow, outputOfStep, proceduresOfCatalog, refChoices } from "./index.ts";

const catalog = catalogOfManifest({
  format: MANIFEST_FORMAT,
  procedures: [
    { path: ["workflow", "team", "build"], workflow: { id: "build", workspace: "team" }, output: { type: "object", properties: { folder: { type: "string" } }, required: ["folder"], additionalProperties: false } },
    { path: ["git", "clone"], output: { type: "object", properties: { folder: { type: "string" } }, required: ["folder"], additionalProperties: false } },
  ],
});
const build = { type: ["procedure", "workflow", "team", "build"], value: {} };
const workflow = (step: Readonly<Record<string, unknown>>, field = "folder") => ({
  type: "workflow",
  value: {
    name: "Caller",
    workspace: "team",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "b", ...step } }], outputs: { out: { type: "ref", value: ["names", "steps", "b", field] } } } } },
  },
});
const problems = (doc: unknown): (readonly [string, string])[] => checkWorkflow(doc, { procedures: proceduresOfCatalog(catalog) }).map((issue: WorkflowIssue) => [issue.code, issue.at.join("/")]);
const STEP = "value/jobs/main/value/steps/0/value";

describe("the mode of a step", () => {
  test("a step that calls a workflow can have each mode, and each mode has its own output", () => {
    expect(problems(workflow({ do: build }))).toEqual([]);
    expect(problems(workflow({ do: build, mode: "call" }))).toEqual([]);
    expect(problems(workflow({ do: build, mode: "start" }, "run"))).toEqual([]);
    expect(problems(workflow({ do: build, mode: "start" }))).toEqual([["ref-output", "value/jobs/main/value/outputs/out"]]);
    expect(problems(workflow({ do: build, mode: "call" }, "run"))).toEqual([["ref-output", "value/jobs/main/value/outputs/out"]]);
  });

  test("a mode on another step and an unknown mode are errors", () => {
    expect(problems(workflow({ do: { type: ["procedure", "git", "clone"], value: {} }, mode: "call" }))).toEqual([["step-mode", `${STEP}/mode`]]);
    expect(problems(workflow({ do: { type: "lit", value: 1 }, mode: "call" })).map(([code]) => code)).toContain("step-mode");
    expect(problems(workflow({ do: build, mode: "later" })).map(([, at]) => at)).toContain(`${STEP}/mode`);
  });

  test("without the facts of the procedures, the check accepts the mode of a call", () => {
    expect(checkWorkflow(workflow({ do: build, mode: "start" }, "run")).filter((issue) => issue.level === "error")).toEqual([]);
  });

  test("the facts of a catalog tell which procedure is a workflow", () => {
    const facts = proceduresOfCatalog(catalog);
    expect(facts["workflow.team.build"]?.workflow).toBe(true);
    expect(facts["git.clone"]).not.toHaveProperty("workflow");
  });

  test("a builder offers the id of the run for a step in the mode start", () => {
    const labels = (mode: "call" | "start") =>
      refChoices(workflow({ do: build, mode }, mode === "start" ? "run" : "folder"), ["value", "jobs", "main", "value", "outputs", "out"], [], catalog)
        .map((choice) => choice.label)
        .filter((label) => label.includes("steps.b"));
    expect(labels("start").join(" ")).toContain("steps.b.run");
    expect(labels("start").join(" ")).not.toContain("folder");
    expect(labels("call").join(" ")).toContain("steps.b.folder");
    expect(outputOfStep({ type: "step", value: { mode: "start" } }, undefined)).toBe(STARTED_RUN);
  });
});
