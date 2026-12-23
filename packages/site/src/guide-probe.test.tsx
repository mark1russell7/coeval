// @vitest-environment happy-dom
import { probeScript } from "@mark1russell7/site-pages";
import { act, createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { FIGURES } from "./figures.test-support.tsx";
import { island } from "./glyphs/Island.tsx";
import { render } from "./lib/render.test-support.tsx";
import source from "./guide-probe.ts?raw";

type Finding = { readonly name: string; readonly ok: boolean; readonly detail: string };

const Async = (async () => undefined).constructor as new (...names: readonly string[]) => (...values: readonly unknown[]) => Promise<void>;

/** This function runs the probe on the test page, and it gives each check. */
async function probe(): Promise<readonly Finding[]> {
  const found: Finding[] = [];
  const check = (name: string, ok: unknown, detail: unknown): boolean => {
    found.push({ name, ok: Boolean(ok), detail: String(detail) });
    return Boolean(ok);
  };
  const run = new Async("check", "until", "wait", "$$", probeScript(source));
  await act(() => run(check, async (fn: () => unknown) => fn(), () => Promise.resolve(), (selector: string) => [...document.querySelectorAll(selector)]));
  return found;
}

const failed = (found: readonly Finding[]): readonly Finding[] => found.filter((finding) => !finding.ok);

describe("the probe of the guide", () => {
  it.each(Object.keys(FIGURES))("starts %s and selects each of its buttons", async (name) => {
    render(createElement("astro-island", null, FIGURES[name]));
    const found = await probe();
    expect(failed(found)).toEqual([]);
    expect(found).toHaveLength(6);
  });

  it("changes each figure that has a button", async () => {
    for (const [name, figure] of Object.entries(FIGURES)) {
      const page = render(createElement("astro-island", null, figure));
      const before = page.box.innerHTML;
      const buttons = page.all("button").filter((button) => !(button as HTMLButtonElement).disabled);
      let changed = buttons.length === 0;
      for (const button of buttons) {
        page.click(button);
        changed ||= page.box.innerHTML !== before;
      }
      expect({ name, changed }).toEqual({ name, changed: true });
    }
  });

  it("fails on a figure that does not start, stops, forgets a value or has a control with no name", async () => {
    const Broken = island(function Broken({ on = false }: { readonly on?: boolean }) {
      if (on) throw new Error("The figure is bad.");
      return <figure aria-label="Broken">It is {String(undefined)}.</figure>;
    });
    const cases: readonly (readonly [ReactElement, string])[] = [
      [createElement("astro-island", { ssr: "" }, <figure aria-label="A" />), "A: it starts"],
      [createElement("astro-island", null, <Broken />), "Broken: each of its buttons works"],
      [createElement("astro-island", null, <figure aria-label="B"><button type="button" /></figure>), "B: each control has a name"],
      [createElement("astro-island", null, <figure aria-label="C"><button type="button">x<span tabIndex={0} /></button></figure>), "C: no control is in a button"],
      [createElement("astro-island", null, <figure aria-label="D"><div role="treeitem" aria-selected={false}><div role="group">a part</div></div></figure>), "D: each control has a name"],
    ];
    const page = render(<i />);
    for (const [figure, name] of cases) {
      page.render(figure);
      expect(failed(await probe()).map((finding) => finding.name)).toEqual([name]);
    }
  });
});
