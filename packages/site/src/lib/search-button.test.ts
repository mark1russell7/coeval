import { describe, expect, it } from "vitest";
import { nameSearchButton } from "./search-button.ts";

/** The button as the build of Starlight writes it. */
const BUTTON =
  '<site-search class="x"><button data-open-modal disabled aria-label="Search" aria-keyshortcuts="Control+K" data-astro-cid-a>' +
  '<svg aria-hidden="true"></svg><span class="sl-hidden md:sl-block" aria-hidden="true" data-astro-cid-a>Search</span>' +
  '<kbd class="sl-hidden md:sl-flex" style="display: none" data-astro-cid-a><kbd data-astro-cid-a>Ctrl</kbd><kbd data-astro-cid-a>K</kbd></kbd></button>' +
  '<dialog aria-label="Search"></dialog></site-search>';

describe("the search button", () => {
  it("has its own text as its name, and the dialog keeps its name", () => {
    const html = nameSearchButton(BUTTON);
    expect(html).toContain('<button data-open-modal disabled aria-keyshortcuts="Control+K" data-astro-cid-a>');
    expect(html).toContain('<span class="ce-search-word" data-astro-cid-a>Search</span>');
    expect(html).toContain("Ctrl</kbd> <kbd data-astro-cid-a>K");
    expect(html).toContain('<dialog aria-label="Search">');
  });

  it.each([
    ["the fixed name", ' aria-label="Search" aria-keyshortcuts'],
    ["the word", ' aria-hidden="true" data-astro-cid-a>Search'],
    ["the two keys", "</kbd><kbd data-astro-cid-a>K"],
  ])("stops the build when Starlight changes %s", (_, part) => {
    expect(BUTTON).toContain(part);
    expect(() => nameSearchButton(BUTTON.replace(part, ""))).toThrow("The search button of Starlight changed");
  });
});
