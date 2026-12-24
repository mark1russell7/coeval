// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import { type MountedRunGraph, type RunGraphProps, mountRunGraph } from "./index.tsx";
import { clockText, spanText } from "./RunGraphView.tsx";
import { loadDiagram } from "./lazy-diagram.ts";

// The view of a run: the state of each job from the record, a click that opens the steps and the calls, a live record
// that grows, and a replay with the slider.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const RECORD: readonly RunEntry[] = [
  { type: "start", run: "run-0123456789abcdef", docHash: "h", doc: DOC, owner: "w", workspace: "w", trigger: { kind: "manual", id: "m" }, inputs: {}, time: 0 },
  { type: "transition", machine: "workflow.run", instance: "run-0123456789abcdef", from: "queued", on: "start", to: "running", time: 1 },
  { type: "transition", machine: "workflow.step", instance: "build/source", from: "pending", on: "run", to: "running", time: 10 },
  { type: "effect-start", at: "build/source@1/do", key: "k", try: 1, procedure: "git.clone", payload: { branch: "main" }, time: 11 },
  { type: "effect-end", at: "build/source@1/do", outcome: { ok: true, value: { folder: "/work" } }, time: 1500 },
  { type: "transition", machine: "workflow.step", instance: "build/source", from: "running", on: "succeed", to: "succeeded", time: 1510 },
  { type: "step-end", instance: "build/source", status: "succeeded", value: { folder: "/work" }, time: 1510 },
  { type: "job-end", instance: "build", status: "succeeded", outputs: {}, time: 1511 },
  { type: "transition", machine: "workflow.step", instance: "release/publish", from: "pending", on: "run", to: "running", time: 1520 },
  { type: "effect-start", at: "release/publish@1/do", key: "k2", try: 1, procedure: "npm.publish", payload: { tag: "latest" }, time: 1521 },
  { type: "effect-end", at: "release/publish@1/do", outcome: { ok: false, code: "#CALL!", why: "no token" }, time: 1530 },
  { type: "transition", machine: "workflow.step", instance: "release/publish", from: "running", on: "fail", to: "failed", time: 1531 },
  { type: "step-end", instance: "release/publish", status: "failed", value: { why: "no token" }, time: 1531 },
  { type: "job-end", instance: "release", status: "failed", outputs: {}, time: 1532 },
  { type: "transition", machine: "workflow.run", instance: "run-0123456789abcdef", from: "running", on: "fail", to: "failed", time: 1533 },
  { type: "end", status: "failed", why: "A step failed.", time: 1533 },
];

async function mount(entries: readonly RunEntry[], more: Omit<RunGraphProps, "entries"> = {}): Promise<{ host: HTMLElement; mounted: MountedRunGraph }> {
  const host = document.createElement("div");
  document.body.append(host);
  let mounted: MountedRunGraph | undefined;
  await act(async () => {
    mounted = mountRunGraph(host, { entries, ...more });
  });
  if (mounted === undefined) throw new Error("mountRunGraph gave no answer");
  return { host, mounted };
}

const boxState = (host: HTMLElement, job: string): string | null | undefined =>
  [...host.querySelectorAll(".wfb-run-box")].find((box) => box.querySelector(".wfb-box-id")?.textContent === job)?.getAttribute("data-state");

async function click(element: Element | null | undefined): Promise<void> {
  if (element === null || element === undefined) throw new Error("no element");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

// the view imports the module of the diagram at its first job: the tests import it first, so each mount draws at once
beforeAll(async () => {
  await loadDiagram();
});

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelectorAll("style[data-workflow-builder]").forEach((style) => style.remove());
});

describe("mountRunGraph", () => {
  it("draws each job of a past run with its state, and a click opens the inputs and the output of a step", async () => {
    const { host, mounted } = await mount(RECORD);
    expect(document.head.querySelectorAll("style[data-workflow-builder]")).toHaveLength(1);
    expect(boxState(host, "build")).toBe("done");
    expect(boxState(host, "release")).toBe("failed");
    expect(host.querySelector("[role=status]")?.textContent).toBe("failed");
    expect(host.textContent).toContain("A step failed.");
    const release = [...host.querySelectorAll(".wfb-run-box")].find((box) => box.textContent?.startsWith("release"));
    expect(release?.getAttribute("aria-label")).toBe("Job release: failed, 12 ms. Show its steps.");
    // The name holds the text of the box in its order, thus a voice command can say what the reader sees.
    expect(release?.textContent).toBe("release failed, 12 ms");
    await click(release);
    await click(host.querySelector(".wfb-run-step"));
    const details = host.querySelector(".wfb-run-details");
    expect(details?.querySelector("[aria-label='The inputs of npm.publish']")?.textContent).toContain('"tag": "latest"');
    expect(details?.querySelector("[aria-label='The outcome of npm.publish']")?.textContent).toContain("no token");
    expect(details?.textContent).toContain("Output");
    await act(async () => mounted());
    expect(host.childElementCount).toBe(0);
  });

  it("follows a live record: an update with more entries changes the states", async () => {
    const { host, mounted } = await mount(RECORD.slice(0, 4));
    expect(boxState(host, "build")).toBe("running");
    expect(boxState(host, "release")).toBe("waiting");
    await act(async () => mounted.update({ entries: RECORD.slice(0, 9) }));
    expect(boxState(host, "build")).toBe("done");
    expect(boxState(host, "release")).toBe("running");
    // A record of another run starts a new fold.
    const other = RECORD.map((entry) => (entry.type === "start" ? { ...entry, run: "another" } : entry)).slice(0, 2);
    await act(async () => mounted.update({ entries: other }));
    expect(boxState(host, "build")).toBe("waiting");
    expect(host.textContent).toContain("Run another");
  });

  it("replays a past run with the slider and the buttons", async () => {
    const { host } = await mount(RECORD);
    const back = [...host.querySelectorAll("button")].find((button) => button.textContent === "Back one entry");
    for (let index = 0; index < 8; index += 1) await click(back);
    expect(host.textContent).toContain(`Entry ${String(RECORD.length - 8)} of ${String(RECORD.length)}`);
    expect(boxState(host, "build")).toBe("done");
    expect(boxState(host, "release")).toBe("waiting");
    await click([...host.querySelectorAll("button")].find((button) => button.textContent === "Forward one entry"));
    expect(boxState(host, "release")).toBe("running");
    await click([...host.querySelectorAll("button")].find((button) => button.textContent === "Follow the end"));
    expect(boxState(host, "release")).toBe("failed");
    expect(host.textContent).toContain("(the end)");
  });

  it("shows a hint for a record with no first entry", async () => {
    const { host } = await mount([]);
    expect(host.textContent).toContain("The record has no job yet.");
    expect(host.textContent).toContain("No run");
  });
});

/** A step that calls a workflow: its first entries, and the end of the call. */
const CALLING = "release/publish@1/do";
const childOf = (run: string, mode: "call" | "start" = "call", key = "k2"): RunEntry => ({ type: "child", at: CALLING, key, run, mode, time: 1522 });
/** The record until the call of the step `publish`, with its called runs. */
const waitsFor = (...children: readonly RunEntry[]): readonly RunEntry[] => [...RECORD.slice(0, 10), ...children];
const callNode = (host: HTMLElement): Element | null => host.querySelector(".wfb-run-call");
const labelOf = (element: Element | null): string | null | undefined => element?.getAttribute("aria-label");

describe("a step that called a workflow", () => {
  it("is a node of the graph with the state of its called run, and a click opens that run", async () => {
    const opened: string[] = [];
    const onOpenRun = (run: string) => void opened.push(run);
    const { host, mounted } = await mount(waitsFor(), { onOpenRun });
    // The step has made no call yet, so the graph has only the jobs.
    expect(callNode(host)).toBeNull();
    const entries = waitsFor(childOf("child-run-000001"));
    await act(async () => mounted.update({ entries, onOpenRun }));
    expect(host.querySelectorAll(".wfb-run-box")).toHaveLength(3);
    expect(host.querySelectorAll(".wfb-call-line")).toHaveLength(1);
    expect(labelOf(callNode(host))).toBe("publish: running. Open the called run: run child-run-00.");
    await click(callNode(host));
    expect(opened).toEqual(["child-run-000001"]);
    // The end of the call gives the state of the called run.
    await act(async () => mounted.update({ entries: [...entries, ...RECORD.slice(10)], onOpenRun }));
    expect(callNode(host)?.getAttribute("data-state")).toBe("failed");
    expect(callNode(host)?.textContent).toBe("publish failed");
  });

  it("opens the called run from the keyboard", async () => {
    const opened: string[] = [];
    const { host } = await mount(waitsFor(childOf("child-run-000001")), { onOpenRun: (run) => void opened.push(run) });
    for (const key of ["Enter", " ", "a"]) await act(async () => void callNode(host)?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    expect(opened).toEqual(["child-run-000001", "child-run-000001"]);
  });

  it("shows the name and the state that the host gives, and only the record in a replay", async () => {
    const runs = { "child-run-000001": { name: "Publish the notes", state: "done" } } as const;
    const { host } = await mount(waitsFor(childOf("child-run-000001", "start")), { runs, onOpenRun: () => undefined });
    expect(labelOf(callNode(host))).toBe("publish: done. Open the called run: Publish the notes.");
    // The entry before the last one has no called run. The replay of a record with one more entry has it, with no newer state.
    await click([...host.querySelectorAll("button")].find((button) => button.textContent === "Back one entry"));
    expect(callNode(host)).toBeNull();
    document.body.replaceChildren();
    const longer = await mount([...waitsFor(childOf("child-run-000001", "start")), RECORD[10]!], { runs, onOpenRun: () => undefined });
    await click([...longer.host.querySelectorAll("button")].find((button) => button.textContent === "Back one entry"));
    expect(callNode(longer.host)?.getAttribute("data-state")).toBe("started");
  });

  it("opens the list of its runs when it called more than one, and each run of the list opens", async () => {
    const opened: string[] = [];
    const runs = { "child-run-000002": { name: "Second", state: "failed" } } as const;
    const { host } = await mount(waitsFor(childOf("child-run-000001"), childOf("child-run-000002", "call", "k3")), { runs, onOpenRun: (run) => void opened.push(run) });
    expect(labelOf(callNode(host))).toBe("publish: failed, 2 runs. Show its called runs.");
    await click(callNode(host));
    expect(opened).toEqual([]);
    const list = [...host.querySelectorAll("[aria-label='The runs that publish called'] button")];
    expect(list.map((button) => button.textContent)).toEqual(["run child-run-00 running Open the run", "Second failed Open the run"]);
    await click(list[1]);
    expect(opened).toEqual(["child-run-000002"]);
  });

  it("shows its run and opens none when the host cannot open a run", async () => {
    const { host } = await mount(waitsFor(childOf("child-run-000001")));
    expect(labelOf(callNode(host))).toBe("publish: running. Show its called run.");
    await click(callNode(host));
    const list = host.querySelector("[aria-label='The runs that publish called']");
    expect(list?.textContent).toBe("run child-run-00 running");
    expect(list?.querySelector("button")).toBeNull();
  });
});

describe("the texts of a time", () => {
  it("gives a span in milliseconds or seconds, and no text for an open span", () => {
    expect(spanText(0, 12)).toBe("12 ms");
    expect(spanText(0, 1500)).toBe("1.5 s");
    expect(spanText(10, 5)).toBe("0 ms");
    expect(spanText(undefined, 5)).toBe("");
    expect(spanText(5, undefined)).toBe("");
    expect(clockText(0)).toBe("00:00:00");
    expect(clockText(undefined)).toBe("");
  });
});
