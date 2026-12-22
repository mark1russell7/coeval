import { useMemo, useRef } from "react";
import { STD_CAPS, evaluate, flatten, makeContext, type Json, type TraceNode } from "@mark1russell7/coeval";
import { SITE_MACHINE } from "./Explorer.tsx";
import RefArrows from "./RefArrows.tsx";
import { CardTree } from "./CardTree.tsx";
import { SITE_WORLD, WorldContext } from "./View.tsx";
import { OverlayContext, type Overlay } from "./overlay.ts";
import { links } from "../lib/scope.ts";
import { moveLinks } from "../lib/moves.ts";
import { pathKey } from "../lib/path-key.ts";

const NO_NAMES: Readonly<Record<string, Json>> = {};

/** The props of a picture. */
export interface PictureProps {
  readonly doc: Json;
  readonly names?: Readonly<Record<string, Json>>;
  /** `true` evaluates the document and shows the ports. */
  readonly evaluated?: boolean;
  /** `true` draws an arrow from each reference back to its binding, and an arrow for each move of a path. */
  readonly arrows?: boolean;
  /** The key of the selected path, if a card is selected. */
  readonly selected?: string;
  /** This function selects a card. */
  readonly onSelect?: (path: readonly string[]) => void;
}

/**
 * A picture of a document: its cards, its results when it is evaluated, and the arrows of its references and of their
 * moves. Each diagram that shows a document uses this component, so that each document has one picture on each page.
 */
export default function Picture({ doc, names = NO_NAMES, evaluated = true, arrows = true, selected, onSelect }: PictureProps) {
  const box = useRef<HTMLDivElement>(null);
  const refLinks = useMemo(() => links(SITE_WORLD, doc), [doc]);
  const moves = useMemo(() => (arrows ? moveLinks(doc, names, SITE_MACHINE) : []), [doc, names, arrows]);
  const overlay = useMemo<Overlay>(() => {
    if (!evaluated) return { tick: 0, showRungs: false };
    const run = evaluate(SITE_MACHINE, doc, makeContext(names, STD_CAPS));
    const nodes = new Map<string, TraceNode>();
    for (const node of flatten(run.trace)) if (!nodes.has(pathKey(node.path))) nodes.set(pathKey(node.path), node);
    return { run, nodes, tick: run.time, showRungs: false };
  }, [doc, names, evaluated]);
  const withSelection: Overlay = {
    ...overlay,
    ...(selected === undefined ? {} : { selected }),
    ...(onSelect === undefined ? {} : { onSelect }),
  };
  return (
    // A picture with no card to select has no focus in it. The box then takes the focus, thus the arrow keys scroll it.
    <div className="cv-picture" ref={box} {...(onSelect === undefined ? { role: "region", "aria-label": "The picture of the document", tabIndex: 0 } : {})}>
      <WorldContext.Provider value={SITE_WORLD}>
        <OverlayContext.Provider value={withSelection}>
          <CardTree doc={doc} />
        </OverlayContext.Provider>
      </WorldContext.Provider>
      {arrows && <RefArrows container={box} links={refLinks} moves={moves} version={selected ?? ""} />}
    </div>
  );
}
