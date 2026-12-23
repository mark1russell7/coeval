// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Json } from "@mark1russell7/coeval";
import { render, type Page } from "../lib/render.test-support.tsx";
import Explorer from "./Explorer.tsx";

/** One plus two, in a condition whose else part does not run. */
const DOC: Json = {
  type: "if",
  value: { test: { type: "bool", value: true }, then: { type: "add", value: [1, 2] }, else: { type: "text", value: "no" } },
};

const at = (page: Page): string | undefined => (document.activeElement as HTMLElement | null)?.dataset["path"] ?? page.box.dataset["none"];
const stops = (page: Page): readonly (string | undefined)[] => page.all('[role="treeitem"][tabindex="0"]').map((card) => card.dataset["path"]);

describe("the tree of the cards", () => {
  it("has one card that takes the tab key, and no button around a card", () => {
    const page = render(<Explorer doc={DOC} label="Test" />);
    expect(page.all('[role="tree"]')).toHaveLength(1);
    expect(page.all('[role="treeitem"]').length).toBeGreaterThan(4);
    expect(stops(page)).toEqual(["[]"]);
    expect(page.all('[role="button"] [role="button"], button button, [role="button"] button')).toHaveLength(0);
    for (const card of page.all('[role="treeitem"]')) {
      const owner = card.parentElement?.closest('[role]:not([role="none"])')?.getAttribute("role");
      expect(["tree", "group"]).toContain(owner);
    }
  });

  it("names each card by the text that it shows, without the text of its parts", () => {
    const page = render(<Explorer doc={{ type: "seq", value: [{ type: "number", value: 5, name: "a" }, DOC] }} label="Test" />);
    const nameOf = (path: string): string => {
      const card = page.one(`[data-path='${path}']`);
      expect(card.hasAttribute("aria-label")).toBe(false);
      const own = card.cloneNode(true) as HTMLElement;
      for (const hidden of own.querySelectorAll('[role="group"], [aria-hidden="true"]')) hidden.remove();
      return own.textContent.replace(/\s+/g, " ").trim();
    };
    expect(nameOf('["0"]')).toBe("number name a 5 5");
    expect(nameOf('["1"]')).toBe("if 3");
    expect(nameOf('["1","then","1"]')).toBe("number 2 2");
    expect(nameOf('["1","else"]')).toBe("text “no” not evaluated");
  });

  it("moves the focus with the arrow keys, Home and End", () => {
    const page = render(<Explorer doc={DOC} label="Test" />);
    act(() => page.one('[role="treeitem"]').focus());
    const go = (key: string): string | undefined => {
      page.press(document.activeElement as Element, key);
      expect(stops(page)).toEqual([at(page)]);
      return at(page);
    };
    expect(go("ArrowRight")).toBe('["test"]');
    expect(go("ArrowDown")).toBe('["then"]');
    expect(go("ArrowRight")).toBe('["then","0"]');
    expect(go("ArrowRight")).toBe('["then","0"]');
    expect(go("ArrowDown")).toBe('["then","1"]');
    expect(go("ArrowLeft")).toBe('["then"]');
    expect(go("ArrowUp")).toBe('["test"]');
    expect(go("End")).toBe('["else"]');
    expect(go("ArrowDown")).toBe('["else"]');
    expect(go("Home")).toBe("[]");
    expect(go("ArrowLeft")).toBe("[]");
  });

  it("selects the card of the focus with Enter and Space", () => {
    const page = render(<Explorer doc={DOC} label="Test" />);
    page.press(page.one(`[data-path='["then"]']`), "Enter");
    expect(page.all('[aria-selected="true"]').map((card) => card.dataset["path"])).toEqual(['["then"]']);
    page.press(page.one(`[data-path='["test"]']`), " ");
    expect(page.all('[aria-selected="true"]').map((card) => card.dataset["path"])).toEqual(['["test"]']);
    expect(page.one(".cv-panel-title").textContent).toContain("The selected card: bool");
  });

  it("gives the tab key to the first card when the document changes", () => {
    const page = render(<Explorer doc={DOC} label="Test" />);
    page.click(page.one(`[data-path='["else"]']`));
    expect(stops(page)).toEqual(['["else"]']);
    page.render(<Explorer doc={{ type: "add", value: [1, 2] }} label="Test" />);
    expect(stops(page)).toEqual(["[]"]);
  });
});

describe("the explorer", () => {
  it("tells that the evaluation did not reach the selected card, and does not show another card", () => {
    const page = render(<Explorer doc={DOC} label="Test" />);
    page.click(page.one(`[data-path='["else"]']`));
    expect(page.one(".cv-panel-title").textContent).toContain("The selected card: text");
    expect(page.one(".cv-panel").textContent).toContain("The evaluation did not reach this card.");
    expect(page.all(".cv-panel .cv-ladder")).toHaveLength(0);
    page.click(page.named("show the current step"));
    expect(page.one(".cv-panel-title").textContent).toContain("The current card");
  });

  it("goes to the end at once when Play starts with reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    const page = render(<Explorer doc={DOC} label="Test" initial="start" />);
    page.click(page.named("Play"));
    expect(page.one(".cv-final").textContent).toContain("The result of the document");
    expect(page.named("Play").getAttribute("aria-pressed")).toBe("false");
    vi.unstubAllGlobals();
  });
});
