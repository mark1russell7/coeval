// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { checkWorkflow, proceduresOfCatalog } from "@mark1russell7/workflow";
import { checkGitHub, fromGitHub } from "../index.ts";
import { mountBuilder, type SavedWorkflow, type WorkflowStore } from "./index.tsx";
import { SAMPLE_CATALOG } from "./catalog.ts";
import { actionStep, githubJob, modeOfDoc, newGeneralWorkflow, newWorkflow, runStep } from "./model.ts";
import { WORKFLOW_SAMPLES } from "./samples.ts";
import { STARTERS } from "../starters.ts";
import { starterDoc, starterMode } from "./starters.ts";

// The mode of the builder comes from the steps of the document, not from the menu of the start.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A workflow document with one job of these steps. */
const withSteps = (steps: readonly unknown[], layers?: unknown): unknown => ({
  type: "workflow",
  value: { name: "w", triggers: [], jobs: { main: { type: "job", value: { steps: [...steps], ...(layers === undefined ? {} : { layers }) } } } },
});
const callStep = { type: "step", value: { do: { type: ["procedure", "git", "status"], value: {} } } };

afterEach(() => {
  document.body.replaceChildren();
});

describe("modeOfDoc", () => {
  it("gives general for a call of a procedure, and github for an action, a script or a called workflow", () => {
    expect(modeOfDoc(newGeneralWorkflow(SAMPLE_CATALOG))).toBe("general");
    expect(modeOfDoc(newWorkflow())).toBe("github");
    expect(modeOfDoc(withSteps([callStep]))).toBe("general");
    expect(modeOfDoc(withSteps([actionStep("actions/checkout@v4")]))).toBe("github");
    expect(modeOfDoc(withSteps([runStep("make")]))).toBe("github");
    const called = fromGitHub("on: push\njobs:\n  call:\n    uses: org/repo/.github/workflows/w.yml@main\n", { file: "c.yml" });
    expect(called.ok).toBe(true);
    if (called.ok) expect(modeOfDoc(called.doc)).toBe("github");
  });
  it("gives github for a job with a GitHub layer and no step", () => {
    expect(modeOfDoc(withSteps([], { github: { keys: { "runs-on": "ubuntu-latest" } } }))).toBe("github");
    expect(modeOfDoc({ type: "workflow", value: { jobs: { build: githubJob([]) } } })).toBe("github");
  });
  it("gives undefined for a document with no mark, with marks of the two modes, or with no jobs", () => {
    expect(modeOfDoc(newGeneralWorkflow({ ...SAMPLE_CATALOG, entries: [] }))).toBeUndefined();
    expect(modeOfDoc(withSteps([callStep, runStep("make")]))).toBeUndefined();
    expect(modeOfDoc({ type: "workflow", value: {} })).toBeUndefined();
    expect(modeOfDoc(undefined)).toBeUndefined();
    expect(modeOfDoc("text")).toBeUndefined();
    expect(modeOfDoc(withSteps([null, 3, { type: "step", value: { do: { type: "procedure" } } }]))).toBeUndefined();
  });
  it("leaves a mixed document to the check of either mode, and each check reports the step of the other mode", () => {
    const mixed = withSteps([callStep, runStep("make")]);
    expect(checkWorkflow(mixed, { procedures: proceduresOfCatalog(SAMPLE_CATALOG) }).map((issue) => issue.message).join(" ")).toMatch(/github/iu);
    expect(checkGitHub(mixed).map((issue) => issue.message).join(" ")).toMatch(/procedure/iu);
  });
  it("agrees with the mode of each sample and each starter", () => {
    for (const sample of WORKFLOW_SAMPLES) {
      const result = fromGitHub(sample.text, { file: `${sample.id}.yml` });
      expect(result.ok, sample.id).toBe(true);
      if (result.ok) expect(modeOfDoc(result.doc), sample.id).toBe("github");
    }
    for (const starter of STARTERS) expect(modeOfDoc(starterDoc(starter).doc) ?? starterMode(starter), starter.id).toBe(starterMode(starter));
  });
});

describe("the mode in the builder", () => {
  /** A store with one saved workflow whose record names the wrong mode: its steps call a procedure. */
  const stale: SavedWorkflow = { id: "s1", name: "Status", mode: "github", workspace: "team", updated: "2026-12-07T00:00:00Z", doc: withSteps([callStep]) };
  const store: WorkflowStore = { list: async () => [stale], save: async () => undefined, remove: async () => undefined };

  it("takes the mode of an opened workflow from its steps, not from its record", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      mountBuilder(host, { store, workspace: "team" }, { styles: false });
    });
    const tag = (): string | null | undefined => host.querySelector(".wfb-bar .wfb-tag[data-mode]")?.getAttribute("data-mode");
    expect(tag()).toBe("general");
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
    if (select === null) throw new Error("No select of the saved workflows.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "saved:s1");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector<HTMLInputElement>("input.wfb-name")?.value).toBe("w");
    expect(tag()).toBe("general");
    expect(host.querySelector(".wfb-bar .wfb-tag[data-mode]")?.textContent).toBe("A general workflow");
  });
});
