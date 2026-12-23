// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MANIFEST_FORMAT, applyOperation, catalogOfManifest, checkWorkflow, getIn, proceduresOfCatalog, setIn } from "@mark1russell7/workflow";
import { checkGitHub, fromGitHub, GITHUB_OPERATIONS } from "../index.ts";
import { groupCatalog, WORKFLOW_GROUP } from "./catalog.ts";
import { jobDiagram, jobsBoard } from "./diagram.ts";
import { mountBuilder } from "./index.tsx";
import { loadDiagram } from "./lazy-diagram.ts";
import { farSources } from "./model.ts";
import type { BuilderEdit, SavedWorkflow } from "./store.ts";

// The values of the other jobs and of the other workflows: the picks of the tray, the group of the picker and the output nodes of the diagram.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const record = (properties: Readonly<Record<string, unknown>>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const workflow = (id: string, workspace: string, fields: Readonly<Record<string, unknown>>) => ({ path: ["wf", workspace, id], package: "workflows", output: record(fields), workflow: { id, workspace } });

/** The manifest of a host: two procedures, three workflows of the workspace `team` and one workflow of another workspace. */
const MANIFEST = {
  format: MANIFEST_FORMAT,
  procedures: [
    { path: ["git", "clone"], package: "@procedures/git", output: record({ folder: { type: "string" }, count: { type: "integer" } }) },
    { path: ["fs", "read"], package: "@procedures/fs", input: { type: "object", properties: { path: { type: "string" } } } },
    workflow("backup", "team", { archive: { type: "string" } }),
    workflow("report", "team", { page: { type: "string" } }),
    workflow("own", "team", { x: { type: "string" } }),
    workflow("elsewhere", "home", { y: { type: "string" } }),
  ],
};
const catalog = catalogOfManifest(MANIFEST);

const step = (id: string, procedure: readonly string[], input: Readonly<Record<string, unknown>> = {}) => ({ type: "step", value: { id, do: { type: ["procedure", ...procedure], value: input } } });
const job = (steps: readonly unknown[], more: Readonly<Record<string, unknown>> = {}) => ({ type: "job", value: { steps, ...more } });
const ref = (...path: string[]) => ({ type: "ref", value: ["names", ...path] });

/** A workflow of two jobs with no need: `build` clones a folder, and `use` reads a path. */
const DOC = { type: "workflow", value: { name: "Pick", workspace: "team", triggers: [], jobs: { build: job([step("source", ["git", "clone"])]), use: job([step("read", ["fs", "read"], { path: "" })]) } } };
const PATH = ["value", "jobs", "use", "value", "steps", 0, "value", "do", "value", "path"] as const;

const errors = (doc: unknown) => checkWorkflow(doc, { procedures: proceduresOfCatalog(catalog) }).filter((issue) => issue.level === "error" && issue.code.startsWith("ref"));

describe("the values of the other jobs and workflows", () => {
  it("gives each source with its picks, their types and their edits, and leaves out the own workflow", () => {
    const sources = farSources(DOC, PATH, "general", catalog, "own");
    expect(sources.map((source) => [source.title, source.picks.map((pick) => [pick.label, pick.type?.kind, pick.edits])])).toEqual([
      ["The job build", [
        ["needs.build.outputs.folder", "text", ["build gives the output folder from steps.source.folder", "use waits for build"]],
        ["needs.build.outputs.count", "integer", ["build gives the output count from steps.source.count", "use waits for build"]],
      ]],
      ["The workflow backup", [["steps.backup.archive", "text", ["a new step backup calls wf.team.backup"]]]],
      ["The workflow report", [["steps.report.page", "text", ["a new step report calls wf.team.report"]]]],
    ]);
  });

  it("each pick is one operation that writes the reference at its place, with no error of a reference", () => {
    for (const pick of farSources(DOC, PATH, "general", catalog, "own").flatMap((source) => source.picks)) {
      const result = applyOperation(DOC, pick.operation, { catalog }, GITHUB_OPERATIONS);
      if (!result.ok) throw new Error(result.why);
      expect(getIn(result.doc, pick.moved ?? PATH), pick.label).toEqual(ref(...pick.label.split(".")));
      expect(errors(result.doc), pick.label).toEqual([]);
    }
  });

  it("a value in scope with no edit is not a far value, and a matrix job tells its last row", () => {
    const taken = applyOperation(DOC, { op: "takeOutput", at: PATH, label: "needs.build.outputs.folder" }, { catalog });
    if (!taken.ok) throw new Error(taken.why);
    const again = setIn(taken.doc, ["value", "jobs", "build", "value", "matrix"], { type: "matrix", value: { axes: { os: ["a", "b"] } } });
    const build = farSources(again, PATH, "general", catalog).find((source) => source.key === "job:build");
    expect(build?.picks.map((pick) => [pick.label, pick.edits])).toEqual([["needs.build.outputs.count", ["build gives the output count from steps.source.count", "the value of the last row of the matrix"]]]);
  });

  it("a GitHub workflow takes an output of another job only at a key that GitHub gives the context needs", () => {
    const yaml = "on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    outputs:\n      tag: ${{ steps.v.outputs.tag }}\n    steps:\n      - id: v\n        run: echo tag=1 >> $GITHUB_OUTPUT\n  b:\n    runs-on: ubuntu-latest\n    env:\n      TAG: none\n    steps:\n      - run: echo hi\n";
    const { doc } = fromGitHub(yaml);
    const at = ["value", "jobs", "b", "value", "env", "TAG"];
    const [source, ...rest] = farSources(doc, at, "github", catalog);
    expect(rest).toEqual([]);
    expect(source?.picks.map((pick) => [pick.label, pick.edits])).toEqual([["needs.a.outputs.tag", ["b waits for a"]]]);
    const result = applyOperation(doc, source?.picks[0]?.operation ?? { op: "" }, {}, GITHUB_OPERATIONS);
    if (!result.ok) throw new Error(result.why);
    expect(checkGitHub(result.doc).filter((issue) => issue.level === "error")).toEqual([]);
    expect(farSources(doc, ["value", "env", "X"], "github", catalog)).toEqual([]);
  });
});

describe("the group of the workflows", () => {
  it("is the first group of the picker, before the packages", () => {
    expect(groupCatalog(catalog.entries).map((group) => [group.name, group.entries.length])).toEqual([[WORKFLOW_GROUP, 4], ["@procedures/fs", 1], ["@procedures/git", 1]]);
  });
});

describe("the values in the diagram", () => {
  const withValue = () => {
    const taken = applyOperation(DOC, { op: "takeOutput", at: PATH, label: "needs.build.outputs.folder" }, { catalog });
    if (!taken.ok) throw new Error(taken.why);
    return setIn(taken.doc, ["value", "outputs"], { where: ref("jobs", "build", "outputs", "folder") });
  };

  it("gives a box for each output and a route for each move of its value, and the boxes do not overlap", () => {
    for (const side of ["right", "bottom"] as const) {
      const diagram = jobDiagram(withValue(), [], side, catalog);
      expect(diagram.outputs?.map((output) => [output.id, output.job, output.name, output.type])).toEqual([
        ["output:build:folder", "build", "folder", "text"],
        ["output:where", undefined, "where", undefined],
      ]);
      expect(diagram.flows?.map((route) => [route.from, route.to]).sort()).toEqual([["build", "output:build:folder"], ["output:build:folder", "output:where"], ["output:build:folder", "use"]]);
      expect(diagram.routes.map((route) => [route.from, route.to])).toEqual([["build", "use"]]);
      const all = [...diagram.boxes, ...(diagram.outputs ?? [])];
      for (const [index, a] of all.entries()) {
        for (const b of all.slice(index + 1)) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} and ${b.id}`).toBe(true);
      }
    }
  });

  it("without the catalog, the diagram has no output, and the board has only the jobs and the needs", () => {
    expect(jobDiagram(withValue(), [], "right")).not.toHaveProperty("outputs");
    const board = jobsBoard("Pick", jobDiagram(withValue(), [], "right", catalog));
    expect(board.shapes.map((shape) => shape.kind).sort()).toEqual(["arrow", "box", "box"]);
  });
});

/** This function mounts the builder with a saved workflow of the store, and opens it. */
async function mountSaved(id: string, edits: BuilderEdit[]): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const saved: SavedWorkflow = { id, name: "Pick", mode: "general", workspace: "team", updated: "2026-01-01T00:00:00.000Z", doc: DOC };
  const store = { list: async () => [saved], save: async () => {}, remove: async () => {} };
  await act(async () => {
    mountBuilder(host, { manifest: MANIFEST, workspace: "team", store, onEdit: (edit) => edits.push(edit) }, { styles: false });
  });
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
  const option = [...(select?.options ?? [])].find((item) => item.value.endsWith(id));
  if (select === null || option === undefined) throw new Error("The menu does not have the saved workflow.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, option.value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    await loadDiagram();
  });
  return host;
}

/** This function clicks the first element of a selector whose text or label starts with the text. */
async function click(host: HTMLElement, selector: string, text: string): Promise<void> {
  const found = [...host.querySelectorAll<HTMLElement>(selector)].find((item) => (item.getAttribute("aria-label") ?? item.textContent ?? "").trim().startsWith(text));
  if (found === undefined) throw new Error(`No ${selector} with the text ${text}`);
  await act(async () => found.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("the picks in the builder", () => {
  it("a person takes a value of another job from the tray, and the diagram shows its output", async () => {
    const edits: BuilderEdit[] = [];
    const host = await mountSaved("own", edits);
    expect(host.querySelectorAll(".wfb-output-box")).toHaveLength(0);
    await click(host, ".wfb-handle", "Change path");
    expect([...host.querySelectorAll(".wfb-far summary")].map((item) => item.textContent)).toEqual(["The job build2 values", "The workflow backup1 value", "The workflow report1 value"]);
    await click(host, ".wfb-far .wfb-chip", "needs.build.outputs.folder");
    expect(edits.at(-1)?.change).toEqual({ op: "takeOutput", at: PATH, label: "needs.build.outputs.folder" });
    expect(getIn(edits.at(-1)?.doc, ["value", "jobs", "use", "value", "needs"])).toEqual(["build"]);
    expect([...host.querySelectorAll(".wfb-output-box")].map((item) => item.getAttribute("aria-label"))).toEqual(["Output folder of the job build, text. Go to the output."]);
    await click(host, "button", "Values");
    expect(host.querySelectorAll(".wfb-output-box")).toHaveLength(0);
  });

  it("a value of another workflow adds its call, and the tray follows the value to its new place", async () => {
    const edits: BuilderEdit[] = [];
    const host = await mountSaved("own", edits);
    await click(host, ".wfb-handle", "Change path");
    await click(host, ".wfb-far .wfb-chip", "steps.backup.archive");
    expect(getIn(edits.at(-1)?.doc, ["value", "jobs", "use", "value", "steps", 0, "value", "id"])).toBe("backup");
    expect(host.querySelector('[data-selected]')?.getAttribute("data-path")).toBe("value/jobs/use/value/steps/1/value/do/value/path");
    expect(host.textContent).toContain("Took steps.backup.archive: a new step backup calls wf.team.backup.");
  });

  it("the picker of a step has the workflows of the workspace first, and not the open workflow", async () => {
    const host = await mountSaved("own", []);
    await click(host, "button", "+ Add a step");
    expect([...host.querySelectorAll(".wfb-picker-group code")].map((item) => item.textContent)).toEqual([WORKFLOW_GROUP, "@procedures/fs", "@procedures/git"]);
    expect(host.textContent).toContain("2 procedures in 2 packages and 2 workflows.");
    await click(host, ".wfb-picker-group", WORKFLOW_GROUP);
    expect([...host.querySelectorAll(".wfb-picker-item code")].map((item) => item.textContent)).toEqual(["wf.team.backup", "wf.team.report"]);
  });
});
