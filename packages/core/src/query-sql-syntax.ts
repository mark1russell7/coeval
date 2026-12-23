/**
 * The grammar of the SQL form of `query/1`: a text becomes a tree of its clauses. query-sql.ts gives the tree its meaning.
 *
 * The grammar has one SELECT or more, with the clauses FROM, JOIN, WHERE, GROUP BY and HAVING. `UNION`, `UNION ALL`, `INTERSECT` and `EXCEPT`
 * join two of them. ORDER BY and LIMIT come after the last one. Each node has its place in the text.
 * The parts of `WITH` come before the first SELECT. A SELECT in parentheses can be a table, or the list of `IN`. It has the clauses up to HAVING.
 * A part of SQL that `query/1` does not have gives a fault that names the part, for example `OFFSET` or a subquery as a value.
 */

import type { JoinKind, QueryCell, RecursiveOperation, SetOperation, TotalFunction } from "./query-document.ts";
import { MAX_TEXT_DEPTH, MAX_TEXT_PARTS, TextFault, unsupported, type Span } from "./query-text.ts";

/** The words that cannot be a name with no quotes. The printer puts quotes around them. */
export const RESERVED_WORDS: ReadonlySet<string> = /* @__PURE__ */ (() =>
  new Set(
    "ALL AND ANY AS ASC BETWEEN BY CASE CAST CROSS CURRENT DESC DISTINCT ELSE END ESCAPE EXCEPT EXISTS FALSE FETCH FOR FROM FULL GROUP HAVING ILIKE IN INNER INTERSECT INTO IS JOIN LATERAL LEFT LIKE LIMIT NATURAL NOT NULL OFFSET ON OR ORDER OUTER OVER QUALIFY RIGHT SELECT SOME TABLE THEN TRUE UNION USING VALUES WHEN WHERE WINDOW WITH".split(" "),
  ))();

/** The total of each function name of SQL. */
const TOTALS: ReadonlyMap<string, TotalFunction> = /* @__PURE__ */ new Map([["COUNT", "count"], ["SUM", "sum"], ["MIN", "min"], ["MAX", "max"], ["AVG", "mean"], ["MEDIAN", "median"], ["PERCENTILE", "percentile"]]);

/** One name of a text. A name in quotes keeps its case. */
export interface SqlName extends Span {
  readonly text: string;
  readonly quoted: boolean;
}

/** A column: its name, and the table in front of it when the text has one. */
export interface SqlColumn extends Span {
  readonly kind: "column";
  readonly table?: SqlName | undefined;
  readonly name: SqlName;
}

/** The operations of two values. `bucket` is the text `FLOOR(x / w) * w`, with one number as each `w`. */
export type SqlMath = "add" | "subtract" | "multiply" | "divide" | "concat" | "bucket";

/** A total: its function, and its value. With no value it counts the rows. */
export interface SqlTotal extends Span {
  readonly kind: "total";
  readonly fn: TotalFunction;
  readonly value?: SqlNode | undefined;
  /** The second value of `PERCENTILE`, from 0 to 100. */
  readonly percent?: number | undefined;
}

/** A node of an expression or a condition. The meaning of the node tells which one it is. */
export type SqlNode =
  | SqlColumn
  | SqlTotal
  | (Span & { readonly kind: "value"; readonly value: QueryCell })
  | (Span & { readonly kind: "null" })
  | (Span & { readonly kind: "math"; readonly op: SqlMath; readonly args: readonly SqlNode[] })
  /** A `FLOOR` that is not a part of a bucket. The meaning refuses it. */
  | (Span & { readonly kind: "floor"; readonly value: SqlNode })
  | (Span & { readonly kind: "and" | "or"; readonly args: readonly SqlNode[] })
  | (Span & { readonly kind: "not"; readonly value: SqlNode })
  | (Span & { readonly kind: "compare"; readonly op: SqlCompare; readonly left: SqlNode; readonly right: SqlNode })
  | (Span & { readonly kind: "in"; readonly left: SqlNode; readonly list: readonly SqlNode[] })
  | (Span & { readonly kind: "in-query"; readonly left: SqlNode; readonly query: SqlCore })
  | (Span & { readonly kind: "is-null"; readonly value: SqlNode })
  /** `IS TRUE` and `IS FALSE`. A condition with no answer is not true and not false. */
  | (Span & { readonly kind: "is"; readonly value: SqlNode; readonly answer: boolean });

/** The comparisons. `is` is the comparison `IS NOT DISTINCT FROM`: it compares two cells with no value as equal. */
export type SqlCompare = "=" | "<>" | "<" | "<=" | ">" | ">=" | "is";

/** An expression of SELECT, with its name when the text has one. */
export interface SqlItem {
  readonly value: SqlNode;
  readonly as?: SqlName | undefined;
}

/** A table with its short name. With `query`, the rows of a SELECT in parentheses, and `table` is their name. */
export interface SqlTable {
  readonly table: SqlName;
  readonly as?: SqlName | undefined;
  readonly query?: SqlCore | undefined;
}

/** The clauses of one SELECT. */
export interface SqlCore extends Span {
  readonly distinct?: boolean | undefined;
  /** True when the list of SELECT starts with `*`. */
  readonly star?: Span | undefined;
  readonly items: readonly SqlItem[];
  readonly from: SqlTable;
  readonly joins: readonly (SqlTable & Span & { readonly kind?: JoinKind | undefined; readonly on: SqlNode })[];
  readonly where?: SqlNode | undefined;
  readonly groupBy: readonly SqlNode[];
  readonly having?: SqlNode | undefined;
}

/** One part of WITH. A recursive part has a second SELECT, which reads the part. */
export interface SqlPart extends Span {
  readonly name: SqlName;
  readonly query: SqlCore;
  readonly step?: (Span & { readonly op: RecursiveOperation; readonly query: SqlCore }) | undefined;
}

/** The clauses of a text: its first SELECT, the SELECT after each set operation, and the order and the limit of the full result. */
export interface SqlSelect extends SqlCore {
  readonly parts: readonly SqlPart[];
  readonly sets: readonly (Span & { readonly op: SetOperation; readonly select: SqlCore })[];
  readonly orderBy: readonly { readonly value: SqlNode; readonly direction?: "asc" | "desc" | undefined }[];
  readonly limit?: (Span & { readonly value: number }) | undefined;
}

/** This function gives the nodes below a node. */
export function partsOf(node: SqlNode): readonly SqlNode[] {
  switch (node.kind) {
    case "and":
    case "or":
    case "math":
      return node.args;
    case "not":
    case "is":
    case "is-null":
    case "floor":
      return [node.value];
    // The SELECT of the node is a query of its own, so its nodes are not below this node.
    case "in-query":
      return [node.left];
    case "total":
      return node.value === undefined ? [] : [node.value];
    case "compare":
      return [node.left, node.right];
    case "in":
      return [node.left, ...node.list];
    default:
      return [];
  }
}

/** One token: a word, a name in quotes, a text, a number, a mark or the end of the text. */
interface Token extends Span {
  readonly kind: "word" | "quoted" | "text" | "number" | "mark" | "end";
  /** The text of the token, with no quotes. */
  readonly text: string;
}

const SPACE = /(?:\s+|--[^\n]*|\/\*[^]*?\*\/)+/y;
const TOKENS: readonly (readonly [Token["kind"], RegExp])[] = [
  ["word", /[A-Za-z_][A-Za-z0-9_]*/y],
  ["number", /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y],
  ["text", /'(?:[^']|'')*'/y],
  ["quoted", /"(?:[^"]|"")+"|`(?:[^`]|``)+`/y],
  ["mark", /<>|!=|<=|>=|\|\||[-=<>+*/(),.;]/y],
];

/** Two quotes with nothing between them. A third quote makes them the start of a longer name. */
const EMPTY_NAME = /""(?!")|``(?!`)/y;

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
      if (at(EMPTY_NAME, start) !== "") throw new TextFault({ start, end: start + 2 }, `a name in quotes cannot be empty. Write the name between the two ${open}, or write '' for an empty text.`);
      if (open === "'" || open === '"' || open === "`") throw new TextFault({ start, end: text.length }, `the text has no end of this ${open}. Write ${open} at its end.`);
      const one = String.fromCodePoint(text.codePointAt(start)!);
      throw new TextFault({ start, end: start + one.length }, `SQL has no use for "${one}" here. Remove it.`);
    }
    const { kind, raw } = found;
    const end = start + raw.length;
    if (kind === "number" && /[A-Za-z0-9_.]/.test(text[end] ?? "")) throw new TextFault({ start, end: end + 1 }, `"${text.slice(start, end + 1)}" is not a number and not a name. A name starts with a letter.`);
    const quote = raw[0]!;
    tokens.push({ kind, start, end, text: kind === "text" || kind === "quoted" ? raw.slice(1, -1).replaceAll(quote + quote, quote) : raw });
    start = end + at(SPACE, end).length;
  }
  return [...tokens, { kind: "end", start: text.length, end: text.length, text: "" }];
}

/** This function gives the words for a token in a problem. */
const wordsOf = (token: Token): string => (token.kind === "end" ? "the end of the text" : token.kind === "text" ? `'${token.text}'` : `"${token.text}"`);

/** The comparisons by their mark. */
const COMPARISONS: ReadonlyMap<string, SqlCompare> = /* @__PURE__ */ new Map([["=", "="], ["<>", "<>"], ["!=", "<>"], ["<", "<"], ["<=", "<="], [">", ">"], [">=", ">="]]);

const spanOf = (first: Span, last: Span): Span => ({ start: first.start, end: last.end });

/** The parts of SQL after LIMIT or between the clauses that a query does not have, with what to write in their place. */
const OTHER_CLAUSES: ReadonlyMap<string, string> = /* @__PURE__ */ new Map([
  ["OFFSET", "Use LIMIT only."],
  ["FETCH", "Use LIMIT with a number."],
  ["WINDOW", "Remove it."],
  ["QUALIFY", "Remove it."],
  ["FOR", "Remove it."],
]);

/** The reader of the tokens. Each function reads one part of the grammar, from the token `this.next`. */
class SqlReader {
  private readonly tokens: readonly Token[];
  private index = 0;
  private depth = 0;
  /** The number of levels of each node that has parts. */
  private readonly levels = new WeakMap<SqlNode, number>();
  /** The numbers that the text has as `1.0`. */
  private readonly reals = new WeakSet<SqlNode>();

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

  /** This function refuses the next token, when it is one of the words that a query does not have. */
  private refuse(words: readonly string[], fix?: string): void {
    const word = words.find((one) => this.is(...one.split(" ")));
    if (word !== undefined) throw unsupported(spanOf(this.next, this.tokens[this.index + word.split(" ").length - 1]!), word, fix);
  }

  private list<T>(read: () => T, most = MAX_TEXT_PARTS): T[] {
    const list = [read()];
    while (this.take(",")) {
      if (list.length >= most) throw this.tooMany();
      list.push(read());
    }
    return list;
  }

  private tooMany(): TextFault {
    return new TextFault(this.next, `this part of the query has more than ${MAX_TEXT_PARTS} items. Make it smaller.`);
  }

  private isName(): boolean {
    return this.next.kind === "quoted" || (this.next.kind === "word" && !RESERVED_WORDS.has(this.next.text.toUpperCase()));
  }

  private name(wanted: string): SqlName {
    if (!this.isName()) {
      const reserved = this.next.kind === "word" ? ` ${this.next.text.toUpperCase()} is a word of SQL. Write "${this.next.text}" in double quotes to use it as a name.` : "";
      throw new TextFault(this.next, `${this.fault(wanted).message}${reserved}`);
    }
    const { kind, text, start, end } = this.next;
    this.index++;
    return { text, quoted: kind === "quoted", start, end };
  }

  /** This function reads the name after AS. A name with no AS is good too. */
  private alias(): SqlName | undefined {
    return this.take("AS") || this.isName() ? this.name("a name") : undefined;
  }

  /** This function reads one full text. */
  select(): SqlSelect {
    const parts = this.take("WITH") ? this.withParts() : [];
    if (this.next.kind === "word" && !this.is("SELECT")) this.refuse(["INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "ALTER", "VALUES", "REPLACE", "MERGE"], "A query only reads. Start it with SELECT.");
    const first = this.core();
    const sets: SqlSelect["sets"][number][] = [];
    for (;;) {
      const start = this.next;
      const op = this.setOperation();
      if (op === undefined) break;
      if (sets.length >= MAX_TEXT_PARTS) throw this.tooMany();
      const word = spanOf(start, this.last);
      const select = this.core();
      sets.push({ op, select, ...word });
    }
    const orderBy = this.take("ORDER", "BY") ? this.list(() => this.order()) : [];
    const limit = this.take("LIMIT") ? this.limit() : undefined;
    this.end();
    return { ...first, parts, sets, orderBy, limit };
  }

  /** This function reads the parts after WITH. */
  private withParts(): SqlPart[] {
    // RECURSIVE can also be the name of a part. A part that reads itself is recursive with no such word too, as in SQLite.
    if (!this.is("RECURSIVE", "AS")) this.take("RECURSIVE");
    return this.list(() => this.part());
  }

  private part(): SqlPart {
    const name = this.name("the name of a part");
    if (this.is("(")) throw unsupported(this.next, "a list of columns after the name of a part", "Give each column its name with AS in the SELECT of the part.");
    this.need("AS");
    this.refuse(["MATERIALIZED", "NOT MATERIALIZED"], "Remove it.");
    this.need("(", "( and a SELECT");
    const query = this.deeper(() => this.core());
    const start = this.next;
    const op = this.setOperation();
    const word = spanOf(start, this.last);
    let step: SqlPart["step"];
    if (op !== undefined) {
      const next = this.deeper(() => this.core());
      const own = (ref: SqlTable): boolean => ref.query === undefined && ref.table.text.toLowerCase() === name.text.toLowerCase();
      if ((op !== "union" && op !== "union-all") || ![next.from, ...next.joins].some(own)) throw unsupported(word, "a set operation in a part that does not read itself", "Make one part for each SELECT, and write the set operation after WITH.");
      step = { op, query: next, ...word };
    }
    return { name, query, step, ...spanOf(name, this.closeQuery()) };
  }

  /** This function reads the SELECT in parentheses. Its first parenthesis is read already. */
  private inner(): SqlCore {
    if (this.is("WITH")) throw unsupported(this.next, "WITH in a subquery", "Write WITH at the start of the text.");
    const query = this.deeper(() => this.core());
    this.closeQuery();
    return query;
  }

  /** This function reads the end of a SELECT in parentheses. */
  private closeQuery(): Span {
    this.refuse(["ORDER BY", "LIMIT"], "Write it one time, at the end of the text.");
    this.refuse(["UNION", "INTERSECT", "EXCEPT"], "Make one part of WITH for each SELECT.");
    return this.need(")", "a clause of SELECT or )");
  }

  /** This function reads the words of a set operation, when they are the next tokens. */
  private setOperation(): SetOperation | undefined {
    this.refuse(["INTERSECT ALL", "EXCEPT ALL"], "Only UNION has ALL. Remove ALL.");
    if (this.take("UNION", "ALL")) return "union-all";
    if (this.take("UNION")) return "union";
    if (this.take("INTERSECT")) return "intersect";
    return this.take("EXCEPT") ? "except" : undefined;
  }

  /** This function reads one SELECT, up to HAVING. */
  private core(): SqlCore {
    const start = this.need("SELECT", "SELECT");
    const distinct = this.take("DISTINCT");
    if (!distinct) this.take("ALL");
    const star = this.take("*") ? this.last : undefined;
    const items = star === undefined || this.take(",") ? this.list(() => this.item()) : [];
    this.need("FROM", "a comma or FROM");
    const from = this.table();
    const joins = this.joins();
    const where = this.take("WHERE") ? this.condition() : undefined;
    const groupBy = this.take("GROUP", "BY") ? this.groups() : [];
    const having = this.take("HAVING") ? this.condition() : undefined;
    return { ...(distinct && { distinct }), star, items, from, joins, where, groupBy, having, ...spanOf(start, this.last) };
  }

  private item(): SqlItem {
    if (this.is("*")) throw new TextFault(this.next, "write * only as the first part of SELECT.");
    const value = this.condition();
    this.refuse(["OVER"]);
    return { value, as: this.alias() };
  }

  private table(): SqlTable {
    if (this.take("(")) {
      if (!this.is("SELECT") && !this.is("WITH")) throw this.fault("a SELECT");
      const query = this.inner();
      this.take("AS");
      return { table: this.name("a name for the rows of the subquery"), query };
    }
    const table = this.name("the name of a table");
    if (this.is(".")) throw unsupported(spanOf(table, this.next), "a table of another place", "Write only the name of the table.");
    return { table, as: this.alias() };
  }

  private joins(): SqlSelect["joins"][number][] {
    const joins: SqlSelect["joins"][number][] = [];
    for (;;) {
      this.refuse(["CROSS", "NATURAL"], "Use JOIN, LEFT JOIN, RIGHT JOIN or FULL JOIN with ON.");
      if (this.is(",")) throw unsupported(this.next, "a comma between tables", "Use JOIN with ON.");
      if (joins.length >= MAX_TEXT_PARTS) throw this.tooMany();
      const start = this.next;
      let kind: JoinKind | undefined;
      if (this.take("INNER")) kind = "inner";
      else if (this.take("LEFT")) kind = "left";
      else if (this.take("RIGHT")) kind = "right";
      else if (this.take("FULL")) kind = "full";
      if (kind !== undefined && kind !== "inner") this.take("OUTER");
      if (kind !== undefined) this.need("JOIN");
      else if (!this.take("JOIN")) return joins;
      const ref = this.table();
      this.refuse(["USING"], "Use ON with the two columns.");
      this.need("ON", "ON and the columns that must be equal");
      const on = this.condition();
      joins.push({ ...ref, kind, on, ...spanOf(start, this.last) });
    }
  }

  private groups(): SqlNode[] {
    this.refuse(["ROLLUP (", "CUBE (", "GROUPING SETS"]);
    return this.list(() => this.value());
  }

  private order(): SqlSelect["orderBy"][number] {
    const value = this.value();
    const direction = this.take("ASC") ? "asc" : this.take("DESC") ? "desc" : undefined;
    this.refuse(["NULLS"], "A cell with no value is the smallest value.");
    return { value, direction };
  }

  private limit(): Span & { readonly value: number } {
    const { kind, text, start, end } = this.next;
    if (kind !== "number" || !/^\d+$/.test(text)) throw this.fault("a whole number");
    this.index++;
    if (this.is(",")) throw unsupported(this.next, "LIMIT with two numbers", "Use one number.");
    return { value: Number(text), start, end };
  }

  /** This function makes sure that the text has no more parts. */
  private end(): void {
    this.take(";");
    if (this.next.kind === "end") return;
    for (const [word, fix] of OTHER_CLAUSES) this.refuse([word], fix);
    if (["UNION", "INTERSECT", "EXCEPT"].some((word) => this.is(word))) throw new TextFault(this.next, `${this.next.text.toUpperCase()} is not at its place. Write ORDER BY and LIMIT after the last SELECT.`);
    const clause = ["SELECT", "FROM", "JOIN", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT"].find((word) => this.is(word));
    if (clause !== undefined) throw new TextFault(this.next, `${clause} is not at its place. Write each clause one time, in this order: SELECT, FROM, JOIN, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT.`);
    throw new TextFault(this.next, `the text must end before ${wordsOf(this.next)}. Is a comma, an operator or a quote absent?`);
  }

  // The conditions and the values, from the operator that binds least to the one that binds most. The names of the functions are the levels.

  /** This function reads one node one level deeper, and stops a text with too many levels. */
  private deeper<T>(read: () => T): T {
    if (++this.depth > MAX_TEXT_DEPTH) throw new TextFault(this.next, "the text has too many levels of parentheses. Make it simpler.");
    const node = read();
    this.depth--;
    return node;
  }

  /**
   * This function counts the levels of a new node, and stops a tree with too many levels.
   * `deeper` counts the parentheses that are open. But a row of operators makes levels too, and each part in parentheses can have such a row.
   */
  private made<T extends SqlNode>(node: T): T {
    const levels = partsOf(node).reduce((most, part) => Math.max(most, 1 + (this.levels.get(part) ?? 0)), 0);
    if (levels > MAX_TEXT_DEPTH) throw new TextFault(node, "the text has too many levels of parentheses and operators. Make it simpler.");
    if (levels > 0) this.levels.set(node, levels);
    return node;
  }

  private chain(kind: "and" | "or", word: string, read: () => SqlNode): SqlNode {
    const args = [read()];
    while (this.take(word)) args.push(read());
    return args.length === 1 ? args[0]! : this.made({ kind, args, ...spanOf(args[0]!, this.last) });
  }

  private condition(): SqlNode {
    return this.deeper(() => this.chain("or", "OR", () => this.chain("and", "AND", () => this.not())));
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
      const negate = this.is("NOT") && ["IN", "BETWEEN", "LIKE", "ILIKE"].some((word) => this.is("NOT", word));
      if (negate) this.index++;
      this.refuse(["LIKE", "ILIKE"], "Compare the full value, or use IN with a list.");
      let node: SqlNode;
      if (op !== undefined) {
        this.index++;
        this.refuse(["ANY", "ALL", "SOME"], "Use IN with a list.");
        const right = this.value();
        node = { kind: "compare", op, left, right, ...spanOf(left, right) };
      } else if (this.take("IN")) node = this.inList(left);
      else if (this.take("BETWEEN")) node = this.between(left);
      else if (this.take("IS")) node = this.isTest(left);
      else return left;
      left = this.made(negate ? { kind: "not", value: this.made(node), ...spanOf(left, this.last) } : node);
    }
  }

  private inList(left: SqlNode): SqlNode {
    this.need("(", "( and a list of values");
    if (this.is("SELECT") || this.is("WITH")) {
      const query = this.inner();
      return { kind: "in-query", left, query, ...spanOf(left, this.last) };
    }
    const list = this.is(")") ? [] : this.list(() => this.value(), Number.POSITIVE_INFINITY);
    const end = this.need(")", "a comma or )");
    return { kind: "in", left, list, ...spanOf(left, end) };
  }

  private between(left: SqlNode): SqlNode {
    const low = this.value();
    this.need("AND");
    const high = this.value();
    const span = spanOf(left, high);
    return { kind: "and", args: [this.made({ kind: "compare", op: ">=", left, right: low, ...span }), this.made({ kind: "compare", op: "<=", left, right: high, ...span })], ...span };
  }

  private isTest(value: SqlNode): SqlNode {
    const negate = this.take("NOT");
    let node: SqlNode;
    if (this.take("NULL")) node = { kind: "is-null", value, ...spanOf(value, this.last) };
    else if (this.take("TRUE") || this.take("FALSE")) node = { kind: "is", value, answer: this.last.text.toUpperCase() === "TRUE", ...spanOf(value, this.last) };
    else if (this.take("DISTINCT", "FROM")) {
      const right = this.value();
      const same = this.made({ kind: "compare", op: "is", left: value, right, ...spanOf(value, right) });
      // IS DISTINCT FROM is the opposite of IS NOT DISTINCT FROM, and the node has the name of the second one.
      return negate ? same : { kind: "not", value: same, ...spanOf(value, right) };
    } else throw this.fault("NULL, TRUE, FALSE or DISTINCT FROM");
    return negate ? { kind: "not", value: this.made(node), ...spanOf(value, this.last) } : node;
  }

  /**
   * This function reads a row of operations of one level. `a - b - c` is one operation with three values, and parentheses start a new operation.
   * A document takes 10 values in one operation, so a longer row starts a new operation.
   * `a * 1.0 / b` is the division of `a` by `b`: the 1.0 only keeps the fraction of two whole numbers, and printSql writes it.
   * `FLOOR(a / w) * w` at the start of a row is the bucket of `a`. In `b / FLOOR(a / w) * w` the row has another meaning, so it has no bucket.
   */
  private math(ops: ReadonlyMap<string, SqlMath>, read: () => SqlNode): SqlNode {
    let node = read();
    let open = false;
    for (let i = 0; ; i++) {
      if (i > MAX_TEXT_PARTS) throw this.tooMany();
      const op = this.next.kind === "mark" ? ops.get(this.next.text) : undefined;
      if (op === undefined) return node;
      this.index++;
      const right = read();
      const bucketed = open || op !== "multiply" ? undefined : this.bucketed(node, right);
      if (bucketed !== undefined) {
        node = this.made({ kind: "math", op: "bucket", args: [bucketed, right], ...spanOf(node, right) });
        open = true;
        continue;
      }
      const args: readonly SqlNode[] = open && node.kind === "math" && node.op === op && node.args.length < 10 ? [...node.args, right] : [op === "divide" && open ? this.dividend(node) : node, right];
      node = this.made({ kind: "math", op, args, ...spanOf(node, right) });
      open = true;
    }
  }

  /** This function gives the number `a` of the bucket `FLOOR(a / w) * w`. Another pair of values gives nothing. */
  private bucketed(floor: SqlNode, width: SqlNode): SqlNode | undefined {
    if (floor.kind !== "floor" || width.kind !== "value" || typeof width.value !== "number" || width.value <= 0) return undefined;
    const quotient = floor.value;
    if (quotient.kind !== "math" || quotient.op !== "divide") return undefined;
    const divisor = quotient.args.at(-1)!;
    if (divisor.kind !== "value" || divisor.value !== width.value) return undefined;
    // FLOOR(a / b / w) * w is the bucket of a / b.
    const args = quotient.args.slice(0, -1);
    return args.length === 1 ? args[0]! : this.made({ ...quotient, args, end: args.at(-1)!.end });
  }

  /** This function gives the first value of a division, with no `1.0` at the end of its row. */
  private dividend(node: SqlNode): SqlNode {
    if (node.kind !== "math" || node.op !== "multiply" || !this.reals.has(node.args.at(-1)!)) return node;
    const args = node.args.slice(0, -1);
    return args.length === 1 ? args[0]! : this.made({ ...node, args });
  }

  private value(): SqlNode {
    return this.math(new Map([["||", "concat"]]), () => this.math(new Map([["+", "add"], ["-", "subtract"]]), () => this.math(new Map([["*", "multiply"], ["/", "divide"]]), () => this.sign())));
  }

  private sign(): SqlNode {
    const start = this.next;
    if (this.take("+")) return this.deeper(() => this.sign());
    if (!this.take("-")) return this.primary();
    const value = this.deeper(() => this.sign());
    const span = spanOf(start, value);
    // The value -0 becomes 0, because JSON does not tell the two.
    if (value.kind === "value" && typeof value.value === "number") return { ...value, value: 0 - value.value, ...span };
    return this.made({ kind: "math", op: "subtract", args: [{ kind: "value", value: 0, ...span }, value], ...span });
  }

  private primary(): SqlNode {
    const token = this.next;
    const { start, end, text } = token;
    if (token.kind === "text" || token.kind === "number") {
      this.index++;
      const value = token.kind === "text" ? text : Number(text);
      if (value === Number.POSITIVE_INFINITY) throw new TextFault(token, "the number is too large.");
      const node: SqlNode = { kind: "value", value, start, end };
      if (text === "1.0" && token.kind === "number") this.reals.add(node);
      return node;
    }
    if (this.take("TRUE") || this.take("FALSE")) return { kind: "value", value: text.toUpperCase() === "TRUE", start, end };
    if (this.take("NULL")) return { kind: "null", start, end };
    if (this.take("(")) {
      if (this.is("SELECT") || this.is("WITH")) throw unsupported(this.next, "a subquery as a value", "Join the rows of the subquery, or compare a column with them with IN (SELECT …).");
      const inner = this.condition();
      // The place of the node keeps its parentheses, and math() does not join the node with the row around it.
      return this.made({ ...inner, start, end: this.need(")").end });
    }
    this.refuse(["CASE", "CAST", "EXISTS"]);
    // DATE '2026-12-01' is a text too, because a date of a table is a text.
    if (this.is("DATE") && this.tokens[this.index + 1]!.kind === "text") {
      this.index++;
      const day = this.primary();
      return { ...day, start };
    }
    const first = this.name("a column or a value");
    if (this.is("(")) {
      if (first.quoted) throw new TextFault(first, `"${first.text}" in quotes is a name and not a function. Write a function with no quotes, for example COUNT(*).`);
      return this.call(first);
    }
    if (!this.take(".")) return { kind: "column", name: first, start, end };
    if (this.is("*")) throw unsupported(spanOf(first, this.next), "<table>.*", "Use * for each column, or name the columns.");
    // After a dot, a word of SQL is a name too.
    if (this.next.kind === "word") {
      const word = this.next;
      this.index++;
      return { kind: "column", table: first, name: { text: word.text, quoted: false, start: word.start, end: word.end }, start, end: word.end };
    }
    const name = this.name("the name of a column");
    return { kind: "column", table: first, name, start, end: name.end };
  }

  private call(name: SqlName): SqlNode {
    if (name.text.toUpperCase() === "FLOOR") {
      this.need("(");
      const value = this.deeper(() => this.value());
      return this.made({ kind: "floor", value, ...spanOf(name, this.need(")")) });
    }
    const fn = TOTALS.get(name.text.toUpperCase());
    if (fn === undefined) throw unsupported(name, `the function ${name.text}`, `Use one of: ${[...TOTALS.keys()].join(", ")}, or the operators + - * / ||.`);
    this.need("(");
    this.refuse(["DISTINCT"]);
    const value = this.take("*") ? undefined : this.deeper(() => this.value());
    const percent = fn === "percentile" && value !== undefined ? this.percent() : undefined;
    const end = this.need(")");
    this.refuse(["FILTER (", "OVER", "WITHIN GROUP"]);
    const span = spanOf(name, end);
    // COUNT(1) counts the rows, as COUNT(*).
    if (value === undefined || (fn === "count" && value.kind === "value")) {
      if (fn !== "count") throw new TextFault(span, `${name.text.toUpperCase()} needs a column. Only COUNT takes *.`);
      return { kind: "total", fn, ...span };
    }
    return this.made({ kind: "total", fn, value, ...(percent !== undefined && { percent }), ...span });
  }

  /** This function reads the second value of PERCENTILE. `checkQuery` examines its range. */
  private percent(): number {
    this.need(",", ", and a number from 0 to 100");
    if (this.next.kind !== "number") throw this.fault("a number from 0 to 100");
    this.index++;
    return Number(this.last.text);
  }
}

/** This function reads the clauses of a SQL text. A fault of the text throws a `TextFault`. */
export function readSql(text: string): SqlSelect {
  return new SqlReader(text).select();
}
