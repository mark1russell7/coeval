import type { CSSProperties, ReactNode } from "react";
import { STD_CAPS, typed, type Json } from "@mark1russell7/coeval";
import Evaluated from "../glyphs/Evaluated.tsx";
import ValueGlyph from "../glyphs/Value.tsx";
import { View } from "../glyphs/View.tsx";
import { SealedPart } from "../glyphs/Panels.tsx";
import { Port } from "../glyphs/Card.tsx";
import { FlowKey } from "./TreeSvg.tsx";
import { GUIDE, type GuidePage } from "../lib/guide.ts";
import { TOKENS } from "../lib/tokens.ts";
import ScrollBox from "./ScrollBox.tsx";

interface Entry {
  readonly id: string;
  readonly page: GuidePage;
  readonly title: string;
  readonly glyph: () => ReactNode;
}

/** The glyph of an arrow of a picture: a dashed arrow back to a binding, or a solid arrow for a move with its step. */
function ArrowGlyph({ move }: { readonly move: boolean }) {
  const color = move ? "var(--ce-move)" : "var(--ce-names)";
  return (
    <svg className="cv-key-arrow" width="64" height="22" viewBox="0 0 64 22" aria-hidden="true">
      <path d="M4 15 L56 15" className={move ? "cv-arrow-move" : "cv-arrow-ref"} />
      <path d="M54 11 L62 15 L54 19 Z" style={{ fill: color }} />
      {move && (
        <text x="30" y="10" className="cv-arrow-step">
          parent
        </text>
      )}
    </svg>
  );
}

/** The glyphs of the key, each with the page that introduces it. */
export const ENTRIES: readonly Entry[] = [
  { id: "value", page: "documents", title: "Data: a value without a type", glyph: () => <ValueGlyph value={42} size="large" /> },
  { id: "card", page: "documents", title: "A document: the tab is its type", glyph: () => <View doc={typed("number", 42)} /> },
  {
    id: "declared",
    page: "documents",
    title: "A dashed tab: the container declares the type",
    glyph: () => <View doc={42} declaredType="number" />,
  },
  {
    id: "nested",
    page: "documents",
    title: "Parts: a card inside a card",
    glyph: () => <View doc={typed("add", [1, 2])} />,
  },
  { id: "kind", page: "kinds", title: "A kind: a document of type kind", glyph: () => <span className="cv-key-mini">kind</span> },
  { id: "rung", page: "ladder", title: "A rung: own, kind or default", glyph: () => <span className="cv-key-rungs"><span>O</span><span>K</span><span>D</span></span> },
  { id: "port", page: "evaluation", title: "A port: the result of a document", glyph: () => <Port result={{ ok: true, value: 3 }} /> },
  { id: "sealed", page: "evaluation", title: "A sealed part: an evaluator cannot read it", glyph: () => <SealedPart partKey="0" /> },
  {
    id: "error",
    page: "evaluation",
    title: "An error value, in a red port",
    glyph: () => <Port result={{ ok: false, error: { code: "#NAME?", reason: "The context has no name price." } }} />,
  },
  { id: "name", page: "names", title: "A name tag: a binding for later steps", glyph: () => <View doc={typed("number", 3, { name: "a" })} /> },
  { id: "ref", page: "names", title: "A reference: a path from a root of the context", glyph: () => <View doc={typed("ref", ["names", "a"])} /> },
  { id: "ref-arrow", page: "names", title: "A dashed blue arrow: from a reference back to the card that gives its name", glyph: () => <ArrowGlyph move={false} /> },
  {
    id: "skipped",
    page: "choices",
    title: "Not evaluated: a part that its parent did not need",
    glyph: () => (
      <Evaluated doc={typed("if", { test: typed("bool", true), then: typed("text", "yes"), else: typed("text", "no") })} />
    ),
  },
  {
    id: "run",
    page: "effects",
    title: "The run side: a magenta edge, and an effect",
    glyph: () => <Evaluated doc={typed("log", ["hi"]) as Json} caps={STD_CAPS} />,
  },
  {
    id: "ticket",
    page: "effects",
    title: "An effect: a numbered ticket in the world",
    glyph: () => (
      <span className="cv-ticket">
        <span className="cv-ticket-number">1</span>
        <span className="cv-ticket-kind">log</span>
        <ValueGlyph value="hi" />
      </span>
    ),
  },
  { id: "cap", page: "effects", title: "A capability: an effect that a term can cause", glyph: () => <span className="cv-cap-chip">log</span> },
  {
    id: "roots",
    page: "paths",
    title: "The five roots of a context: each path starts at one",
    glyph: () => (
      <span className="cv-roots">
        <span className="cv-root" data-part="focus" data-lit="true">
          self
        </span>
        <span className="cv-root" data-part="names" data-lit="true">
          names
        </span>
      </span>
    ),
  },
  {
    id: "step",
    page: "paths",
    title: "A computed step: a document with its own kind",
    glyph: () => <View doc={typed("ref", ["self", typed("nearest", { type: "panel" }), "width"])} />,
  },
  { id: "move-arrow", page: "paths", title: "A solid slate arrow: one move of a path, with the text of its step", glyph: () => <ArrowGlyph move /> },
  {
    id: "collapse",
    page: "paths",
    title: "A dashed rung: the walk follows a reference to its target (collapse)",
    glyph: () => (
      <span className="cv-hop-by" data-by="collapse">
        collapse
      </span>
    ),
  },
  { id: "flow-down", page: "direction", title: "An orange solid arrow: data and the box go down a tree", glyph: () => <FlowKey flow="down" /> },
  { id: "flow-up", page: "direction", title: "A teal dotted arrow: a size or an event goes up a tree", glyph: () => <FlowKey flow="up" /> },
  { id: "flow-side", page: "direction", title: "A fuchsia dashed arrow: a reference goes sideways, to another branch", glyph: () => <FlowKey flow="side" /> },
];

/** The props of the glyph key. */
export interface GlyphKeyProps {
  /** The page of the guide. The key shows each glyph that this page or a page before it in the sidebar introduces. */
  readonly page: GuidePage;
}

/**
 * The key of the visual grammar. Each page of the guide adds glyphs. The key shows each glyph that the guide has
 * introduced, and it marks the glyphs that are new on this page. Each glyph is drawn by the same code as the
 * pictures. A table gives the meaning of each color.
 */
export default function GlyphKey({ page }: GlyphKeyProps) {
  const place = GUIDE.indexOf(page);
  const shown = ENTRIES.filter((entry) => GUIDE.indexOf(entry.page) <= place);
  const fresh = shown.filter((entry) => entry.page === page).length;
  return (
    <details className="cv-key not-content" open={place <= GUIDE.indexOf("kinds")}>
      <summary>
        The glyphs so far: {shown.length}
        {fresh > 0 && <span className="cv-key-new-count">, {fresh} new on this page</span>}
      </summary>
      <ul className="cv-key-list">
        {shown.map((entry) => (
          <li key={entry.id} className="cv-key-item" data-new={entry.page === page}>
            <span className="cv-key-glyph">{entry.glyph()}</span>
            <span className="cv-key-title">
              {entry.title}
              {entry.page === page && <span className="cv-key-badge">new</span>}
            </span>
          </li>
        ))}
      </ul>
      <p className="cv-key-table-title">Each color has one meaning</p>
      <ScrollBox label="The colors and their meanings" className="cv-key-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Mark</th>
              <th scope="col">Color and shape</th>
              <th scope="col">Meaning</th>
            </tr>
          </thead>
          <tbody>
            {TOKENS.map((entry) => (
              <tr key={entry.token} data-token={entry.token}>
                <td>
                  <span className="cv-mark" data-mark={entry.mark} style={{ "--mark": `var(${entry.token})` } as CSSProperties} aria-hidden="true" />
                </td>
                <th scope="row">{entry.look}</th>
                <td>{entry.meaning}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollBox>
    </details>
  );
}
