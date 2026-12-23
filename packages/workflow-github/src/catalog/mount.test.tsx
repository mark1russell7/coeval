// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { catalogOfManifest } from "@mark1russell7/workflow";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import { loadDiagram } from "../builder/lazy-diagram.ts";
import { jobIds } from "../builder/simple.ts";
import { mountWorkflowBuilder, mountWorkflowRun, type CatalogLogger, type EditPayload, type Mounted } from "./index.tsx";
import { CATALOG_ATTRIBUTES, CATALOG_RENDER_SPAN } from "./telemetry.ts";
import { isRunEntry, isWorkflowDoc, manifestOfProcedures, outlineOfWorkflow, runRows, stepCount } from "./text.ts";

// The behavior of the mounts of the entry /catalog: the events of the builder, the load of a new document, the table of a
// run, and the answer to a wrong row. The contract test of the records is in catalog.test.tsx.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await loadDiagram();
});

const open: Mounted<unknown, unknown>[] = [];

afterEach(async () => {
  await act(async () => open.splice(0).forEach((mounted) => mounted.destroy()));
  document.body.replaceChildren();
});

const step = (id: string, procedure: string) => ({ type: "step", value: { id, do: { type: ["procedure", ...procedure.split(".")], value: {} } } });
const DOC = {
  type: "workflow",
  value: {
    name: "Two jobs",
    workspace: "w",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: {
      build: { type: "job", value: { steps: [step("source", "git.clone")] } },
      release: { type: "job", value: { needs: ["build"], steps: [step("publish", "npm.publish")] } },
    },
  },
};

/** A new workflow with no job. */
const EMPTY = { type: "workflow", value: { name: "New workflow", jobs: {} } };

const RECORD: readonly RunEntry[] = [
  { type: "start", run: "run-0123456789abcdef", docHash: "h", doc: DOC, owner: "w", workspace: "w", trigger: { kind: "manual", id: "m" }, inputs: {}, time: 0 },
  { type: "transition", machine: "workflow.run", instance: "run-0123456789abcdef", from: "queued", on: "start", to: "running", time: 1 },
  { type: "transition", machine: "workflow.step", instance: "build/source", from: "pending", on: "run", to: "running", time: 10 },
  { type: "step-end", instance: "build/source", status: "succeeded", value: { folder: "/work" }, time: 1510 },
  { type: "job-end", instance: "build", status: "succeeded", outputs: {}, time: 1511 },
  { type: "transition", machine: "workflow.step", instance: "release/publish", from: "pending", on: "run", to: "running", time: 1520 },
  { type: "step-end", instance: "release/publish", status: "failed", value: { why: "no token" }, time: 1531 },
  { type: "job-end", instance: "release", status: "failed", outputs: {}, time: 1532 },
  { type: "end", status: "failed", why: "A step failed.", time: 1533 },
];

function keepingLogger(): CatalogLogger & { readonly records: { readonly message: string; readonly attributes: Readonly<Record<string, string>> }[] } {
  const records: { message: string; attributes: Readonly<Record<string, string>> }[] = [];
  return { records, warn: (message, attributes) => void records.push({ message, attributes }) };
}

async function mountBuilder(input: Parameters<typeof mountWorkflowBuilder>[1]): Promise<{ host: HTMLElement; mounted: Mounted<never, never> }> {
  const host = document.body.appendChild(document.createElement("div"));
  let mounted: Mounted<never, never> | undefined;
  await act(async () => {
    mounted = mountWorkflowBuilder(host, input) as unknown as Mounted<never, never>;
  });
  if (mounted === undefined) throw new Error("The mount gave no answer.");
  open.push(mounted as unknown as Mounted<unknown, unknown>);
  return { host, mounted };
}

const button = (host: HTMLElement, words: string): HTMLButtonElement | undefined => [...host.querySelectorAll("button")].find((one) => one.textContent?.trim() === words || one.getAttribute("aria-label") === words);

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("No element to click.");
  await act(async () => {
    element.click();
  });
}

const outline = (host: HTMLElement): string[] => [...host.querySelectorAll("details.wfc-text li")].map((one) => one.textContent ?? "");

describe("the text of the data", () => {
  it("gives the name, the jobs, their needs and the procedure of each step of a workflow", () => {
    expect(outlineOfWorkflow(DOC)).toEqual(["Workflow: Two jobs", "2 jobs.", "Job build:", "  1. Call git.clone (procedure git.clone)", "Job release after build:", "  1. Call npm.publish (procedure npm.publish)"]);
    expect(outlineOfWorkflow(EMPTY)).toEqual(["Workflow: New workflow", "The workflow has no job."]);
    expect(stepCount(DOC)).toBe(2);
  });

  it("makes a manifest that the builder reads into one catalog entry for each procedure", () => {
    const catalog = catalogOfManifest(manifestOfProcedures([{ key: "git.clone", description: "Clone" }, { key: "llm.complete" }]));
    expect(catalog.problems).toEqual([]);
    expect(catalog.entries.map((entry) => entry.key)).toEqual(["git.clone", "llm.complete"]);
    expect(catalog.entries[0]?.description).toBe("Clone");
  });

  it("gives the rows of a run: each job, then its steps, with state and status", () => {
    const rows = runRows(RECORD);
    expect(rows.map((row) => [row.kind, row.name, row.state, row.status])).toEqual([
      ["job", "build", "done", "succeeded"],
      ["step", "source", "done", "succeeded"],
      ["job", "release", "failed", "failed"],
      ["step", "publish", "failed", "failed"],
    ]);
    expect(runRows([])).toEqual([]);
  });

  it("tells a workflow document and an entry of a run record from other values", () => {
    expect([DOC, { type: "workflow" }, null, "x", { type: 3, value: {} }].map(isWorkflowDoc)).toEqual([true, false, false, false, false]);
    expect([RECORD[0], { time: 1 }, null, 4].map(isRunEntry)).toEqual([true, false, false, false]);
  });
});

describe("mountWorkflowBuilder", () => {
  it("gives the event edit with the typed change and the new document, and the text of the document follows", async () => {
    const events: { event: string; payload: EditPayload }[] = [];
    const { host } = await mountBuilder({ rows: { rows: [EMPTY] }, props: { label: "Mine" }, emit: (event, payload) => void events.push({ event, payload: payload as EditPayload }) });
    expect(host.querySelector("[role='group']")?.getAttribute("aria-label")).toBe("Mine");
    expect(events).toEqual([]);
    await click(button(host, "+ Add a job"));
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("edit");
    expect(events[0]?.payload.change).toEqual({ op: "addJob" });
    expect(jobIds(events[0]?.payload.doc)).toHaveLength(1);
    expect(outline(host).join("\n")).toContain("Job ");
    // Undo gives an event with the document before the change.
    await click(button(host, "Undo"));
    const last = events[events.length - 1];
    expect(last?.payload.change).toEqual({ op: "undo" });
    expect(jobIds(last?.payload.doc)).toHaveLength(0);
  });

  it("keeps the open workflow when update gives the document of the last edit, and loads a document that differs", async () => {
    const events: EditPayload[] = [];
    const { host, mounted } = await mountBuilder({ rows: { rows: [EMPTY] }, emit: (_event, payload) => void events.push(payload as EditPayload) });
    await click(button(host, "+ Add a job"));
    const doc = events[0]?.doc;
    // The host stores the edit and gives it back, also as a copy with no shared object.
    await act(async () => mounted.update({ rows: [JSON.parse(JSON.stringify(doc))] } as never, {} as never));
    await click(button(host, "+ Add a job"));
    expect(events).toHaveLength(2);
    expect(jobIds(events[1]?.doc)).toHaveLength(2);
    // Another document loads. It is not an edit, so the host gets no event for it.
    await act(async () => mounted.update({ rows: [DOC] } as never, {} as never));
    expect(events).toHaveLength(2);
    expect(outline(host)).toContain("Workflow: Two jobs");
  });

  it("offers the procedures of the prop to a step, and none when the prop is absent", async () => {
    // A job with no step shows the picker of procedures, and the document names no procedure.
    const one = { type: "workflow", value: { name: "One job", jobs: { main: { type: "job", value: { steps: [] } } } } };
    const { host } = await mountBuilder({ rows: { rows: [one] }, props: { procedures: [{ key: "zeta.run", description: "Run zeta" }, { key: "text.search" }] } });
    await click(button(host, "+ Add a step"));
    // The picker groups the procedures by package.
    expect(host.textContent).toContain("2 procedures in 2 packages");
    expect(host.textContent).toContain("zeta1 procedure");
    const bare = await mountBuilder({ rows: { rows: [one] }, props: {} });
    await click(button(bare.host, "+ Add a step"));
    expect(bare.host.textContent).not.toContain("zeta");
    expect(bare.host.textContent).not.toContain("2 procedures in 2 packages");
  });

  it("shows a message and gives a log record for a row that is not a workflow document, and recovers with a right row", async () => {
    const logger = keepingLogger();
    const capture = captureTelemetry();
    try {
      const telemetry = { tracer: capture.tracerProvider.getTracer("test"), meter: capture.meterProvider.getMeter("test") };
      const { host, mounted } = await mountBuilder({ rows: { rows: [{ nothing: true }] }, logger, telemetry });
      expect(host.querySelector("[role='alert']")?.textContent).toContain("not a workflow document");
      expect(host.querySelector("figure.wfb")).toBeNull();
      expect(logger.records.map((record) => record.attributes[CATALOG_ATTRIBUTES.part])).toEqual(["rows[0]"]);
      // The same wrong row on the next update gives no second record.
      await act(async () => mounted.update({ rows: [{ nothing: true }] } as never, {} as never));
      expect(logger.records).toHaveLength(1);
      await act(async () => mounted.update({ rows: [DOC] } as never, {} as never));
      expect(host.querySelector("[role='alert']")).toBeNull();
      expect(host.querySelector("figure.wfb")).not.toBeNull();
      const spans = (await capture.spans()).filter((span) => span.name === CATALOG_RENDER_SPAN);
      expect(spans.map((span) => span.attributes[CATALOG_ATTRIBUTES.state])).toEqual(["fault", "fault", "ready"]);
      expect(spans[2]?.attributes[CATALOG_ATTRIBUTES.marks]).toBe(2);
    } finally {
      await capture.shutdown();
    }
  });

  it("goes on when the function emit of the host throws, and gives a log record", async () => {
    const logger = keepingLogger();
    const { host } = await mountBuilder({
      rows: { rows: [EMPTY] },
      logger,
      emit: () => {
        throw new Error("The host failed.");
      },
    });
    await click(button(host, "+ Add a job"));
    expect(logger.records.map((record) => record.attributes[CATALOG_ATTRIBUTES.reason])).toEqual(["The host failed."]);
    expect(outline(host).join("\n")).toContain("Job ");
  });

  it("draws a document with no row as a new workflow", async () => {
    const { host } = await mountBuilder({});
    expect(host.querySelector("figure.wfb")).not.toBeNull();
    expect(outline(host)).toEqual(["A new workflow. It has no change yet."]);
  });
});

describe("mountWorkflowRun", () => {
  async function mountRun(input: Parameters<typeof mountWorkflowRun>[1]): Promise<{ host: HTMLElement; mounted: Mounted<never, never> }> {
    const host = document.body.appendChild(document.createElement("div"));
    let mounted: Mounted<never, never> | undefined;
    await act(async () => {
      mounted = mountWorkflowRun(host, input) as unknown as Mounted<never, never>;
    });
    if (mounted === undefined) throw new Error("The mount gave no answer.");
    open.push(mounted as unknown as Mounted<unknown, unknown>);
    return { host, mounted };
  }

  it("shows the graph and a table of the jobs and the steps, and a longer record changes both", async () => {
    const { host, mounted } = await mountRun({ rows: { rows: RECORD.slice(0, 4) } });
    expect(host.querySelector(".wfb-run")).not.toBeNull();
    const table = () => [...host.querySelectorAll("table.wfc-table tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent));
    expect(table().map((row) => row[1])).toEqual(["build", "source", "release", "publish"]);
    await act(async () => mounted.update({ rows: RECORD } as never, {} as never));
    expect(table().find((row) => row[1] === "release")?.slice(2, 4)).toEqual(["failed", "failed"]);
    expect(host.querySelector("[role='status']")?.textContent).toBe("failed");
  });

  it("leaves out an entry that is not part of a run record, gives one log record for it, and draws the others", async () => {
    const logger = keepingLogger();
    const { host } = await mountRun({ rows: { rows: [RECORD[0], 5, ...RECORD.slice(1)] }, logger });
    expect(logger.records.map((record) => record.attributes[CATALOG_ATTRIBUTES.part])).toEqual(["rows[1]"]);
    expect([...host.querySelectorAll("table.wfc-table tbody tr")]).toHaveLength(4);
  });

  it("shows a message for a record with no entry, and a message for rows that are not a list", async () => {
    const logger = keepingLogger();
    const { host } = await mountRun({ rows: { rows: [] }, logger });
    expect(host.querySelector("details.wfc-text p")?.textContent).toBe("The record has no job yet.");
    await act(async () => open[open.length - 1]?.update({ rows: "no" }, {}));
    expect(logger.records.map((record) => record.attributes[CATALOG_ATTRIBUTES.part])).toEqual(["rows"]);
  });
});
