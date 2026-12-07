import { OPERATIONS, type OperationId, type OperationSpec } from "@mark1russell7/workflow";
import { moveToEnv } from "./inject.ts";

/**
 * The operations of a GitHub workflow: the operations of the core, and the fix of a script injection. The builder
 * changes a document only through these operations.
 */
export const GITHUB_OPERATIONS: Readonly<Record<OperationId | "moveToEnv", OperationSpec>> = {
  ...OPERATIONS,
  moveToEnv: {
    summary: "This operation moves each expression of a script to the env of its step, and the script reads the variables.",
    input: { type: "object", properties: { at: { type: "array", items: { type: ["string", "integer"] } } }, required: ["at"], additionalProperties: false },
    apply: (doc, input) => {
      const at = input["at"];
      if (!Array.isArray(at) || !at.every((key) => typeof key === "string" || typeof key === "number")) return { ok: false, why: "The field at is not a JSON path into the document." };
      return moveToEnv(doc, at as (string | number)[]);
    },
  },
};
