import { context, prepare, run } from "@mark1russell7/coeval";
import { describe, expect, it } from "vitest";
import { SAMPLE_WORKFLOW, checkWorkflow, expandMatrix, workflowGraph, workflowMachine } from "./index.ts";

const clone = <T>(value: T): any => JSON.parse(JSON.stringify(value));

describe("checkWorkflow", () => {
  it("finds no problem in the sample", () => {
    expect(checkWorkflow(SAMPLE_WORKFLOW)).toEqual([]);
  });
  it("finds a need of an unknown job and a cycle", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.jobs.build.value.needs = ["release"];
    doc.value.jobs.release.value.needs = ["build", "nothing"];
    const codes = checkWorkflow(doc).map((issue) => issue.code);
    expect(codes).toContain("needs-unknown");
    expect(codes).toContain("needs-cycle");
  });
  it("finds a reference to a later step, to a job that is not needed and to an unknown input", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    const steps = doc.value.jobs.build.value.steps;
    steps[0].value.do.value.branch = { type: "ref", value: ["names", "steps", "test", "x"] };
    doc.value.jobs.release.value.needs = [];
    doc.value.jobs.release.value.steps[0].value.do.value.tag = { type: "ref", value: ["names", "inputs", "nope"] };
    const found = checkWorkflow(doc).map((issue) => [issue.code, issue.at.join("/")]);
    expect(found).toContainEqual(["ref-name", "value/jobs/build/value/steps/0/value/do/value/branch"]);
    expect(found).toContainEqual(["ref-needs", "value/jobs/release/value/steps/0/value/do/value/cwd"]);
    expect(found).toContainEqual(["ref-input", "value/jobs/release/value/steps/0/value/do/value/tag"]);
  });
  it("refuses a secret outside the inputs of a call, an undeclared secret and a read of secrets as a name", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    const inputs = doc.value.jobs.release.value.steps[0].value.do.value;
    inputs.note = { type: "template", value: ["token ", { type: "secret", value: "REGISTRY_TOKEN" }] };
    inputs.other = { type: "secret", value: "MISSING" };
    inputs.third = { type: "ref", value: ["names", "secrets", "REGISTRY_TOKEN"] };
    const codes = checkWorkflow(doc).map((issue) => issue.code);
    expect(codes).toEqual(expect.arrayContaining(["secret-place", "secret-unknown", "secret-ref"]));
  });
  it("permits a secret in env and in a presence test, and an open secret when the host says so", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    const job = doc.value.jobs.release.value;
    const secret = { type: "secret", value: "REGISTRY_TOKEN" };
    job.env = { TOKEN: secret };
    job.if = { type: ["ops", "ne"], value: [secret, ""] };
    expect(checkWorkflow(doc)).toEqual([]);
    job.if = { type: ["ops", "ne"], value: [secret, "x"] };
    expect(checkWorkflow(doc).map((issue) => issue.code)).toEqual(["secret-place"]);
    job.if = { type: ["ops", "eq"], value: [{ type: "lit", value: "" }, { type: "secret", value: "OTHER" }] };
    expect(checkWorkflow(doc).map((issue) => issue.code)).toEqual(["secret-unknown"]);
    expect(checkWorkflow(doc, { openSecrets: true })).toEqual([]);
  });
  it("asks the grants of the workspace for a feed and for a call that writes a workspace", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.workspace = "join";
    doc.value.triggers.push({ type: ["trigger", "feed"], value: { from: "product", collection: "ideas" } });
    doc.value.jobs.build.value.steps.push({ type: "step", value: { do: { type: ["procedure", "store", "put"], value: { workspace: "technical" } } } });
    const access = (from: string, kind: "read" | "write", target: string) =>
      from === target || (kind === "read" && target === "product") ? { ok: true, why: "granted" } : { ok: false, why: "no grant" };
    const procedures = { "git.clone": {}, "pnpm.test": {}, "npm.publish": {}, "store.put": { workspaces: { write: ["workspace"] } } };
    const issues = checkWorkflow(doc, { access, procedures });
    expect(issues.map((issue) => [issue.code, issue.at.join("/")])).toEqual([["grant", "value/jobs/build/value/steps/2/value/do/value/workspace"]]);
  });
  it("finds a bad cron line and a bad kind through the kernel", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.triggers.push({ type: ["trigger", "schedule"], value: { cron: "every day" } });
    doc.value.jobs.build.value.steps[0].value.wrong = 1;
    const codes = checkWorkflow(doc).map((issue) => issue.code);
    expect(codes).toContain("cron");
    expect(codes.some((code) => code.startsWith("#"))).toBe(true);
  });
});

describe("the language", () => {
  it("expands a matrix with include and exclude", () => {
    expect(expandMatrix({ os: ["a", "b"], v: [1, 2] }, [{ os: "a", extra: true }, { os: "c" }], [{ os: "b", v: 2 }])).toEqual([
      { os: "a", v: 1, extra: true },
      { os: "a", v: 2, extra: true },
      { os: "b", v: 1 },
      { os: "c" },
    ]);
  });
  it("evaluates a template, and refuses a secret in a text", () => {
    const machine = workflowMachine();
    const ok = prepare(machine, { type: "template", value: ["v", { type: ["ops", "add"], value: [1, 2] }, "-x"] }).evaluate(context({}));
    expect(ok).toEqual({ ok: true, value: "v3-x" });
    const bad = prepare(machine, { type: "template", value: ["t", { type: "secret", value: "A" }] }).evaluate(context({}));
    expect(bad.ok).toBe(false);
  });
  it("runs a call as one effect named by its path, with the secret as a reference", async () => {
    const machine = workflowMachine();
    const seen: unknown[] = [];
    const doc = { type: ["procedure", "npm", "publish"], value: { tag: "next", token: { type: "secret", value: "T" } } };
    const { result } = await run(machine, doc, context({ caps: ["procedure.npm.publish"] }), {
      perform: (effect) => {
        seen.push([effect.kind, effect.payload]);
        return "done";
      },
    });
    expect(result).toEqual({ ok: true, value: "done" });
    expect(seen).toEqual([["procedure.npm.publish", { tag: "next", token: { secret: "T" } }]]);
  });
  it("refuses a call without the capability of its procedure", async () => {
    const machine = workflowMachine();
    let calls = 0;
    const doc = { type: ["procedure", "npm", "publish"], value: { tag: "next" } };
    const { result } = await run(machine, doc, context({ caps: ["procedure.git"] }), { perform: () => ++calls });
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
  });
  it("gives no operation a secret, thus no text holds its value", () => {
    const machine = workflowMachine();
    for (const op of ["concat", "text", "join", "format", "toJSON", "contains"]) {
      const result = prepare(machine, { type: ["ops", op], value: [{ type: "secret", value: "CANARY" }, "x"] }).evaluate(context({}));
      if (result.ok) expect(JSON.stringify(result.value)).not.toMatch(/CANARY/);
    }
  });
});

describe("workflowGraph", () => {
  it("gives the jobs in the order of their needs, and the data edges", () => {
    const graph = workflowGraph(SAMPLE_WORKFLOW);
    expect(graph.layers).toEqual([["build"], ["release"]]);
    expect(graph.edges).toContainEqual({ from: "job:build", to: "job:release", kind: "needs" });
    expect(graph.edges).toContainEqual({ from: "step:build:0", to: "step:build:1", kind: "data" });
    expect(graph.edges).toContainEqual({ from: "job:build", to: "step:release:0", kind: "data" });
  });
});
