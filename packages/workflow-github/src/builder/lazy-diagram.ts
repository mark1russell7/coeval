import { isRecord } from "@mark1russell7/coeval";
import { type Catalog, getIn, type WorkflowIssue } from "@mark1russell7/workflow";
import { useEffect, useMemo, useState } from "react";
import type { CallStep, JobDiagram } from "./diagram.ts";

/** The module of the diagram. It holds `ireko` and `highways`. */
export type DiagramModule = typeof import("./diagram.ts");

let loading: Promise<DiagramModule> | undefined;
let loaded: DiagramModule | undefined;

/** This function imports the module of the diagram one time. A failed import starts again at the next call. */
export function loadDiagram(): Promise<DiagramModule> {
  loading ??= import("./diagram.ts").then(
    (module) => (loaded = module),
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/** This function tells if a workflow has a job. */
export function hasJobs(doc: unknown): boolean {
  const jobs = getIn(doc, ["value", "jobs"]);
  return isRecord(jobs) && Object.keys(jobs).length > 0;
}

/** The diagram of a workflow with no job. */
export const NO_JOBS: JobDiagram = { boxes: [], routes: [], width: 0, height: 0 };

/** The state of the diagram: the module loads, the import failed, or the diagram and its module are ready. */
export type DiagramState =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly retry: () => void }
  | { readonly state: "ready"; readonly diagram: JobDiagram; readonly module: DiagramModule | undefined };

/**
 * This hook gives the diagram of the jobs. A workflow with no job gives an empty diagram, and the page imports no
 * module. At the first workflow with a job, the hook imports the module of the diagram.
 *
 * @param doc - The workflow document.
 * @param issues - The problems of the check, to count the errors of each job.
 * @param side - `right` for a flow from left to right, `bottom` for a flow from top to bottom.
 * @param values - The catalog of procedures, for a diagram with the outputs and the routes of their values.
 * @param calls - The steps that called a workflow, for the diagram of a run. A new list starts a new layout.
 * @returns The state of the diagram.
 */
export function useJobDiagram(doc: unknown, issues: readonly WorkflowIssue[], side: "right" | "bottom", values?: Catalog, calls?: readonly CallStep[]): DiagramState {
  const jobs = hasJobs(doc);
  const [module, setModule] = useState<DiagramModule | undefined>(loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!jobs || module !== undefined || failed) return;
    let live = true;
    loadDiagram().then(
      (found) => live && setModule(found),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [jobs, module, failed]);
  return useMemo((): DiagramState => {
    if (!jobs) return { state: "ready", diagram: NO_JOBS, module };
    if (module !== undefined) return { state: "ready", diagram: module.jobDiagram(doc, issues, side, values, calls), module };
    if (failed) return { state: "failed", retry: () => setFailed(false) };
    return { state: "loading" };
  }, [jobs, module, failed, doc, issues, side, values, calls]);
}
