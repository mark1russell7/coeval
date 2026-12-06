import { isEnvelope, isRecord, parse, print, type SyntaxProfile } from "@mark1russell7/coeval";

/**
 * The GitHub expression grammar, as documents of the formula kit.
 *
 * The grammar is a profile of the syntax kit (D239): index steps, the filter step `.*`, `-` in names and function
 * names without case. This module adds the secret documents and the `lit` document of a literal at the top.
 */

/** A problem of an expression text: its offset in the text, and a message. */
export interface ExpressionIssue {
  readonly offset: number;
  readonly message: string;
}

/** The result of `parseExpression`. */
export type ExpressionResult = { readonly ok: true; readonly doc: unknown } | { readonly ok: false; readonly issue: ExpressionIssue };

/** The functions of GitHub, by their names in lower case. The value is the name of the operation. */
export const GITHUB_FUNCTIONS: Readonly<Record<string, string>> = {
  contains: "contains",
  startswith: "startsWith",
  endswith: "endsWith",
  format: "format",
  join: "join",
  tojson: "toJSON",
  fromjson: "fromJSON",
  hashfiles: "hashFiles",
  success: "success",
  always: "always",
  cancelled: "cancelled",
  failure: "failure",
};

/**
 * The syntax profile of the GitHub expressions. Each context is a name from `names`. An index step gives the operation
 * `at`, and a filter step `.*` gives the operation `pluck`. The functions have no case.
 */
export const GITHUB_SYNTAX: SyntaxProfile = /* @__PURE__ */ Object.freeze({
  operators: [
    { symbol: "||", fixity: "infix", prec: 1, assoc: "flat", kind: "or" },
    { symbol: "&&", fixity: "infix", prec: 2, assoc: "flat", kind: "and" },
    { symbol: "==", fixity: "infix", prec: 3, assoc: "left", kind: "ops.eq" },
    { symbol: "!=", fixity: "infix", prec: 3, assoc: "left", kind: "ops.ne" },
    { symbol: "<", fixity: "infix", prec: 4, assoc: "left", kind: "ops.lt" },
    { symbol: "<=", fixity: "infix", prec: 4, assoc: "left", kind: "ops.le" },
    { symbol: ">", fixity: "infix", prec: 4, assoc: "left", kind: "ops.gt" },
    { symbol: ">=", fixity: "infix", prec: 4, assoc: "left", kind: "ops.ge" },
    { symbol: "!", fixity: "prefix", prec: 5, kind: "ops.not" },
  ],
  literals: { strings: { quote: "'", escape: "double" }, words: { true: true, false: false, null: null }, hex: true },
  refs: { roots: [], dash: true, index: "ops.at", filter: "ops.pluck" },
  calls: { ops: Object.values(GITHUB_FUNCTIONS), caseless: true },
} satisfies SyntaxProfile);

const isRef = (doc: unknown): doc is { type: "ref"; value: unknown[] } => isEnvelope(doc) && doc.type === "ref" && Array.isArray(doc.value);

/** This function changes a reference `secrets.NAME` into a secret document, at each depth of a document. */
function secretsOf(doc: unknown): unknown {
  if (Array.isArray(doc)) return doc.map(secretsOf);
  if (!isRecord(doc)) return doc;
  if (isRef(doc) && doc.value.length === 3 && doc.value[1] === "secrets" && typeof doc.value[2] === "string") return { type: "secret", value: doc.value[2] };
  if (isEnvelope(doc)) return { type: doc.type, value: secretsOf(doc.value) };
  return doc;
}

/**
 * This function changes a secret document back into its reference, at each depth of a document. An index of a
 * reference with a literal key becomes a step of the reference, because the two documents give the same value.
 */
function refsOf(doc: unknown): unknown {
  if (Array.isArray(doc)) return doc.map(refsOf);
  if (!isEnvelope(doc)) return doc;
  if (doc.type === "secret") return { type: "ref", value: ["names", "secrets", doc.value] };
  const value = refsOf(doc.value);
  const at = Array.isArray(doc.type) && doc.type.length === 2 && doc.type[0] === "ops" && doc.type[1] === "at";
  if (at && Array.isArray(value) && value.length === 2) {
    const [term, key] = value as unknown[];
    if (isRef(term) && (typeof key === "string" || typeof key === "number")) return { type: "ref", value: [...term.value, key] };
  }
  return { ...doc, value };
}

/**
 * This function reads a GitHub expression, the text between `${{` and `}}`, into a document of the formula kit.
 *
 * - A context is a reference from `names`, for example `inputs.version` gives `["names", "inputs", "version"]`.
 * - `secrets.NAME` gives the secret document `{ type: "secret", value: "NAME" }`.
 * - The operators give `and`, `or` and the operations `not`, `eq`, `ne`, `lt`, `le`, `gt` and `ge`.
 * - An index of a value that is not a reference gives the operation `at`, and `.*` gives the operation `pluck`.
 * - A literal at the top gives a `lit` document, thus a text part of a template stays different from a literal.
 *
 * @param text - The text of the expression.
 * @returns The document, or the first problem with its offset.
 */
export function parseExpression(text: string): ExpressionResult {
  const result = parse(GITHUB_SYNTAX, text);
  if (!result.ok) {
    const [first] = result.issues;
    return { ok: false, issue: { offset: first?.offset ?? 0, message: first?.message ?? "The expression is not valid." } };
  }
  const doc = secretsOf(result.doc);
  return { ok: true, doc: isEnvelope(doc) ? doc : { type: "lit", value: doc } };
}

/**
 * This function writes a document of the formula kit as a GitHub expression, without `${{` and `}}`. The text is
 * the canonical text: one space around each operator, and the GitHub names of the functions.
 *
 * @param doc - The document.
 * @returns The text.
 * @throws {TypeError} The document has a part with no text in a GitHub expression.
 */
export function printExpression(doc: unknown): string {
  const result = print(GITHUB_SYNTAX, refsOf(doc));
  if (!result.ok) throw new TypeError(`The document has no text in a GitHub expression: ${result.error.reason}`);
  return result.value;
}

/** One part of a text with expressions: a text part, or an expression with its source text. */
export type TextPart = { readonly text: string } | { readonly source: string; readonly offset: number };

/**
 * This function splits a text at each `${{ ... }}`. The end of an expression is the first `}}` outside a quoted text.
 *
 * @param text - The text.
 * @returns The parts, or `undefined` when an expression has no end.
 */
export function splitText(text: string): TextPart[] | undefined {
  const parts: TextPart[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("${{", i);
    if (start < 0) {
      parts.push({ text: text.slice(i) });
      break;
    }
    if (start > i) parts.push({ text: text.slice(i, start) });
    let j = start + 3;
    let quoted = false;
    while (j < text.length) {
      if (text[j] === "'") quoted = !quoted;
      else if (!quoted && text.startsWith("}}", j)) break;
      j++;
    }
    if (j >= text.length) return undefined;
    parts.push({ source: text.slice(start + 3, j), offset: start + 3 });
    i = j + 2;
  }
  return parts;
}
