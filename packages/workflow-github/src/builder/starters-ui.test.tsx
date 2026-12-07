// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mountBuilder } from "./index.tsx";
import { STARTER_TASKS, WORKFLOW_STARTERS } from "./starters.ts";

// The gallery of starters in the builder: the use of a starter, the list of its blanks, and a fill of a blank.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(props: Parameters<typeof mountBuilder>[1]): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    mountBuilder(host, props, { styles: false });
  });
  return host;
}

/** This function clicks the button with the label, or the first button whose text starts with the label. */
async function click(host: HTMLElement, label: string): Promise<void> {
  const button = [...host.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === label || (item.textContent ?? "").trim().startsWith(label));
  if (button === undefined) throw new Error(`No button ${label}`);
  await act(async () => button.click());
}

/** This function types a value into the first field whose value holds the mark, as React reads an input event. */
async function fill(host: HTMLElement, mark: string, value: string): Promise<void> {
  const field = [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find((item) => item.value.includes(mark));
  if (field === undefined) throw new Error(`No field holds ${mark}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, field.value.split(mark).join(value));
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const texts = (host: HTMLElement, selector: string): string[] => [...host.querySelectorAll(selector)].map((item) => (item.textContent ?? "").trim());
const documentText = (host: HTMLElement): string => host.querySelector('[aria-label="The document as JSON"]')?.textContent ?? "";

afterEach(() => {
  document.body.replaceChildren();
});

describe("the starters in the builder", () => {
  it("the gallery shows a group for each task and a card for each starter", async () => {
    const host = await mount({});
    expect(host.querySelector(".wfb-gallery")).toBeNull();
    await click(host, `Starters (${String(WORKFLOW_STARTERS.length)})`);
    expect(texts(host, ".wfb-gallery-group > .wfb-panel-title")).toEqual([...STARTER_TASKS]);
    expect(host.querySelectorAll(".wfb-starter")).toHaveLength(WORKFLOW_STARTERS.length);
  });

  it("a general starter opens in the workspace, lists its blanks, and a fill marks a blank as filled", async () => {
    const host = await mount({ workspace: "team" });
    await click(host, "Starters (");
    await click(host, "Use the starter: A check on a schedule");
    expect(host.querySelector(".wfb-gallery")).toBeNull();
    const select = [...host.querySelectorAll<HTMLSelectElement>("select")].find((item) => [...item.options].some((option) => option.value === "new"));
    expect(select?.value).toBe("starter:scheduled-check");
    expect([...(select?.options ?? [])].find((option) => option.value === select?.value)?.textContent).toBe("The starter: A check on a schedule");
    expect(documentText(host)).toContain('"workspace": "team"');
    expect(texts(host, ".wfb-blanks .wfb-verdict")).toEqual(["2 to fill"]);
    await fill(host, "<repository folder>", "/srv/app");
    expect(texts(host, ".wfb-blanks .wfb-verdict")).toEqual(["1 to fill"]);
    expect(host.querySelectorAll(".wfb-blank-list li[data-filled]")).toHaveLength(1);
    await fill(host, "<topic>", "k3v9-daily-check");
    expect(texts(host, ".wfb-blanks .wfb-verdict")).toEqual(["✓ Each blank is filled"]);
    expect(texts(host, ".wfb-bar .wfb-verdict")).toEqual(["✓ No problem"]);
  });

  it("a GitHub starter opens in the GitHub mode, and another start clears its blanks", async () => {
    const host = await mount({});
    await click(host, "Starters (");
    await click(host, "Use the starter: Build and push a Docker image");
    expect(host.querySelector('[aria-label="The YAML text"]')?.textContent).toContain("ghcr.io/<owner>/<image>:latest");
    expect(texts(host, ".wfb-blank-list code")).toEqual(["<owner>", "<image>"]);
    const select = [...host.querySelectorAll<HTMLSelectElement>("select")].find((item) => [...item.options].some((option) => option.value === "new"));
    if (select === undefined) throw new Error("No select of the start.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "new");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector(".wfb-blanks")).toBeNull();
  });
});
