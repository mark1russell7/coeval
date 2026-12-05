// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { STARTS_FORMAT } from "@mark1russell7/workflow";
import { mountBuilder, type MountedBuilder, type SavedWorkflow, type WorkflowStore } from "./index.tsx";

// The mount API of the entry /builder: mount, update and unmount, and the one style element of each root.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STYLE = "style[data-workflow-builder]";

/** A store in memory, as a host gives it. */
function memoryStore(): WorkflowStore & { readonly items: Map<string, SavedWorkflow> } {
  const items = new Map<string, SavedWorkflow>();
  return {
    items,
    list: async () => [...items.values()],
    save: async (workflow) => void items.set(workflow.id, workflow),
    remove: async (id) => void items.delete(id),
  };
}

/** This function mounts the builder in a new element of the body, in act, so React renders before the next line. */
async function mount(props: Parameters<typeof mountBuilder>[1] = {}, options: Parameters<typeof mountBuilder>[2] = {}): Promise<{ host: HTMLElement; mounted: MountedBuilder }> {
  const host = document.createElement("div");
  document.body.append(host);
  let mounted: MountedBuilder | undefined;
  await act(async () => {
    mounted = mountBuilder(host, props, options);
  });
  if (mounted === undefined) throw new Error("mountBuilder gave no answer");
  return { host, mounted };
}

afterEach(() => {
  document.body.replaceChildren();
  document.head.querySelectorAll(STYLE).forEach((style) => style.remove());
});

describe("mountBuilder", () => {
  it("mounts the builder, and unmount removes it", async () => {
    const { host, mounted } = await mount();
    expect(host.querySelector("figure.wfb")).not.toBeNull();
    expect(host.querySelector(".wfb-saved")).toBeNull();
    await act(async () => mounted());
    expect(host.childElementCount).toBe(0);
  });

  it("adds one style element to the head, also for two builders", async () => {
    await mount();
    await mount();
    expect(document.head.querySelectorAll(STYLE)).toHaveLength(1);
  });

  it("adds no style element when the host links the sheet itself", async () => {
    await mount({}, { styles: false });
    expect(document.head.querySelector(STYLE)).toBeNull();
  });

  it("adds the style element to the shadow root of an element in a shadow tree", async () => {
    const outer = document.createElement("div");
    document.body.append(outer);
    const shadow = outer.attachShadow({ mode: "open" });
    const host = document.createElement("div");
    shadow.append(host);
    await act(async () => {
      mountBuilder(host);
    });
    expect(shadow.querySelectorAll(STYLE)).toHaveLength(1);
    expect(document.head.querySelector(STYLE)).toBeNull();
  });

  it("update gives a store and a workspace, and the open workflow stays", async () => {
    const { host, mounted } = await mount();
    const figure = host.querySelector("figure.wfb");
    const store = memoryStore();
    await act(async () => mounted.update({ store, workspace: "team" }));
    const bar = host.querySelector(".wfb-saved");
    expect(bar?.getAttribute("aria-label")).toBe("The saved workflows of the workspace team");
    expect(host.querySelector("figure.wfb")).toBe(figure);
  });
  it("mount and update give the catalog of starts of a host to the builder", async () => {
    const one = { format: STARTS_FORMAT, events: [{ event: "deploy", title: "A deploy", types: ["done"] }], feeds: [] };
    const { host, mounted } = await mount({ starts: one });
    const tags = (): string[] => [...host.querySelectorAll(".wfb-card .wfb-tag")].map((tag) => tag.textContent ?? "");
    expect(host.textContent).toContain("The starts of the workspace, from the host.");
    expect(tags()).toContain("1 event or feed");
    const three = { ...one, feeds: [{ workspace: "team", collection: "tasks" }, { workspace: "team", collection: "notes" }] };
    await act(async () => mounted.update({ starts: three }));
    expect(tags()).toContain("3 events and feeds");
    await act(async () => mounted.update({}));
    expect(host.textContent).toContain("Sample starts: two events and two feeds.");
  });
});
