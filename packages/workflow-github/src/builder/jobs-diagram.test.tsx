// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { mountBuilder, type SavedWorkflow, type WorkflowStore } from "./index.tsx";
import { loadDiagram } from "./lazy-diagram.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const step = (id: string, procedure: string) => ({ type: "step", value: { id, do: { type: ["procedure", ...procedure.split(".")], value: {} } } });
const job = (...steps: readonly unknown[]) => ({ type: "job", value: { steps } });
/** A job that needs jobs that are not there. Each one is a problem. */
const needs = (names: readonly string[], ...steps: readonly unknown[]) => ({ type: "job", value: { needs: names, steps } });

/** A workflow with a job of one step, a job of two steps, a job with one problem and a job with two problems. */
const DOC = {
  type: "workflow",
  value: { name: "w", triggers: [], jobs: { one: job(step("a", "git.status")), two: job(step("a", "git.status"), step("b", "git.status")), bad: needs(["x"], step("a", "git.status")), worse: needs(["x", "y"], step("a", "git.status"), step("b", "git.status")) } },
};

// the diagram is a module that loads at the first job: the test loads it first, so the mount draws at once
beforeAll(async () => {
  await loadDiagram();
});
afterEach(() => {
  document.body.replaceChildren();
});

it("names each job of the diagram with the text of its box, in the order of the text", async () => {
  const saved: SavedWorkflow = { id: "s1", name: "w", mode: "general", workspace: "team", updated: "2026-12-07T00:00:00Z", doc: DOC };
  const store: WorkflowStore = { list: async () => [saved], save: async () => undefined, remove: async () => undefined };
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    mountBuilder(host, { store, workspace: "team" }, { styles: false });
  });
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
  if (select === null) throw new Error("No select of the saved workflows.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "saved:s1");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const boxes = [...host.querySelectorAll(".wfb-box")].map((box) => [box.textContent, box.getAttribute("aria-label")]);
  expect(boxes).toEqual([
    ["one 1 step", "Job one: 1 step. Go to the job."],
    ["two 2 steps", "Job two: 2 steps. Go to the job."],
    ["bad 1 step, 1 !", "Job bad: 1 step, 1 problem. Go to the job."],
    ["worse 2 steps, 2 !", "Job worse: 2 steps, 2 problems. Go to the job."],
  ]);
});
