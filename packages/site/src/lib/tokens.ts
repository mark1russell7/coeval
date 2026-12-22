/** The shape of the sample of a token in the glyph key. */
export type Mark = "solid" | "ring" | "outline" | "dashed" | "edge" | "pill" | "line-solid" | "line-dotted" | "line-dashed";

/** One color token of the diagrams, with its one meaning. */
export interface Token {
  /** The name of the custom property in `diagrams.css`. */
  readonly token: `--ce-${string}`;
  readonly mark: Mark;
  /** The color and the shape or the label that goes with it. */
  readonly look: string;
  readonly meaning: string;
}

/**
 * The color tokens of the diagrams. Each token has one meaning, and a shape or a label always goes with the color.
 * The glyph key shows this list as a table. A test compares the list with `diagrams.css`, thus no token is without
 * a meaning.
 */
export const TOKENS: readonly Token[] = [
  { token: "--ce-answer", mark: "solid", look: "Ink, a solid border", meaning: "The answer: a result, or the rung that answers" },
  { token: "--ce-current", mark: "ring", look: "Lime, a double ring or a bar", meaning: "The current step. A dashed lime border is a card that waits for this step" },
  { token: "--ce-selected", mark: "outline", look: "Gray, a dashed outline around the item", meaning: "The item that you selected" },
  { token: "--ce-reached", mark: "dashed", look: "Slate, a dashed border", meaning: "The node that a path reaches" },
  { token: "--ce-move", mark: "line-solid", look: "Slate, a solid arrow with a step", meaning: "One move of a path" },
  { token: "--ce-stop", mark: "solid", look: "Red, with a code", meaning: "An error value, or a rule that is broken" },
  { token: "--ce-derive", mark: "edge", look: "Cyan, with a label", meaning: "The derive side: pure, with no effect" },
  { token: "--ce-run", mark: "edge", look: "Magenta, a thick left edge", meaning: "The run side: effects" },
  { token: "--ce-names", mark: "pill", look: "Blue, a tag or a dashed arrow", meaning: "The part names of a context, and a reference to a name" },
  { token: "--ce-focus", mark: "pill", look: "Green, with the label focus or self", meaning: "The part focus of a context" },
  { token: "--ce-world", mark: "pill", look: "Gold, with the label world", meaning: "The part world of a context" },
  { token: "--ce-event", mark: "pill", look: "Rose, with the label event", meaning: "The part event of a context" },
  { token: "--ce-caps", mark: "pill", look: "Violet, with the label of a capability", meaning: "The part caps of a context: the capabilities" },
  { token: "--ce-flow-down", mark: "line-solid", look: "Orange, a solid arrow", meaning: "Data that goes down a tree" },
  { token: "--ce-flow-up", mark: "line-dotted", look: "Teal, a dotted arrow", meaning: "Data that goes up a tree" },
  { token: "--ce-flow-side", mark: "line-dashed", look: "Fuchsia, a dashed arrow", meaning: "Data that goes to another branch" },
];
