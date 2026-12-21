// @vitest-environment happy-dom
import { act } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { MANIFEST_FORMAT } from "@mark1russell7/workflow";
import { BUILDER_SPANS, type SavedWorkflow, type WorkflowBuilderProps, type WorkflowStore, mountBuilder } from "./index.tsx";

// The edits of a person stay until the person says otherwise: a load asks before it replaces unsaved edits, and a pick
// of a workspace is not an edit.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

/** A saved general workflow with one step. */
const SAVED: SavedWorkflow = {
  id: "ask",
  name: "Ask",
  mode: "general",
  workspace: "team",
  updated: "2026-12-11T00:00:00Z",
  doc: {
    type: "workflow",
    value: {
      name: "Ask",
      workspace: "team",
      triggers: [{ type: ["trigger", "manual"], value: {} }],
      jobs: { main: { type: "job", value: { steps: [{ type: "step", value: { id: "status", do: { type: ["procedure", "git", "status"], value: {} } } }] } } },
    },
  },
};

/** A manifest of a host with one procedure that only reads. A new workflow then has no step, thus its start is calm. */
const MANIFEST = {
  format: MANIFEST_FORMAT,
  hash: "h",
  procedures: [{ path: ["git", "status"], package: "@procedures/git", description: "The status of a repository", effects: { writes: [] } }],
};

/** This function gives a store that keeps its workflows in memory. */
function memory(): WorkflowStore {
  const items = new Map([[SAVED.id, SAVED]]);
  return {
    list: async () => [...items.values()],
    save: async (item) => {
      items.set(item.id, item);
    },
    remove: async (id) => {
      items.delete(id);
    },
  };
}

async function mount(props: WorkflowBuilderProps = {}): Promise<{ host: HTMLElement; mounted: ReturnType<typeof mountBuilder> }> {
  const host = document.createElement("div");
  document.body.append(host);
  let mounted: ReturnType<typeof mountBuilder> | undefined;
  await act(async () => {
    mounted = mountBuilder(host, { manifest: MANIFEST, ...props }, { styles: false });
  });
  if (mounted === undefined) throw new Error("mountBuilder gave no answer.");
  return { host, mounted };
}

/** This function clicks the first button that is on and whose text or label starts with the words. */
async function click(host: HTMLElement, words: string): Promise<void> {
  const found = [...host.querySelectorAll("button")].find((one) => !one.disabled && ((one.textContent ?? "").trim().startsWith(words) || (one.getAttribute("aria-label") ?? "").startsWith(words)));
  if (found === undefined) throw new Error(`No button ${words}`);
  await act(async () => found.click());
}

/** This function gives a field a value, as React reads an event of a person. */
async function fill(field: Element | null, value: string): Promise<void> {
  if (field === null) throw new Error("No field.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

async function press(element: Element | null, key: string): Promise<void> {
  if (element === null) throw new Error("No element for the key.");
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

const nameField = (host: HTMLElement): HTMLInputElement | null => host.querySelector<HTMLInputElement>("input.wfb-name");
const openMenu = (host: HTMLElement): HTMLSelectElement | null => host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
const question = (host: HTMLElement): HTMLElement | null => host.querySelector<HTMLElement>('[role="alertdialog"]');
const shownText = (host: HTMLElement, selector: string): string => (host.querySelector(selector)?.textContent ?? "").trim();
/** This function gives the text of the open document: the JSON of a general workflow, or the YAML of a GitHub workflow. */
const documentText = (host: HTMLElement): string => shownText(host, '[aria-label="The document as JSON"], [aria-label="The YAML text"]');
const isOff = (host: HTMLElement, label: string): boolean | undefined => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.disabled;

const YAML = "name: Pasted\non: push\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: make\n";

/** Each way to replace the open workflow: its source in the span, its act, and a text of the document that it opens. */
const WAYS: readonly { readonly what: string; readonly source: string; readonly go: (host: HTMLElement) => Promise<void>; readonly opens: string }[] = [
  { what: "a saved workflow", source: "open", go: (host) => fill(openMenu(host), "saved:ask"), opens: '"name": "Ask"' },
  { what: "a new workflow", source: "open", go: (host) => fill(openMenu(host), "new-github"), opens: "actions/checkout" },
  {
    what: "a starter",
    source: "starter",
    go: async (host) => {
      if (host.querySelector(".wfb-gallery") === null) await click(host, "Starters (");
      await click(host, "Use the starter: A check on a schedule");
    },
    opens: "<repository folder>",
  },
  {
    what: "pasted YAML",
    source: "yaml",
    go: async (host) => {
      if (host.querySelector(".wfb-paste") === null) await click(host, "Paste YAML");
      await fill(host.querySelector(".wfb-paste textarea"), YAML);
      await click(host, "Read the YAML");
    },
    opens: "name: Pasted",
  },
];

describe("a load asks before it replaces unsaved edits", () => {
  const capture = captureTelemetry();
  const tracer = capture.tracerProvider.getTracer("workflow-builder");
  /** This function gives the source and the result of each replace span. */
  const answers = async () =>
    (await capture.spans()).filter((span) => span.name === BUILDER_SPANS.replace).map((span) => [span.attributes["workflow.builder.replace.source"], span.attributes["workflow.builder.replace.result"]]);
  beforeEach(async () => {
    await capture.reset();
  });
  afterAll(async () => {
    await capture.shutdown();
  });

  it.each(WAYS)("$what: Keep leaves each edit, and Replace opens it", async ({ go, opens, source }) => {
    const { host } = await mount({ store: memory(), workspace: "team", tracer });
    await fill(nameField(host), "My edits");
    const edited = documentText(host);
    await go(host);
    expect(documentText(host)).toBe(edited);
    expect(question(host)?.textContent).toContain("unsaved edits");
    await click(host, "Keep the edits");
    expect(question(host)).toBeNull();
    expect(documentText(host)).toBe(edited);
    expect(isOff(host, "Undo")).toBe(false);
    await go(host);
    await click(host, "Replace the edits");
    expect(question(host)).toBeNull();
    expect(documentText(host)).toContain(opens);
    expect(documentText(host)).not.toContain("My edits");
    expect(await answers()).toEqual([
      [source, "asked"],
      [source, "kept"],
      [source, "asked"],
      [source, "replaced"],
    ]);
  });

  it.each(WAYS)("$what: with no unsaved edits, it opens with no question", async ({ go, opens, source }) => {
    const { host } = await mount({ store: memory(), workspace: "team", tracer });
    await go(host);
    expect(question(host)).toBeNull();
    expect(documentText(host)).toContain(opens);
    expect(await answers()).toEqual([[source, "loaded"]]);
  });

  it("asks on a page with no store too, and not after an undo of each edit", async () => {
    const { host } = await mount();
    await fill(nameField(host), "My edits");
    await fill(openMenu(host), "new-github");
    expect(question(host)).not.toBeNull();
    await click(host, "Undo");
    expect(question(host)).toBeNull();
    await fill(openMenu(host), "new-github");
    expect(shownText(host, ".wfb-tag[data-mode]")).toBe("A GitHub workflow");
  });

  it("puts the focus on Keep, Escape keeps the edits, and a save ends the question", async () => {
    const { host } = await mount({ store: memory(), workspace: "team" });
    await fill(nameField(host), "My edits");
    openMenu(host)?.focus();
    await fill(openMenu(host), "saved:ask");
    expect(document.activeElement?.textContent).toBe("Keep the edits");
    await press(document.activeElement, "Escape");
    expect(question(host)).toBeNull();
    expect(document.activeElement).toBe(openMenu(host));
    expect(nameField(host)?.value).toBe("My edits");
    await fill(openMenu(host), "saved:ask");
    await click(host, "Save");
    expect(question(host)).toBeNull();
    expect(shownText(host, ".wfb-dirty")).toBe("✓ Saved");
    await fill(openMenu(host), "saved:ask");
    expect(nameField(host)?.value).toBe("Ask");
  });

  it("tells the problems of bad YAML with no question, and the edits stay", async () => {
    const { host } = await mount();
    await fill(nameField(host), "My edits");
    await click(host, "Paste YAML");
    await fill(host.querySelector(".wfb-paste textarea"), "jobs: [");
    await click(host, "Read the YAML");
    expect(question(host)).toBeNull();
    expect(host.querySelector(".wfb-import")).not.toBeNull();
    expect(nameField(host)?.value).toBe("My edits");
  });
});

describe("a pick in the workspace menu is not an edit", () => {
  /** This function mounts a builder whose host gives each picked workspace back, as a host page does. */
  async function withMenu(): Promise<{ host: HTMLElement; pick: (workspace: string) => Promise<void> }> {
    const store = memory();
    const picked: string[] = [];
    const propsOf = (workspace: string): WorkflowBuilderProps => ({ store, workspace, workspaces: ["team", "home"], onWorkspace: (next) => void picked.push(next) });
    const { host, mounted } = await mount(propsOf("team"));
    const pick = async (workspace: string): Promise<void> => {
      await fill(host.querySelector('select[aria-label="The workspace to save into"]'), workspace);
      expect(picked.at(-1)).toBe(workspace);
      await act(async () => mounted.update(propsOf(workspace)));
    };
    return { host, pick };
  }

  it("an empty workflow stays calm, with no count of problems, no unsaved mark and no undo", async () => {
    const { host, pick } = await withMenu();
    await pick("home");
    expect(documentText(host)).toContain('"workspace": "home"');
    expect(shownText(host, ".wfb-bar .wfb-verdict")).toBe("Add the first step");
    expect(shownText(host, ".wfb-dirty")).toBe("");
    expect(isOff(host, "Undo")).toBe(true);
    await fill(openMenu(host), "new-github");
    expect(question(host)).toBeNull();
  });

  it("an edited workflow keeps its edits and its undo, and an undo does not move it back", async () => {
    const { host, pick } = await withMenu();
    await fill(nameField(host), "My edits");
    await pick("home");
    expect(shownText(host, ".wfb-dirty")).toBe("Unsaved changes");
    expect(nameField(host)?.value).toBe("My edits");
    await click(host, "Undo");
    expect(documentText(host)).toContain('"workspace": "home"');
    expect(shownText(host, ".wfb-dirty")).toBe("");
    expect(shownText(host, ".wfb-bar .wfb-verdict")).toBe("Add the first step");
    await click(host, "Redo");
    expect(nameField(host)?.value).toBe("My edits");
    expect(documentText(host)).toContain('"workspace": "home"');
  });

  it("ends a question, because the saved workflow of the question is in the workspace before", async () => {
    const { host, pick } = await withMenu();
    await fill(nameField(host), "My edits");
    await fill(openMenu(host), "saved:ask");
    expect(question(host)).not.toBeNull();
    await pick("home");
    expect(question(host)).toBeNull();
    expect(nameField(host)?.value).toBe("My edits");
  });
});
