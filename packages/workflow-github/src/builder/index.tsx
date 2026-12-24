import { createRoot } from "react-dom/client";
import RunGraphView, { type RunGraphProps } from "./RunGraphView.tsx";
import WorkflowBuilder from "./WorkflowBuilder.tsx";
import css from "./builder.css?inline";
import type { WorkflowBuilderProps } from "./store.ts";

export type { CalledRunFacts, RunGraphProps } from "./RunGraphView.tsx";
export type { StarterBlank } from "../starters.ts";
export { BUILDER_SPANS } from "./store.ts";
export type { BuilderChange, BuilderDecision, BuilderEdit, BuilderProposal, BuilderRunRequest, BuilderRunResult, BuilderSpan, BuilderTracer, BuilderView, SavedMode, SavedStarter, SavedWorkflow, SpanValue, StarterStore, WorkflowBuilderProps, WorkflowStore } from "./store.ts";

/**
 * The style sheet of the builder as text. It has no palette: the host page gives each color in `BUILDER_COLORS`.
 * `mountBuilder` adds it to the page. The file `builder.css` of the package has the same text.
 */
export const BUILDER_CSS: string = css;

/**
 * The colors that the host page gives, as CSS custom properties. The sheet has no value for them.
 * A host with a dark theme gives a light and a dark value for each one.
 */
export const BUILDER_COLORS: readonly string[] = [
  "--color-surface",
  "--color-surface-sunken",
  "--color-ink",
  "--color-ink-secondary",
  "--color-ink-muted",
  "--color-rule",
  "--color-control-border",
  "--color-accent",
  "--ce-names",
  "--ce-run",
  "--ce-derive",
  "--ce-derive-wash",
  "--ce-caps",
  "--ce-focus",
  "--ce-event",
  "--ce-world",
  "--ce-move",
  "--ce-answer-wash",
  "--ce-stop-wash",
];

/**
 * The optional custom properties of the host page. The sheet has a fallback for each one.
 * `--font-mono` is the font of the code. `--sl-nav-height` is the height of a fixed bar at the top of the page.
 */
export const BUILDER_OPTIONAL: readonly string[] = ["--font-mono", "--sl-nav-height"];

/** The options of `mountBuilder`. */
export interface MountOptions {
  /** With `false`, the host links `builder.css` itself, and `mountBuilder` adds no style sheet. The default is `true`. */
  readonly styles?: boolean;
}

/** The answer of `mountBuilder`: a call removes the builder, and `update` gives the builder new props. */
export interface MountedBuilder {
  (): void;
  /** This function gives new props, for example the store of another workspace. The open workflow stays. */
  readonly update: (props: WorkflowBuilderProps) => void;
}

/** The attribute that marks the style element of the builder. One root of a page gets one such element. */
const STYLE_MARK = "data-workflow-builder";

/** This function adds the style sheet of the builder to the root of the element: the document head, or a shadow root. */
function addStyles(element: Element): void {
  const root = element.getRootNode();
  const parent = root instanceof ShadowRoot ? root : element.ownerDocument.head;
  if (parent.querySelector(`style[${STYLE_MARK}]`) !== null) return;
  const style = element.ownerDocument.createElement("style");
  style.setAttribute(STYLE_MARK, "");
  style.textContent = BUILDER_CSS;
  parent.prepend(style);
}

/**
 * This function mounts the workflow builder in an element of a host page. The host gives the store of its workspace.
 * The answer is a function that removes the builder. Its method `update` changes the props and keeps the open workflow.
 * The function adds the style sheet to the page first. The sheet goes before the other sheets, so the sheets of the host win.
 */
export function mountBuilder(element: Element, props: WorkflowBuilderProps = {}, options: MountOptions = {}): MountedBuilder {
  if (options.styles !== false) addStyles(element);
  const root = createRoot(element);
  root.render(<WorkflowBuilder {...props} />);
  const update = (next: WorkflowBuilderProps): void => root.render(<WorkflowBuilder {...next} />);
  return Object.assign(() => root.unmount(), { update });
}

/** The answer of `mountRunGraph`: a call removes the view, and `update` gives the view a longer record. */
export interface MountedRunGraph {
  (): void;
  /** This function gives new props, for example the record after a new entry. The view folds only the new entries. */
  readonly update: (props: RunGraphProps) => void;
}

/**
 * This function mounts the graph of a run in an element of a host page. The host gives the entries of the record. For a
 * live run, the host calls `update` after each append, and the graph changes. For a past run, the slider replays the record.
 */
export function mountRunGraph(element: Element, props: RunGraphProps, options: MountOptions = {}): MountedRunGraph {
  if (options.styles !== false) addStyles(element);
  const root = createRoot(element);
  root.render(<RunGraphView {...props} />);
  const update = (next: RunGraphProps): void => root.render(<RunGraphView {...next} />);
  return Object.assign(() => root.unmount(), { update });
}
