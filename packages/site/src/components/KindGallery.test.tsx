// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { kindNamed } from "@mark1russell7/coeval";
import { SITE_WORLD } from "../glyphs/View.tsx";
import { render } from "../lib/render.test-support.tsx";
import KindGallery, { EXAMPLES, noExample } from "./KindGallery.tsx";

describe("the gallery of kinds", () => {
  it("shows a document of each kind, or a text that names the kind", () => {
    const page = render(<KindGallery />);
    const names = page.all(".ce-bar button").map((button) => button.textContent ?? "");
    expect(names).toContain("nearest");
    for (const name of names) {
      page.click(page.named(name));
      const text = page.one(".ce-two > div:last-child").textContent ?? "";
      if (EXAMPLES[name] === undefined) expect(text).toContain(`The kind ${name} `);
      else {
        expect(JSON.stringify(EXAMPLES[name]), name).toContain(`"type":"${name}"`);
        expect(text, name).toContain("A document of this kind, evaluated");
      }
    }
  });

  it("shows the width of the nearest panel for the kind nearest", () => {
    const page = render(<KindGallery />);
    page.click(page.named("nearest"));
    expect(page.all('.cv-port[data-ok="false"]')).toHaveLength(0);
    expect(page.all(".cv-port").some((port) => port.textContent?.includes("300"))).toBe(true);
  });

  it("names a kind with no document", () => {
    expect(noExample("kind", kindNamed(SITE_WORLD, "kind"))).toContain("The kind kind has no evaluator");
    expect(noExample("add", kindNamed(SITE_WORLD, "add"))).toBe("The gallery has no document of the kind add.");
    expect(noExample("none", undefined)).toBe("The world has no kind none.");
  });
});
