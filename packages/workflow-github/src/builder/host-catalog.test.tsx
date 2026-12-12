// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MANIFEST_FORMAT, catalogOfManifest } from "@mark1russell7/workflow";
import { mountBuilder, type MountedBuilder } from "./index.tsx";
import { filterCatalog, groupCatalog } from "./catalog.ts";

// The catalog of a host: the props manifest, manifestUrl and hosts, the groups of the picker and its search.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PACKAGES = ["@procedures/git", "@procedures/json", "@procedures/fs"] as const;

/** A manifest of 30 procedures: 10 in each package. Each procedure runs on the host `mark`. */
const MANIFEST = {
  format: MANIFEST_FORMAT,
  hash: "h",
  procedures: PACKAGES.flatMap((pkg) => {
    const name = pkg.slice("@procedures/".length);
    return Array.from({ length: 10 }, (_, index) => ({
      path: [name, `op${String(index)}`],
      package: pkg,
      host: "mark",
      description: `Operation ${String(index)} of ${name}`,
      effects: { writes: [] },
    }));
  }),
};

async function mount(props: Parameters<typeof mountBuilder>[1]): Promise<{ host: HTMLElement; mounted: MountedBuilder }> {
  const host = document.createElement("div");
  document.body.append(host);
  let mounted: MountedBuilder | undefined;
  await act(async () => {
    mounted = mountBuilder(host, props, { styles: false });
  });
  if (mounted === undefined) throw new Error("mountBuilder gave no answer");
  return { host, mounted };
}

/** This function clicks the first button whose text starts with the text. */
async function click(host: HTMLElement, text: string): Promise<void> {
  const button = [...host.querySelectorAll("button")].find((item) => (item.textContent ?? "").trim().startsWith(text));
  if (button === undefined) throw new Error(`No button ${text}`);
  await act(async () => button.click());
}

/** This function types a search into the picker, as React reads an input event. */
async function search(host: HTMLElement, text: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Search the catalog"]');
  if (input === null) throw new Error("No search field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** This function picks a value in the menu that opens a workflow, as React reads a change event. */
async function pick(host: HTMLElement, value: string): Promise<void> {
  const select = [...host.querySelectorAll<HTMLSelectElement>("select")].find((item) => [...item.options].some((option) => option.value === "new"));
  if (select === undefined) throw new Error("No select of the start.");
  const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const texts = (host: HTMLElement, selector: string): string[] => [...host.querySelectorAll(selector)].map((item) => (item.textContent ?? "").trim());

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("the groups and the search of a catalog", () => {
  const catalog = catalogOfManifest(MANIFEST);

  it("groups by package in the order of the names, and else by the first part of the path", () => {
    expect(groupCatalog(catalog.entries).map((group) => [group.name, group.entries.length])).toEqual([
      ["@procedures/fs", 10],
      ["@procedures/git", 10],
      ["@procedures/json", 10],
    ]);
    const bare = catalogOfManifest({ format: MANIFEST_FORMAT, procedures: [{ path: ["b", "x"] }, { path: ["a", "y"] }, { path: ["b", "z"] }] });
    expect(groupCatalog(bare.entries).map((group) => [group.name, group.entries.map((entry) => entry.key)])).toEqual([
      ["a", ["a.y"]],
      ["b", ["b.x", "b.z"]],
    ]);
  });

  it("the search reads the package of each entry", () => {
    expect(filterCatalog(catalog, "procedures/json")).toHaveLength(10);
  });
});

describe("the catalog of a host in the builder", () => {
  it("the prop manifest gives each entry to the picker, in groups, and the search reads all of them", async () => {
    const { host } = await mount({ manifest: MANIFEST });
    expect(host.textContent).toContain("The catalog of the host");
    expect(texts(host, ".wfb-card-head .wfb-tag")).toContain("30 procedures");
    await click(host, "+ Add a step");
    expect(texts(host, ".wfb-picker-group code")).toEqual(["@procedures/fs", "@procedures/git", "@procedures/json"]);
    expect(host.textContent).toContain("30 procedures in 3 packages.");
    await click(host, "@procedures/json");
    expect(texts(host, ".wfb-picker-item code")).toHaveLength(10);
    await search(host, "op");
    expect(texts(host, ".wfb-picker-item code")).toHaveLength(8);
    expect(host.textContent).toContain("8 of 30 matches.");
    await search(host, "fs op9");
    expect(texts(host, ".wfb-picker-item code")).toEqual(["fs.op9"]);
  });

  it("a step of a procedure of another host gets a warning with the name of the host", async () => {
    const { host, mounted } = await mount({ manifest: MANIFEST, hosts: [] });
    await click(host, "+ Add a step");
    expect(texts(host, '.wfb-tag[data-level="warning"]')).toEqual([]);
    await search(host, "git op1");
    expect(texts(host, '.wfb-tag[data-level="warning"]')).toEqual(["runs on mark"]);
    await click(host, "git.op1");
    expect(host.textContent).toContain("The procedure git.op1 runs on the host mark. No host of the workspace runs it yet.");
    await act(async () => mounted.update({ manifest: MANIFEST, hosts: ["mark"] }));
    expect(host.textContent).not.toContain("No host of the workspace runs it yet.");
  });

  it("the prop manifestUrl loads the manifest when the builder starts", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(MANIFEST), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetcher);
    const { host } = await mount({ manifestUrl: "/catalog/procedures.manifest.json" });
    await vi.waitFor(() => expect(texts(host, ".wfb-card-head .wfb-tag")).toContain("30 procedures"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("A sample catalog.");
    expect([...host.querySelectorAll("button")].some((button) => button.textContent === "Use the catalog of the host")).toBe(true);
  });

  it("a pick of a new workflow in the select gives no step with a catalog of the host, and a calm start", async () => {
    const { host } = await mount({ manifest: MANIFEST });
    expect(texts(host, ".wfb-bar .wfb-verdict")).toEqual(["Add the first step"]);
    await pick(host, "new-github");
    await pick(host, "new");
    expect(texts(host, ".wfb-bar .wfb-verdict")).toEqual(["Add the first step"]);
    expect(host.querySelectorAll(".wfb-step")).toHaveLength(0);
  });

  it("a pick of a new workflow in the select keeps the first step of the sample catalog", async () => {
    const { host } = await mount({});
    const before = host.textContent;
    await pick(host, "new-github");
    await pick(host, "new");
    expect(host.textContent).not.toContain("The job main has no step.");
    expect(host.textContent).toBe(before);
  });

  it("without a catalog of the host, the builder shows the sample", async () => {
    const { host } = await mount({});
    expect(host.textContent).toContain("A sample catalog.");
    expect(texts(host, ".wfb-card-head .wfb-tag")).toContain("9 procedures");
  });
});
