/**
 * The check of the inputs of a call against the input schema of its procedure (D251).
 *
 * - The schema is the field `input` of the facts of a procedure: a JSON Schema of draft 2020-12.
 * - The check of a value comes from its home, the entry `/schema` of `@mark1russell7/optional`. This module only maps the errors.
 * - An error does not hold the value, thus a message does not show a secret.
 */
import { isEnvelope, isRecord, type Key } from "@mark1russell7/coeval";
import { type SchemaChecker, schemaChecker } from "@mark1russell7/optional/schema";
import type { ProcedureInfo } from "./check.ts";

/** One bad field of the inputs of a call. */
export interface InputProblem {
  /** The path of the bad field from the inputs. An empty path is the inputs. */
  readonly at: readonly Key[];
  /** The keyword of the schema that refuses the field, for example `type` or `required`. */
  readonly keyword: string;
  /** The problem, in words, with no value. */
  readonly message: string;
}

/** The answer of `inputProblems`: the bad fields, or the problem of a schema that the check cannot read. */
export interface InputCheck {
  readonly problems: readonly InputProblem[];
  /** The first problem of the schema. Then the check has no checker, and it gives no bad field. */
  readonly schemaProblem?: string;
}

/** The checker of each schema record, made one time for each record. A schema with a problem keeps its first problem. */
const checkers = new WeakMap<object, { readonly checker: SchemaChecker } | { readonly problem: string }>();

function checkerOf(schema: unknown): { readonly checker: SchemaChecker } | { readonly problem: string } {
  const known = isRecord(schema) ? checkers.get(schema) : undefined;
  if (known !== undefined) return known;
  const made = schemaChecker(schema);
  const first = made.tag === "ok" ? undefined : made.error[0];
  const out = made.tag === "ok" ? { checker: made.value } : { problem: first === undefined ? "The schema is not valid." : `${first.problem} (${first.pointer === "" ? "the root" : first.pointer})` };
  if (isRecord(schema)) checkers.set(schema, out);
  return out;
}

/** This function gives the text of a path for a message: the keys with dots, or `the inputs` for the empty path. */
const pathLabel = (at: readonly Key[]): string => (at.length === 0 ? "the inputs" : at.map(String).join("."));

/** True when one path starts with the other: then a computed place can change the answer at the other path. */
const onOnePath = (a: readonly Key[], b: readonly Key[]): boolean => {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) if (String(a[index]) !== String(b[index])) return false;
  return true;
};

/**
 * This function checks the inputs of a call against the field `input` of the facts of its procedure.
 * A procedure with no field `input` gives no problem.
 * A place in `computed` holds a value that only the run knows. Each error on the path of such a place is dropped.
 */
export function inputProblems(info: ProcedureInfo | undefined, inputs: unknown, computed: readonly (readonly Key[])[] = []): InputCheck {
  if (info?.input === undefined) return { problems: [] };
  const made = checkerOf(info.input);
  if ("problem" in made) return { problems: [], schemaProblem: made.problem };
  const result = made.checker(inputs);
  if (result.tag === "ok") return { problems: [] };
  const problems: InputProblem[] = [];
  for (const error of result.error) {
    const at = error.path;
    if (computed.some((place) => onOnePath(place, at))) continue;
    const label = pathLabel(at);
    const message =
      error.found === "undefined" ? `The input needs a value at ${label} (the keyword ${error.keyword}).` : `The value at ${label} is ${error.found}. The schema needs ${error.expected} (the keyword ${error.keyword}).`;
    problems.push({ at, keyword: error.keyword, message });
  }
  return { problems };
}

/**
 * This function gives the known part of the inputs of a step document: a literal document gives its value.
 * Each other document (an expression or a secret) gives `null`, and its place goes to `computed`.
 */
export function knownInputs(value: unknown): { readonly value: unknown; readonly computed: readonly (readonly Key[])[] } {
  const computed: Key[][] = [];
  const walk = (node: unknown, at: Key[]): unknown => {
    if (isEnvelope(node)) {
      if (node.type === "lit") return node.value;
      computed.push(at);
      return null;
    }
    if (Array.isArray(node)) return node.map((item, index) => walk(item, [...at, index]));
    if (isRecord(node)) return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child, [...at, key])]));
    return node;
  };
  return { value: walk(value, []), computed };
}
