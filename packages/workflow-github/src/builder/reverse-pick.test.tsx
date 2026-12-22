// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { MANIFEST_FORMAT, catalogOfManifest, checkWorkflow, getIn, proceduresOfCatalog } from "@mark1russell7/workflow";
import { checkGitHub, fromGitHub } from "../index.ts";
import { type BuilderEdit, type WorkflowBuilderProps, mountBuilder } from "./index.tsx";
import { WORKFLOWS_GROUP, groupCatalog, withoutSelf } from "./catalog.ts";
import { jobDiagram } from "./diagram.ts";
import { loadDiagram } from "./lazy-diagram.ts";
import { editsText, reverseChoicesAt } from "./model.ts";

// The reverse pick in the builder: a person picks a value of another job or of another workflow first. The tray tells what
// the pick adds before the person takes it. The diagram has a box for each output.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await loadDiagram();
});

afterEach(() => {
  document.body.replaceChildren();
});

const text = { type: "string" };
const record = (properties: object) => ({ type: "object", properties, additionalProperties: false });
const MANIFEST = {
  format: MANIFEST_FORMAT,
  procedures: [
    { path: ["git", "clone"], package: "@procedures/git", input: record({ url: text }), output: record({ folder: text, head: text }) },
    { path: ["fs", "list"], package: "@procedures/fs", input: record({ path: text }), output: record({ count: { type: "number" } }) },
    { path: ["wf", "home", "backup"], input: record({}), output: record({ size: { type: "number" } }), workflow: { id: "backup", workspace: "home" } },
    { path: ["wf", "home", "mine"], input: record({}), output: record({ done: { type: "boolean" } }), workflow: { id: "mine", workspace: "home" } },
    { path: ["wf", "work", "report"], input: record({}), output: record({ page: text }), workflow: { id: "report", workspace: "work" } },
  ],
};
const CATALOG = catalogOfManifest(MANIFEST);

const step = (id: string, procedure: string, value: object = {}) => ({ type: "step", value: { id, do: { type: ["procedure", ...procedure.split(".")], value } } });
const DOC = {
  type: "workflow",
  value: {
    name: "Pick",
    workspace: "home",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: {
      build: { type: "job", value: { matrix: { type: "matrix", value: { axes: { node: [22, 24] } } }, steps: [step("source", "git.clone", { url: "x" })] } },
      list: { type: "job", value: { steps: [step("files", "fs.list", { path: "." })] } },
    },
  },
};
const AT = ["value", "jobs", "list", "value", "steps", 0, "value", "do", "value", "path"];

async function open(props: WorkflowBuilderProps): Promise<{ readonly host: HTMLElement; readonly last: () => unknown }> {
  const host = document.createElement("div");
  document.body.append(host);
  let now = props.doc;
  await act(async () => {
    mountBuilder(host, { ...props, onEdit: (edit: BuilderEdit) => (now = edit.doc) }, { styles: false });
  });
  return { host, last: () => now };
}

async function click(element: Element | null | undefined): Promise<void> {
  if (element === null || element === undefined) throw new Error("no element");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

const handle = (host: HTMLElement, at: readonly (string | number)[]): Element | null => host.querySelector(`[data-path="${CSS.escape(at.join("/"))}"] > .wfb-handle`);
const chips = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(".wfb-tray .wfb-chip[data-kind='ref']")];
const chip = (host: HTMLElement, start: string): HTMLElement | undefined => chips(host).find((one) => one.textContent?.startsWith(start));

describe("the reverse pick in the tray", () => {
  it("tells what a value of another job adds, and the pick makes each edit in one step of undo", async () => {
    const { host, last } = await open({ doc: DOC, manifest: MANIFEST });
    await click(handle(host, AT));
    const folder = chip(host, "steps.source.folder");
    expect(folder?.querySelector(".wfb-chip-adds")?.textContent).toBe("adds the output folder to build and the need build");
    // The job has a matrix, thus the value comes from its last row.
    expect(folder?.querySelector(".wfb-chip-row")?.textContent).toBe("last row");
    expect(last()).toBe(DOC);
    await click(folder);
    expect(getIn(last(), AT)).toEqual({ type: "ref", value: ["names", "needs", "build", "outputs", "folder"] });
    expect(getIn(last(), ["value", "jobs", "list", "value", "needs"])).toEqual(["build"]);
    expect(checkWorkflow(last(), { procedures: proceduresOfCatalog(CATALOG) }).filter((issue) => issue.level === "error")).toEqual([]);
    // The value is in scope: its choice keeps the mark of the last row and adds nothing.
    const known = chip(host, "needs.build.outputs.folder");
    expect(known?.querySelector(".wfb-chip-row")?.textContent).toBe("last row");
    expect(known?.querySelector(".wfb-chip-adds")).toBeNull();
    await click(host.querySelector("[aria-label='Undo']"));
    expect(getIn(last(), ["value", "jobs", "build", "value", "outputs"])).toBeUndefined();
  });

  it("offers the workflows of the workspace, not the open workflow, and the pick adds the call before the step", async () => {
    const { host, last } = await open({ doc: DOC, manifest: MANIFEST, workflowId: "mine" });
    await click(handle(host, AT));
    const labels = [...host.querySelectorAll(".wfb-tray .wfb-bar-label")].map((one) => one.textContent);
    expect(labels).toContain(WORKFLOWS_GROUP);
    expect(chip(host, "mine")).toBeUndefined();
    expect(chip(host, "report")).toBeUndefined();
    const size = chip(host, "backup: size");
    expect(size?.querySelector(".wfb-chip-adds")?.textContent).toBe("adds a step that calls wf.home.backup");
    await click(size);
    const steps = getIn(last(), ["value", "jobs", "list", "value", "steps"]) as unknown[];
    expect(steps.map((one) => getIn(one, ["value", "id"]))).toEqual(["backup", "files"]);
    expect(getIn(steps[1], ["value", "do", "value", "path"])).toEqual({ type: "ref", value: ["names", "steps", "backup", "size"] });
    // The selection follows the position to its new place.
    expect(host.querySelector(".wfb-block[data-selected]")?.getAttribute("data-path")).toBe("value/jobs/list/value/steps/1/value/do/value/path");
  });

  it("offers no value at a key of GitHub that cannot read the needs", () => {
    const read = fromGitHub("on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - id: v\n        run: echo x=1 >> $GITHUB_OUTPUT\n      - run: echo ${{ steps.v.outputs.x }}\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n");
    if (!read.ok) throw new Error("no document");
    const at = ["value", "jobs", "b", "value", "steps", 0, "value", "env", "X"];
    const choices = reverseChoicesAt(read.doc, at, "github", undefined, undefined).jobs;
    expect(choices.map((choice) => [choice.source, editsText(choice.edits)])).toEqual([["steps.v.outputs.x", "adds the output outputs_x to a and the need a"]]);
    expect(checkGitHub(read.doc).filter((issue) => issue.level === "error")).toEqual([]);
    expect(reverseChoicesAt(read.doc, ["value", "env", "X"], "github", undefined, undefined).jobs).toEqual([]);
  });
});

describe("the workflows in the picker of a step", () => {
  it("are the first group, with no other workspace and not the open workflow", async () => {
    const groups = groupCatalog(withoutSelf(CATALOG.entries, "mine", "home"), "home");
    expect(groups.map((group) => [group.name, group.entries.map((entry) => entry.key)])).toEqual([
      [WORKFLOWS_GROUP, ["wf.home.backup"]],
      ["@procedures/fs", ["fs.list"]],
      ["@procedures/git", ["git.clone"]],
      ["wf", ["wf.work.report"]],
    ]);
    const { host } = await open({ doc: DOC, manifest: MANIFEST, workflowId: "mine" });
    await click(host.querySelector(".wfb-picker .wfb-add"));
    expect([...host.querySelectorAll(".wfb-picker-group")].map((one) => one.textContent)[0]).toBe(`${WORKFLOWS_GROUP}1 workflow`);
  });

  it("keeps a workflow of another workspace with the same id", () => {
    expect(withoutSelf(CATALOG.entries, "report", "home").map((entry) => entry.key)).toContain("wf.work.report");
  });
});

describe("the outputs in the diagram", () => {
  const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });
  const doc = structuredClone(DOC) as any;
  doc.value.jobs.build.value.outputs = { folder: ref("steps", "source", "folder"), head: ref("steps", "source", "head") };
  doc.value.jobs.list.value.needs = ["build"];
  doc.value.jobs.list.value.steps[0].value.do.value.path = ref("needs", "build", "outputs", "folder");
  doc.value.outputs = { result: ref("jobs", "build", "outputs", "head") };

  it("gives a box for each output, and the lines go through the outputs that a job reads", () => {
    const plain = jobDiagram(doc, [], "right");
    expect(plain.outputs).toBeUndefined();
    expect(plain.routes.map((route) => route.id)).toEqual(["build->list"]);
    const full = jobDiagram(doc, [], "right", { outputs: true });
    expect(full.boxes.map((box) => box.id).sort()).toEqual(["build", "list"]);
    expect(full.outputs?.map((box) => [box.job, box.name]).sort()).toEqual([["build", "folder"], ["build", "head"], [undefined, "result"]].sort());
    expect(full.routes.map((route) => route.id).sort()).toEqual(["build->output:build:folder", "build->output:build:head", "output:build:folder->list", "output:build:head->output:result"]);
    const all = [...full.boxes, ...(full.outputs ?? [])];
    // No box is on another box.
    for (const a of all) for (const b of all) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} ${b.id}`).toBe(true);
  });

  it("shows the outputs, and the button takes them away", async () => {
    const { host } = await open({ doc, manifest: MANIFEST });
    expect([...host.querySelectorAll(".wfb-output-box")].map((box) => box.getAttribute("aria-label"))).toContain("Output folder of the job build. Go to the output.");
    await click([...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Outputs"));
    expect(host.querySelectorAll(".wfb-output-box")).toHaveLength(0);
    expect(host.querySelector(".wfb-diagram svg")?.getAttribute("aria-label")).toBe("2 jobs and 1 needs");
  });
});
