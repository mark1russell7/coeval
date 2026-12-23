// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { checkWorkflow, getIn, refChoices } from "@mark1russell7/workflow";
import type { RunEntry } from "@mark1russell7/workflow-runner";
import { type BuilderEdit, mountBuilder, mountRunGraph } from "./index.tsx";
import { SAMPLE_CATALOG } from "./catalog.ts";
import { loadDiagram } from "./lazy-diagram.ts";
import { NEW_REPEAT, jobGroups, repeatText, withGroupJobs } from "./model.ts";

// The loops in the builder (D254, D361): the rule of a step, a group of jobs, the refusal of GitHub, and each pass of a run.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await loadDiagram();
});

afterEach(() => {
  document.body.replaceChildren();
});

const step = (id: string, more: object = {}) => ({ type: "step", value: { id, do: { type: ["procedure", "git", "status"], value: { cwd: "/work" } }, ...more } });
const flow = (jobs: Record<string, object>, more: object = {}) => ({
  type: "workflow",
  value: { name: "Loops", workspace: "w", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: Object.fromEntries(Object.entries(jobs).map(([id, value]) => [id, { type: "job", value }])), ...more },
});
const REPEAT = ["value", "jobs", "build", "value", "steps", 0, "value", "repeat"] as const;

/** This function mounts the builder with a document. `last` gives the document after the last edit. */
async function open(doc: unknown): Promise<{ readonly host: HTMLElement; readonly last: () => unknown }> {
  const host = document.createElement("div");
  document.body.append(host);
  let now = doc;
  await act(async () => {
    mountBuilder(host, { doc, manifest: undefined, onEdit: (edit: BuilderEdit) => (now = edit.doc) }, { styles: false });
  });
  return { host, last: () => now };
}

async function click(host: HTMLElement, text: string, root: string = "button"): Promise<void> {
  const button = [...host.querySelectorAll(root)].find((one) => one.textContent?.trim() === text || one.getAttribute("aria-label") === text);
  if (button === undefined) throw new Error(`no button ${text}`);
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function type(input: Element | null, value: string): Promise<void> {
  if (!(input instanceof HTMLInputElement)) throw new Error("no input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the repeat rule of a step in the builder", () => {
  it("adds a rule, edits its limits, offers the reads of a pass, and removes the rule", async () => {
    const { host, last } = await open(flow({ build: { steps: [step("poll")] } }));
    await click(host, "+ Repeat until a condition");
    expect(getIn(last(), REPEAT)).toEqual(NEW_REPEAT);
    // The condition is selected, and its tray offers the reads of the pass.
    const chips = [...host.querySelectorAll(".wfb-tray .wfb-chip")].map((chip) => chip.childNodes[0]?.textContent);
    expect(chips).toEqual(expect.arrayContaining(["pass.number", "pass.carry", "pass.value"]));
    const editor = host.querySelector(".wfb-repeat");
    await type(editor?.querySelector("input[placeholder='none'][step='1']") ?? null, "4");
    await type(editor?.querySelector("[aria-label='Time between two passes: the amount']") ?? null, "2");
    await click(host, "+ Give a value to the next pass");
    expect(getIn(last(), REPEAT)).toEqual({ until: true, passes: 4, every: 120, carry: { type: "ref", value: ["names", "pass", "number"] } });
    expect(host.querySelector(".wfb-repeat")?.textContent).toContain("It fails when the condition is false after 4 passes. The next pass starts 2 minutes after the end of the last one.");
    expect(host.querySelector(".wfb-rules-set")?.textContent).toContain("repeats, at most 4 passes");
    await click(host, "Do not repeat the step Call git.status");
    expect(getIn(last(), REPEAT)).toBeUndefined();
  });

  it("shows the refusal of GitHub in the editor of a GitHub workflow", async () => {
    const run = { type: "step", value: { name: "poll", do: { type: ["exec", "run"], value: { script: "echo hi" } }, repeat: { until: true, passes: 2 } } };
    const { host } = await open(flow({ build: { layers: { github: { "runs-on": "ubuntu-latest" } }, steps: [run] } }));
    expect(host.querySelector("[data-mode]")?.getAttribute("data-mode")).toBe("github");
    expect(host.querySelector(".wfb-repeat .wfb-problems")?.textContent).toContain("GitHub Actions has no loop");
  });
});

describe("the offer of the reads of a pass", () => {
  it("gives the value of the pass only to the rule, and each choice passes the check", () => {
    const doc = flow({ build: { steps: [step("poll", { repeat: { until: true, passes: 2 } })] } });
    const labels = (field: string) => refChoices(doc, [...REPEAT.slice(0, 7), field], [], SAMPLE_CATALOG).filter((choice) => choice.group === "pass");
    expect(labels("do").map((choice) => choice.label)).toEqual(["pass.number", "pass.carry"]);
    const rule = labels("repeat");
    expect(rule.map((choice) => choice.label)).toEqual(expect.arrayContaining(["pass.number", "pass.carry", "pass.value"]));
    for (const choice of rule) {
      const next = flow({ build: { steps: [step("poll", { repeat: { until: true, passes: 2, carry: choice.doc } })] } });
      expect(checkWorkflow(next).filter((issue) => issue.level === "error")).toEqual([]);
    }
  });
});

describe("a group of jobs in the builder", () => {
  it("adds a group, puts jobs in it, and removes it with its map", async () => {
    const { host, last } = await open(flow({ draft: { steps: [step("a")] }, review: { needs: ["draft"], steps: [step("b")] } }));
    await click(host, "+ Repeat a group of jobs");
    await click(host, "review", ".wfb-group .wfb-need");
    expect(getIn(last(), ["value", "groups"])).toEqual({ loop1: { jobs: ["draft", "review"], repeat: NEW_REPEAT } });
    expect(checkWorkflow(last()).filter((issue) => issue.level === "error")).toEqual([]);
    await click(host, "Remove the group loop1");
    expect(Object.keys(getIn(last(), ["value"]) as object)).not.toContain("groups");
  });

  it("keeps the other groups and the fields of a group", () => {
    const doc = flow({ a: {}, b: {} }, { groups: { one: { name: "One", jobs: ["a"], repeat: { until: false } }, two: { jobs: ["b"], repeat: { until: true } } } });
    expect(jobGroups(doc)).toEqual([{ id: "one", jobs: ["a"] }, { id: "two", jobs: ["b"] }]);
    expect(withGroupJobs(doc, "one", ["a", "c"])?.["one"]).toEqual({ name: "One", jobs: ["a", "c"], repeat: { until: false } });
    expect(withGroupJobs(doc, "one", undefined)).toEqual({ two: { jobs: ["b"], repeat: { until: true } } });
  });

  it("tells a rule with no limit of passes", () => {
    expect(repeatText({ until: true, within: 60 }, "The group")).toBe("The group runs again until the condition is true. It has no limit of passes, thus only the limit of the runner stops it. All the passes together have 1 minute.");
  });
});

describe("the passes of a run", () => {
  const at = (time: number) => ({ time });
  const move = (instance: string, from: string, on: string, to: string, time: number): RunEntry => ({ type: "transition", machine: "workflow.step", instance, from, on, to, time });
  const start = (doc: unknown): RunEntry => ({ type: "start", run: "run-1", docHash: "h", doc, owner: "w", workspace: "w", trigger: { kind: "manual", id: "m" }, inputs: {}, ...at(0) });

  /** This function mounts the run view and gives the text of each list of passes after the open of a job and of its step. */
  async function lists(entries: readonly RunEntry[], job: string): Promise<Record<string, (string | null)[]>> {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      mountRunGraph(host, { entries });
    });
    const box = [...host.querySelectorAll(".wfb-run-box")].find((one) => one.querySelector(".wfb-box-id")?.textContent === job);
    await act(async () => {
      box?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector(".wfb-run-step")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    return Object.fromEntries([...host.querySelectorAll(".wfb-run-passes")].map((list) => [list.getAttribute("aria-label") ?? "", [...list.children].map((row) => row.textContent)]));
  }

  it("shows each pass of a step with its status, its time and the answer of its condition", async () => {
    const doc = flow({ build: { steps: [step("poll", { repeat: { until: true, passes: 3, every: 5 } })] } });
    const entries: RunEntry[] = [
      start(doc),
      move("build/poll#1", "pending", "run", "running", 10),
      { type: "effect-start", at: "build/poll#1@1/do", key: "k", try: 1, procedure: "git.status", payload: {}, time: 11 },
      { type: "effect-end", at: "build/poll#1@1/do", outcome: { ok: true, value: {} }, time: 20 },
      move("build/poll#1", "running", "succeed", "succeeded", 22),
      { type: "step-end", instance: "build/poll#1", status: "succeeded", value: {}, time: 22 },
      { type: "pass", instance: "build/poll", pass: 1, until: false, due: 5022, time: 22 },
      move("build/poll#2", "pending", "run", "running", 5022),
    ];
    expect(await lists(entries, "build")).toEqual({
      "The passes of poll": ["Pass 1 done succeeded 12 ms · the condition is false · the next pass at 00:00:05", "Pass 2 running "],
    });
    expect(document.body.textContent).toContain("git.status, pass 1, try 1");
  });

  it("shows the passes of a group and of each job of the group", async () => {
    const doc = flow({ draft: { steps: [step("a")] } }, { groups: { loop: { name: "Review", jobs: ["draft"], repeat: { until: true, passes: 3 } } } });
    const pass = (n: number, time: number): RunEntry[] => [
      move(`draft#${String(n)}/a`, "pending", "run", "running", time),
      move(`draft#${String(n)}/a`, "running", "succeed", "succeeded", time + 5),
      { type: "step-end", instance: `draft#${String(n)}/a`, status: "succeeded", value: {}, time: time + 5 },
      { type: "job-end", instance: `draft#${String(n)}`, status: "succeeded", outputs: {}, time: time + 6 },
      { type: "pass", instance: "loop", pass: n, until: n === 2, time: time + 7 },
    ];
    const shown = await lists([start(doc), ...pass(1, 10), ...pass(2, 30)], "draft");
    expect(shown["The passes of the group Review"]?.map((row) => row?.includes("the condition is true"))).toEqual([false, true]);
    expect(shown["The passes of the job draft"]).toEqual(["Pass 1 done succeeded 6 ms", "Pass 2 done succeeded 6 ms"]);
    expect(document.body.textContent).toContain("Pass 2 of the group · succeeded");
  });
});
