// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { type BuilderSpan, type MountedBuilder, type SavedStarter, type StarterStore, type WorkflowBuilderProps, mountBuilder } from "./index.tsx";
import { WORKFLOW_STARTERS } from "./starters.ts";

// The starters of a workspace in the builder: the save of the open workflow, the gallery, a use by another person and a remove.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = {
  type: "workflow",
  value: {
    name: "Tell the team",
    workspace: "team",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "notice", do: { type: ["procedure", "notify", "send"], value: { topic: "k3v9", title: "Done", message: "The work is done." } } } }] } } },
  },
};

/** A store of starters in memory. It keeps JSON, as the store of a host does. */
function memoryStarters(): StarterStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    list: async () => [...map.values()].map((text) => JSON.parse(text) as SavedStarter),
    save: async (starter) => void map.set(starter.id, JSON.stringify(starter)),
    remove: async (id) => void map.delete(id),
  };
}

interface Seen { readonly name: string; readonly attributes: unknown; status?: unknown }

function recorder(): { readonly spans: Seen[]; readonly tracer: NonNullable<WorkflowBuilderProps["tracer"]> } {
  const spans: Seen[] = [];
  return {
    spans,
    tracer: {
      startSpan: (name, options) => {
        const seen: Seen = { name, attributes: options?.attributes };
        spans.push(seen);
        const span: BuilderSpan = { setAttribute: () => undefined, setStatus: (status) => (seen.status = status), end: () => undefined };
        return span;
      },
    },
  };
}

async function mount(props: WorkflowBuilderProps): Promise<{ readonly host: HTMLElement; readonly mounted: MountedBuilder }> {
  const host = document.createElement("div");
  document.body.append(host);
  let mounted: MountedBuilder | undefined;
  await act(async () => {
    mounted = mountBuilder(host, props, { styles: false });
  });
  return { host, mounted: mounted! };
}

const buttonOf = (host: HTMLElement, label: string): HTMLButtonElement | undefined => [...host.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === label || (item.textContent ?? "").trim().startsWith(label));

async function click(host: HTMLElement, label: string): Promise<void> {
  const button = buttonOf(host, label);
  if (button === undefined) throw new Error(`No button ${label}`);
  await act(async () => button.click());
}

/** This function gives the field of the label that starts with the text. */
function field(host: HTMLElement, label: string): HTMLInputElement | HTMLTextAreaElement {
  const found = [...host.querySelectorAll("label")].find((item) => (item.textContent ?? "").trim().startsWith(label));
  const input = found?.querySelector<HTMLInputElement>("input, textarea") ?? (found === undefined ? null : host.querySelector<HTMLInputElement>(`[id="${found.htmlFor}"]`));
  if (input === null) throw new Error(`No field ${label}`);
  return input;
}

async function type(host: HTMLElement, label: string, value: string): Promise<void> {
  const input = field(host, label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const message = (host: HTMLElement): string => host.querySelector(".wfb-message")?.textContent ?? "";
const documentText = (host: HTMLElement): string => host.querySelector('[aria-label="The document as JSON"]')?.textContent ?? "";
const form = (host: HTMLElement): Element | null => host.querySelector("form.wfb-paste");

/** This function saves the open workflow as a starter, with the topic as a blank. */
async function saveIt(host: HTMLElement): Promise<void> {
  await click(host, "Save as a starter");
  await act(async () => field(host, "k3v9").click());
  await type(host, "The name of the blank <topic>", "The topic of the team");
  await type(host, "A hint", "A long random name.");
  await type(host, "What it does", "Sends one notice.");
  await click(host, "Save the starter");
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("the starters of a workspace in the builder", () => {
  it("with no port, the builder has no save of a starter and no group of the workspace", async () => {
    const { host } = await mount({ workspace: "team", doc: DOC });
    expect(buttonOf(host, "Save as a starter")).toBeUndefined();
    await click(host, "Starters (");
    expect(host.textContent).not.toContain("The starters of team");
  });

  it("a person saves the open workflow with a blank, and another person uses it from the gallery", async () => {
    const starters = memoryStarters();
    const edits: unknown[] = [];
    const first = await mount({ workspace: "team", doc: DOC, starters, onEdit: (edit) => edits.push(edit) });
    await saveIt(first.host);
    expect(message(first.host)).toContain("Saved the starter “Tell the team”");
    expect(form(first.host)).toBeNull();
    // The save changes no value of the open workflow.
    expect(edits).toEqual([]);
    expect(documentText(first.host)).toContain("k3v9");
    const [text] = [...starters.map.values()];
    expect(text).not.toContain("k3v9");
    expect(JSON.parse(text!)).toMatchObject({ title: "Tell the team", workspace: "team", mode: "general", blanks: [{ mark: "<topic>", label: "The topic of the team", hint: "A long random name." }] });

    const { host } = await mount({ workspace: "team", starters });
    await click(host, `Starters (${String(WORKFLOW_STARTERS.length + 1)})`);
    expect(host.querySelector(".wfb-gallery-group .wfb-panel-title")?.textContent).toBe("The starters of team");
    await click(host, "Use the starter: Tell the team");
    expect(documentText(host)).toContain('"topic": "<topic>"');
    expect(host.querySelector(".wfb-blanks .wfb-verdict")?.textContent).toBe("1 to fill");
    expect(host.querySelector(".wfb-blank-list")?.textContent).toContain("A long random name.");
  });

  it("a second save with the same title replaces the starter, and the form tells it first", async () => {
    const starters = memoryStarters();
    const { host } = await mount({ workspace: "team", doc: DOC, starters });
    await saveIt(host);
    await click(host, "Save as a starter");
    expect(form(host)?.textContent).toContain("The save replaces the starter “Tell the team”.");
    await click(host, "Replace the starter");
    expect(starters.map.size).toBe(1);
    expect([...starters.map.values()][0]).toContain('"blanks":[]');
  });

  it("a remove asks first, because it is for each person", async () => {
    const starters = memoryStarters();
    const { host } = await mount({ workspace: "team", doc: DOC, starters });
    await saveIt(host);
    await click(host, "Starters (");
    await click(host, "Remove the starter: Tell the team");
    expect(starters.map.size).toBe(1);
    await click(host, "Keep it");
    expect(starters.map.size).toBe(1);
    await click(host, "Remove the starter: Tell the team");
    await click(host, "Remove the starter for each person of team: Tell the team");
    expect(starters.map.size).toBe(0);
    expect(host.textContent).toContain("None yet.");
  });

  it("a secret stops the save, and the form stays with the words of the person", async () => {
    const starters = memoryStarters();
    const token = `ghp_${"a1".repeat(18)}`;
    const { host } = await mount({ workspace: "team", doc: JSON.parse(JSON.stringify(DOC).replace("Done", token)) as unknown, starters });
    await saveIt(host);
    expect(message(host)).toContain("a GitHub token");
    expect(starters.map.size).toBe(0);
    expect(field(host, "What it does").value).toBe("Sends one notice.");
  });

  it("a list that does not load tells the reason, and a second read shows the starters", async () => {
    const starters = memoryStarters();
    let broken = true;
    const port: StarterStore = { ...starters, list: async () => (broken ? Promise.reject(new Error("The database is away.")) : starters.list()) };
    const { host } = await mount({ workspace: "team", starters: port });
    await click(host, "Starters (");
    expect(host.textContent).toContain("The starters did not load: The database is away.");
    // The starters of the builder stay usable.
    expect(host.querySelectorAll(".wfb-starter")).toHaveLength(WORKFLOW_STARTERS.length);
    broken = false;
    await click(host, "Read them again");
    expect(host.textContent).toContain("None yet.");
  });

  it("another workspace shows its own starters, also when the answer of the first one comes late", async () => {
    const one: SavedStarter = { id: "a", title: "Of team", summary: "", mode: "general", workspace: "team", updated: "", doc: DOC, blanks: [] };
    let late: (list: readonly SavedStarter[]) => void = () => undefined;
    const slow: StarterStore = { ...memoryStarters(), list: () => new Promise((resolve) => (late = resolve)) };
    const other: StarterStore = { ...memoryStarters(), list: async () => [{ ...one, id: "b", title: "Of home", workspace: "home" }] };
    const { host, mounted } = await mount({ workspace: "team", starters: slow });
    await click(host, "Starters (");
    await act(async () => mounted.update({ workspace: "home", starters: other }));
    await act(async () => late([one]));
    expect(host.textContent).toContain("Of home");
    expect(host.textContent).not.toContain("Of team");
  });

  it("each save and each remove has a span with no title and no value, and a failure of the port has the error code", async () => {
    const starters = memoryStarters();
    const { spans, tracer } = recorder();
    const { host } = await mount({ workspace: "team", doc: DOC, tracer, starters: { ...starters, remove: () => { throw new Error("No rights for k3v9."); } } });
    await saveIt(host);
    await click(host, "Starters (");
    await click(host, "Remove the starter: Tell the team");
    await click(host, "Remove the starter for each person of team: Tell the team");
    expect(message(host)).toBe("Not removed: No rights for k3v9.");
    const own = spans.filter((span) => span.name === "workflow.builder.starter");
    expect(own).toEqual([
      { name: "workflow.builder.starter", attributes: { "workflow.builder.starter.op": "save", "workflow.builder.starter.mode": "general", "workflow.builder.starter.blanks": 1 }, status: { code: 1 } },
      { name: "workflow.builder.starter", attributes: { "workflow.builder.starter.op": "remove", "workflow.builder.starter.mode": "general" }, status: { code: 2, message: "The port of the starters failed at remove." } },
    ]);
  });
});
