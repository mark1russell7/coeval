import { context, prepare, run } from "@mark1russell7/coeval";
import { describe, expect, it } from "vitest";
import { SAMPLE_WORKFLOW, checkWorkflow, expandMatrix, scopeAt, triggersOf, workflowGraph, workflowMachine } from "./index.ts";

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
  it("finds a read of a field or an output that a job does not give", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    const inputs = doc.value.jobs.release.value.steps[0].value.do.value;
    const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });
    inputs.cwd = ref("needs", "build", "outputs", "nothing");
    inputs.tag = ref("needs", "build", "status");
    inputs.note = ref("needs", "build", "result");
    doc.value.outputs = { a: ref("jobs", "build", "outputs", "folder"), b: ref("jobs", "build", "outputs", "Folder"), c: ref("jobs", "release", "state") };
    const found = checkWorkflow(doc).map((issue) => [issue.code, issue.at.join("/")]);
    expect(found).toEqual([
      ["ref-job-output", "value/outputs/b"],
      ["ref-job-field", "value/outputs/c"],
      ["ref-needs-output", "value/jobs/release/value/steps/0/value/do/value/cwd"],
      ["ref-needs-field", "value/jobs/release/value/steps/0/value/do/value/tag"],
    ]);
    // GitHub reads the keys without case. A job with no map outputs gives no output, thus each read of one is a warning.
    expect(checkWorkflow(doc, { caseless: true }).map((issue) => issue.code)).toEqual(["ref-job-field", "ref-needs-output", "ref-needs-field"]);
    delete doc.value.jobs.build.value.outputs;
    expect(checkWorkflow(doc, { caseless: true }).map((issue) => [issue.level, issue.code])).toEqual([
      ["warning", "ref-job-output-none"],
      ["warning", "ref-job-output-none"],
      ["error", "ref-job-field"],
      ["warning", "ref-needs-output-none"],
      ["error", "ref-needs-field"],
    ]);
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
  it("asks the grants of a nested workspace input, and leaves a computed one to the run", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.workspace = "join";
    const value = { target: { workspace: "technical" }, targets: [{ workspace: "join" }, { workspace: { type: "secret", value: "WS" } }] };
    doc.value.jobs.build.value.steps.push({ type: "step", value: { do: { type: ["procedure", "repo", "sync"], value } } });
    const access = (from: string, _kind: "read" | "write", target: string) => (from === target ? { ok: true, why: "granted" } : { ok: false, why: "no grant" });
    const procedures = { "git.clone": {}, "pnpm.test": {}, "npm.publish": {}, "repo.sync": { workspaces: { write: ["/target/workspace", "/targets/*/workspace"] } } };
    const issues = checkWorkflow(doc, { access, procedures }).filter((issue) => issue.code.startsWith("grant"));
    const step = "value/jobs/build/value/steps/2/value/do/value";
    expect(issues.map((issue) => [issue.code, issue.level, issue.at.join("/")])).toEqual([
      ["grant", "error", `${step}/target/workspace`],
      ["grant-at-run", "warning", `${step}/targets/1/workspace`],
    ]);
  });
  it("asks the grant of the default workspace for a null nested input", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.workspace = "join";
    doc.value.jobs.build.value.steps.push({ type: "step", value: { do: { type: ["procedure", "repo", "sync"], value: { target: null, targets: [null] } } } });
    const access = (from: string, _kind: "read" | "write", target: string) => (from === target ? { ok: true, why: "granted" } : { ok: false, why: "no grant" });
    const workspaces = { write: ["/target/workspace", "/targets/*/workspace"] };
    const run = (defaults?: Record<string, unknown>) => {
      const procedures = { "git.clone": {}, "pnpm.test": {}, "npm.publish": {}, "repo.sync": { workspaces: defaults === undefined ? workspaces : { ...workspaces, defaults } } };
      return checkWorkflow(doc, { access, procedures } as Parameters<typeof checkWorkflow>[1]).filter((issue) => issue.code.startsWith("grant")).map((issue) => [issue.code, issue.at.join("/")]);
    };
    const step = "value/jobs/build/value/steps/2/value/do/value";
    // Without a default, a null input has no text, thus the runner refuses the call.
    expect(run()).toEqual([
      ["grant-at-run", `${step}/target/workspace`],
      ["grant-at-run", `${step}/targets/0/workspace`],
    ]);
    // The default caller is the workspace of the workflow. A named default asks the grant of that workspace.
    expect(run({ "/target/workspace": "caller", "/targets/*/workspace": { workspace: "product" } })).toEqual([["grant", `${step}/targets/0/workspace`]]);
  });
  it("accepts the names of months and days also in a list and with a step", () => {
    const codesOf = (cron: string): string[] => {
      const doc = clone(SAMPLE_WORKFLOW);
      doc.value.triggers = [{ type: ["trigger", "schedule"], value: { cron } }];
      return checkWorkflow(doc).map((issue) => issue.code);
    };
    for (const line of ["0 0 * JAN,DEC *", "30 6 * * MON-FRI", "30 6 * * MON-FRI/2", "0 6 1,15 * MON,WED"]) expect(codesOf(line)).not.toContain("cron");
    for (const line of ["0 0 * JANUARY *", "0 0 * JAN,, *", "@daily", "0 0 6 * * *"]) expect(codesOf(line)).toContain("cron");
  });

  it("finds a bad cron line and a bad kind through the kernel", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.triggers.push({ type: ["trigger", "schedule"], value: { cron: "every day" } });
    doc.value.jobs.build.value.steps[0].value.wrong = 1;
    const codes = checkWorkflow(doc).map((issue) => issue.code);
    expect(codes).toContain("cron");
    expect(codes.some((code) => code.startsWith("#"))).toBe(true);
  });
  it("finds a step that is not a call of the host, and accepts a call of a namespace of the options", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    doc.value.jobs.build.value.steps[0].value.do = { type: ["github", "run"], value: { script: "make" } };
    const issues = checkWorkflow(doc).filter((issue) => issue.code === "step-call");
    expect(issues.map((issue) => issue.at.join("/"))).toEqual(["value/jobs/build/value/steps/0/value/do"]);
    expect(issues[0]?.message).toContain("github.run");
    expect(checkWorkflow(doc, { callNamespaces: ["github"] }).map((issue) => issue.code)).not.toContain("step-call");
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
    expect(bad).toMatchObject({ ok: false, error: { code: "#VALUE!", place: [], reason: "A secret cannot be part of a text. Give it to a call as an input." } });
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
    expect(result).toMatchObject({ ok: false, error: { code: "#CAP!", place: [], reason: "The context has no capability for the effect procedure.npm.publish." } });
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
    expect(graph.nodes.some((node) => node.kind === "output")).toBe(false);
  });

  it("with the option outputs, each value moves through the node of its output", () => {
    const doc = clone(SAMPLE_WORKFLOW);
    const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });
    doc.value.outputs = { folder: ref("jobs", "build", "outputs", "folder"), result: ref("jobs", "release", "result") };
    doc.value.jobs.build.value.outputs.fixed = "a text";
    const graph = workflowGraph(doc, { outputs: true });
    const outputs = graph.nodes.filter((node) => node.kind === "output").map((node) => [node.id, node.job, node.at.join("/")]);
    expect(outputs).toEqual([
      ["output:build:folder", "build", "value/jobs/build/value/outputs/folder"],
      ["output:build:fixed", "build", "value/jobs/build/value/outputs/fixed"],
      ["output:folder", undefined, "value/outputs/folder"],
      ["output:result", undefined, "value/outputs/result"],
    ]);
    const data = graph.edges.filter((edge) => edge.kind === "data").map((edge) => `${edge.from} > ${edge.to}`);
    expect(data).toEqual([
      "step:build:0 > step:build:1",
      "step:build:0 > output:build:folder",
      "job:build > output:build:fixed",
      "output:build:folder > step:release:0",
      "output:build:folder > output:folder",
    ]);
    // The jobs, their layers and their other edges do not change.
    const plain = workflowGraph(doc);
    expect(graph.layers).toEqual(plain.layers);
    expect(graph.edges.filter((edge) => edge.kind !== "data")).toEqual(plain.edges.filter((edge) => edge.kind !== "data"));
  });
});

describe("the id and the map inputs of a trigger", () => {
  /** A workflow with one necessary input `item`, the triggers `triggers` and one step that reads `read`. */
  const flow = (triggers: unknown[], read: unknown = { type: "ref", value: ["names", "inputs", "item"] }) => ({
    type: "workflow",
    value: {
      name: "Note",
      workspace: "alpha",
      inputs: { item: { type: "text", required: true } },
      triggers,
      jobs: { note: { type: "job", value: { steps: [{ type: "step", value: { id: "say", do: { type: ["procedure", "log", "say"], value: { text: read } } } }] } } },
    },
  });
  const feed = (value: Record<string, unknown>) => ({ type: ["trigger", "feed"], value: { from: "alpha", collection: "notes", ...value } });
  const codes = (doc: unknown) => checkWorkflow(doc).map((issue) => [issue.level, issue.code, issue.at.join("/")]);
  const fromEvent = { item: { type: "ref", value: ["event", "record", "id"] } };

  it("takes a trigger with an id and a map that gives each necessary input from the event", () => {
    expect(codes(flow([feed({ id: "new-note", inputs: fromEvent }), { type: ["trigger", "call"], value: { id: "call" } }]))).toEqual([]);
  });

  it("refuses an id of a wrong form and two triggers with one id", () => {
    expect(codes(flow([feed({ id: "1st", inputs: fromEvent }), feed({ id: "a", inputs: fromEvent }), feed({ id: "a", inputs: fromEvent })]))).toEqual([
      ["error", "trigger-id", "value/triggers/0/value/id"],
      ["error", "trigger-id", "value/triggers/2/value/id"],
    ]);
  });

  it("refuses a map key that is not an input, and a map value that reads a name, not the event", () => {
    expect(codes(flow([feed({ inputs: { ...fromEvent, other: 1, note: { type: "ref", value: ["names", "inputs", "item"] } } })]))).toEqual([
      ["error", "trigger-input", "value/triggers/0/value/inputs/other"],
      ["error", "trigger-input", "value/triggers/0/value/inputs/note"],
      ["error", "ref-name", "value/triggers/0/value/inputs/note"],
    ]);
  });

  it("warns about a trigger of a source that does not give a necessary input, but not about a manual start or a call", () => {
    expect(codes(flow([feed({}), { type: ["trigger", "manual"], value: {} }, { type: ["trigger", "call"], value: {} }]))).toEqual([["warning", "trigger-inputs", "value/triggers/0/value/inputs"]]);
  });

  it("warns about a step that reads the event, because a call gives no event", () => {
    expect(codes(flow([feed({ inputs: fromEvent })], { type: "ref", value: ["event", "record", "id"] }))).toEqual([
      ["warning", "event-read", "value/jobs/note/value/steps/0/value/do/value/text"],
    ]);
  });

  it("gives each trigger with its id, its kind, its fields and its map, and names the trigger node of the graph by the id", () => {
    const doc = flow([feed({ id: "new-note", inputs: fromEvent }), { type: ["trigger", "manual"], value: { summary: "Now" } }, "not a trigger"]);
    expect(triggersOf(doc)).toEqual([
      { id: "new-note", index: 0, kind: "trigger.feed", data: { id: "new-note", from: "alpha", collection: "notes" }, inputs: fromEvent },
      { id: "1", index: 1, kind: "trigger.manual", data: { summary: "Now" }, inputs: {} },
    ]);
    expect(triggersOf("not a workflow")).toEqual([]);
    expect(workflowGraph(doc).nodes.filter((node) => node.kind === "trigger").map((node) => node.id)).toEqual(["trigger:new-note", "trigger:1", "trigger:2"]);
  });
});

describe("the repeat of a step (D254)", () => {
  const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });
  const eq = (a: unknown, b: unknown) => ({ type: ["ops", "eq"], value: [a, b] });
  /** A workflow of one job: a step that reads pages until the cursor is null, and a later step. */
  const pages = (repeat: Record<string, unknown>, later: unknown = ref("steps", "page", "items")): any => ({
    type: "workflow",
    value: {
      name: "Pages",
      workspace: "alpha",
      triggers: [{ type: ["trigger", "manual"], value: {} }],
      jobs: {
        read: {
          type: "job",
          value: {
            steps: [
              { type: "step", value: { id: "page", do: { type: ["procedure", "page", "read"], value: { cursor: ref("pass", "carry"), number: ref("pass", "number") } }, repeat } },
              { type: "step", value: { id: "after", do: { type: ["procedure", "page", "read"], value: { items: later } } } },
            ],
          },
        },
      },
    },
  });
  const loop = { until: eq(ref("pass", "value", "cursor"), { type: "lit", value: null }), carry: ref("pass", "value", "cursor"), passes: 20, every: 5, within: 600 };
  const found = (doc: unknown, options = {}) => checkWorkflow(doc, options).map((issue) => [issue.level, issue.code, issue.at.join("/")]);

  it("permits pass in the inputs of a repeated step, and pass.value in until and carry", () => {
    expect(checkWorkflow(pages(loop))).toEqual([]);
  });
  it("refuses a read of pass outside a repeated step, and in the condition of a repeated step", () => {
    const doc = pages(loop, ref("pass", "number"));
    doc.value.jobs.read.value.steps[0].value.if = eq(ref("pass", "number"), 1);
    doc.value.jobs.read.value.outputs = { last: ref("pass", "carry") };
    expect(found(doc)).toEqual([
      ["error", "ref-name", "value/jobs/read/value/steps/0/value/if/value/0"],
      ["error", "ref-name", "value/jobs/read/value/steps/1/value/do/value/items"],
      ["error", "ref-name", "value/jobs/read/value/outputs/last"],
    ]);
  });
  it("refuses a read of pass.value in the inputs, and a field of pass that does not exist", () => {
    const doc = pages({ ...loop, until: eq(ref("pass", "count"), 3) });
    doc.value.jobs.read.value.steps[0].value.do.value.cursor = ref("pass", "value", "cursor");
    expect(found(doc)).toEqual([
      ["error", "ref-pass", "value/jobs/read/value/steps/0/value/do/value/cursor"],
      ["error", "ref-pass", "value/jobs/read/value/steps/0/value/repeat/until/value/0"],
    ]);
  });
  it("refuses passes above the limit of the runner, and warns above the default with no limit", () => {
    expect(found(pages({ ...loop, passes: 200 }), { maxPasses: 100 })).toEqual([["error", "repeat-passes", "value/jobs/read/value/steps/0/value/repeat/passes"]]);
    expect(found(pages({ ...loop, passes: 200 }), { maxPasses: 500 })).toEqual([]);
    expect(found(pages({ ...loop, passes: 200 }))).toEqual([["warning", "repeat-passes-many", "value/jobs/read/value/steps/0/value/repeat/passes"]]);
  });
  it("refuses a wait or a time limit above the longest wait, a repeat with no until and an unknown field", () => {
    expect(found(pages({ ...loop, every: 3_000_000, within: 3_000_000 }))).toEqual([
      ["error", "repeat-value", "value/jobs/read/value/steps/0/value/repeat/every"],
      ["error", "repeat-value", "value/jobs/read/value/steps/0/value/repeat/within"],
    ]);
    const { until: _until, ...noUntil } = loop;
    expect(checkWorkflow(pages(noUntil)).some((issue) => issue.level === "error")).toBe(true);
    expect(checkWorkflow(pages({ ...loop, max: 3 })).some((issue) => issue.level === "error")).toBe(true);
  });
  it("gives the name pass in the scope of the inputs and of the repeat rule only", () => {
    const step = ["value", "jobs", "read", "value", "steps", 0, "value"];
    const doc = pages(loop);
    expect(scopeAt(doc, [...step, "do", "value", "cursor"])?.names.has("pass")).toBe(true);
    expect([...(scopeAt(doc, [...step, "do", "value", "cursor"])?.pass ?? [])]).toEqual(["number", "carry"]);
    expect([...(scopeAt(doc, [...step, "repeat", "until"])?.pass ?? [])]).toEqual(["number", "carry", "value"]);
    expect(scopeAt(doc, [...step, "if"])?.names.has("pass")).toBe(false);
    expect(scopeAt(doc, ["value", "jobs", "read", "value", "steps", 1, "value", "do"])?.names.has("pass")).toBe(false);
  });
});
