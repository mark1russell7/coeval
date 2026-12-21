// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { getIn } from "@mark1russell7/workflow";
import { type BuilderEdit, mountBuilder } from "./index.tsx";
import { jobIds } from "./simple.ts";

// The props `doc` and `onEdit` of the builder: the first document comes from the host, and each edit goes back to it.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelectorAll("style[data-workflow-builder]").forEach((style) => style.remove());
});

const FIRST = { type: "workflow", value: { name: "From the host", jobs: {} } };

async function mount(props: Parameters<typeof mountBuilder>[1]): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.append(host);
  let remove: () => void = () => undefined;
  await act(async () => {
    remove = mountBuilder(host, props, { styles: false });
  });
  return { host, unmount: () => act(async () => remove()) };
}

const button = (host: HTMLElement, words: string): HTMLButtonElement | undefined => [...host.querySelectorAll("button")].find((one) => one.textContent?.trim() === words || one.getAttribute("aria-label") === words);

async function click(element: Element | null | undefined): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error("No element to click.");
  await act(async () => {
    element.click();
  });
}

describe("the props doc and onEdit of the builder", () => {
  it("opens the document of the host, and gives it no event", async () => {
    const edits: BuilderEdit[] = [];
    const { host, unmount } = await mount({ doc: FIRST, onEdit: (edit) => void edits.push(edit) });
    expect(host.querySelector<HTMLInputElement>("input[aria-label='Name']")?.value).toBe("From the host");
    expect(edits).toEqual([]);
    await unmount();
  });

  it("gives each operation with its input and the new document, then undo and redo with the document that they give back", async () => {
    const edits: BuilderEdit[] = [];
    const { host, unmount } = await mount({ doc: FIRST, onEdit: (edit) => void edits.push(edit) });
    await click(button(host, "+ Add a job"));
    expect(edits.map((edit) => edit.change)).toEqual([{ op: "addJob" }]);
    expect(jobIds(edits[0]?.doc)).toHaveLength(1);
    // The document of the event is the document of the host with one change: the name is still the first one.
    expect(getIn(edits[0]?.doc, ["value", "name"])).toBe("From the host");
    await click(button(host, "Undo"));
    expect(edits[1]?.change).toEqual({ op: "undo" });
    expect(jobIds(edits[1]?.doc)).toHaveLength(0);
    await click(button(host, "Redo"));
    expect(edits[2]?.change).toEqual({ op: "redo" });
    expect(edits[2]?.doc).toEqual(edits[0]?.doc);
    await unmount();
  });

  it("gives the change load with the new document when a person starts another workflow", async () => {
    const edits: BuilderEdit[] = [];
    const { host, unmount } = await mount({ doc: FIRST, onEdit: (edit) => void edits.push(edit) });
    const select = host.querySelector<HTMLSelectElement>("select[aria-label='Open a workflow']");
    if (select === null) throw new Error("No select of the start.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "new-github");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(edits.map((edit) => edit.change)).toEqual([{ op: "load" }]);
    expect(getIn(edits[0]?.doc, ["value", "name"])).not.toBe("From the host");
    await unmount();
  });

  it("goes on when the function of the host throws", async () => {
    const { host, unmount } = await mount({
      doc: FIRST,
      onEdit: () => {
        throw new Error("The host failed.");
      },
    });
    await click(button(host, "+ Add a job"));
    expect(host.querySelector("pre[aria-label='The document as JSON']")?.textContent).toContain("\"job\"");
    await unmount();
  });

  it("gives no event for an operation that the builder refuses", async () => {
    const edits: BuilderEdit[] = [];
    const { host, unmount } = await mount({ doc: FIRST, onEdit: (edit) => void edits.push(edit) });
    // With no job, the button Undo has no edit to undo.
    await click(button(host, "Undo"));
    expect(edits).toEqual([]);
    await unmount();
  });
});
