import { isRecord } from "@mark1russell7/coeval";

type Rec = Readonly<Record<string, unknown>>;

/** A JSON Schema of an object: the input or the output of a procedure. */
export interface ObjectSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, Rec>>;
  readonly required?: readonly string[];
  readonly additionalProperties: boolean;
}

/**
 * The description of the procedure of a workflow. A host registers it, and a call of the procedure starts a run of the
 * workflow with the inputs of the call. The run gives the outputs of the workflow.
 */
export interface WorkflowProcedure {
  /** The path of the procedure: the prefix, the workspace and the id of the workflow. A new name keeps the path. */
  readonly path: readonly string[];
  /** The name of the workflow, for a person. */
  readonly name: string;
  readonly summary?: string;
  /** The workspace of the workflow. A host refuses a call from another workspace. */
  readonly workspace: string;
  /** The input schema, from the field `inputs` of the workflow. */
  readonly input: ObjectSchema;
  /** The output schema, from the field `outputs` of the workflow. An output is a term, so each output takes each value. */
  readonly output: ObjectSchema;
}

/** The options of `procedureOfWorkflow`. */
export interface WorkflowProcedureOptions {
  /** The id of the workflow in its store. The path uses the id, not the name. */
  readonly id: string;
  /** The first segments of the path. The default is `["workflow"]`. */
  readonly prefix?: readonly string[];
}

/** The result of `procedureOfWorkflow`: the procedure, or the problems of the document. */
export type WorkflowProcedureResult = { readonly ok: true; readonly procedure: WorkflowProcedure } | { readonly ok: false; readonly problems: readonly string[] };

/** A segment of a procedure path: letters, digits, `_` and `-`, with a letter or a digit first. */
const SEGMENT = /^[A-Za-z0-9][\w-]{0,127}$/;

/** This function gives the JSON Schema of one input declaration of a workflow. */
function inputSchema(declaration: unknown): Rec {
  const d: Rec = isRecord(declaration) ? declaration : {};
  const about = typeof d["description"] === "string" ? { description: d["description"] } : {};
  const fallback = d["default"] === undefined ? {} : { default: d["default"] };
  switch (d["type"]) {
    case "string":
    case "environment":
      return { type: "string", ...about, ...fallback };
    case "number":
      return { type: "number", ...about, ...fallback };
    case "boolean":
      return { type: "boolean", ...about, ...fallback };
    case "choice":
      return { enum: Array.isArray(d["options"]) ? d["options"].filter((o) => ["string", "number", "boolean"].includes(typeof o)) : [], ...about, ...fallback };
    default:
      return { ...about, ...fallback };
  }
}

/** This function gives the fields of a record or of a `record` envelope. */
const fieldsOf = (value: unknown): Rec => {
  const inner = isRecord(value) && value["type"] === "record" && isRecord(value["value"]) ? value["value"] : value;
  return isRecord(inner) ? inner : {};
};

/**
 * This function gives the path of the procedure of a workflow: the prefix, the workspace and the id. It does not check the
 * segments. A document with no workspace gives an empty segment.
 */
export function pathOfWorkflow(doc: unknown, options: WorkflowProcedureOptions): readonly string[] {
  const value: Rec = isRecord(doc) && doc["type"] === "workflow" && isRecord(doc["value"]) ? doc["value"] : {};
  return [...(options.prefix ?? ["workflow"]), typeof value["workspace"] === "string" ? value["workspace"] : "", options.id];
}

/**
 * This function gives the procedure of a workflow document: its path, its workspace, and its input and output schemas. Each
 * workflow is a procedure. Its triggers only start it. An input with `required: true` and no default is a necessary field.
 */
export function procedureOfWorkflow(doc: unknown, options: WorkflowProcedureOptions): WorkflowProcedureResult {
  const value: Rec = isRecord(doc) && doc["type"] === "workflow" && isRecord(doc["value"]) ? doc["value"] : {};
  const workspace = typeof value["workspace"] === "string" ? value["workspace"] : "";
  const name = typeof value["name"] === "string" ? value["name"] : "";
  const path = pathOfWorkflow(doc, options);
  const problems = [
    ...(isRecord(doc) && doc["type"] === "workflow" ? [] : ["The document is not a workflow."]),
    ...(name === "" ? ["The workflow has no name."] : []),
    ...path.filter((segment) => !SEGMENT.test(segment)).map((segment) => `The path segment ${JSON.stringify(segment)} is not 1 to 128 letters, digits, "_" or "-".`),
  ];
  if (problems.length > 0) return { ok: false, problems };
  const inputs = fieldsOf(value["inputs"]);
  const properties: Record<string, Rec> = {};
  const required: string[] = [];
  for (const [key, declaration] of Object.entries(inputs)) {
    properties[key] = inputSchema(declaration);
    if (isRecord(declaration) && declaration["required"] === true && declaration["default"] === undefined) required.push(key);
  }
  const outputs: Record<string, Rec> = {};
  for (const key of Object.keys(fieldsOf(value["outputs"]))) outputs[key] = {};
  return {
    ok: true,
    procedure: {
      path,
      name,
      ...(typeof value["summary"] === "string" && value["summary"] !== "" ? { summary: value["summary"] } : {}),
      workspace,
      input: { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false },
      output: { type: "object", properties: outputs, additionalProperties: false },
    },
  };
}
