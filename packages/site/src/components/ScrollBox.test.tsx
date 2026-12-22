// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { render } from "../lib/render.test-support.tsx";
import ScrollBox from "./ScrollBox.tsx";

const sources = import.meta.glob<string>("../**/*.tsx", { query: "?raw", import: "default", eager: true });

/** This function gives the lines that make a box with a scroll and do not let the keyboard in. */
const traps = (text: string): readonly string[] =>
  text.split("\n").filter((line) => /overflowX: "(auto|scroll)"|[" ](scroll-cue|ce-scroll)[" ]/.test(line) && !line.includes("tabIndex={0}"));

describe("the box that scrolls", () => {
  it("takes the focus and has a name", () => {
    const box = render(<ScrollBox label="The table">x</ScrollBox>).one('[role="region"]');
    expect(box.getAttribute("aria-label")).toBe("The table");
    expect(box.tabIndex).toBe(0);
  });

  it("is the only box of the components that scrolls sideways", () => {
    const found = Object.entries(sources).flatMap(([file, text]) =>
      /ScrollBox(\.test)?\.tsx$/.test(file) ? [] : traps(text).map((line) => `${file}: ${line.trim()}`),
    );
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    expect(found).toEqual([]);
    expect(traps('<div style={{ overflowX: "auto" }}>')).toHaveLength(1);
  });
});
