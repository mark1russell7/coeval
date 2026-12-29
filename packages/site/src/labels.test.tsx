// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIGURES } from "./figures.test-support.tsx";
import { labelFaults } from "./lib/label.test-support.tsx";
import { render, type Page } from "./lib/render.test-support.tsx";

/** The text of each page of the guide. */
const PAGES = import.meta.glob<string>("./content/docs/learn/*.mdx", { query: "?raw", import: "default", eager: true });

/** This function reads the page at its start and after each press of a button. */
function inEachState<T>(page: Page, read: () => readonly T[]): readonly T[] {
  const found = new Set<T>(read());
  for (const button of page.all('button, [role="button"]')) {
    if (!button.isConnected || (button as HTMLButtonElement).disabled) continue;
    if (button.matches("button")) page.click(button);
    else page.press(button, "Enter");
    for (const item of read()) found.add(item);
  }
  return [...found];
}

beforeEach(() => {
  // With reduced motion, a figure shows each of its steps at once.
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the names of the controls", () => {
  it.each(Object.keys(FIGURES))("hold the text of each control of %s", (name) => {
    const page = render(<>{FIGURES[name]}</>);
    expect(inEachState(page, () => labelFaults(page.box))).toEqual([]);
  });

  it("have a fault when a word is not there, when two words are one, and when the order is different", () => {
    const page = render(
      <>
        <button type="button" aria-label="Replay to version 1">v1</button>
        <button type="button" aria-label="Width: 24"><b>width</b><i>24</i></button>
        <button type="button" aria-label="24, width">width 24</button>
        <button type="button" aria-label="Width: 24. The width of the box.">width 24</button>
        <button type="button">free</button>
      </>,
    );
    expect(labelFaults(page.box)).toEqual(["Replay to version 1 | v1", "Width: 24 | width24", "24, width | width 24"]);
  });
});

describe("the text that a screen reader does not read", () => {
  // The site gives each `pre` a place in the tab order, and a hidden element cannot have the focus.
  it.each(Object.keys(FIGURES))("is in no `pre` of %s", (name) => {
    const page = render(<>{FIGURES[name]}</>);
    const hidden = (): readonly string[] => page.all('pre[aria-hidden="true"], [aria-hidden="true"] pre').map((box) => box.outerHTML);
    expect(inEachState(page, hidden)).toEqual([]);
  });

  it("is in no `pre` of the playground when the text has a problem", () => {
    vi.useFakeTimers();
    const page = render(<>{FIGURES["Playground"]}</>);
    page.write(page.one('[aria-label="The text of the document"]'), "list(1 +");
    // The playground reads the text after a short wait.
    act(() => void vi.advanceTimersByTime(2000));
    expect(page.one(".cv-syntax-echo").getAttribute("aria-hidden")).toBe("true");
    expect(page.all('pre[aria-hidden="true"]')).toHaveLength(0);
  });
});

describe("the headings of a page", () => {
  it("have a section before the first figure with a heading of its own", () => {
    const skips = (figure: string): boolean => FIGURES[figure] !== undefined && render(<>{FIGURES[figure]}</>).all("h3").length > 0;
    const headed = new Set(Object.keys(FIGURES).filter(skips));
    expect(headed).toContain("Explorer");
    expect(Object.keys(PAGES).length).toBeGreaterThan(10);
    const wrong = Object.entries(PAGES).filter(([, text]) => {
      const start = text.split(/^## /m)[0] ?? "";
      return [...start.matchAll(/^<([A-Z]\w*)/gm)].some(([, name = ""]) => headed.has(name));
    });
    expect(wrong.map(([page]) => page)).toEqual([]);
  });
});
