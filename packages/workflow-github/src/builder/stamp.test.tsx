// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MANIFEST_FORMAT, catalogHash, catalogOfManifest, catalogsOf } from "@mark1russell7/workflow";
import { mountBuilder, type SavedWorkflow, type WorkflowStore } from "./index.tsx";

// A load of a new catalog shows its changes for the open workflow, and a save stamps the hashes of the catalogs.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const clone = { path: ["git", "clone"], input: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } };
const gone = { path: ["old", "gone"], input: { type: "object" } };
const BEFORE = { format: MANIFEST_FORMAT, procedures: [clone, gone] };
const AFTER = { format: MANIFEST_FORMAT, procedures: [{ ...clone, input: { ...clone.input, properties: { url: { type: "string" }, branch: { type: "string" } }, required: ["url", "branch"] } }] };

const call = (path: readonly string[], value: Record<string, unknown>) => ({ type: "step", value: { do: { type: ["procedure", ...path], value } } });
const DOC = {
  type: "workflow",
  value: {
    name: "Two calls",
    workspace: "team",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: { main: { type: "job", value: { steps: [call(["git", "clone"], { url: "u" }), call(["old", "gone"], {})] } } },
    catalogs: { procedures: catalogHash(catalogOfManifest(BEFORE)) },
  },
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("the catalogs of the open workflow", () => {
  it("shows the changes of a new catalog, warns of the old hash, and stamps the new hash at a save", async () => {
    const saved: SavedWorkflow[] = [];
    const record: SavedWorkflow = { id: "s1", name: "Two calls", mode: "general", workspace: "team", updated: "2026-12-07T00:00:00Z", doc: DOC };
    const store: WorkflowStore = { list: async () => [record, ...saved], save: async (item) => void saved.push(item), remove: async () => undefined };
    const host = document.createElement("div");
    document.body.append(host);
    let mounted: ReturnType<typeof mountBuilder> | undefined;
    await act(async () => {
      mounted = mountBuilder(host, { store, workspace: "team", manifest: BEFORE }, { styles: false });
    });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Open a workflow"]');
    if (select === null || mounted === undefined) throw new Error("No select of the saved workflows.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "saved:s1");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const problems = (): string => [...host.querySelectorAll(".wfb-all-problems li")].map((item) => item.textContent ?? "").join(" | ");
    expect(host.querySelector(".wfb-changes")).toBeNull();
    expect(problems()).not.toContain("catalog of procedures changed");

    await act(async () => mounted?.update({ store, workspace: "team", manifest: AFTER }));
    const changes = [...host.querySelectorAll(".wfb-changes li")].map((item) => [item.getAttribute("data-level"), item.textContent ?? ""]);
    expect(changes).toEqual([
      ["warning", "?git.clone The procedure needs the inputs “branch”. The procedure has the new inputs “branch”."],
      ["error", "!old.gone The new catalog does not have this procedure. A step that calls it cannot run."],
    ]);
    expect(host.querySelector(".wfb-changes p")?.textContent).toContain("2 procedures");
    expect(problems()).toContain("The catalog of procedures changed after the last save.");

    const button = [...host.querySelectorAll("button")].find((item) => (item.textContent ?? "").startsWith("Save"));
    await act(async () => button?.click());
    expect(saved).toHaveLength(1);
    expect(catalogsOf(saved[0]?.doc)?.procedures).toBe(catalogHash(catalogOfManifest(AFTER)));
    expect(problems()).not.toContain("catalog of procedures changed");

    const close = [...host.querySelectorAll("button")].find((item) => item.textContent === "Close the changes");
    await act(async () => close?.click());
    expect(host.querySelector(".wfb-changes")).toBeNull();
  });
});
