import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { type Catalog, type ValueType, outputOfStep, typeAtPath, typeOfInput } from "./catalog.ts";

/**
 * The value edges between the jobs of a workflow. A job declares its outputs in its map `outputs`, and a later job reads
 * them through `needs.<job>.outputs.<name>`. This module gives each declared output with the value that it reads and its type.
 */

type Key = string | number;
type Rec = Readonly<Record<string, unknown>>;
const recordOr = (value: unknown): Rec => (isRecord(value) ? value : {});
const listOr = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** One declared output of a job: its name, the value that it reads and its type. */
export interface JobOutput {
  /** The id of the job. */
  readonly job: string;
  /** The name of the output. */
  readonly name: string;
  /** The JSON path of the expression of the output. */
  readonly at: readonly Key[];
  /** The text of the value that the output reads, for example `steps.build.folder`. Only an output that is one reference has it. */
  readonly source?: string;
  /** The type of the value. An output with no known type has none. */
  readonly type?: ValueType;
}

/** This function gives the type of the value of a procedure, by its path with dots, or undefined. */
export type OutputTypeOf = (procedure: string) => ValueType | undefined;

/** This function gives the output types of the procedures of a catalog, by the path with dots. */
export function outputTypesOfCatalog(catalog: Catalog | undefined): OutputTypeOf {
  if (catalog === undefined) return () => undefined;
  const byKey = new Map(catalog.entries.map((entry) => [entry.key, entry.output]));
  return (procedure) => byKey.get(procedure);
}

/** This function gives the path of a reference document, or undefined. */
function refPathOf(doc: unknown): readonly unknown[] | undefined {
  const record = recordOr(doc);
  return record["type"] === "ref" && Array.isArray(record["value"]) ? record["value"] : undefined;
}

/** This function gives the procedure path of the call of a step, with dots, or undefined. */
function procedureOf(step: unknown): string | undefined {
  const call = isEnvelope(step) ? recordOr(step.value)["do"] : undefined;
  return isEnvelope(call) && Array.isArray(call.type) && call.type[0] === "procedure" && call.type.length > 1 ? call.type.slice(1).join(".") : undefined;
}

/** This function gives the type of a literal value: `text`, `integer`, `number` or `boolean`, or undefined. */
function typeOfLiteral(value: unknown): ValueType | undefined {
  if (typeof value === "string") return { kind: "text" };
  if (typeof value === "number") return { kind: Number.isInteger(value) ? "integer" : "number" };
  if (typeof value === "boolean") return { kind: "boolean" };
  return undefined;
}

/**
 * This function gives each declared output of each job of a workflow, in the order of the document.
 *
 * The type of an output comes from its expression. A reference to a step reads the output type of the procedure of the step.
 * A step in the mode `start` gives the id of the started run in place of that type. A reference to an input reads the
 * declaration of the input. A reference to an output of a needed job reads the type of that output. A literal text, number
 * or boolean has its own type. Another expression has no known type.
 *
 * @param doc - The workflow document.
 * @param outputOf - The output type of each procedure, by its path with dots. Without it, a step output has no known type.
 * @returns The outputs. A document that is not a workflow gives an empty list.
 */
export function jobOutputs(doc: unknown, outputOf: OutputTypeOf = () => undefined): readonly JobOutput[] {
  if (!isEnvelope(doc) || doc.type !== "workflow") return [];
  const value = recordOr(doc.value);
  const inputs = recordOr(value["inputs"]);
  const jobs = recordOr(value["jobs"]);
  const stepTypes = new Map<string, Map<string, ValueType>>();
  /** This function gives the output type of each step of a job, by the id of the step. */
  const stepsOf = (job: string): Map<string, ValueType> => {
    const known = stepTypes.get(job);
    if (known !== undefined) return known;
    const types = new Map<string, ValueType>();
    for (const step of listOr(recordOr(recordOr(jobs[job])["value"])["steps"])) {
      const id = isEnvelope(step) ? recordOr(step.value)["id"] : undefined;
      const procedure = procedureOf(step);
      const type = procedure === undefined ? undefined : outputOfStep(step, outputOf(procedure));
      if (typeof id === "string" && type !== undefined) types.set(id, type);
    }
    stepTypes.set(job, types);
    return types;
  };
  const outputsOf = (job: string): Rec => recordOr(recordOr(recordOr(jobs[job])["value"])["outputs"]);
  /** The jobs and outputs on the current chain of reads. A chain that comes back to one of them has no type. */
  const visiting = new Set<string>();
  const typeOfOutput = (job: string, name: string): ValueType | undefined => {
    const key = JSON.stringify([job, name]);
    if (visiting.has(key) || !Object.hasOwn(outputsOf(job), name)) return undefined;
    visiting.add(key);
    try {
      return typeOfExpr(job, outputsOf(job)[name]);
    } finally {
      visiting.delete(key);
    }
  };
  const typeOfExpr = (job: string, expr: unknown): ValueType | undefined => {
    const path = refPathOf(expr);
    if (path === undefined) return typeOfLiteral(isEnvelope(expr) ? (expr.type === "lit" ? expr.value : undefined) : expr);
    const [first, name, key, ...rest] = path;
    if (first !== "names" || typeof key !== "string" || !rest.every((part): part is string => typeof part === "string")) return undefined;
    if (name === "inputs") return Object.hasOwn(inputs, key) ? typeAtPath(typeOfInput(inputs[key]), rest) : undefined;
    if (name === "env") return rest.length === 0 ? { kind: "text" } : undefined;
    if (name === "steps") {
      const type = stepsOf(job).get(key);
      return type === undefined ? undefined : typeAtPath(type, rest);
    }
    if (name === "needs" && rest[0] === "outputs" && typeof rest[1] === "string") {
      const type = typeOfOutput(key, rest[1]);
      return type === undefined ? undefined : typeAtPath(type, rest.slice(2));
    }
    return undefined;
  };
  const out: JobOutput[] = [];
  for (const job of Object.keys(jobs)) {
    for (const [name, expr] of Object.entries(outputsOf(job))) {
      const path = refPathOf(expr);
      const source = path !== undefined && path[0] === "names" && path.length > 1 ? path.slice(1).map(String).join(".") : undefined;
      const type = typeOfOutput(job, name);
      out.push({ job, name, at: ["value", "jobs", job, "value", "outputs", name], ...(source === undefined ? {} : { source }), ...(type === undefined ? {} : { type }) });
    }
  }
  return out;
}

/** This function gives the type of each declared output, by the job and the name: `get(job, name)`. */
export function outputTypeTable(doc: unknown, outputOf?: OutputTypeOf): (job: string, name: string) => ValueType | undefined {
  const table = new Map(jobOutputs(doc, outputOf).map((output) => [JSON.stringify([output.job, output.name]), output.type]));
  return (job, name) => table.get(JSON.stringify([job, name]));
}
