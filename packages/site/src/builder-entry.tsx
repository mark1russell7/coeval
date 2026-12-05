import { createRoot } from "react-dom/client";
import WorkflowBuilder, { type WorkflowBuilderProps } from "./components/WorkflowBuilder.tsx";
import "./styles/tokens.css";
import "./styles/diagrams.css";

export type { SavedWorkflow, WorkflowStore } from "./lib/workflow-store.ts";
export type { WorkflowBuilderProps } from "./components/WorkflowBuilder.tsx";

/**
 * This function mounts the workflow builder in an element of a host page. The host gives the store of its workspace.
 * The answer is a function that removes the builder.
 */
export function mountBuilder(element: Element, props: WorkflowBuilderProps = {}): () => void {
  const root = createRoot(element);
  root.render(<WorkflowBuilder {...props} />);
  return () => root.unmount();
}
