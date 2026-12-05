import { isEnvelope, isRecord } from "@mark1russell7/coeval";

/**
 * The GitHub expression grammar, as documents of the formula kit.
 *
 * The add-on has its own parser until W8. The syntax kit of the kernel has no index step, no `-` in a name, no
 * function names without case and no filter step `.*`. The roadmap row W8 adds them, and then this grammar becomes a
 * profile of the syntax kit.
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

const BINARY: Readonly<Record<string, { readonly prec: number; readonly kind: string }>> = {
  "||": { prec: 1, kind: "or" },
  "&&": { prec: 2, kind: "and" },
  "==": { prec: 3, kind: "eq" },
  "!=": { prec: 3, kind: "ne" },
  "<": { prec: 4, kind: "lt" },
  "<=": { prec: 4, kind: "le" },
  ">": { prec: 4, kind: "gt" },
  ">=": { prec: 4, kind: "ge" },
};
const SYMBOL_OF: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(BINARY).map(([symbol, { kind }]) => [kind, symbol]));
const PREC_NOT = 5;
const PREC_POSTFIX = 6;

type Token =
  | { readonly t: "num"; readonly v: number; readonly at: number }
  | { readonly t: "str"; readonly v: string; readonly at: number }
  | { readonly t: "id"; readonly v: string; readonly at: number }
  | { readonly t: "op"; readonly v: string; readonly at: number }
  | { readonly t: "end"; readonly at: number };

class Stop extends Error {
  readonly issue: ExpressionIssue;
  constructor(issue: ExpressionIssue) {
    super(issue.message);
    this.issue = issue;
  }
}

const NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = text.slice(i);
    const number = /^(0x[0-9a-fA-F]+|-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)/.exec(rest);
    if (number !== null && (c !== "-" || /^-[\d.]/.test(rest))) {
      out.push({ t: "num", v: Number(number[0]), at: i });
      i += number[0].length;
      continue;
    }
    if (c === "'") {
      let value = "";
      let j = i + 1;
      for (;;) {
        if (j >= text.length) throw new Stop({ offset: i, message: "A text has no end quote." });
        if (text[j] === "'") {
          if (text[j + 1] === "'") {
            value += "'";
            j += 2;
            continue;
          }
          break;
        }
        value += text[j];
        j++;
      }
      out.push({ t: "str", v: value, at: i });
      i = j + 1;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(rest);
    if (name !== null) {
      out.push({ t: "id", v: name[0], at: i });
      i += name[0].length;
      continue;
    }
    const op = ["&&", "||", "==", "!=", "<=", ">=", "<", ">", "!", "(", ")", "[", "]", ".", ",", "*"].find((symbol) => rest.startsWith(symbol));
    if (op === undefined) throw new Stop({ offset: i, message: `The character ${JSON.stringify(c)} is not part of an expression.` });
    out.push({ t: "op", v: op, at: i });
    i += op.length;
  }
  out.push({ t: "end", at: text.length });
  return out;
}

const refDoc = (path: readonly unknown[]): unknown => ({ type: "ref", value: ["names", ...path] });
const op = (name: string, args: readonly unknown[]): unknown => ({ type: ["ops", name], value: args });
const isRef = (doc: unknown): doc is { type: "ref"; value: unknown[] } => isEnvelope(doc) && doc.type === "ref" && Array.isArray(doc.value);

class Parser {
  private i = 0;
  private readonly tokens: readonly Token[];
  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.i] as Token;
  }
  private next(): Token {
    return this.tokens[this.i++] as Token;
  }
  private isOp(symbol: string): boolean {
    const token = this.peek();
    return token.t === "op" && token.v === symbol;
  }
  private expect(symbol: string): void {
    const token = this.next();
    if (token.t !== "op" || token.v !== symbol) throw new Stop({ offset: token.at, message: `The expression needs ${symbol} here.` });
  }

  parse(): unknown {
    const doc = this.binary(1);
    const token = this.peek();
    if (token.t !== "end") throw new Stop({ offset: token.at, message: "The expression has more text after its end." });
    return doc;
  }

  private binary(min: number): unknown {
    let left = this.unary();
    for (;;) {
      const token = this.peek();
      const info = token.t === "op" ? BINARY[token.v] : undefined;
      if (info === undefined || info.prec < min) return left;
      this.next();
      const right = this.binary(info.prec + 1);
      if (info.kind === "and" || info.kind === "or") {
        // A chain of one logical operator is one document with each term.
        const terms = isEnvelope(left) && left.type === info.kind && Array.isArray(left.value) && !(left as { group?: true }).group ? [...left.value, right] : [left, right];
        left = { type: info.kind, value: terms };
      } else left = op(info.kind, [left, right]);
    }
  }

  private unary(): unknown {
    if (this.isOp("!")) {
      this.next();
      return op("not", [this.unary()]);
    }
    return this.postfix(this.primary());
  }

  private postfix(start: unknown): unknown {
    let doc = start;
    let pluck: unknown[] | undefined;
    for (;;) {
      if (this.isOp(".")) {
        this.next();
        const token = this.next();
        if (token.t === "op" && token.v === "*") {
          pluck = [doc];
          doc = op("pluck", pluck);
          continue;
        }
        if (token.t !== "id") throw new Stop({ offset: token.at, message: "A name or * comes after a dot." });
        doc = this.step(doc, token.v, pluck);
        continue;
      }
      if (this.isOp("[")) {
        this.next();
        const index = this.binary(1);
        this.expect("]");
        pluck = undefined;
        doc = typeof index === "string" || typeof index === "number" ? this.step(doc, index, undefined) : op("at", [doc, index]);
        continue;
      }
      return doc;
    }
  }

  private step(doc: unknown, key: string | number, pluck: unknown[] | undefined): unknown {
    if (pluck !== undefined) {
      pluck.push(key);
      return doc;
    }
    if (isRef(doc)) return { type: "ref", value: [...doc.value, key] };
    return op("at", [doc, key]);
  }

  private primary(): unknown {
    const token = this.next();
    switch (token.t) {
      case "num":
      case "str":
        return token.v;
      case "id": {
        if (this.isOp("(")) {
          const name = GITHUB_FUNCTIONS[token.v.toLowerCase()];
          if (name === undefined) throw new Stop({ offset: token.at, message: `GitHub has no function ${token.v}.` });
          this.next();
          const args: unknown[] = [];
          if (!this.isOp(")")) {
            args.push(this.binary(1));
            while (this.isOp(",")) {
              this.next();
              args.push(this.binary(1));
            }
          }
          this.expect(")");
          return op(name, args);
        }
        if (token.v === "true") return true;
        if (token.v === "false") return false;
        if (token.v === "null") return null;
        return refDoc([token.v]);
      }
      case "op":
        if (token.v === "(") {
          const doc = this.binary(1);
          this.expect(")");
          // A group stops the merge of a chain: (a && b) && c keeps its group in the text.
          return isEnvelope(doc) && (doc.type === "and" || doc.type === "or") ? Object.defineProperty({ ...doc }, "group", { value: true, enumerable: false }) : doc;
        }
        throw new Stop({ offset: token.at, message: `The expression cannot start with ${token.v} here.` });
      default:
        throw new Stop({ offset: token.at, message: "The expression has no term here." });
    }
  }
}

/** This function changes a reference `secrets.NAME` into a secret document, at each depth of a document. */
function secretsOf(doc: unknown): unknown {
  if (Array.isArray(doc)) return doc.map(secretsOf);
  if (!isRecord(doc)) return doc;
  if (isRef(doc) && doc.value.length === 3 && doc.value[1] === "secrets" && typeof doc.value[2] === "string") return { type: "secret", value: doc.value[2] };
  if (isEnvelope(doc)) return { type: doc.type, value: secretsOf(doc.value) };
  return doc;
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
 * @returns The document, or the problem with its offset.
 */
export function parseExpression(text: string): ExpressionResult {
  try {
    const doc = secretsOf(new Parser(tokenize(text)).parse());
    return { ok: true, doc: isEnvelope(doc) ? doc : { type: "lit", value: doc } };
  } catch (error) {
    if (error instanceof Stop) return { ok: false, issue: error.issue };
    throw error;
  }
}

function literal(value: unknown): string {
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  throw new TypeError(`The value ${JSON.stringify(value)} has no text in a GitHub expression.`);
}

function pathKeyText(key: unknown): string {
  return typeof key === "string" && NAME.test(key) ? `.${key}` : `[${literal(key)}]`;
}

function printGitHubExpr(doc: unknown, min: number): string {
  if (!isEnvelope(doc)) return literal(doc);
  const type = Array.isArray(doc.type) ? doc.type.join(".") : String(doc.type);
  const args = Array.isArray(doc.value) ? doc.value : [];
  const group = (prec: number, text: string): string => (prec < min ? `(${text})` : text);
  switch (type) {
    case "lit":
      return literal(doc.value);
    case "ref": {
      const [, root, ...steps] = args;
      return `${String(root)}${steps.map(pathKeyText).join("")}`;
    }
    case "secret":
      return `secrets${pathKeyText(doc.value)}`;
    case "and":
    case "or": {
      const prec = type === "and" ? 2 : 1;
      return group(prec, args.map((arg) => printGitHubExpr(arg, prec + 1)).join(type === "and" ? " && " : " || "));
    }
    case "ops.not":
      return group(PREC_NOT, `!${printGitHubExpr(args[0], PREC_NOT)}`);
    case "ops.at":
      return `${printGitHubExpr(args[0], PREC_POSTFIX)}${isEnvelope(args[1]) ? `[${printGitHubExpr(args[1], 1)}]` : pathKeyText(args[1])}`;
    case "ops.pluck":
      return `${printGitHubExpr(args[0], PREC_POSTFIX)}.*${args.slice(1).map(pathKeyText).join("")}`;
    default: {
      const kind = type.startsWith("ops.") ? type.slice(4) : type;
      const symbol = SYMBOL_OF[kind];
      if (symbol !== undefined) {
        const prec = (BINARY[symbol] as { prec: number }).prec;
        return group(prec, `${printGitHubExpr(args[0], prec)} ${symbol} ${printGitHubExpr(args[1], prec + 1)}`);
      }
      if (type.startsWith("ops.")) return `${kind}(${args.map((arg) => printGitHubExpr(arg, 1)).join(", ")})`;
      throw new TypeError(`The kind ${type} has no text in a GitHub expression.`);
    }
  }
}

/**
 * This function writes a document of the formula kit as a GitHub expression, without `${{` and `}}`. The text is
 * the canonical text: one space around each operator, and the GitHub names of the functions.
 *
 * @param doc - The document.
 * @returns The text.
 */
export function printExpression(doc: unknown): string {
  return printGitHubExpr(doc, 1);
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
