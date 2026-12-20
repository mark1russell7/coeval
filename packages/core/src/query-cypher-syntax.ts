/**
 * The grammar of the Cypher form of `query/1`: a text becomes a tree of its clauses. query-cypher.ts gives the tree its meaning.
 *
 * The grammar is a small part of openCypher:
 *
 * - One `MATCH` or more, each with paths along links, for example `(p:plants)-[g:grows]->(b)`, and an optional `WHERE`.
 * - `OPTIONAL MATCH` with one step, and `WITH * WHERE` after the last match.
 * - `RETURN` with `DISTINCT`, `*` or properties with `AS`, then `ORDER BY` and `LIMIT`.
 *
 * A condition is a node of the SQL grammar (query-sql-syntax.ts), because a condition of Cypher has the meaning of SQL.
 * For example, a comparison with no value has no answer in the two languages.
 * A part of openCypher that this grammar does not have gives a fault that names the part, for example `SKIP`.
 * Each node has its place in the text.
 */

import { partsOf, type SqlCompare, type SqlItem, type SqlName, type SqlNode } from "./query-sql-syntax.ts";
import { MAX_TEXT_DEPTH, MAX_TEXT_PARTS, TextFault, unsupported, type Span } from "./query-text.ts";

/** The words that cannot be a name with no backticks. The printer puts backticks around them. */
export const CYPHER_WORDS: ReadonlySet<string> = /* @__PURE__ */ (() =>
  new Set(
    "ALL AND AS ASC ASCENDING BY CALL CASE CONTAINS CREATE DELETE DESC DESCENDING DETACH DISTINCT ELSE END ENDS EXISTS FALSE FOREACH IN IS LIMIT LOAD MATCH MERGE NOT NULL ON OPTIONAL OR ORDER REMOVE RETURN SET SKIP STARTS THEN TRUE UNION UNWIND USE WHEN WHERE WITH XOR YIELD".split(" "),
  ))();

/** A node of a pattern: its name, and its label when the text has one. The label is the name of a table. */
export interface CypherNode extends Span {
  readonly name: SqlName;
  readonly label?: SqlName | undefined;
}

/** One step of a path along a link: the name of the link, the name of its pairs, and the node at its end. Only some steps name their pairs. */
export interface CypherStep extends Span {
  readonly via: SqlName;
  readonly pairs?: SqlName | undefined;
  readonly node: CypherNode;
}

/** A path: its first node, and its steps from left to right. */
export interface CypherPath {
  readonly start: CypherNode;
  readonly steps: readonly CypherStep[];
}

/** One `MATCH` or `OPTIONAL MATCH`, with its paths and its condition. `word` is the place of the words `MATCH` or `OPTIONAL MATCH`. */
export interface CypherMatch extends Span {
  readonly optional: boolean;
  readonly word: Span;
  readonly paths: readonly CypherPath[];
  readonly where?: SqlNode | undefined;
}

/** The clauses of a text. `filter` is the condition of `WITH * WHERE`. */
export interface CypherQuery {
  readonly matches: readonly CypherMatch[];
  readonly filter?: SqlNode | undefined;
  readonly distinct: boolean;
  /** The place of the `*` of `RETURN *`. */
  readonly star?: Span | undefined;
  readonly items: readonly SqlItem[];
  readonly orderBy: readonly { readonly value: SqlNode; readonly direction?: "asc" | "desc" | undefined }[];
  readonly limit?: (Span & { readonly value: number }) | undefined;
}

/** One token: a word, a name in backticks, a text, a number, a mark or the end of the text. */
interface Token extends Span {
  readonly kind: "word" | "quoted" | "text" | "number" | "mark" | "end";
  /** The text of the token, with no quotes. */
  readonly text: string;
}

const SPACE = /(?:\s+|\/\/[^\n]*|\/\*[^]*?\*\/)+/y;
const TOKENS: readonly (readonly [Token["kind"], RegExp])[] = [
  ["word", /[A-Za-z_][A-Za-z0-9_]*/y],
  ["number", /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y],
  ["text", /'(?:[^'\\]|\\[^])*'|"(?:[^"\\]|\\[^])*"/y],
  ["quoted", /`(?:[^`]|``)+`/y],
  ["mark", /<>|<=|>=|=~|!=|\.\.|[-=<>+*/%^(),.;:[\]{}|$]/y],
];

/** The characters of each escape of a text, after the backslash. */
const ESCAPES: Readonly<Record<string, string>> = { "\\": "\\", "'": "'", '"': '"', n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };

/** This function gives the characters of a text in quotes. A backslash starts an escape, and `\uXXXX` is one UTF-16 code unit. */
function cypherStringOf(raw: string, start: number): string {
  return raw.slice(1, -1).replaceAll(/\\(u[0-9A-Fa-f]{4}|[^])/g, (escape: string, code: string, at: number) => {
    if (code.length === 5) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    const one = ESCAPES[code];
    if (one === undefined) throw new TextFault({ start: start + 1 + at, end: start + 1 + at + escape.length }, `the text has the escape "${escape}", which Cypher does not have. Write \\\\ for a backslash.`);
    return one;
  });
}

/** This function gives the tokens of a text. */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  const at = (pattern: RegExp, start: number): string => {
    pattern.lastIndex = start;
    return pattern.exec(text)?.[0] ?? "";
  };
  for (let start = at(SPACE, 0).length; start < text.length; ) {
    // A comment with an end is in SPACE. This check is before the marks, because / is a mark too.
    if (text.startsWith("/*", start)) throw new TextFault({ start, end: text.length }, "the comment has no end. Write */ at its end.");
    const found = TOKENS.map(([kind, pattern]) => ({ kind, raw: at(pattern, start) })).find((one) => one.raw !== "");
    if (found === undefined) {
      const open = text[start]!;
      if (text.startsWith("``", start)) throw new TextFault({ start, end: start + 2 }, "a name in backticks cannot be empty. Write the name between the two `.");
      if (open === "'" || open === '"' || open === "`") throw new TextFault({ start, end: text.length }, `the text has no end of this ${open}. Write ${open} at its end.`);
      const one = String.fromCodePoint(text.codePointAt(start)!);
      throw new TextFault({ start, end: start + one.length }, `Cypher has no use for "${one}" here. Remove it.`);
    }
    const { kind, raw } = found;
    const end = start + raw.length;
    if (kind === "number" && /[A-Za-z0-9_]/.test(text[end] ?? "")) throw new TextFault({ start, end: end + 1 }, `"${text.slice(start, end + 1)}" is not a number and not a name. A name starts with a letter.`);
    const value = kind === "text" ? cypherStringOf(raw, start) : kind === "quoted" ? raw.slice(1, -1).replaceAll("``", "`") : raw;
    tokens.push({ kind, start, end, text: value });
    start = end + at(SPACE, end).length;
  }
  return [...tokens, { kind: "end", start: text.length, end: text.length, text: "" }];
}

/** This function gives the words for a token in a problem. */
const wordsOf = (token: Token): string => (token.kind === "end" ? "the end of the text" : token.kind === "text" ? `the text '${token.text}'` : `"${token.text}"`);

/** The comparisons by their mark. */
const COMPARISONS: ReadonlyMap<string, SqlCompare> = /* @__PURE__ */ new Map([["=", "="], ["<>", "<>"], ["<", "<"], ["<=", "<="], [">", ">"], [">=", ">="]]);

const spanOf = (first: Span, last: Span): Span => ({ start: first.start, end: last.end });

/** The clauses that change data. A query only reads. */
const WRITES = ["CREATE", "MERGE", "SET", "DELETE", "DETACH", "REMOVE", "FOREACH"];

/** The clauses of openCypher that a query does not have, with what to write in their place. */
const OTHER_CLAUSES: ReadonlyMap<string, string> = /* @__PURE__ */ new Map([
  ["UNWIND", "Write the values in a list after IN."],
  ["CALL", "Remove it."],
  ["LOAD", "Remove it."],
  ["USE", "Remove it."],
  ["UNION", "Make two queries."],
  ["SKIP", "Use LIMIT only."],
]);

/** The reader of the tokens. Each function reads one part of the grammar, from the token `this.next`. */
class CypherReader {
  private readonly tokens: readonly Token[];
  private index = 0;
  private depth = 0;
  /** The number of levels of each node that has parts. */
  private readonly levels = new WeakMap<SqlNode, number>();

  constructor(text: string) {
    this.tokens = tokensOf(text);
  }

  private get next(): Token {
    return this.tokens[this.index]!;
  }

  private get last(): Token {
    return this.tokens[this.index - 1]!;
  }

  /** This function tells if the tokens from the next one are these words or marks. It reads nothing. */
  private is(...words: readonly string[]): boolean {
    return words.every((word, i) => {
      const token = this.tokens[Math.min(this.index + i, this.tokens.length - 1)]!;
      return (token.kind === "word" || token.kind === "mark") && token.text.toUpperCase() === word;
    });
  }

  /** This function reads these words or marks when they are the next tokens. */
  private take(...words: readonly string[]): boolean {
    const found = this.is(...words);
    if (found) this.index += words.length;
    return found;
  }

  private fault(wanted: string): TextFault {
    return new TextFault(this.next, `the text needs ${wanted} here, not ${wordsOf(this.next)}.`);
  }

  private need(word: string, wanted = word): Token {
    if (!this.take(word)) throw this.fault(wanted);
    return this.last;
  }

  /** This function refuses the next tokens, when they are one of the words that a query does not have. */
  private refuse(words: readonly string[], fix?: string): void {
    const word = words.find((one) => this.is(...one.split(" ")));
    if (word !== undefined) throw unsupported(spanOf(this.next, this.tokens[this.index + word.split(" ").length - 1]!), word, fix);
  }

  private list<T>(read: () => T): T[] {
    const list = [read()];
    while (this.take(",")) {
      if (list.length >= MAX_TEXT_PARTS) throw new TextFault(this.next, `this part of the query has more than ${MAX_TEXT_PARTS} items. Make it smaller.`);
      list.push(read());
    }
    return list;
  }

  private isName(): boolean {
    return this.next.kind === "quoted" || (this.next.kind === "word" && !CYPHER_WORDS.has(this.next.text.toUpperCase()));
  }

  /** This function reads a name. With `anyWord`, a word of Cypher is a name too, as after a dot or a colon. */
  private name(wanted: string, anyWord = false): SqlName {
    if (!this.isName() && !(anyWord && this.next.kind === "word")) {
      const reserved = this.next.kind === "word" ? ` ${this.next.text.toUpperCase()} is a word of Cypher. Write \`${this.next.text}\` in backticks to use it as a name.` : "";
      throw new TextFault(this.next, `${this.fault(wanted).message}${reserved}`);
    }
    const { text, start, end } = this.next;
    this.index++;
    // Cypher tells "Name" from "name", so each name keeps its case.
    return { text, quoted: true, start, end };
  }

  /** This function reads one full text. */
  query(): CypherQuery {
    this.refuse(WRITES, "A query only reads. Start it with MATCH.");
    for (const [word, fix] of OTHER_CLAUSES) this.refuse([word], fix);
    this.refuse(["WITH"], "Start the query with MATCH.");
    const matches: CypherMatch[] = [];
    while (this.is("MATCH") || this.is("OPTIONAL")) {
      if (matches.length >= MAX_TEXT_PARTS) throw new TextFault(this.next, `the query has more than ${MAX_TEXT_PARTS} clauses. Make it smaller.`);
      matches.push(this.match());
    }
    if (matches.length === 0) throw this.fault("MATCH");
    let filter: SqlNode | undefined;
    if (this.take("WITH")) {
      if (!this.take("*")) throw unsupported(this.next, "WITH with names", "Write WITH * WHERE and a condition, or remove WITH.");
      this.need("WHERE", "WHERE after WITH *");
      filter = this.condition();
    }
    this.refuse(WRITES, "A query only reads.");
    for (const [word, fix] of OTHER_CLAUSES) this.refuse([word], fix);
    this.need("RETURN", "RETURN");
    const distinct = this.take("DISTINCT");
    const star = this.take("*") ? this.last : undefined;
    if (star !== undefined && this.is(",")) throw new TextFault(this.next, "write * alone after RETURN, or name the properties.");
    const items = star === undefined ? this.list(() => this.item()) : [];
    const orderBy = this.take("ORDER", "BY") ? this.list(() => this.order()) : [];
    this.refuse(["SKIP"], "Use LIMIT only.");
    const limit = this.take("LIMIT") ? this.limit() : undefined;
    this.end();
    return { matches, filter, distinct, star, items, orderBy, limit };
  }

  private match(): CypherMatch {
    const start = this.next;
    const optional = this.take("OPTIONAL");
    this.need("MATCH");
    const word = spanOf(start, this.last);
    if (this.isName() && this.tokens[this.index + 1]?.text === "=") throw unsupported(spanOf(this.next, this.tokens[this.index + 1]!), "a name of a path", "Remove the name and the =.");
    this.refuse(["SHORTESTPATH", "ALLSHORTESTPATHS"], "Write each step.");
    const paths = this.list(() => this.path());
    const where = this.take("WHERE") ? this.condition() : undefined;
    return { optional, word, paths, where, ...spanOf(start, this.last) };
  }

  private path(): CypherPath {
    const start = this.node();
    const steps: CypherStep[] = [];
    while (this.is("-") || this.is("<")) {
      if (steps.length >= MAX_TEXT_PARTS) throw new TextFault(this.next, `the path has more than ${MAX_TEXT_PARTS} steps. Make it smaller.`);
      steps.push(this.step());
    }
    return { start, steps };
  }

  private node(): CypherNode {
    const open = this.need("(", "( and a node, for example (p:plants)");
    const name = this.isName() ? this.name("a name") : undefined;
    let label: SqlName | undefined;
    if (this.take(":")) label = this.name("the name of a table", true);
    if (this.is(":")) throw unsupported(spanOf(this.next, this.tokens[this.index + 1]!), "a node with two labels", "Write one label: the name of the table.");
    if (this.is("{")) throw unsupported(this.next, "a map of properties in a node", "Write the condition in WHERE, for example WHERE p.name = 'x'.");
    if (this.is("WHERE")) throw unsupported(this.next, "WHERE in a node", "Write the condition in the WHERE of the MATCH.");
    const close = this.need(")", label === undefined ? ": and a label, or )" : ")");
    if (name === undefined) throw new TextFault(spanOf(open, close), "give the node a name, for example (p:plants). The other clauses read its properties by that name.");
    return { name, label, ...spanOf(open, close) };
  }

  private step(): CypherStep {
    const start = this.next;
    if (this.is("<", "-")) throw unsupported(spanOf(this.next, this.tokens[this.index + 1]!), "a link from right to left", "Write the step from the node before it: (a)-[:name]->(b).");
    this.need("-", "-");
    if (!this.take("[")) throw this.fault("[ and the name of the link, for example -[:beds]->");
    const pairs = this.isName() ? this.name("a name") : undefined;
    if (!this.take(":")) throw this.fault(": and the name of the link, for example [:beds]");
    const via = this.name("the name of the link", true);
    if (this.is("|")) throw unsupported(this.next, "a choice of links", "Write one link in each step.");
    if (this.is("*")) throw unsupported(this.next, "a link with a count of steps", "Write each step: (a)-[:name]->(b)-[:name]->(c).");
    if (this.is("{")) throw unsupported(this.next, "a map of properties in a link", "Write the condition in WHERE, for example WHERE g.role = 'lead'.");
    this.need("]");
    this.need("-", "- and >");
    if (!this.take(">")) throw unsupported(spanOf(start, this.last), "a link with no direction", "Write -> at the end of the link: (a)-[:name]->(b).");
    const node = this.node();
    return { via, pairs, node, ...spanOf(start, node) };
  }

  private item(): SqlItem {
    if (this.is("*")) throw new TextFault(this.next, "write * only as the first part of RETURN.");
    const value = this.condition();
    return { value, as: this.take("AS") ? this.name("a name") : undefined };
  }

  private order(): CypherQuery["orderBy"][number] {
    const value = this.value();
    const direction = this.take("ASC") || this.take("ASCENDING") ? "asc" : this.take("DESC") || this.take("DESCENDING") ? "desc" : undefined;
    return { value, direction };
  }

  private limit(): Span & { readonly value: number } {
    const { kind, text, start, end } = this.next;
    if (kind !== "number" || !/^\d+$/.test(text)) throw this.fault("a whole number");
    this.index++;
    return { value: Number(text), start, end };
  }

  /** This function makes sure that the text has no more parts. */
  private end(): void {
    this.take(";");
    if (this.next.kind === "end") return;
    this.refuse(WRITES, "A query only reads.");
    for (const [word, fix] of OTHER_CLAUSES) this.refuse([word], fix);
    const clause = ["MATCH", "OPTIONAL", "WITH", "WHERE", "RETURN", "ORDER", "LIMIT"].find((word) => this.is(word));
    if (clause !== undefined) throw new TextFault(this.next, `${clause} is not at its place. Write the clauses in this order: MATCH, OPTIONAL MATCH, WITH * WHERE, RETURN, ORDER BY, LIMIT.`);
    throw new TextFault(this.next, `the text must end before ${wordsOf(this.next)}. Is a comma, an operator or a quote absent?`);
  }

  // The conditions and the values, from the operator that binds least to the one that binds most.

  /** This function reads one node one level deeper, and stops a text with too many levels. */
  private deeper<T>(read: () => T): T {
    if (++this.depth > MAX_TEXT_DEPTH) throw new TextFault(this.next, "the text has too many levels of parentheses. Make it simpler.");
    const node = read();
    this.depth--;
    return node;
  }

  /** This function counts the levels of a new node, and stops a tree with too many levels. A row of operators makes levels too. */
  private made<T extends SqlNode>(node: T): T {
    const levels = partsOf(node).reduce((most, part) => Math.max(most, 1 + (this.levels.get(part) ?? 0)), 0);
    if (levels > MAX_TEXT_DEPTH) throw new TextFault(node, "the text has too many levels of parentheses and operators. Make it simpler.");
    if (levels > 0) this.levels.set(node, levels);
    return node;
  }

  private chain(kind: "and" | "or", word: string, read: () => SqlNode): SqlNode {
    const args = [read()];
    while (this.take(word)) {
      if (args.length >= MAX_TEXT_PARTS) throw new TextFault(this.last, `the condition has more than ${MAX_TEXT_PARTS} parts in a row. Make it smaller.`);
      args.push(read());
    }
    return args.length === 1 ? args[0]! : this.made({ kind, args, ...spanOf(args[0]!, this.last) });
  }

  private condition(): SqlNode {
    return this.deeper(() =>
      this.chain("or", "OR", () => {
        const node = this.chain("and", "AND", () => this.not());
        this.refuse(["XOR"], "Write (a OR b) AND NOT (a AND b).");
        return node;
      }),
    );
  }

  private not(): SqlNode {
    const start = this.next;
    if (!this.take("NOT")) return this.comparison();
    const value = this.deeper(() => this.not());
    return this.made({ kind: "not", value, ...spanOf(start, this.last) });
  }

  private comparison(): SqlNode {
    let left = this.value();
    for (;;) {
      const op = this.next.kind === "mark" ? COMPARISONS.get(this.next.text) : undefined;
      if (this.is("!=")) throw new TextFault(this.next, "Cypher writes <> for not equal. Write <> in the place of !=.");
      this.refuse(["=~", "STARTS WITH", "ENDS WITH", "CONTAINS"], "Compare the full value, or use IN with a list.");
      let node: SqlNode;
      if (op !== undefined) {
        this.index++;
        const right = this.value();
        node = { kind: "compare", op, left, right, ...spanOf(left, right) };
      } else if (this.take("IN")) node = this.inList(left);
      else if (this.take("IS")) {
        const negate = this.take("NOT");
        this.need("NULL", negate ? "NULL" : "NULL or NOT NULL");
        const test: SqlNode = { kind: "is-null", value: left, ...spanOf(left, this.last) };
        node = negate ? { kind: "not", value: this.made(test), ...spanOf(left, this.last) } : test;
      } else return left;
      left = this.made(node);
    }
  }

  private inList(left: SqlNode): SqlNode {
    if (this.is("(")) throw new TextFault(this.next, "Cypher writes a list in [ ], for example IN [1, 2].");
    this.need("[", "[ and a list of values");
    const list: SqlNode[] = [];
    if (!this.is("]")) {
      list.push(this.value());
      while (this.take(",")) list.push(this.value());
    }
    const end = this.need("]", "a comma or ]");
    return { kind: "in", left, list, ...spanOf(left, end) };
  }

  /** This function reads a value. Cypher has arithmetic, and a query compares only a property with a value. */
  private value(): SqlNode {
    const value = this.sign();
    if (this.next.kind === "mark" && ["+", "-", "*", "/", "%", "^"].includes(this.next.text)) throw unsupported(this.next, `the operator ${this.next.text}`, "Compare a property with a fixed value.");
    return value;
  }

  private sign(): SqlNode {
    const start = this.next;
    if (!this.take("-")) return this.primary();
    if (this.next.kind !== "number") throw unsupported(start, "the operator -", "Write - only in front of a number.");
    const value = this.primary();
    // The value -0 becomes 0, because JSON does not tell the two.
    return value.kind === "value" && typeof value.value === "number" ? { ...value, value: 0 - value.value, ...spanOf(start, value) } : value;
  }

  private primary(): SqlNode {
    const token = this.next;
    const { start, end, text } = token;
    if (token.kind === "text" || token.kind === "number") {
      this.index++;
      const value = token.kind === "text" ? text : Number(text);
      if (value === Number.POSITIVE_INFINITY) throw new TextFault(token, "the number is too large.");
      return { kind: "value", value, start, end };
    }
    if (this.take("TRUE") || this.take("FALSE")) return { kind: "value", value: text.toUpperCase() === "TRUE", start, end };
    if (this.take("NULL")) return { kind: "null", start, end };
    if (this.take("(")) {
      const inner = this.condition();
      return this.made({ ...inner, start, end: this.need(")").end });
    }
    if (this.is("[")) throw new TextFault(token, "write a list only after IN.");
    if (this.is("$")) throw unsupported(token, "a parameter", "Write the value.");
    if (this.is("{")) throw unsupported(token, "a map", "Compare each property in its own condition.");
    this.refuse(["CASE", "EXISTS"]);
    const first = this.name("a property or a value");
    if (this.is("(")) return this.call(first);
    if (!this.take(".")) return { kind: "column", name: first, start, end };
    // After a dot, a word of Cypher is a name too.
    const name = this.name("the name of a property", true);
    return { kind: "column", table: first, name, start, end: name.end };
  }

  /** This function reads a call. Only `coalesce` of a condition and true or false has a meaning for a query. */
  private call(name: SqlName): SqlNode {
    if (name.text.toLowerCase() !== "coalesce") throw unsupported(name, `the function ${name.text}`, "Use coalesce(<condition>, true) or coalesce(<condition>, false) only.");
    this.need("(");
    const value = this.deeper(() => this.condition());
    this.need(",", ", and true or false");
    if (!this.take("TRUE") && !this.take("FALSE")) throw unsupported(this.next, "coalesce with another value than true or false", "Write true or false here.");
    const answer = this.last.text.toUpperCase() === "TRUE";
    const span = spanOf(name, this.need(")"));
    // coalesce(c, false) is true only when c is true. coalesce(c, true) is true unless c is false.
    if (!answer) return this.made({ kind: "is", value, answer: true, ...span });
    return this.made({ kind: "not", value: this.made({ kind: "is", value, answer: false, ...span }), ...span });
  }
}

/** This function reads the clauses of a Cypher text. A fault of the text throws a `TextFault`. */
export function readCypher(text: string): CypherQuery {
  return new CypherReader(text).query();
}
