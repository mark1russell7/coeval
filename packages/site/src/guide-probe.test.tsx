// @vitest-environment happy-dom
import { probeScript } from "@mark1russell7/site-pages";
import { act, createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import AttributeDiagram from "./components/AttributeDiagram.tsx";
import ConformanceDiagram from "./components/ConformanceDiagram.tsx";
import ContextDiagram from "./components/ContextDiagram.tsx";
import DirectionDiagram from "./components/DirectionDiagram.tsx";
import EffectsDiagram from "./components/EffectsDiagram.tsx";
import KindDiagram from "./components/KindDiagram.tsx";
import KindGallery from "./components/KindGallery.tsx";
import LadderDiagram from "./components/LadderDiagram.tsx";
import LoopDiagram from "./components/LoopDiagram.tsx";
import MergeDiagram from "./components/MergeDiagram.tsx";
import OrderDiagram from "./components/OrderDiagram.tsx";
import Playground from "./components/Playground.tsx";
import ReplayDiagram from "./components/ReplayDiagram.tsx";
import ScheduleDiagram from "./components/ScheduleDiagram.tsx";
import SwapDiagram from "./components/SwapDiagram.tsx";
import SyntaxKitDiagram from "./components/SyntaxKitDiagram.tsx";
import TaggingDiagram from "./components/TaggingDiagram.tsx";
import VersionsDiagram from "./components/VersionsDiagram.tsx";
import WalkDiagram from "./components/WalkDiagram.tsx";
import WorkflowIsland from "./components/WorkflowIsland.tsx";
import Explorer from "./glyphs/Explorer.tsx";
import { island } from "./glyphs/Island.tsx";
import { ADD } from "./lib/programs.ts";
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

/** Each component that a page starts, with the props that it needs. `glyphs/islands.test.ts` compares the pages with the islands. */
const FIGURES: Readonly<Record<string, ReactElement>> = {
  AttributeDiagram: <AttributeDiagram />,
  ConformanceDiagram: <ConformanceDiagram />,
  ContextDiagram: <ContextDiagram />,
  DirectionDiagram: <DirectionDiagram />,
  EffectsDiagram: <EffectsDiagram />,
  Explorer: <Explorer doc={ADD} label="An addition" />,
  KindDiagram: <KindDiagram />,
  KindGallery: <KindGallery />,
  LadderDiagram: <LadderDiagram />,
  LoopDiagram: <LoopDiagram />,
  MergeDiagram: <MergeDiagram />,
  OrderDiagram: <OrderDiagram />,
  Playground: <Playground />,
  ReplayDiagram: <ReplayDiagram />,
  ScheduleDiagram: <ScheduleDiagram />,
  SwapDiagram: <SwapDiagram />,
  SyntaxKitDiagram: <SyntaxKitDiagram />,
  TaggingDiagram: <TaggingDiagram />,
  VersionsDiagram: <VersionsDiagram />,
  WalkDiagram: <WalkDiagram />,
  WorkflowIsland: <WorkflowIsland />,
};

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
    ];
    const page = render(<i />);
    for (const [figure, name] of cases) {
      page.render(figure);
      expect(failed(await probe()).map((finding) => finding.name)).toEqual([name]);
    }
  });
});
