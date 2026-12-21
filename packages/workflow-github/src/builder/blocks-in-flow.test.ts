// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { MANIFEST_FORMAT } from "@mark1russell7/workflow";
import { mountBuilder } from "./index.tsx";

// The blocks cover no row of the form at any scroll position. A box in the normal flow takes its own space, so it goes
// over no other row. A box with another position, a shift or a negative margin can go over a row. Thus the gate needs no
// layout: it reads the style that the sheet gives to the blocks and to each box around them, up to the form.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHEET = readFileSync(join(import.meta.dirname, "builder.css"), "utf8");

afterEach(() => {
  document.body.replaceChildren();
  document.head.replaceChildren();
});

/** This function mounts a builder with a catalog of one procedure with an unknown effect, so the new workflow has no step. */
async function mount(): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const manifest = { format: MANIFEST_FORMAT, hash: "h", procedures: [{ path: ["git", "status"], package: "@procedures/git", description: "The status of a repository" }] };
  await act(async () => {
    mountBuilder(host, { manifest }, { styles: false });
  });
  return host;
}

/** This function clicks the first button with the words. */
async function click(host: HTMLElement, words: string): Promise<void> {
  const button = [...host.querySelectorAll("button")].find((one) => (one.textContent ?? "").trim() === words);
  if (button === undefined) throw new Error(`No button ${words}`);
  await act(async () => button.click());
}

describe("the blocks", () => {
  it("are in the flow of the form, and cover no row of it", async () => {
    const sheet = document.createElement("style");
    sheet.textContent = SHEET;
    document.head.append(sheet);
    const host = await mount();
    await click(host, "+ Add a condition");
    const tray = host.querySelector<HTMLElement>(".wfb-tray");
    if (tray === null || tray.closest(".wfb-form") === null) throw new Error("No blocks in the form.");
    // The sheet is in force: without this line, a sheet that does not load passes the test.
    expect(getComputedStyle(tray).display).toBe("flex");
    for (let one: HTMLElement | null = tray; one !== null && !one.classList.contains("wfb-form"); one = one.parentElement) {
      const style = getComputedStyle(one);
      expect(["", "static"], `the position of ${one.className}`).toContain(style.position);
      expect(["", "none"], `the shift of ${one.className}`).toContain(style.transform);
      for (const margin of [style.marginTop, style.marginBottom]) expect(margin, `the margin of ${one.className}`).not.toMatch(/^-/u);
    }
  });

  it("show one time, in the place of the selected value", async () => {
    const host = await mount();
    await click(host, "+ Add a condition");
    await click(host, "+ Add a job");
    await click(host, "+ Add a condition");
    const places = [...host.querySelectorAll(".wfb-place")];
    expect(places).toHaveLength(2);
    for (const place of places) {
      const handle = place.querySelector<HTMLElement>(".wfb-handle");
      if (handle?.getAttribute("aria-pressed") !== "true") await act(async () => handle?.click());
      expect(host.querySelectorAll(".wfb-tray")).toHaveLength(1);
      expect(place.querySelector(".wfb-tray")).not.toBeNull();
    }
  });
});
