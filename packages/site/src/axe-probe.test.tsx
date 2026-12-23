// @vitest-environment happy-dom
import axe from "axe-core";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIGURES } from "./figures.test-support.tsx";
import { joinProbes } from "./lib/probes.ts";
import { render } from "./lib/render.test-support.tsx";
import source from "./axe-probe.ts?raw";

type Finding = { readonly name: string; readonly ok: boolean; readonly detail: string };
type Axe = { readonly run: (root: Document) => Promise<unknown> };

const Async = (async () => undefined).constructor as new (...names: readonly string[]) => (...values: readonly unknown[]) => Promise<void>;

/** This function runs the built probe on the test page. The browser of the site check gives it `axe` from the text of the package. */
async function probe(rules: Axe = axe): Promise<readonly Finding[]> {
  const found: Finding[] = [];
  const check = (name: string, ok: unknown, detail: unknown): boolean => {
    found.push({ name, ok: Boolean(ok), detail: String(detail) });
    return Boolean(ok);
  };
  const run = new Async("check", "wait", "axe", joinProbes("", [source]));
  await act(() => run(check, () => Promise.resolve(), rules));
  return found;
}

/** The faults of the page. The rules that need a layout stop in this DOM, and `each rule runs to its end` tells their names. */
const faults = (found: readonly Finding[]): readonly string[] => found.filter((finding) => !finding.ok && !finding.name.endsWith("runs to its end")).map((finding) => `${finding.name}: ${finding.detail}`);

beforeEach(() => {
  document.title = "A page";
  document.documentElement.lang = "en";
});
afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
});

describe("the accessibility probe", () => {
  it.each(Object.keys(FIGURES))("finds no fault in %s", async (name) => {
    render(createElement("main", null, <h1>A page</h1>, <h2>A section</h2>, FIGURES[name]));
    expect(faults(await probe())).toEqual([]);
  });

  it("finds a fault in each theme, with its place", async () => {
    render(
      <main>
        <h1>A page</h1>
        <button type="button" className="bad" />
      </main>,
    );
    const found = faults(await probe());
    expect(found.map((line) => line.split(" ", 3).join(" "))).toEqual(["accessibility, light: button-name:", "accessibility, light: the", "accessibility, dark: button-name:", "accessibility, dark: the"]);
    expect(found[0]).toContain('button <button type="button" class="bad"></button>');
  });

  it("runs in the two themes with no transition, and it gives the theme back", async () => {
    render(<main />);
    document.documentElement.setAttribute("data-theme", "dark");
    const styles = document.querySelectorAll("style").length;
    const seen: unknown[] = [];
    await probe({
      run: () => {
        seen.push([document.documentElement.getAttribute("data-theme"), document.querySelectorAll("style").length - styles]);
        return Promise.resolve({ violations: [], passes: [], incomplete: [] });
      },
    });
    expect(seen).toEqual([["light", 1], ["dark", 1]]);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.querySelectorAll("style")).toHaveLength(styles);
  });

  it("fails when a rule does not run, thus the contrast cannot go out of the check", async () => {
    render(<main><h1>A page</h1></main>);
    const lost = (found: readonly Finding[]): readonly string[] => found.filter((finding) => !finding.ok).map((finding) => finding.detail);
    expect(lost(await probe({ run: () => Promise.resolve({ violations: [], passes: [{ id: "document-title" }, { id: "html-has-lang" }], incomplete: [] }) }))).toEqual(["color-contrast", "color-contrast"]);
    const stopped = { id: "color-contrast", nodes: [{ any: [], all: [], none: [{ id: "error-occurred", message: "" }] }] };
    expect(lost(await probe({ run: () => Promise.resolve({ violations: [], passes: [{ id: "document-title" }, { id: "html-has-lang" }], incomplete: [stopped] }) }))).toEqual(["color-contrast", "color-contrast"]);
  });
});

describe("a built probe", () => {
  it("has each part in a block, thus two parts can have one name", async () => {
    const seen: unknown[] = [];
    await new Async("seen", joinProbes("const first = 0;", ["const a: number = 1; seen.push(a);\n\nexport {};\n", "const a = 2; seen.push(a);"]))(seen);
    expect(seen).toEqual([1, 2]);
  });

  it("has no import", () => {
    expect(() => joinProbes("", ['import { a } from "./a.ts";\na();'])).toThrow("no import at run time");
  });
});
