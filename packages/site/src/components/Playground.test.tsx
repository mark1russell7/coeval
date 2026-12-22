// @vitest-environment happy-dom
import { STD_CAPS, type Json } from "@mark1russell7/coeval";
import { act } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { linkHash } from "../lib/link.ts";
import { CHOICE } from "../lib/programs.ts";
import { render, type Page } from "../lib/render.test-support.tsx";
import Playground from "./Playground.tsx";

const result = (page: Page): string => page.one(".cv-final .cv-port").textContent ?? "";
/** This function changes the hash, as a second link in the same tab does. */
const open = (hash: string): void =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new Event("hashchange"));
  });

describe("the playground and its links", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/playground/");
  });

  it("opens a figure with its names, and an input changes a name", () => {
    window.location.hash = linkHash({ doc: CHOICE, names: { size: 12 }, caps: STD_CAPS });
    const page = render(<Playground />);
    expect(result(page)).toContain("big");
    const size = page.one('[aria-label="The value of the name size, as JSON"]');
    page.write(size, "4");
    expect(result(page)).toContain("small");
    // A text that is not JSON keeps the last value.
    page.write(size, "4x");
    expect(result(page)).toContain("small");
    expect(size.getAttribute("aria-invalid")).toBe("true");
  });

  it("follows a second link in the same tab, and it takes the capabilities of the link", () => {
    const page = render(<Playground />);
    open(linkHash({ doc: { type: "log", value: ["a"] } as Json, names: {}, caps: [] }));
    expect(result(page)).toContain("#CAP!");
    page.click(page.one('.cv-caps-edit input[type="checkbox"]'));
    expect(result(page)).not.toContain("#CAP!");
  });

  it("adds a name and removes it", () => {
    const page = render(<Playground />);
    open(linkHash({ doc: { type: "ref", value: ["names", "price"] } as Json, names: {}, caps: STD_CAPS }));
    expect(result(page)).toContain("#NAME?");
    page.write(page.one('.cv-names-edit input[placeholder="size"]'), "price");
    page.click(page.named("Add the name"));
    expect(result(page)).not.toContain("#NAME?");
    page.click(page.one('[aria-label="Remove the name price"]'));
    expect(result(page)).toContain("#NAME?");
  });

  it("tells why it refuses a link, and it keeps its document", () => {
    const page = render(<Playground />);
    const before = result(page);
    open(`doc=${"[".repeat(20_000)}${"]".repeat(20_000)}`);
    expect(page.one(".cv-refused").textContent).toContain("The JSON is more than 100 levels deep.");
    expect(result(page)).toBe(before);
    page.click(page.named("Close the message"));
    expect(page.all(".cv-refused")).toEqual([]);
    expect(window.location.hash).toBe("");
  });

  it("draws a document that is almost as deep as the limit", () => {
    const page = render(<Playground />);
    let doc: Json = { type: "number", value: 1 };
    // Each card takes two levels: its envelope and its list.
    for (let card = 0; card < 48; card += 1) doc = { type: "add", value: [doc, 1] };
    open(linkHash({ doc, names: {}, caps: STD_CAPS }));
    expect(result(page)).toBe("=49");
  });

  it("draws each JSON value that a link can carry, or it shows a message", () => {
    const page = render(<Playground />);
    for (const doc of [null, 4, "a", [], {}, [1, { a: null }], { type: "add" }, { type: 4, value: 1 }, { type: [], value: [] }, { type: "ref", value: "names" }, { type: "add", value: { x: 1 } }, { type: "panel", value: [1] }] as Json[]) {
      open(linkHash({ doc, names: { constructor: 1 }, caps: STD_CAPS }));
      expect(page.all(".cv-playground, .cv-stopped"), JSON.stringify(doc)).toHaveLength(1);
      expect(page.all(".cv-stopped").map((item) => `${JSON.stringify(doc)}: ${item.textContent}`)).toEqual([]);
    }
  });
});
