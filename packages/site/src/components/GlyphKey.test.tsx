// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { GUIDE } from "../lib/guide.ts";
import { render } from "../lib/render.test-support.tsx";
import { TOKENS } from "../lib/tokens.ts";
import GlyphKey, { ENTRIES } from "./GlyphKey.tsx";

describe("the glyph key", () => {
  it("shows the glyphs of each page up to this page in the order of the sidebar", () => {
    let before = 0;
    for (const page of GUIDE) {
      const own = ENTRIES.filter((entry) => entry.page === page).length;
      const box = render(<GlyphKey page={page} />);
      const shown = box.all(".cv-key-item");
      expect({ page, shown: shown.length }).toEqual({ page, shown: before + own });
      expect(box.all('.cv-key-item[data-new="true"]')).toHaveLength(own);
      expect(box.one("summary").textContent).toBe(`The glyphs so far: ${String(before + own)}${own > 0 ? `, ${String(own)} new on this page` : ""}`);
      before += own;
    }
    expect(before).toBe(ENTRIES.length);
  });

  it("shows no new glyph on the pages context and derive-and-run, and the glyphs of the paths on the second", () => {
    expect(render(<GlyphKey page="context" />).all('[data-new="true"]')).toHaveLength(0);
    const last = render(<GlyphKey page="derive-and-run" />);
    expect(last.all('[data-new="true"]')).toHaveLength(0);
    expect(last.box.textContent).toContain("A computed step");
    expect(last.box.textContent).toContain("An orange solid arrow");
  });

  it("has a table with one meaning for each color", () => {
    const rows = render(<GlyphKey page="documents" />).all("tr[data-token]");
    expect(rows.map((row) => row.getAttribute("data-token"))).toEqual(TOKENS.map((entry) => entry.token));
  });
});
