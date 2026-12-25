// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { type WorkflowChange, applyWorkflowChanges, diffWorkflow, setIn } from "@mark1russell7/workflow";
import { type BuilderDecision, type BuilderEdit, type BuilderSpan, type MountedBuilder, type SavedWorkflow, type WorkflowBuilderProps, type WorkflowStore, mountBuilder } from "./index.tsx";

// The proposal of an agent in the builder: the card, the kept and the dropped changes, the save, the undo and the span.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STEPS = ["value", "jobs", "main", "value", "steps"] as const;
const step = (id: string, title: string): unknown => ({ type: "step", value: { id, do: { type: ["procedure", "notify", "send"], value: { topic: "k3v9", title, message: "Done." } } } });
const DOC = {
  type: "workflow",
  value: { name: "Tell the team", workspace: "team", triggers: [{ type: ["trigger", "manual"], value: {} }], jobs: { main: { type: "job", value: { steps: [step("first", "One"), step("second", "Two")] } } } },
};
/** The document of the agent: another name, another title of the second step and a new last step. */
const AGENT = setIn(setIn(setIn(DOC, ["value", "name"], "Tell each person"), [...STEPS, 1, "value", "do", "value", "title"], "Second"), [...STEPS, 2], step("third", "Three"));
const CHANGES = diffWorkflow(DOC, AGENT);
const isName = (change: WorkflowChange): boolean => change.op === "set" && change.value === "Tell each person";
const PROPOSAL = { id: "p1", by: "The agent", note: "A clear name and a third notice.", changes: CHANGES };

interface Seen { readonly name: string; readonly attributes: unknown; status?: unknown }

const hosts: MountedBuilder[] = [];
afterEach(async () => {
  await act(async () => hosts.splice(0).forEach((unmount) => unmount()));
  document.body.replaceChildren();
});

/** This function mounts the builder with a store in memory, and records what the host gets. */
async function mount(props: WorkflowBuilderProps = {}): Promise<{ readonly host: HTMLElement; readonly mounted: MountedBuilder; readonly decisions: BuilderDecision[]; readonly edits: BuilderEdit[]; readonly spans: Seen[]; readonly saved: SavedWorkflow[]; readonly props: WorkflowBuilderProps }> {
  const host = document.createElement("div");
  document.body.append(host);
  const [decisions, edits, spans, saved]: [BuilderDecision[], BuilderEdit[], Seen[], SavedWorkflow[]] = [[], [], [], []];
  const store: WorkflowStore = { list: async () => saved, save: async (workflow) => void saved.push(JSON.parse(JSON.stringify(workflow)) as SavedWorkflow), remove: async () => undefined };
  const tracer: NonNullable<WorkflowBuilderProps["tracer"]> = {
    startSpan: (name, options) => {
      const seen: Seen = { name, attributes: options?.attributes };
      spans.push(seen);
      const span: BuilderSpan = { setAttribute: () => undefined, setStatus: (status) => (seen.status = status), end: () => undefined };
      return span;
    },
  };
  const all: WorkflowBuilderProps = { doc: DOC, workspace: "team", store, tracer, proposal: PROPOSAL, onDecide: (decision) => decisions.push(decision), onEdit: (edit) => edits.push(edit), ...props };
  let mounted: MountedBuilder | undefined;
  await act(async () => {
    mounted = mountBuilder(host, all, { styles: false });
  });
  hosts.push(mounted!);
  return { host, mounted: mounted!, decisions, edits, spans, saved, props: all };
}

const button = (host: HTMLElement, text: string): HTMLButtonElement | undefined => [...host.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === text || (item.textContent ?? "").trim().startsWith(text));
async function click(host: HTMLElement, text: string): Promise<void> {
  const found = button(host, text);
  if (found === undefined) throw new Error(`No button ${text}`);
  await act(async () => found.click());
}
const boxes = (host: HTMLElement): readonly HTMLInputElement[] => [...host.querySelectorAll<HTMLInputElement>("section.wfb-paste input[type=checkbox]")];
const labelOf = (host: HTMLElement, box: HTMLInputElement): string => host.querySelector(`[for="${box.id}"]`)?.textContent ?? "";
/** This function removes the mark of the change whose words have the text. */
async function drop(host: HTMLElement, text: string): Promise<void> {
  const box = boxes(host).find((one) => labelOf(host, one).includes(text));
  if (box === undefined) throw new Error(`No change ${text}`);
  await act(async () => box.click());
}
const valueOf = (doc: unknown): unknown => (doc as typeof DOC).value;

describe("the proposal of an agent in the builder", () => {
  it("shows the words of each change, and the workflow does not change before the decision", async () => {
    const { host, edits, saved } = await mount();
    expect(CHANGES).toHaveLength(3);
    expect(host.textContent).toContain("The agent proposes 3 changes");
    expect(host.textContent).toContain(PROPOSAL.note);
    const words = boxes(host).map((box) => labelOf(host, box));
    expect(words).toContain("The field name changes from “Tell the team” to “Tell each person”");
    expect(words).toContain("The step second of the job main changes: the input title from “Two” to “Second”");
    expect(words).toContain("The step third is new in the job main");
    await click(host, "Save");
    expect(saved).toHaveLength(1);
    expect(valueOf(saved[0]?.doc)).toMatchObject(DOC.value);
    expect(edits).toEqual([]);
  });

  it("saves the kept changes, and no dropped change is in the saved workflow", async () => {
    const { host, decisions, edits, saved } = await mount();
    await drop(host, "The field name");
    await click(host, "Keep 2 changes, drop 1");
    expect(boxes(host)).toEqual([]);
    await click(host, "Save");
    const kept = setIn(AGENT, ["value", "name"], "Tell the team");
    expect(valueOf(saved.at(-1)?.doc)).toMatchObject(valueOf(kept) as object);
    expect(JSON.stringify(saved)).not.toContain("Tell each person");
    expect(decisions).toEqual([{ id: "p1", decisions: CHANGES.map((change) => (isName(change) ? "dropped" : "kept")), doc: kept }]);
    // The host gets the kept changes as one edit of the builder, thus a replay gives the same document.
    const changes = CHANGES.filter((change) => !isName(change));
    expect(edits).toEqual([{ change: { op: "keep", proposal: "p1", changes }, doc: kept }]);
    expect(applyWorkflowChanges(DOC, changes)).toMatchObject({ tag: "ok", value: kept });
  });

  it("removes the kept changes with one undo, and the span has counts only", async () => {
    const { host, spans, edits } = await mount();
    await click(host, "Keep 3 changes");
    expect(edits.at(-1)?.doc).toEqual(AGENT);
    await click(host, "Undo");
    expect(edits.at(-1)).toEqual({ change: { op: "undo" }, doc: DOC });
    expect(spans.filter((span) => span.name === "workflow.builder.proposal")).toEqual([
      { name: "workflow.builder.proposal", attributes: { "workflow.builder.proposal.changes": 3, "workflow.builder.proposal.kept": 3 }, status: { code: 1 } },
    ]);
  });

  it("drops the whole proposal, and shows the next proposal with a new id", async () => {
    const { host, mounted, decisions, edits, props } = await mount();
    await click(host, "Drop all");
    expect(decisions).toEqual([{ id: "p1", decisions: ["dropped", "dropped", "dropped"], doc: DOC }]);
    expect(edits).toEqual([]);
    await act(async () => mounted.update({ ...props }));
    expect(boxes(host)).toEqual([]);
    await act(async () => mounted.update({ ...props, proposal: { id: "p2", changes: CHANGES.slice(0, 1) } }));
    expect(host.textContent).toContain("An agent proposes 1 change");
    expect(boxes(host)).toHaveLength(1);
  });

  it("refuses kept changes that do not fit, and a change that is no operation", async () => {
    const { host, mounted, props } = await mount({ proposal: { id: "p1", changes: [{ op: "removeStep", job: "main", id: "none", before: {} }, ...CHANGES] } });
    expect(host.textContent).toContain("The job main has no step none.");
    expect(button(host, "Keep 4 changes")?.disabled).toBe(true);
    await drop(host, "The step none");
    expect(button(host, "Keep 3 changes, drop 1")?.disabled).toBe(false);
    await act(async () => mounted.update({ ...props, proposal: { id: "p3", changes: [null as unknown as WorkflowChange, { op: "constructor" } as unknown as WorkflowChange] } }));
    expect(host.textContent).toContain("a value that is not a change of a workflow");
    expect(button(host, "Keep 0 changes")?.disabled).toBe(true);
  });

  it("does not write over a later edit of the person", async () => {
    // The person changed the title of the second step after the agent read the workflow.
    const later = setIn(DOC, [...STEPS, 1, "value", "do", "value", "title"], "Mine");
    const { host, edits } = await mount({ doc: later });
    expect(host.textContent).toContain("The step second of the job main is not as it was at the time of the proposal.");
    expect(button(host, "Keep 3 changes")?.disabled).toBe(true);
    await drop(host, "The step second");
    await click(host, "Keep 2 changes, drop 1");
    expect(JSON.stringify(edits.at(-1)?.doc)).toContain('"title":"Mine"');
    expect(JSON.stringify(edits.at(-1)?.doc)).not.toContain('"Second"');
  });

  it("closes the proposal when the person opens another workflow", async () => {
    const { host, edits } = await mount();
    expect(boxes(host)).toHaveLength(3);
    await click(host, "Paste YAML");
    const area = host.querySelector<HTMLTextAreaElement>(".wfb-paste textarea, textarea.wfb-script");
    if (area === null) throw new Error("No field for the YAML");
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(area), "value")?.set?.call(area, "name: Other\non: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ls\n");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(host, "Read the YAML");
    expect(edits.at(-1)?.change).toEqual({ op: "load" });
    expect(boxes(host)).toEqual([]);
  });
});
