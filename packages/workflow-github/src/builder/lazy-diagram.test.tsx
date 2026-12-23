// @vitest-environment happy-dom
import { act, type JSX } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { runStep } from "./model.ts";
import { hasJobs, loadDiagram, NO_JOBS, useJobDiagram, type DiagramState } from "./lazy-diagram.ts";

// The diagram module holds the large layout packages. The page imports it only at the first workflow with a job.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NO_JOB = { type: "workflow", value: { jobs: {} } };
const ONE_JOB = { type: "workflow", value: { jobs: { build: { type: "job", value: { steps: [runStep("pnpm build")] } } } } };

const states: DiagramState[] = [];
function Probe({ doc }: { readonly doc: unknown }): JSX.Element {
  states.push(useJobDiagram(doc, [], "right"));
  return <p />;
}

afterEach(() => {
  document.body.replaceChildren();
  states.length = 0;
});

describe("the diagram module", () => {
  it("is not imported for a workflow with no job, and loads at the first job", async () => {
    expect(hasJobs(NO_JOB)).toBe(false);
    expect(hasJobs(ONE_JOB)).toBe(true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<Probe doc={NO_JOB} />));
    expect(states.at(-1)).toEqual({ state: "ready", diagram: NO_JOBS, module: undefined });
    await act(async () => root.render(<Probe doc={ONE_JOB} />));
    expect(states.map((state) => state.state)).toContain("loading");
    await act(async () => {
      await loadDiagram();
    });
    const last = states.at(-1);
    expect(last?.state).toBe("ready");
    expect(last?.state === "ready" ? last.diagram.boxes.map((box) => box.id) : []).toEqual(["build"]);
    expect(last?.state === "ready" ? typeof last.module?.jobsBoard : undefined).toBe("function");
    await act(async () => root.unmount());
  });

  it("imports the module one time", async () => {
    expect(await loadDiagram()).toBe(await loadDiagram());
  });
});
