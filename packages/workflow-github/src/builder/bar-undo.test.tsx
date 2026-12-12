// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MANIFEST_FORMAT } from "@mark1russell7/workflow";
import { BUILDER_SPANS, type BuilderRunRequest, type BuilderRunResult, type BuilderTracer, type SavedWorkflow, type WorkflowBuilderProps, type WorkflowStore, mountBuilder } from "./index.tsx";

// The first use of the builder: a calm start, the blocks only for a chosen place, one bar for the open workflow, folds
// for the empty parts of the form, a mark on a step whose grants the check cannot check, and undo and redo of each edit.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

/** A manifest of a host with two procedures. The first one reads only. The second one changes data and names no workspace. */
const MANIFEST = {
  format: MANIFEST_FORMAT,
  hash: "h",
  procedures: [
    { path: ["git", "status"], package: "@procedures/git", description: "The status of a repository", effects: { writes: [] } },
    { path: ["fs", "write"], package: "@procedures/fs", description: "Write a file" },
  ],
};

interface Span {
  readonly name: string;
  readonly attributes: Record<string, unknown>;
  status?: { readonly code: number; readonly message?: string };
}

/** This function mounts a builder with the manifest of the host and a tracer that keeps each span. */
async function mount(props: WorkflowBuilderProps = {}): Promise<{ host: HTMLElement; spans: Span[] }> {
  const host = document.createElement("div");
  document.body.append(host);
  const spans: Span[] = [];
  const tracer: BuilderTracer = {
    startSpan: (name, options) => {
      const span: Span = { name, attributes: { ...options?.attributes } };
      spans.push(span);
      return {
        setAttribute: (key, value) => {
          span.attributes[key] = value;
        },
        setStatus: (status) => {
          span.status = status;
        },
        end: () => undefined,
      };
    },
  };
  await act(async () => {
    mountBuilder(host, { manifest: MANIFEST, tracer, ...props }, { styles: false });
  });
  return { host, spans };
}

/** This function finds the button with the words as its text or its label. */
function button(host: HTMLElement, words: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent?.trim() === words || one.getAttribute("aria-label") === words);
  if (found === undefined) throw new Error(`No button ${words}`);
  return found;
}

/** This function finds the first button that is on and whose text or label starts with the words. */
function starting(host: HTMLElement, words: string): HTMLButtonElement {
  const found = [...host.querySelectorAll("button")].find((one) => !one.disabled && ((one.textContent ?? "").trim().startsWith(words) || (one.getAttribute("aria-label") ?? "").startsWith(words)));
  if (found === undefined) throw new Error(`No button that starts with ${words}`);
  return found;
}

async function click(element: HTMLElement | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("No element to click.");
  await act(async () => element.click());
}

/** This function types a value into a field, as React reads an input event. */
async function type(element: Element | null | undefined, value: string): Promise<void> {
  if (!(element instanceof HTMLInputElement)) throw new Error("No field to type in.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** This function presses a key on an element. */
async function key(element: Element | null | undefined, init: KeyboardEventInit): Promise<void> {
  if (element === null || element === undefined) throw new Error("No element for the key.");
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });
}

/** This function picks a value in the menu Open, as React reads a change event. */
async function open(host: HTMLElement, value: string): Promise<void> {
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
  if (select === null) throw new Error("No menu Open.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** This function lets the promises of a store or a run port settle. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** This function adds a step with the picker: it searches the words and picks the procedure. */
async function addStep(host: HTMLElement, words: string, procedure: string): Promise<void> {
  await click(starting(host, "+ Add a step"));
  await type(host.querySelector('input[aria-label="Search the catalog"]'), words);
  await click(starting(host, procedure));
}

const verdict = (host: HTMLElement): string[] => [...host.querySelectorAll(".wfb-bar .wfb-verdict")].map((one) => (one.textContent ?? "").trim());
const docOf = (host: HTMLElement): unknown => JSON.parse(host.querySelector('pre[aria-label="The document as JSON"]')?.textContent ?? "null");
const fold = (host: HTMLElement, title: string): HTMLDetailsElement | undefined =>
  [...host.querySelectorAll<HTMLDetailsElement>("details.wfb-fold")].find((one) => (one.querySelector("summary")?.textContent ?? "").startsWith(title));

describe("a calm start", () => {
  it("a new workflow tells its first task and no problem, and the first edit starts the count", async () => {
    const { host } = await mount();
    expect(verdict(host)).toEqual(["Add the first step"]);
    expect(host.querySelector('[aria-label="The problems of the workflow"] .wfb-verdict')?.textContent).toBe("Add the first step");
    expect(host.querySelector(".wfb-all-problems")).toBeNull();
    expect(host.textContent).not.toContain("The job main has no step.");
    await type(host.querySelector("input.wfb-name"), "Deploy");
    expect(verdict(host)[0]).toMatch(/^[1-9]\d* problems?$/u);
    expect(host.textContent).toContain("The job main has no step.");
    // An undo of the one edit gives the new workflow again, thus its calm start.
    await click(button(host, "Undo"));
    expect(verdict(host)).toEqual(["Add the first step"]);
  });

  it("the first step ends the calm start, and the empty parts stay in closed folds", async () => {
    const { host } = await mount();
    expect(fold(host, "Inputs and outputs (0)")?.open).toBe(false);
    expect(fold(host, "Job settings")?.open).toBe(false);
    expect(starting(host, "+ Add a step").classList.contains("wfb-add-step")).toBe(true);
    await addStep(host, "git status", "git.status");
    expect(host.querySelectorAll(".wfb-step")).toHaveLength(1);
    expect(verdict(host)).not.toEqual(["Add the first step"]);
  });
});

describe("the blocks", () => {
  it("show only for a chosen place, and the button Close and the key Escape end them", async () => {
    const { host } = await mount();
    expect(host.querySelector(".wfb-tray")).toBeNull();
    await click(starting(host, "+ Add a condition"));
    expect(host.querySelector(".wfb-tray")?.textContent).toContain("Put a block in");
    await click(button(host, "Close the blocks"));
    expect(host.querySelector(".wfb-tray")).toBeNull();
    await click(host.querySelector<HTMLElement>(".wfb-handle"));
    expect(host.querySelector(".wfb-tray")).not.toBeNull();
    await key(host.querySelector(".wfb-handle"), { key: "Escape" });
    expect(host.querySelector(".wfb-tray")).toBeNull();
  });
});

describe("the catalogs card", () => {
  it("names no row, keeps the address in the fold Settings, and marks a step whose grants the check cannot check", async () => {
    const { host } = await mount();
    expect(host.textContent).not.toMatch(/\bW\d+\b/u);
    const address = host.querySelector('input[aria-label^="The address of a catalog"]');
    const settings = address?.closest<HTMLDetailsElement>("details.wfb-fold");
    expect(settings?.querySelector("summary")?.textContent).toBe("Settings");
    expect(settings?.open).toBe(false);
    expect(host.querySelector('[aria-label="The catalogs of procedures and starts"]')?.textContent).toContain("1 procedure changes data in workspaces that the catalog does not tell.");
    await addStep(host, "git status", "git.status");
    await addStep(host, "fs write", "fs.write");
    const marks = [...host.querySelectorAll(".wfb-step")].map((step) => step.querySelector(".wfb-grants")?.textContent ?? "");
    expect(marks).toEqual(["", "grants not checked"]);
  });
});

describe("undo and redo", () => {
  it("undo after each kind of edit gives the document before it, and redo gives the edit again", async () => {
    const { host, spans } = await mount();
    const first = docOf(host);
    const edits: readonly (readonly [string, () => Promise<void>])[] = [
      ["setName", () => type(host.querySelector("input.wfb-name"), "Deploy")],
      ["addProcedureStep", () => addStep(host, "git status", "git.status")],
      ["addProcedureStep", () => addStep(host, "fs write", "fs.write")],
      ["moveStep", () => click(starting(host, "Move the step"))],
      ["set", () => click(starting(host, "+ Add a condition"))],
      ["removeStep", () => click(starting(host, "Remove the step"))],
      ["addJob", () => click(starting(host, "+ Add a job"))],
      ["setNeed", () => click(host.querySelector<HTMLElement>('[aria-label="The jobs that run before main"] button'))],
      [
        "renameJob",
        async () => {
          const id = host.querySelectorAll<HTMLInputElement>("input.wfb-job-id")[1];
          await type(id, "build");
          await key(id, { key: "Enter" });
        },
      ],
      ["removeJob", () => click(button(host, "Remove the job build"))],
    ];
    for (const [op, edit] of edits) {
      const before = docOf(host);
      await edit();
      const after = docOf(host);
      expect(after, op).not.toEqual(before);
      await click(button(host, "Undo"));
      expect(docOf(host), `the undo of ${op}`).toEqual(before);
      await click(button(host, "Redo"));
      expect(docOf(host), `the redo of ${op}`).toEqual(after);
    }
    const ops = spans.filter((span) => span.name === BUILDER_SPANS.edit).map((span) => span.attributes["workflow.operation"]);
    for (const [op] of edits) expect(ops).toContain(op);
    expect(ops.filter((op) => op === "undo")).toHaveLength(edits.length);
    expect(ops.filter((op) => op === "redo")).toHaveLength(edits.length);
    // An undo of each edit gives the new workflow again, with its calm start.
    for (let n = 0; n < edits.length; n += 1) await click(button(host, "Undo"));
    expect(docOf(host)).toEqual(first);
    expect(button(host, "Undo").disabled).toBe(true);
    expect(verdict(host)).toEqual(["Add the first step"]);
  });

  it("the keys of one field are one step, Ctrl+Z gives undo, and Ctrl+Shift+Z and Ctrl+Y give redo", async () => {
    const { host, spans } = await mount();
    const name = host.querySelector<HTMLInputElement>("input.wfb-name");
    await key(name, { key: "z", ctrlKey: true });
    expect(spans.at(-1)).toMatchObject({ name: BUILDER_SPANS.edit, attributes: { "workflow.operation": "undo" }, status: { code: 2, message: "There is no edit to undo." } });
    await type(name, "De");
    await type(name, "Deploy");
    await key(name, { key: "z", ctrlKey: true });
    expect(name?.value).toBe("My workflow");
    await key(name, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(name?.value).toBe("Deploy");
    await key(name, { key: "z", metaKey: true });
    await key(name, { key: "y", ctrlKey: true });
    expect(name?.value).toBe("Deploy");
  });
});

describe("the saved state", () => {
  it("tells the unsaved changes by Save, warns before the page goes, and a save ends both", async () => {
    const writes: SavedWorkflow[] = [];
    const store: WorkflowStore = {
      list: async () => writes,
      save: async (item) => {
        writes.push(item);
      },
      remove: async () => undefined,
    };
    const { host } = await mount({ store, workspace: "team" });
    const state = (): string => host.querySelector(".wfb-saved .wfb-dirty")?.textContent ?? "";
    const leave = (): boolean => {
      const event = new Event("beforeunload", { cancelable: true });
      Object.defineProperty(event, "returnValue", { value: undefined, writable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(state()).toBe("");
    expect(leave()).toBe(false);
    await type(host.querySelector("input.wfb-name"), "Deploy");
    expect(state()).toBe("Unsaved changes");
    expect(leave()).toBe(true);
    await click(button(host, "Save"));
    await settle();
    expect(writes.map((item) => item.name)).toEqual(["Deploy"]);
    expect(state()).toBe("✓ Saved");
    expect(leave()).toBe(false);
    await click(button(host, "Undo"));
    expect(state()).toBe("Unsaved changes");
  });
});

describe("Run in the bar", () => {
  const ASK: SavedWorkflow = {
    id: "ask",
    name: "Ask",
    mode: "general",
    workspace: "technical",
    updated: "2026-12-11T00:00:00Z",
    doc: {
      type: "workflow",
      value: {
        name: "Ask",
        workspace: "technical",
        triggers: [{ type: ["trigger", "manual"], value: {} }],
        jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "status", do: { type: ["procedure", "git", "status"], value: {} } } }] } } },
      },
    },
  };
  const store: WorkflowStore = { list: async () => [ASK], save: async () => undefined, remove: async () => undefined };

  it("is off in a calm start, and it opens the simple view and runs the open workflow", async () => {
    const asks: unknown[] = [];
    const run = async (request: BuilderRunRequest): Promise<BuilderRunResult> => {
      asks.push(request.doc);
      return { run: "r1", status: "succeeded", why: "", entries: [] };
    };
    const calm = await mount({ run, store, workspace: "technical" });
    expect(button(calm.host, "▶ Run").disabled).toBe(true);
    const { host } = await mount({ run, store, workspace: "technical", manifest: undefined });
    await open(host, "saved:ask");
    expect(host.querySelector(".wfb-simple")).toBeNull();
    await click(button(host, "▶ Run"));
    await settle();
    expect(host.querySelector(".wfb-simple")).not.toBeNull();
    expect(asks).toHaveLength(1);
  });
});
