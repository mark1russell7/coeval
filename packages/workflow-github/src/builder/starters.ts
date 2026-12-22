import { SAMPLE_CATALOG } from "./catalog.ts";
import type { Catalog } from "@mark1russell7/workflow";
import { fromGitHub } from "../index.ts";
import type { WorkflowStarter } from "../starters.ts";

/** The catalog that the general starters call. A host catalog without these procedures marks their steps as problems. */
export const STARTER_CATALOG: Catalog = SAMPLE_CATALOG;

/** This function gives the mode of the builder for a starter. */
export const starterMode = (starter: WorkflowStarter): "general" | "github" => starter.source.kind;

/** This function gives the document of a starter, and the problems of its import. */
export function starterDoc(starter: WorkflowStarter): { readonly doc: unknown; readonly problems: readonly string[] } {
  if (starter.source.kind === "general") return { doc: structuredClone(starter.source.doc), problems: [] };
  const result = fromGitHub(starter.source.text, { file: `${starter.id}.yml` });
  return { doc: result.ok ? result.doc : undefined, problems: result.issues.map((issue) => issue.message) };
}
