import { useEffect, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import type { Json } from "@mark1russell7/coeval";
import { useOverlay } from "./overlay.ts";
import { View } from "./View.tsx";

const ITEM = '[role="treeitem"]';

/** The server has no layout, and React warns there. The effect does its work only in a browser. */
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The cards of a tree in the order of the document. */
function cardsOf(tree: HTMLElement): readonly HTMLElement[] {
  return [...tree.querySelectorAll<HTMLElement>(ITEM)];
}

/** This function gives the card that a key moves to, or `undefined` when the key does not move the focus. */
function target(tree: HTMLElement, from: HTMLElement, key: string): HTMLElement | undefined {
  const cards = cardsOf(tree);
  const at = cards.indexOf(from);
  switch (key) {
    case "ArrowDown":
      return cards[at + 1];
    case "ArrowUp":
      return cards[at - 1];
    case "ArrowRight":
      return from.querySelector<HTMLElement>(ITEM) ?? undefined;
    case "ArrowLeft":
      return from.parentElement?.closest<HTMLElement>(ITEM) ?? undefined;
    case "Home":
      return cards[0];
    case "End":
      return cards.at(-1);
    default:
      return undefined;
  }
}

const KEYS = new Set(["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"]);

/** The props of a tree of cards. */
export interface CardTreeProps {
  readonly doc: Json;
  /** The name of the tree for a reader who does not see it. */
  readonly label?: string;
}

/**
 * The cards of a document that a reader can select, as a tree. One card at a time takes the tab key. The arrow keys, Home
 * and End move the focus. Down and up go through each card, right goes to the first part, and left goes to the parent.
 * Enter and Space select a card. A picture without a selection has no tree and no focus.
 */
export function CardTree({ doc, label = "The cards of the document" }: CardTreeProps) {
  const { onSelect, selected } = useOverlay();
  const tree = useRef<HTMLDivElement>(null);
  // The key of the path of the card that takes the tab key.
  const stop = useRef<string | undefined>(undefined);

  useBrowserLayoutEffect(() => {
    stop.current = selected;
  }, [selected]);

  // A change of the document can remove the card with the tab key. The first card then gets it.
  useBrowserLayoutEffect(() => {
    if (tree.current !== null) setStop(tree.current, stop.current);
  });

  if (onSelect === undefined) return <View doc={doc} />;

  const onFocus = (event: FocusEvent<HTMLElement>): void => {
    if (!event.target.matches(ITEM)) return;
    stop.current = event.target.dataset["path"];
    setStop(event.currentTarget, stop.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const from = event.target as HTMLElement;
    if (!KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !from.matches(ITEM)) return;
    event.preventDefault();
    target(event.currentTarget, from, event.key)?.focus();
  };

  return (
    <div ref={tree} role="tree" aria-label={label} onFocus={onFocus} onKeyDown={onKeyDown}>
      <View doc={doc} />
    </div>
  );
}

/** This function gives the tab key to the card with a path, or to the first card when the tree has no such card. */
function setStop(tree: HTMLElement, key: string | undefined): void {
  const cards = cardsOf(tree);
  const stop = cards.find((card) => card.dataset["path"] === key) ?? cards[0];
  for (const card of cards) card.tabIndex = card === stop ? 0 : -1;
}
