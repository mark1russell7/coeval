import { createRoot } from "react-dom/client";
import WorkflowBuilder, { type WorkflowBuilderProps } from "./components/WorkflowBuilder.tsx";
import "./styles/tokens.css";
import "./styles/diagrams.css";

export type { SavedWorkflow, WorkflowStore } from "./lib/workflow-store.ts";
export type { WorkflowBuilderProps } from "./components/WorkflowBuilder.tsx";

/** The answer of `mountBuilder`: a call removes the builder, and `update` gives the builder new props. */
export interface MountedBuilder {
  (): void;
  /** This function gives new props, for example the store of another workspace. The open workflow stays. */
  readonly update: (props: WorkflowBuilderProps) => void;
}

/**
 * This function mounts the workflow builder in an element of a host page. The host gives the store of its workspace.
 * The answer is a function that removes the builder. Its method `update` changes the props and keeps the open workflow.
 */
export function mountBuilder(element: Element, props: WorkflowBuilderProps = {}): MountedBuilder {
  const root = createRoot(element);
  root.render(<WorkflowBuilder {...props} />);
  const update = (next: WorkflowBuilderProps): void => root.render(<WorkflowBuilder {...next} />);
  return Object.assign(() => root.unmount(), { update });
}
