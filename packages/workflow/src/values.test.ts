import * as fc from "fast-check";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import {
  type Catalog,
  MANIFEST_FORMAT,
  SAMPLE_WORKFLOW,
  applyOperation,
  catalogOfManifest,
  checkWorkflow,
  getIn,
  jobOutputs,
  callableEntries,
  outputChoices,
  outputTypesOfCatalog,
  procedureOfWorkflow,
  proceduresOfCatalog,
  refChoices,
  setIn,
  takeWorkflowValue,
  workflowValueChoices,
} from "./index.ts";

const clone = (doc: unknown): unknown => JSON.parse(JSON.stringify(doc));
const ref = (...path: string[]): unknown => ({ type: "ref", value: ["names", ...path] });

/** The procedures of the sample: `git.clone` gives a folder, a count and a head with a sha. The others take texts, a boolean and an integer. */
const BASE = [
  {
    path: ["git", "clone"],
    output: { type: "object", properties: { folder: { type: "string" }, count: { type: "integer" }, head: { type: "object", properties: { sha: { type: "string" } }, additionalProperties: false } }, additionalProperties: false },
  },
  { path: ["pnpm", "test"], input: { type: "object", properties: { cwd: { type: "string" }, flag: { type: "boolean" } } } },
  { path: ["npm", "publish"], input: { type: "object", properties: { cwd: { type: "string" }, tag: { type: "string" }, note: { type: "string" }, token: { type: "string" }, count: { type: "integer" } } } },
];
const catalog = catalogOfManifest({ format: MANIFEST_FORMAT, procedures: BASE });
const procedures = proceduresOfCatalog(catalog);
const inPublish = ["value", "jobs", "release", "value", "steps", 0, "value", "do", "value"];

/** The sample with more outputs in the job build: a count, a head record, an input, a literal, a read of another output. */
function withOutputs(): unknown {
  return setIn(clone(SAMPLE_WORKFLOW), ["value", "jobs", "build", "value", "outputs"], {
    folder: ref("steps", "source", "folder"),
    count: ref("steps", "source", "count"),
    head: ref("steps", "source", "head"),
    channel: ref("inputs", "channel"),
    label: "v1",
    computed: { type: "template", value: ["x"] },
  });
}

describe("a job declares its outputs, with their sources and their types", () => {
  it("gives each output with the value that it reads and its type", () => {
    const rows = jobOutputs(withOutputs(), outputTypesOfCatalog(catalog)).map((output) => [output.job, output.name, output.source ?? null, output.type?.kind ?? null]);
    expect(rows).toEqual([
      ["build", "folder", "steps.source.folder", "text"],
      ["build", "count", "steps.source.count", "integer"],
      ["build", "head", "steps.source.head", "record"],
      ["build", "channel", "inputs.channel", "choice"],
      ["build", "label", null, "text"],
      ["build", "computed", null, null],
    ]);
  });

  it("without the output types of the procedures, a step output has no type", () => {
    expect(jobOutputs(SAMPLE_WORKFLOW).map((output) => [output.name, output.type])).toEqual([["folder", undefined]]);
    expect(jobOutputs({ type: "other" })).toEqual([]);
  });

  it("an output that reads an output of a needed job takes its type, and a cycle of reads has no type", () => {
    let doc = setIn(clone(SAMPLE_WORKFLOW), ["value", "jobs", "release", "value", "outputs"], { where: ref("needs", "build", "outputs", "folder"), loop: ref("needs", "release", "outputs", "loop") });
    doc = setIn(doc, ["value", "jobs", "build", "value", "outputs", "back"], ref("needs", "release", "outputs", "where"));
    const types = Object.fromEntries(jobOutputs(doc, outputTypesOfCatalog(catalog)).map((output) => [`${output.job}.${output.name}`, output.type?.kind ?? null]));
    expect(types).toEqual({ "build.folder": "text", "build.back": "text", "release.where": "text", "release.loop": null });
  });

  it("the picks of the outputs of a needed job carry their types", () => {
    const doc = withOutputs();
    const needs = refChoices(doc, [...inPublish, "cwd"], [], catalog).filter((choice) => choice.group === "needs");
    expect(needs.map((choice) => [choice.label, choice.type?.kind ?? null])).toEqual([
      ["needs.build.outputs.folder", "text"],
      ["needs.build.outputs.count", "integer"],
      ["needs.build.outputs.head", "record"],
      ["needs.build.outputs.channel", "choice"],
      ["needs.build.outputs.label", "text"],
      ["needs.build.outputs.computed", null],
    ]);
    const reverse = outputChoices(doc, [...inPublish, "cwd"], catalog).filter((choice) => choice.edits.length === 0);
    expect(reverse.find((choice) => choice.label === "needs.build.outputs.count")?.type).toEqual({ kind: "integer" });
  });
});

describe("the check of the value edges between jobs", () => {
  const issues = (doc: unknown) => checkWorkflow(doc, { procedures }).filter((issue) => issue.code.startsWith("ref-"));

  it("refuses a read into an output for a field that its type does not have", () => {
    const doc = setIn(withOutputs(), [...inPublish, "cwd"], ref("needs", "build", "outputs", "head", "branch"));
    expect(issues(doc).map((issue) => [issue.code, issue.level, issue.message])).toEqual([
      ["ref-needs-output-field", "error", "The output head of the job build has the type record. It has no field branch."],
    ]);
    expect(issues(setIn(withOutputs(), [...inPublish, "cwd"], ref("needs", "build", "outputs", "head", "sha")))).toEqual([]);
  });

  it("refuses a read of an output that the job does not declare", () => {
    const doc = setIn(withOutputs(), [...inPublish, "cwd"], ref("needs", "build", "outputs", "gone"));
    expect(issues(doc).map((issue) => issue.code)).toEqual(["ref-needs-output"]);
  });

  it("warns when the type of an output does not fit the kind of the input that takes it", () => {
    const doc = setIn(withOutputs(), [...inPublish, "cwd"], ref("needs", "build", "outputs", "count"));
    expect(issues(doc).map((issue) => [issue.code, issue.level, issue.message])).toEqual([["ref-type", "warning", "The input cwd of npm.publish has the kind text. The value has the type integer."]]);
    expect(issues(setIn(withOutputs(), [...inPublish, "count"], ref("needs", "build", "outputs", "count")))).toEqual([]);
  });

  it("finds the same problems in the map outputs of the workflow, through jobs", () => {
    const doc = setIn(withOutputs(), ["value", "outputs"], { sha: ref("jobs", "build", "outputs", "head", "sha"), bad: ref("jobs", "build", "outputs", "head", "tree") });
    expect(issues(doc).map((issue) => [issue.code, issue.at.join(".")])).toEqual([["ref-job-output-field", "value.outputs.bad"]]);
  });
});

/** The workflows of the workspace `technical` as the catalog of a host gives them: each one is a procedure (`procedureOfWorkflow`). */
function workflowCatalog(outputs: Readonly<Record<string, readonly string[]>>, workspace = "technical"): Catalog {
  const entries = Object.entries(outputs).map(([id, names]) => {
    const doc = { type: "workflow", value: { name: id, workspace, triggers: [], jobs: {}, outputs: Object.fromEntries(names.map((name) => [name, 1])) } };
    const made = procedureOfWorkflow(doc, { id, prefix: ["wf"] });
    if (!made.ok) throw new Error(made.problems.join(" "));
    const { procedure } = made;
    return { path: [...procedure.path], input: procedure.input, output: procedure.output, workflow: { id, workspace: procedure.workspace } };
  });
  return catalogOfManifest({ format: MANIFEST_FORMAT, procedures: [...BASE, ...entries] });
}

describe("the pick of a value of another workflow of the workspace", () => {
  const workflows = workflowCatalog({ backup: ["archive", "size"], notify: [], self: ["x"] });
  const at = [...inPublish, "cwd"];

  it("lists the outputs of the other workflows, with no workflow of no output, no own workflow and no other workspace", () => {
    const other = workflowCatalog({ elsewhere: ["y"] }, "home");
    const all: Catalog = { entries: [...workflows.entries, ...other.entries.filter((entry) => entry.workflow !== undefined)], problems: [] };
    const choices = workflowValueChoices(SAMPLE_WORKFLOW, at, all, { self: "self" });
    expect(choices.map((choice) => [choice.group, choice.procedure, choice.output, choice.label, choice.adds !== undefined])).toEqual([
      ["workflows", "wf.technical.backup", "archive", "steps.backup.archive", true],
      ["workflows", "wf.technical.backup", "size", "steps.backup.size", true],
    ]);
    expect(choices[0]?.workflow).toEqual({ id: "backup", workspace: "technical" });
  });

  it("the entries that a document can call are the procedures and the other workflows of its workspace", () => {
    const other = workflowCatalog({ elsewhere: ["y"] }, "home");
    const all: Catalog = { entries: [...workflows.entries, ...other.entries.filter((entry) => entry.workflow !== undefined)], problems: [] };
    const called = callableEntries(SAMPLE_WORKFLOW, all, { self: "self" });
    expect(called.flatMap((entry) => entry.workflow?.id ?? [])).toEqual(["backup", "notify"]);
    expect(called.filter((entry) => entry.workflow === undefined)).toEqual(all.entries.filter((entry) => entry.workflow === undefined));
    expect(callableEntries({}, all).length).toBe(all.entries.length);
  });

  it("adds the call before the step, writes the reference, and the check finds no problem of a reference", () => {
    const picked = workflowValueChoices(SAMPLE_WORKFLOW, at, workflows).find((choice) => choice.output === "archive");
    if (picked === undefined) throw new Error("no choice");
    const taken = takeWorkflowValue(SAMPLE_WORKFLOW, at, picked);
    if (!taken.ok) throw new Error(taken.why);
    const steps = getIn(taken.doc, ["value", "jobs", "release", "value", "steps"]) as readonly unknown[];
    expect(steps.map((step) => getIn(step, ["value", "id"]))).toEqual(["backup", "publish"]);
    expect(getIn(steps[0], ["value", "do", "type"])).toEqual(["procedure", "wf", "technical", "backup"]);
    expect(getIn(taken.doc, ["value", "jobs", "release", "value", "steps", 1, "value", "do", "value", "cwd"])).toEqual(ref("steps", "backup", "archive"));
    expect(checkWorkflow(taken.doc, { procedures: proceduresOfCatalog(workflows) }).filter((issue) => issue.code.startsWith("ref-"))).toEqual([]);
    // The call is earlier now, thus the next pick of the same workflow reads it with no new step.
    const next = workflowValueChoices(taken.doc, ["value", "jobs", "release", "value", "steps", 1, "value", "do", "value", "tag"], workflows);
    expect(next.filter((choice) => choice.workflow.id === "backup").map((choice) => [choice.label, choice.adds])).toEqual([
      ["steps.backup.archive", undefined],
      ["steps.backup.size", undefined],
    ]);
  });

  it("adds a new call when the earlier step only starts the workflow", () => {
    const start = { type: "step", value: { id: "backup", mode: "start", do: { type: ["procedure", "wf", "technical", "backup"], value: {} } } };
    const outputs = ["value", "jobs", "release", "value", "outputs"];
    const doc = setIn(setIn(clone(SAMPLE_WORKFLOW), ["value", "jobs", "release", "value", "steps"], [start]), outputs, { run: ref("steps", "backup", "run") });
    expect(jobOutputs(doc, outputTypesOfCatalog(workflows)).find((output) => output.name === "run")?.type).toEqual({ kind: "text" });
    const place = [...outputs, "archive"];
    const picked = workflowValueChoices(doc, place, workflows).find((choice) => choice.output === "archive");
    if (picked === undefined) throw new Error("no choice");
    expect(picked.adds).toBeDefined();
    const taken = takeWorkflowValue(doc, place, picked);
    if (!taken.ok) throw new Error(taken.why);
    expect(getIn(taken.doc, place)).not.toEqual(ref("steps", "backup", "archive"));
    expect(checkWorkflow(taken.doc, { procedures: proceduresOfCatalog(workflows) }).filter((issue) => issue.code.startsWith("ref-"))).toEqual([]);
  });

  it("in the map outputs of a job, adds the call as the last step", () => {
    const outputs = ["value", "jobs", "release", "value", "outputs", "archive"];
    const picked = workflowValueChoices(SAMPLE_WORKFLOW, outputs, workflows)[0];
    if (picked === undefined) throw new Error("no choice");
    const taken = takeWorkflowValue(SAMPLE_WORKFLOW, outputs, picked);
    if (!taken.ok) throw new Error(taken.why);
    expect((getIn(taken.doc, ["value", "jobs", "release", "value", "steps"]) as readonly unknown[]).map((step) => getIn(step, ["value", "id"]))).toEqual(["publish", "backup"]);
    expect(getIn(taken.doc, outputs)).toEqual(ref("steps", "backup", "archive"));
    expect(workflowValueChoices(SAMPLE_WORKFLOW, ["value", "env", "x"], workflows)).toEqual([]);
  });

  it("the check refuses a read of an output that the called workflow does not have", () => {
    const picked = workflowValueChoices(SAMPLE_WORKFLOW, at, workflows)[0];
    if (picked === undefined) throw new Error("no choice");
    const taken = takeWorkflowValue(SAMPLE_WORKFLOW, at, picked);
    if (!taken.ok) throw new Error(taken.why);
    const gone = setIn(taken.doc, ["value", "jobs", "release", "value", "steps", 1, "value", "do", "value", "cwd"], ref("steps", "backup", "folder"));
    const found = checkWorkflow(gone, { procedures: proceduresOfCatalog(workflows) }).filter((issue) => issue.code.startsWith("ref-"));
    expect(found.map((issue) => [issue.code, issue.level])).toEqual([["ref-output", "error"]]);
  });

  it("is an operation of the table, and it refuses with no catalog or with an unknown output", () => {
    const result = applyOperation(SAMPLE_WORKFLOW, { op: "takeWorkflowValue", at, procedure: "wf.technical.backup", output: "size" }, { catalog: workflows });
    expect(result.ok && getIn(result.doc, ["value", "jobs", "release", "value", "steps", 1, "value", "do", "value", "cwd"])).toEqual(ref("steps", "backup", "size"));
    expect(applyOperation(SAMPLE_WORKFLOW, { op: "takeWorkflowValue", at, procedure: "wf.technical.backup", output: "size" })).toMatchObject({ ok: false, why: "The operation takeWorkflowValue needs the catalog of procedures." });
    expect(applyOperation(SAMPLE_WORKFLOW, { op: "takeWorkflowValue", at, procedure: "wf.technical.backup", output: "nope" }, { catalog: workflows })).toMatchObject({ ok: false, why: "The path cannot read the output nope of the workflow wf.technical.backup." });
    expect(applyOperation(SAMPLE_WORKFLOW, { op: "takeWorkflowValue", at, procedure: "wf.technical.self", output: "x", self: "self" }, { catalog: workflows })).toMatchObject({ ok: false, why: "The path cannot read the output x of the workflow wf.technical.self." });
  });

  it("refuses a new call whose step id the job has already", () => {
    const picked = workflowValueChoices(SAMPLE_WORKFLOW, at, workflows)[0];
    if (picked === undefined) throw new Error("no choice");
    expect(takeWorkflowValue(SAMPLE_WORKFLOW, at, { ...picked, step: "publish" })).toMatchObject({ ok: false, why: "The job release already has a step publish." });
  });

  it("each pick of each set of outputs gives a document with no problem of a reference", async () => {
    const name = fc.stringMatching(/^[a-z][a-z0-9_]{0,6}$/);
    const sets = fc.dictionary(fc.stringMatching(/^[a-z][a-z0-9-]{0,6}$/), fc.uniqueArray(name, { maxLength: 4 }), { maxKeys: 4 });
    await fc.assert(
      fc.property(sets, fc.nat({ max: 2 }), (outputs, index) => {
        const set = workflowCatalog(outputs);
        const where = ["value", "jobs", "build", "value", "steps", Math.min(index, 1), "value", "do", "value", "probe"];
        const choices = workflowValueChoices(SAMPLE_WORKFLOW, where, set);
        expect(choices.length).toBe(Object.values(outputs).reduce((sum, names) => sum + names.length, 0));
        for (const choice of choices) {
          const taken = takeWorkflowValue(SAMPLE_WORKFLOW, where, choice);
          if (!taken.ok) return false;
          const problems = checkWorkflow(taken.doc, { procedures: proceduresOfCatalog(set) }).filter((issue) => issue.code.startsWith("ref-"));
          if (problems.length > 0) return false;
        }
        return true;
      }),
      { seed: seedsFrom(process.env["COEVAL_SEED"], [seedOf("workflow value edges")])[0] as number, numRuns: 60 },
    );
  });
});
