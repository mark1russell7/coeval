import type { ReactElement } from "react";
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
import { ADD } from "./lib/programs.ts";

/** Each component that a page starts, with the props that it needs. `glyphs/islands.test.ts` compares the pages with the islands. */
export const FIGURES: Readonly<Record<string, ReactElement>> = {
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
