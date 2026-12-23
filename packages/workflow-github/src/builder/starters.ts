import { SAMPLE_CATALOG } from "./catalog.ts";
import type { Catalog } from "@mark1russell7/workflow";
import { fromGitHub } from "../index.ts";
import type { WorkflowStarter } from "../starters.ts";

/**
 * A starter that the builder can open: a starter of the gallery, or a starter of a workspace. A starter of a workspace has no task,
 * and its source is the document of a workflow of one of the two modes.
 */
export type OpenStarter = Omit<WorkflowStarter, "task" | "source"> & {
  readonly source: WorkflowStarter["source"] | { readonly kind: "document"; readonly mode: "general" | "github"; readonly doc: unknown };
};

/** The catalog that the general starters call. A host catalog without these procedures marks their steps as problems. */
export const STARTER_CATALOG: Catalog = SAMPLE_CATALOG;

/** This function gives the mode of the builder for a starter. */
export const starterMode = (starter: OpenStarter): "general" | "github" => (starter.source.kind === "document" ? starter.source.mode : starter.source.kind);

/** This function gives the document of a starter, and the problems of its import. */
export function starterDoc(starter: OpenStarter): { readonly doc: unknown; readonly problems: readonly string[] } {
  if (starter.source.kind !== "github") return { doc: structuredClone(starter.source.doc), problems: [] };
  const result = fromGitHub(starter.source.text, { file: `${starter.id}.yml` });
  return { doc: result.ok ? result.doc : undefined, problems: result.issues.map((issue) => issue.message) };
}
