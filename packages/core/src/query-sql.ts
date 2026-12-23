/**
 * The SQL form of `query/1`: `parseSql` gives the document of a text, and `printSql` gives the text of a document.
 *
 * ```sql
 * SELECT o.part, SUM(o.count * p.price) AS spent
 * FROM orders AS o
 * JOIN parts AS p ON o.part = p.name
 * WHERE o.day >= '2026-12-01'
 * GROUP BY o.part
 * HAVING SUM(o.count * p.price) >= 100
 * ORDER BY spent DESC
 * LIMIT 10
 * ```
 *
 * The printed text is standard SQL, and SQLite gives it the result of the evaluator. A test compares the two.
 *
 * The names:
 * - SELECT gives a computed column or a total its name with AS. Each other clause repeats the value, because SQL reads a name of SELECT only in ORDER BY.
 * - The parser finds a repeated value. A value that the query has is one column of the document, also as a part of a longer value.
 * - A value with no name, for example `SUM(o.count)` only in HAVING, gets a new name, for example `sum_count`.
 * - The parser also reads a name of SELECT in GROUP BY and HAVING, as SQLite does. WHERE cannot read it.
 *   In a query with groups, a value of SELECT can read another name of SELECT, for example `SUM(o.cost) AS spent, spent / 2 AS half`.
 * - A column with no table is a column of the one table of the query. A query with a join needs the table in front of each column.
 * - `SELECT part` names the column of the result `part`, and `SELECT o.part` names it `o.part`.
 *
 * A division of `query/1` keeps its fraction, and SQL drops the fraction of two whole numbers. Thus the printer writes `a * 1.0 / b`, and the parser reads it as `a / b`.
 *
 * SQL has no function for `bucket`. Thus the printer writes `FLOOR(a * 1.0 / 10) * 10`, and the parser reads this text and `FLOOR(a / 10) * 10` as a bucket with the width 10.
 * The two numbers are equal. The parser refuses `FLOOR` in another form. Some databases do not have `FLOOR`, for example a SQLite with no mathematical functions.
 *
 * The cells with no value follow SQL, and a filter of `query/1` follows MongoDB. Thus the two spell some conditions in different ways:
 *
 * | SQL | The filter | A cell with no value |
 * | --- | --- | --- |
 * | `x <> 1` | `{ "x": { "$ne": 1, "$exists": true } }` | does not pass |
 * | `x IS DISTINCT FROM 1` | `{ "x": { "$ne": 1 } }` | passes |
 * | `NOT (x > 1)` | `{ "x": { "$lte": 1 } }` | does not pass |
 * | `(x > 1) IS NOT TRUE` | `{ "x": { "$not": { "$gt": 1 } } }` | passes |
 *
 * The text does not keep each spelling of a document. These rules tell the document that comes back, and its result is the same:
 * - A filter comes back in one normal form, for example `{ "x": { "$eq": 1 } }` as `{ "x": 1 }`. A filter that all rows pass goes.
 *   The normal form can have more clauses than the first filter. `checkQuery` reports a filter with more than 64 clauses.
 * - A computed column or a total that is not in the result has no name in SQL. It comes back with a new name, for example `value` or `sum_cost`.
 *   When no part reads it, it goes.
 * - The computed columns and the totals come back in the order of SELECT.
 * - A computed column that is only another column goes, and each part reads that column. With `SELECT *` it stays.
 * - A `select` with each column of the groups, in their order and with no new name, goes. The result has these columns with no `select` too.
 * - A fixed value has no effect in an order, or in `by` next to another column. Thus it goes from the two.
 *
 * The queries in a query:
 * - `with` is `WITH`, and a recursive part is `WITH RECURSIVE` with `UNION` or `UNION ALL` between its first SELECT and its step.
 * - A query in the place of a table is `(SELECT …) AS late`, and `$in` with a query is `IN (SELECT …)`.
 * - A SELECT in a query names its columns, thus it has no `*`. The name of `o.part` is `part` in a part of WITH and in the place of a table, as in SQL.
 * - The parser reads `x NOT IN (SELECT …)` as a test against the cells with a value. SQL passes no row when the SELECT gives a cell with no value.
 *   Thus the printer writes `(x IN (SELECT …)) IS NOT TRUE`, which has one meaning in the two.
 *
 * The parts of more than one row set:
 * - `distinct` is `SELECT DISTINCT`, and `sets` is `UNION`, `UNION ALL`, `INTERSECT` and `EXCEPT`. ORDER BY and LIMIT come after the last SELECT.
 * - The set operations go from left to right, as SQLite reads them. Some other databases do `INTERSECT` before `UNION` and `EXCEPT`.
 * - With a set operation, ORDER BY reads the names of the columns of the first SELECT.
 * - With `SELECT *`, SQL also compares the ids of the rows, and `query/1` does not. Thus `distinct` or `sets` with `*` can give other rows.
 *   Name the columns for the same rows.
 * - `unwind` and `windows` have no text in this form. `printSql` refuses them, and the parser refuses `OVER`. The pipeline form has the two.
 * - `median` is `MEDIAN(x)`, and `percentile` is `PERCENTILE(x, 90)`. These two need a SQLite with its percentile functions.
 */

import { isRecord } from "@mark1russell7/optional/read";
import {
  isQueryOperand,
  QUERY_FORMAT,
  type ComputeOperation,
  type QueryCell,
  type QueryBody,
  type QueryCompute,
  type QueryDocument,
  type QueryExpression,
  type QueryFilter,
  type QueryGroup,
  type QueryJoin,
  type QueryOrder,
  type QueryPart,
  type QuerySelect,
  type QuerySet,
  type QueryTable,
  type QueryTotal,
  type SetOperation,
  type TotalFunction,
} from "./query-document.ts";
import { partsOf, readSql, RESERVED_WORDS, type SqlColumn, type SqlCompare, type SqlCore, type SqlItem, type SqlName, type SqlNode, type SqlSelect, type SqlTable, type SqlTotal } from "./query-sql-syntax.ts";
import { FreshNames, MAX_QUERY_TEXT, MAX_TEXT_PARTS, parseText, TextFault, unsupported, type Marks, type ParsedQueryText, type Span } from "./query-text.ts";

// =============================================================================
// The parser
// =============================================================================

/** The part of a query that reads a name. The names of SELECT exist only after the rows have their groups. */
type Reader = "rows" | "groups" | "order";

/** A value of SELECT that has a name and is not only a column. */
interface Named {
  readonly name: string;
  readonly at: Span;
  readonly value: SqlNode;
  /** The part of the document that has it: a computed column of the rows, a total, or a computed column of the groups. */
  step: "row" | "total" | "group";
}

type Filter = Readonly<Record<string, unknown>>;

/** This function gives a node and each node below it. */
const nodesOf = (node: SqlNode): SqlNode[] => [node, ...partsOf(node).flatMap(nodesOf)];

const KEYS = /* @__PURE__ */ new WeakMap<SqlNode, string>();

/** This function gives a text for a node with no places, so two equal expressions have one text. It keeps the text, because GROUP BY reads it for each value of SELECT. */
function keyOf(node: SqlNode): string {
  const key = KEYS.get(node) ?? JSON.stringify(node, (name, value: unknown) => (name === "start" || name === "end" || name === "quoted" ? undefined : value));
  KEYS.set(node, key);
  return key;
}

const FLIPPED: Readonly<Record<SqlCompare, SqlCompare>> = { "=": "=", "<>": "<>", "<": ">", "<=": ">=", ">": "<", ">=": "<=", is: "is" };
const OPPOSITE: Readonly<Record<Exclude<SqlCompare, "is">, Exclude<SqlCompare, "is">>> = { "=": "<>", "<>": "=", "<": ">=", "<=": ">", ">": "<=", ">=": "<" };
const OPERATORS: Readonly<Record<"<" | "<=" | ">" | ">=", string>> = { "<": "$lt", "<=": "$lte", ">": "$gt", ">=": "$gte" };

/** The meaning of one text: it makes the document of its clauses. */
class SqlMeaning {
  private readonly sql: SqlCore;
  private readonly marks: Marks;
  private readonly fresh = new FreshNames();
  private readonly named: Named[] = [];
  /** The values of SELECT by their name in small letters. */
  private readonly byName = new Map<string, Named>();
  /** The new names of columns in SELECT, in small letters. */
  private readonly renamed = new Map<string, SqlColumn>();
  private readonly aliases: readonly string[];
  private readonly grouped: boolean;
  private readonly compute: QueryCompute[] = [];
  /** The value of SELECT that each part of GROUP BY has. */
  private readonly groupOf = new Map<SqlNode, Named>();
  /** The columns of GROUP BY. */
  private by: readonly string[] = [];
  private readonly totals: QueryTotal[] = [];
  private readonly groupCompute: QueryCompute[] = [];
  /** A number for each value that the query has. Two equal values have one number, also when one of them reads a computed column and the other one repeats it. */
  private readonly numbers = new Map<string, number>();
  /** The number of each computed column. */
  private readonly numberOf = new Map<string, number>();
  /** The names of the computed columns by the number of their value, for the rows and for the groups. */
  private readonly known = { rows: new Map<number, string>(), groups: new Map<number, string>() };
  private parts = 0;

  /** The parts of ORDER BY that this SELECT reads. Only the first SELECT of a text has them. */
  private readonly orderBy: SqlSelect["orderBy"];
  /** True when another query reads the rows by the names of the columns. Then each column has the name that SQL gives it. */
  private readonly rows: boolean;

  constructor(sql: SqlCore, marks: Marks, orderBy: SqlSelect["orderBy"] = [], more: readonly string[] = [], rows = false) {
    this.rows = rows;
    this.sql = sql;
    this.marks = marks;
    this.orderBy = orderBy;
    this.aliases = [...[sql.from, ...sql.joins].map((ref) => tableName(ref.as ?? ref.table)), ...more];
    this.grouped = sql.groupBy.length > 0 || sql.having !== undefined || [...sql.items, ...orderBy].some((one) => nodesOf(one.value).some((node) => node.kind === "total"));
    this.fresh.keep([...this.aliases, ...sql.items.flatMap((one) => one.as?.text ?? [])]);
  }

  /** This function makes the parts of the document that one SELECT gives, and its order. */
  body(): { readonly body: QueryBody; readonly order: readonly QueryOrder[] } {
    const { sql, marks } = this;
    const from = this.table(sql.from);
    const joins = sql.joins.map((join, i) => this.join(join, i + 1));
    // The names of SELECT come before each clause that reads them.
    const items = sql.items.map((item) => this.item(item));
    this.place();
    for (const one of this.named) if (one.step === "row") this.add(this.compute, one.name, one.at, this.expression(one.value, "rows", one), one.value);
    this.by = sql.groupBy.map((node) => this.groupColumn(node));
    for (const one of this.named) if (one.step === "total") this.addTotal(one.name, one.at, one.value as SqlTotal, one);
    for (const one of this.named) if (one.step === "group") this.add(this.groupCompute, one.name, one.at, this.argument(one.value, "groups", one), one.value);
    const where = sql.where === undefined ? undefined : this.filter(sql.where, "rows");
    const having = sql.having === undefined ? undefined : this.filter(sql.having, "groups");
    const order = this.orderBy.map(({ value, direction }): QueryOrder => marks.set({ column: this.target(value, "order"), ...(direction !== undefined && { direction }) }, { column: value }));
    // "HAVING 1 = 1" makes one group with no total. A document needs a total for it.
    if (this.grouped && this.by.length === 0 && this.totals.length === 0) this.totals.push(marks.set({ as: this.fresh.total("count", undefined), fn: "count" }, { as: sql.having, fn: sql.having }));
    const select = this.select(items);
    const group: QueryGroup = {
      ...(this.by.length > 0 && { by: marks.set(this.by, Object.fromEntries(sql.groupBy.map((node, i) => [String(i), node]))) }),
      ...(this.totals.length > 0 && { totals: this.totals }),
      ...(this.groupCompute.length > 0 && { compute: this.groupCompute }),
      ...(having !== undefined && { having }),
    };
    const body: QueryBody = {
      from,
      ...(joins.length > 0 && { joins }),
      ...(this.compute.length > 0 && { compute: this.compute }),
      ...(where !== undefined && { where }),
      ...(this.grouped && { group }),
      ...(select !== undefined && { select }),
      ...(sql.distinct === true && { distinct: true }),
    };
    return { body: marks.set(body, this.groupSpan()), order };
  }

  /** This function gives the place of the group of a SELECT with HAVING. */
  groupSpan(): { readonly group?: Span | undefined } {
    return this.sql.having === undefined ? {} : { group: this.sql.having };
  }

  // The tables

  private table({ table, as, query }: SqlTable): QueryTable {
    if (query !== undefined) return this.marks.set({ table: tableName(table), query: innerBody(query, this.marks, true) }, { table, query });
    return this.marks.set({ table: tableName(table), ...(as !== undefined && { as: tableName(as) }) }, { table, as });
  }

  private join(join: SqlCore["joins"][number], index: number): QueryJoin {
    const alias = this.aliases[index]!;
    const pairs = join.on.kind === "and" ? join.on.args : [join.on];
    this.count(join.on, pairs.length);
    const on = pairs.map((pair) => {
      if (pair.kind !== "compare" || pair.op !== "=" || pair.left.kind !== "column" || pair.right.kind !== "column") throw unsupported(pair, "ON with another condition than equal columns", "Write <column> = <column>, with AND between two pairs. Put each other condition in WHERE.");
      const sides = [pair.left, pair.right].map((node) => ({ node, column: this.column(node as SqlColumn, "rows") }));
      const right = sides.findLast((side) => side.column.startsWith(`${alias}.`));
      if (right === undefined) throw new TextFault(pair, `ON needs a column of the table "${alias}".`);
      const left = sides.find((side) => side !== right)!;
      return this.marks.set({ left: left.column, right: right.column }, { left: left.node, right: right.node });
    });
    const spans = Object.fromEntries(pairs.map((pair, i) => [String(i), pair]));
    return this.marks.set({ ...this.table(join), ...(join.kind !== undefined && { kind: join.kind }), on: this.marks.set(on, spans) }, { table: join.table, as: join.as, on: join.on });
  }

  // The names

  /** This function keeps one part of SELECT. A value that is not only a column gets a name, and `SELECT *` also gives a name to a column. */
  private item({ value, as }: SqlItem): { readonly node: SqlNode; readonly as?: SqlName | undefined; readonly named?: Named } {
    if (value.kind === "column" && this.sql.star === undefined) {
      if (as !== undefined) this.renamed.set(as.text.toLowerCase(), value);
      return { node: value, as };
    }
    if (value.kind === "column" && as === undefined) throw new TextFault(value, "* has this column. Give the column a new name with AS, or remove it.");
    const name = as?.text ?? (value.kind === "total" ? this.fresh.total(value.fn, value.value?.kind === "column" ? value.value.name.text : undefined) : this.fresh.make("value"));
    const named: Named = { name, at: as ?? value, value, step: "row" };
    this.keep(named);
    return { node: value, named };
  }

  private keep(named: Named): void {
    this.named.push(named);
    const key = named.name.toLowerCase();
    if (!this.byName.has(key)) this.byName.set(key, named);
  }

  /** This function finds the part of the document that has each named value. GROUP BY can name a value of SELECT, or repeat it. */
  private place(): void {
    const { sql, named } = this;
    if (named.length > MAX_TEXT_PARTS) throw new TextFault(named[MAX_TEXT_PARTS]!.at, `the query has more than ${MAX_TEXT_PARTS} named values. Make it smaller.`);
    if (!this.grouped) return;
    for (const one of named) one.step = one.value.kind === "total" ? "total" : "group";
    // Two names can have one value. Each part of GROUP BY takes one of them, and the other one is a column of the groups.
    for (const node of sql.groupBy) {
      const one = named.find((value) => value.step === "group" && this.isGroupOf(node, value));
      if (one !== undefined) {
        one.step = "row";
        this.groupOf.set(node, one);
      }
    }
  }

  private find(name: SqlName): Named | undefined {
    const found = this.byName.get(name.text.toLowerCase());
    return found !== undefined && sameName(found.name, name) ? found : undefined;
  }

  /** This function tells if a part of GROUP BY is a value of SELECT. A value that reads a column with its own name does not hide that column. */
  private isGroupOf(node: SqlNode, one: Named): boolean {
    if (keyOf(node) === keyOf(one.value)) return true;
    return node.kind === "column" && node.table === undefined && sameName(one.name, node.name) && !nodesOf(one.value).some((part) => part.kind === "column" && sameName(one.name, part.name));
  }

  /** This function gives the name of a column in the document. `self` is the named value around the column: a value does not read its own name. */
  private column(node: SqlColumn, reader: Reader, self?: Named): string {
    const { name, table } = node;
    if (table !== undefined) {
      const alias = tableName(table);
      if (!this.aliases.includes(alias)) throw new TextFault(table, `the query has no table "${table.text}". Its tables are: ${this.aliases.join(", ")}.`);
      return `${alias}.${name.text}`;
    }
    if (reader !== "rows") {
      const value = this.find(name);
      if (value !== undefined && value !== self) return value.name;
      // A new name of SELECT is only for HAVING and ORDER BY, and not for a value.
      const column = self === undefined ? this.renamed.get(name.text.toLowerCase()) : undefined;
      if (column !== undefined && column.name !== name) return this.column(column, "rows");
    }
    if (this.aliases.length === 1) return `${this.aliases[0]!}.${name.text}`;
    throw new TextFault(node, `write the table in front of "${name.text}", for example ${this.aliases[0]!}.${name.text}. The query has more than one table.`);
  }

  // The values

  private add(list: QueryCompute[], as: string, at: Span, value: QueryExpression, node: Span): string {
    this.count(at);
    list.push(this.marks.set({ as, value }, { as: at, value: node }));
    const known = this.known[list === this.compute ? "rows" : "groups"];
    const number = this.number(value);
    if (!known.has(number)) known.set(number, as);
    this.numberOf.set(as, number);
    return as;
  }

  /** This function gives the number of a value. The number of a computed column is the number of its value. */
  private number(value: QueryExpression): number {
    const computed = "column" in value ? this.numberOf.get(value.column) : undefined;
    if (computed !== undefined) return computed;
    const key = JSON.stringify("op" in value ? [value.op, ...value.args.map((arg) => this.number(arg))] : value);
    const number = this.numbers.get(key) ?? this.numbers.size;
    this.numbers.set(key, number);
    return number;
  }

  /** This function gives the computed column that has a value. The groups have their own columns, and those of GROUP BY. */
  private columnWith(value: QueryExpression, reader: Reader): string | undefined {
    const number = this.number(value);
    const row = this.known.rows.get(number);
    if (reader === "rows" || !this.grouped) return row;
    return row !== undefined && this.by.includes(row) ? row : this.known.groups.get(number);
  }

  private count(at: Span, parts = 1): void {
    this.parts += parts;
    if (this.parts > MAX_TEXT_PARTS) throw new TextFault(at, `the query has more than ${MAX_TEXT_PARTS} conditions and values. Make it smaller.`);
  }

  private addTotal(as: string, at: Span, node: SqlTotal, self?: Named): string {
    this.count(at);
    const column = this.totalColumn(node, self);
    this.totals.push(this.marks.set({ as, fn: node.fn, ...(column !== undefined && { column }), ...(node.percent !== undefined && { percent: node.percent }) }, { as: at, fn: node, column: node.value, percent: node }));
    return as;
  }

  private totalColumn(node: SqlTotal, self?: Named): string | undefined {
    if (node.value === undefined) return undefined;
    const inner = nodesOf(node.value).find((one) => one.kind === "total");
    if (inner !== undefined) throw new TextFault(inner, "a total cannot be in another total.");
    return node.value.kind === "column" ? this.column(node.value, "rows", self) : this.computed(node.value, "rows");
  }

  /** This function gives the total of a node. A total that the query has keeps its name. */
  private total(node: SqlTotal, reader: Reader): string {
    if (reader === "rows" || !this.grouped) throw new TextFault(node, "a total cannot be in WHERE, GROUP BY or ON. Put the condition in HAVING.");
    const column = this.totalColumn(node);
    const known = this.totals.find((one) => one.fn === node.fn && one.column === column && one.percent === node.percent);
    return known?.as ?? this.addTotal(this.fresh.total(node.fn, column), node, node);
  }

  /** This function gives the name of a computed column for a value with no name. A value that the query has keeps its name. */
  private computed(node: SqlNode, reader: Reader): string {
    const value = this.expression(node, reader);
    return this.columnWith(value, reader) ?? this.add(reader === "rows" || !this.grouped ? this.compute : this.groupCompute, this.fresh.make("value"), node, value, node);
  }

  /** This function gives the column that a clause reads: a column, a total or a computed column. */
  private target(node: SqlNode, reader: Reader): string {
    if (node.kind === "column") return this.column(node, reader);
    if (node.kind === "total") return this.total(node, reader);
    if (node.kind === "value" && reader === "order") throw fixedValue(node, "ORDER BY");
    return this.computed(node, reader);
  }

  /** This function gives the column of one part of GROUP BY. */
  private groupColumn(node: SqlNode): string {
    const value = this.groupOf.get(node) ?? this.named.find((one) => one.step === "row" && this.isGroupOf(node, one));
    if (value !== undefined) return value.name;
    if (node.kind === "value") throw fixedValue(node, "GROUP BY");
    // A new name of SELECT is good here too. The column of a name that reads itself is the same column.
    const renamed = node.kind === "column" && node.table === undefined ? this.renamed.get(node.name.text.toLowerCase()) : undefined;
    return renamed === undefined ? this.target(node, "rows") : this.column(renamed, "rows");
  }

  private expression(node: SqlNode, reader: Reader, self?: Named): QueryExpression {
    switch (node.kind) {
      case "column":
        return this.marks.set({ column: this.column(node, reader, self) }, { column: node });
      case "value":
        return this.marks.set({ value: node.value }, { value: node });
      case "total":
        return this.marks.set({ column: this.total(node, reader) }, { column: node });
      case "math": {
        const args = this.marks.set(node.args.map((arg) => this.argument(arg, reader, self)), Object.fromEntries(node.args.map((arg, i) => [String(i), arg])));
        return this.marks.set({ op: node.op, args }, { args: node });
      }
      case "floor":
        throw unsupported(node, "FLOOR in another form than a bucket", "Write FLOOR(x / 10) * 10, with one number above 0 at the two places.");
      case "null":
        throw unsupported(node, "NULL as a value", "Use IS NULL in a condition.");
      default:
        throw unsupported(node, "a condition as a value", "Put the condition in WHERE or HAVING.");
    }
  }

  /** This function gives one value of an operation. An operation that the query has as a computed column becomes that column. */
  private argument(node: SqlNode, reader: Reader, self?: Named): QueryExpression {
    const value = this.expression(node, reader, self);
    const column = node.kind === "math" ? this.columnWith(value, reader) : undefined;
    return column === undefined ? value : this.marks.set({ column }, { column: node });
  }

  // The conditions

  private filter(node: SqlNode, reader: Reader): QueryFilter | undefined {
    const filter = this.pack(this.terms(node, reader, true));
    return Object.keys(filter).length === 0 ? undefined : filter;
  }

  /**
   * This function gives the filters that must all pass, so that a condition has the answer `answer`. Each filter has one key.
   * A comparison with no value has no answer in SQL: it is not true, and NOT does not make it true. Thus NOT goes down to each comparison.
   */
  private terms(node: SqlNode, reader: Reader, answer: boolean): Filter[] {
    switch (node.kind) {
      case "and":
      case "or": {
        if ((node.kind === "and") === answer) return node.args.flatMap((arg) => this.terms(arg, reader, answer));
        const filters = node.args.map((arg) => ({ arg, filter: this.pack(this.terms(arg, reader, answer)) }));
        // An OR in an OR is one list.
        const list = filters.flatMap(({ arg, filter }) => (onlyKey(filter) === "$or" ? (filter["$or"] as Filter[]).map((one) => ({ arg, filter: one })) : [{ arg, filter }]));
        return [this.list("$or", node, list)];
      }
      case "not":
        return this.terms(node.value, reader, !answer);
      case "is": {
        // "x IS TRUE" always has an answer. Its opposite is also good for a condition with no answer.
        if (answer) return this.terms(node.value, reader, node.answer);
        return [this.opposite(node, this.pack(this.terms(node.value, reader, node.answer)))];
      }
      case "is-null":
        return [this.test(node.value, reader, { $exists: !answer }, node)];
      case "value":
        if (typeof node.value === "boolean") return node.value === answer ? [] : [this.list("$nor", node, [{ arg: node, filter: {} }])];
        break;
      case "column":
        return [this.test(node, reader, answer, node)];
      case "in": {
        const values = node.list.map((one) => this.literal(one));
        const list = this.marks.set(values, Object.fromEntries(node.list.map((one, i) => [String(i), one])));
        // "x NOT IN ()" is true for each cell, also for one with no value.
        return [this.test(node.left, reader, answer ? { $in: list } : { $nin: list, ...(list.length > 0 && { $exists: true }) }, node)];
      }
      case "in-query": {
        const operand = this.marks.set({ query: innerBody(node.query, this.marks, false) }, { query: node.query });
        return [this.test(node.left, reader, answer ? { $in: operand } : { $nin: operand, $exists: true }, node)];
      }
      case "compare":
        return [this.compare(node, reader, answer)];
      default:
        break;
    }
    throw new TextFault(node, "this is not a condition. Compare the value with another one, for example o.count > 3.");
  }

  private compare(node: Extract<SqlNode, { readonly kind: "compare" }>, reader: Reader, answer: boolean): Filter {
    const isValue = (one: SqlNode): boolean => one.kind === "value" || one.kind === "null";
    // Two fixed values also have an answer, for example 1 = 1. The left one is then a computed column.
    const [left, op, right] = node.left.kind === "null" || (isValue(node.left) && !isValue(node.right)) ? [node.right, FLIPPED[node.op], node.left] : [node.left, node.op, node.right];
    if (!isValue(right)) {
      const quoted = [node.left, node.right].some((one) => one.kind === "column" && (one.table ?? one.name).quoted) ? " Write a text in single quotes, because double quotes are for names." : " Compute their difference, and compare it with a value.";
      throw unsupported(node, "a comparison of two columns", quoted.trim());
    }
    if (op === "is") {
      if (right.kind === "null") return this.test(left, reader, { $exists: !answer }, node);
      const value = this.literal(right);
      return this.test(left, reader, answer ? value : { $ne: value }, right);
    }
    const value = this.literal(right);
    const real = answer ? op : OPPOSITE[op];
    if (real === "=") return this.test(left, reader, value, right);
    return this.test(left, reader, real === "<>" ? { $ne: value, $exists: true } : { [OPERATORS[real]]: value }, right);
  }

  private literal(node: SqlNode): QueryCell {
    if (node.kind === "null") throw new TextFault(node, "a comparison with NULL is never true in SQL. Use IS NULL or IS NOT NULL.");
    if (node.kind !== "value") throw unsupported(node, "a comparison of two columns", "Write a fixed value here.");
    return node.value;
  }

  /** This function makes the filter of one column. */
  private test(node: SqlNode, reader: Reader, condition: unknown, at: Span): Filter {
    this.count(at);
    const column = this.target(node, reader);
    if (isRecord(condition)) this.marks.set(condition, Object.fromEntries(Object.keys(condition).map((key) => [key, at])));
    return this.marks.set({ [column]: condition }, { [column]: node });
  }

  private list(key: "$or" | "$nor", at: Span, list: readonly { readonly arg: Span; readonly filter: Filter }[]): Filter {
    const filters = this.marks.set(list.map((one) => one.filter), Object.fromEntries(list.map((one, i) => [String(i), one.arg])));
    return this.marks.set({ [key]: filters }, { [key]: at });
  }

  /** This function gives the filter that passes each row that another filter does not pass. */
  private opposite(node: Span, filter: Filter): Filter {
    const key = onlyKey(filter);
    if (key === "$or") return this.marks.set({ $nor: filter["$or"] }, { $nor: node });
    if (key === undefined || key.startsWith("$")) return this.list("$nor", node, [{ arg: node, filter }]);
    const condition = filter[key];
    const operator = isRecord(condition) ? onlyKey(condition) : "$eq";
    const operand = isRecord(condition) ? condition[operator ?? ""] : condition;
    const opposite = operator === "$eq" ? { $ne: operand } : operator === "$in" ? { $nin: operand } : { $not: condition };
    this.marks.set(opposite, Object.fromEntries(Object.keys(opposite).map((one) => [one, node])));
    return this.marks.set({ [key]: opposite }, { [key]: this.marks.get(filter, key) });
  }

  /** This function joins filters that must all pass. Two filters of one column become one, when their operators permit it. The others go to `$and`. */
  private pack(terms: readonly Filter[]): Filter {
    const packed: Record<string, unknown>[] = [];
    for (const term of terms) {
      if (!packed.some((one) => this.merge(one, term))) {
        const one = {};
        this.merge(one, term);
        packed.push(one);
      }
    }
    return packed.length > 1 ? { $and: packed } : (packed[0] ?? {});
  }

  /** This function adds a filter with one key to another filter, or gives false when the two do not fit. */
  private merge(into: Record<string, unknown>, term: Filter): boolean {
    const key = Object.keys(term)[0]!;
    const span = this.marks.get(term, key);
    if (!Object.hasOwn(into, key)) {
      into[key] = term[key];
      this.marks.set(into, { [key]: span });
      return true;
    }
    if (key.startsWith("$")) return false;
    const [a, b] = [into[key], term[key]].map((one) => (isRecord(one) ? one : this.marks.set({ $eq: one }, { $eq: span }))) as [Filter, Filter];
    if (Object.keys(b).some((operator) => Object.hasOwn(a, operator) && JSON.stringify(a[operator]) !== JSON.stringify(b[operator]))) return false;
    const both = { ...a, ...b };
    this.marks.set(both, Object.fromEntries(Object.keys(both).map((operator) => [operator, this.marks.get(a, operator) ?? this.marks.get(b, operator)])));
    into[key] = both;
    return true;
  }

  // The columns of the result

  private select(items: readonly ReturnType<SqlMeaning["item"]>[]): QuerySelect[] | undefined {
    const { star } = this.sql;
    if (star !== undefined) {
      if (this.grouped) throw new TextFault(star, "a query with groups or totals names its columns. Write the columns of GROUP BY and the totals in the place of *.");
      return undefined;
    }
    const select = items.map(({ node, as, named }): QuerySelect => {
      if (named !== undefined) return this.marks.set({ column: named.name }, { column: named.at });
      const { table, name } = node as SqlColumn;
      const column = this.column(node as SqlColumn, "rows");
      // The name of the result is the name in the text. The id of a row has no such name, because a name starts with a letter.
      const short = as?.text ?? ((table === undefined || this.rows) && !name.text.startsWith("_") ? name.text : undefined);
      return this.marks.set({ column, ...(short !== undefined && { as: short }) }, { column: node, as: as ?? node });
    });
    const all = [...this.by, ...this.totals.map((one) => one.as), ...this.groupCompute.map((one) => one.as)];
    const isDefault = this.grouped && select.length === all.length && select.every((one, i) => one.as === undefined && one.column === all[i]);
    return isDefault ? undefined : select;
  }
}

/** This function gives the id of a table. SQL does not tell "Orders" from "orders", and the ids are in small letters. */
function tableName({ text, quoted }: SqlName): string {
  return quoted ? text : text.toLowerCase();
}

const sameName = (known: string, { text, quoted }: SqlName): boolean => (quoted ? known === text : known.toLowerCase() === text.toLowerCase());

/** This function gives the fault of a fixed value in GROUP BY or ORDER BY. SQL reads a number there as the place of a column in SELECT. */
function fixedValue(node: Extract<SqlNode, { readonly kind: "value" }>, clause: string): TextFault {
  return typeof node.value === "number" ? unsupported(node, `${clause} with the number of a column`, "Write the name of the column.") : new TextFault(node, "name a column here, not a value.");
}

/** This function gives the key of a record with one key. */
function onlyKey(record: Filter): string | undefined {
  const keys = Object.keys(record);
  return keys.length === 1 ? keys[0] : undefined;
}

/**
 * This function gives the parts of a document that one SELECT gives, and its order. Another text form with the meaning of SQL uses it.
 * `more` has the short names of the tables that the other form adds in its own way, for example with steps along links.
 */
export function bodyOfSql(sql: SqlCore, marks: Marks, orderBy: SqlSelect["orderBy"], more: readonly string[]): { readonly body: QueryBody; readonly order: readonly QueryOrder[] } {
  return new SqlMeaning(sql, marks, orderBy, more).body();
}

/** This function gives the parts of the document that a SELECT in a query gives. `rows` tells that the query reads its columns by their names. */
function innerBody(sql: SqlCore, marks: Marks, rows: boolean): QueryBody {
  if (sql.star !== undefined) throw unsupported(sql.star, "* in a SELECT in a query", "Name the columns.");
  return new SqlMeaning(sql, marks, [], [], rows).body().body;
}

/** This function makes the document of the clauses of a text. */
function documentOf(sql: SqlSelect, marks: Marks): QueryDocument {
  const parts = sql.parts.map(({ name, query, step }): QueryPart => {
    const recursive = step === undefined ? undefined : marks.set({ op: step.op, query: innerBody(step.query, marks, true) }, { op: step, query: step.query });
    return marks.set({ as: tableName(name), query: innerBody(query, marks, true), ...(recursive !== undefined && { recursive }) }, { as: name, query, recursive: step?.query });
  });
  const first = new SqlMeaning(sql, marks, sql.orderBy);
  const { body, order } = first.body();
  const sets = sql.sets.map(({ op, select, start, end }): QuerySet => {
    const query = new SqlMeaning(select, marks).body().body;
    return marks.set({ op, query }, { op: { start, end }, query: select });
  });
  const query: QueryDocument = {
    format: QUERY_FORMAT,
    ...(parts.length > 0 && { with: marks.set(parts, Object.fromEntries(sql.parts.map((one, i) => [String(i), one]))) }),
    ...body,
    ...(sets.length > 0 && { sets: marks.set(sets, Object.fromEntries(sql.sets.map((one, i) => [String(i), one]))) }),
    ...(order.length > 0 && { order }),
    ...(sql.limit !== undefined && { limit: sql.limit.value }),
  };
  return marks.set(query, { limit: sql.limit, ...first.groupSpan() });
}

/** This function reads a SQL text and gives its `query/1` document, or the problems with their places. It starts no query. */
export function parseSql(text: string): ParsedQueryText {
  return parseText(text, (marks) => documentOf(readSql(text), marks));
}

// =============================================================================
// The printer
// =============================================================================

const TOTAL_WORDS: Readonly<Record<TotalFunction, string>> = { count: "COUNT", sum: "SUM", min: "MIN", max: "MAX", mean: "AVG", median: "MEDIAN", percentile: "PERCENTILE" };
const SET_WORDS: Readonly<Record<SetOperation, string>> = { union: "UNION", "union-all": "UNION ALL", intersect: "INTERSECT", except: "EXCEPT" };
const MATH: Readonly<Record<ComputeOperation, { readonly mark: string; readonly level: number }>> = {
  concat: { mark: "||", level: 0 },
  add: { mark: "+", level: 1 },
  subtract: { mark: "-", level: 1 },
  multiply: { mark: "*", level: 2 },
  divide: { mark: "/", level: 2 },
  // The text of a bucket is a FLOOR times its width.
  bucket: { mark: "*", level: 2 },
};
const SIGNS: Readonly<Record<string, string>> = { $gt: ">", $gte: ">=", $lt: "<", $lte: "<=" };

const nameText = (name: string): string => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED_WORDS.has(name.toUpperCase()) ? name : `"${name.replaceAll('"', '""')}"`);

/** This function gives the text of a column. The first dot is between the table and the column. */
function columnText(column: string): string {
  const dot = column.indexOf(".");
  return dot === -1 ? nameText(column) : `${nameText(column.slice(0, dot))}.${nameText(column.slice(dot + 1))}`;
}

function cellText(value: unknown): string {
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  throw new TypeError("a value of the query is not a text, a number, true or false. Check the document with checkQuery first.");
}

const tableText = (ref: QueryTable): string => (ref.query !== undefined ? `${innerText(ref.query)} AS ${nameText(ref.table)}` : `${nameText(ref.table)}${ref.as === undefined ? "" : ` AS ${nameText(ref.as)}`}`);

/** This function gives the text of a query in a query, on one line. */
const innerText = (query: QueryBody): string => `(${selectText(query, [], false).lines.join(" ")})`;

/** The text of a value: a column, a fixed value, an operation or a total. */
interface ValueText {
  readonly text: string;
  /** The operation of the text. A text with none needs no parentheses. */
  readonly op?: ComputeOperation | undefined;
  /** The fixed value of the text. */
  readonly fixed?: QueryCell | undefined;
  /** True when the text has a total. */
  readonly total?: boolean | undefined;
}

/** The texts of the computed columns and the totals by their name. A column of a table is not in it. */
type ValueTexts = ReadonlyMap<string, ValueText>;

const namedText = (column: string, names: ValueTexts): ValueText => names.get(column) ?? { text: columnText(column) };

/** This function refuses a text that is too long for a parser. A chain of computed columns can make it, when each one reads the one before it two times. */
function short(text: string): string {
  if (text.length > MAX_QUERY_TEXT) throw new RangeError(`the SQL text of the query has more than ${MAX_QUERY_TEXT} characters, because SQL repeats the value of a computed column at each use. Use fewer computed columns that read other ones.`);
  return text;
}

/** This function gives the text of a value. A computed column in it becomes its value, because no clause of standard SQL reads a name of SELECT in a value. */
function valueText(value: QueryExpression, names: ValueTexts): ValueText {
  if ("column" in value) return namedText(value.column, names);
  if ("value" in value) return { text: cellText(value.value), fixed: value.value };
  const { op } = value;
  if (op === "bucket") {
    const { text, total } = valueText({ op: "divide", args: value.args }, names);
    return { text: short(`FLOOR(${text}) * ${valueText(value.args[1]!, names).text}`), op, total };
  }
  const { mark, level } = MATH[op];
  const args = value.args.map((arg) => valueText(arg, names));
  const texts = args.map(({ text, op: inner }, i) => {
    // The parser reads "a - b - c" as one operation. Thus the parentheses keep an operation in an operation.
    const plain = inner === undefined || (level > 0 && (MATH[inner].level > level || (MATH[inner].level === level && i === 0 && inner !== op)));
    return plain ? text : `(${text})`;
  });
  // SQL drops the fraction of 1 / 2. Thus the first value of a division has a fraction: 1.0 / 2, and a * 1.0 / b.
  if (op === "divide" && args[0]!.op !== "divide") texts[0] += typeof args[0]!.fixed !== "number" ? " * 1.0" : /^-?\d+$/.test(texts[0]!) ? ".0" : "";
  return { text: short(texts.join(` ${mark} `)), op, total: args.some((arg) => arg.total === true) };
}

const totalText = ({ fn, column, percent }: QueryTotal, names: ValueTexts): ValueText => ({ text: `${TOTAL_WORDS[fn]}(${column === undefined ? "*" : namedText(column, names).text}${percent === undefined ? "" : `, ${cellText(percent)}`})`, total: true });

/**
 * The words of the conditions of one text form. SQL has its words. Another form can write a condition in other words with the same meaning,
 * and its parser then gives the same filter.
 */
export interface ConditionWords {
  /** This function gives the text of a fixed value. */
  readonly cell: (value: unknown) => string;
  /** The condition that is always true. */
  readonly yes: string;
  /** The condition that is not true for a row. */
  readonly no: string;
  /** This function gives the text of a list of values for IN, from the text of each value. */
  readonly list: (cells: readonly string[]) => string;
  /** This function gives the condition that a column is not equal to a value. A cell with no value passes it. */
  readonly distinct: (column: string, cell: string) => string;
  /** This function gives the condition that another condition is not true. A condition with no answer is not true. */
  readonly notTrue: (condition: string) => string;
  /** This function gives the condition that the cell of a column is not in a list. A cell with no value does not pass it. */
  readonly notIn: (column: string, list: string) => string;
  /** This function gives the text of the cells of a query for IN. A form with no such query throws. */
  readonly query: (query: QueryBody) => string;
}

/** The words of the conditions of SQL. */
const SQL_WORDS: ConditionWords = {
  cell: cellText,
  yes: "TRUE",
  no: "FALSE",
  list: (cells) => `(${cells.join(", ")})`,
  distinct: (column, cell) => `${column} IS DISTINCT FROM ${cell}`,
  notTrue: (condition) => `(${condition}) IS NOT TRUE`,
  notIn: (column, list) => `${column} NOT IN ${list}`,
  query: (query) => innerText(query),
};

/** A condition as text. `loose` tells that the text has an AND or an OR with no parentheses around it. */
interface ConditionText {
  readonly text: string;
  readonly loose: boolean;
}

const tight = (text: string): ConditionText => ({ text, loose: false });
const closed = ({ text, loose }: ConditionText): string => (loose ? `(${text})` : text);

/** This function joins conditions with AND or OR. An empty list is true for AND, and it is not true for OR. A condition is one time in an AND. */
function joined(conditions: readonly ConditionText[], word: "AND" | "OR", words: ConditionWords): ConditionText {
  const texts = new Set<string>();
  const list = conditions.filter(({ text }) => word === "OR" || (!texts.has(text) && texts.add(text)));
  if (list.length === 1) return list[0]!;
  return list.length === 0 ? tight(word === "AND" ? words.yes : words.no) : { text: list.map(closed).join(` ${word} `), loose: true };
}

/** This function gives the conditions of one operator of a column. `exists` tells that the filter also refuses a cell with no value. */
function operatorText(column: string, operator: string, operand: unknown, exists: boolean, words: ConditionWords): ConditionText {
  switch (operator) {
    case "$eq":
      return tight(operand === null ? `${column} IS NULL` : `${column} = ${words.cell(operand)}`);
    case "$ne":
      return tight(operand === null ? `${column} IS NOT NULL` : exists ? `${column} <> ${words.cell(operand)}` : words.distinct(column, words.cell(operand)));
    case "$gt":
    case "$gte":
    case "$lt":
    case "$lte":
      return tight(`${column} ${SIGNS[operator]!} ${words.cell(operand)}`);
    case "$exists":
      return tight(operand === true ? `${column} IS NOT NULL` : `${column} IS NULL`);
    case "$in":
    case "$nin": {
      if (isQueryOperand(operand)) {
        const text = `${column} IN ${words.query(operand.query)}`;
        return tight(operator === "$in" ? text : words.notTrue(text));
      }
      const values = operand as readonly unknown[];
      const cells = values.filter((one) => one !== null);
      const none = cells.length < values.length;
      const list = words.list(cells.map(words.cell));
      // Standard SQL has no empty list. No cell is in it, so the condition has one answer for each cell.
      if (values.length === 0) return tight(operator === "$in" ? words.no : exists ? `${column} IS NOT NULL` : words.yes);
      if (operator === "$in") return none ? joined([...(cells.length > 0 ? [tight(`${column} IN ${list}`)] : []), tight(`${column} IS NULL`)], "OR", words) : tight(`${column} IN ${list}`);
      if (cells.length === 0) return tight(`${column} IS NOT NULL`);
      return tight(none || exists ? words.notIn(column, list) : words.notTrue(`${column} IN ${list}`));
    }
    case "$not":
      return tight(words.notTrue(conditionText(column, operand, words).text));
    default:
      throw new TypeError(`the filter has the operator "${operator}", which a query does not have. Check the document with checkQuery first.`);
  }
}

function conditionText(column: string, condition: unknown, words: ConditionWords): ConditionText {
  if (!isRecord(condition)) return operatorText(column, "$eq", condition, false, words);
  const exists = condition["$exists"] === true;
  const entries = Object.entries(condition);
  // "x <> 1" and "x NOT IN (1)" refuse a cell with no value, so IS NOT NULL is not necessary with them.
  const refuses = exists && entries.some(([operator, operand]) => (operator === "$ne" && operand !== null) || (operator === "$nin" && (operand as readonly unknown[]).length > 0));
  return joined(entries.filter(([operator]) => !refuses || operator !== "$exists").map(([operator, operand]) => operatorText(column, operator, operand, exists, words)), "AND", words);
}

function filterText(filter: unknown, column: (name: string) => string, words: ConditionWords): ConditionText {
  const conditions = Object.entries(filter as Filter).map(([key, condition]): ConditionText => {
    if (!key.startsWith("$")) return conditionText(column(key), condition, words);
    const list = (condition as readonly unknown[]).map((one) => filterText(one, column, words));
    if (key === "$nor") return tight(words.notTrue(joined(list, "OR", words).text));
    return joined(list, key === "$and" ? "AND" : "OR", words);
  });
  return joined(conditions, "AND", words);
}

/**
 * This function gives the text of a filter as a condition of another text form with the meaning of SQL.
 * `column` gives the text of each column, and `words` the words of the form.
 */
export function conditionOfFilter(filter: QueryFilter, column: (name: string) => string, words: ConditionWords): string {
  return filterText(filter, column, words).text;
}

/** This function gives the names of the columns in the text of a filter. A condition with an empty list is TRUE or FALSE, and its text has no column. */
function filterColumns(filter: unknown): string[] {
  return Object.entries((filter ?? {}) as Filter).flatMap(([key, condition]) => {
    if (key.startsWith("$")) return (condition as readonly unknown[]).flatMap(filterColumns);
    return conditionText("a", condition, SQL_WORDS).text === conditionText("b", condition, SQL_WORDS).text ? [] : [key];
  });
}

/** The lines of one SELECT, and those of its ORDER BY. */
interface SelectText {
  readonly lines: readonly string[];
  readonly orders: readonly string[];
}

/**
 * This function gives the text of one SELECT, up to HAVING, and the parts of the ORDER BY that reads its columns.
 * With `compound`, the SELECT is one side of a set operation, and ORDER BY reads the names of its result.
 */
function selectText(query: QueryBody, order: readonly QueryOrder[], compound: boolean): SelectText {
  const { from, joins = [], compute = [], where, group } = query;
  for (const part of ["unwind", "windows"] as const) if (query[part] !== undefined) throw new RangeError(`the SQL form does not have "${part}". Use the pipeline form of the document.`);
  const names = new Map<string, ValueText>();
  for (const { as, value } of compute) names.set(as, valueText(value, names));
  for (const total of group?.totals ?? []) names.set(total.as, totalText(total, names));
  for (const { as, value } of group?.compute ?? []) names.set(as, valueText(value, names));
  const groupColumns = [...(group?.by ?? []), ...[...(group?.totals ?? []), ...(group?.compute ?? [])].map((one) => one.as)];
  // With no select and no group, the result has the columns of each table, and * gives them.
  const star = query.select === undefined && group === undefined;
  const select: readonly QuerySelect[] = query.select ?? (star ? compute.map((one) => one.as) : groupColumns).map((column) => ({ column }));
  const items = select.map(({ column, as }) => {
    const name = as ?? (names.has(column) ? column : undefined);
    return `${namedText(column, names).text}${name === undefined ? "" : ` AS ${nameText(name)}`}`;
  });

  // ORDER BY reads a name of SELECT. But in "SELECT o.part, o.count + 1 AS part" the name "part" has two meanings, so that name is not good there.
  const plain = new Set(select.filter((one) => one.as === undefined && !names.has(one.column)).map((one) => one.column.slice(one.column.indexOf(".") + 1).toLowerCase()));
  const named = star && !compound ? [] : select.filter((one) => (names.has(one.column) && !plain.has((one.as ?? one.column).toLowerCase())) || (compound && one.as !== undefined));
  const shown = new Map(named.map((one) => [one.column, nameText(one.as ?? one.column)]));
  // A fixed value does not change the order or the groups, and SQL reads a number there as the place of a column in SELECT.
  const isFixed = (column: string): boolean => namedText(column, names).fixed !== undefined;
  const orders = order.filter((one) => !isFixed(one.column)).map(({ column, direction }) => `${shown.get(column) ?? namedText(column, names).text}${direction === undefined ? "" : ` ${direction.toUpperCase()}`}`);
  const keys = [...new Set((group?.by ?? []).filter((column) => !isFixed(column)).map((column) => namedText(column, names).text))];
  // With only fixed values, the rows are one group, or no group when there is no row. The operation is not the place of a column.
  if (group?.by !== undefined && keys.length === 0) keys.push("1 + 0");

  const isFilter = (filter: unknown): boolean => filter !== undefined && Object.keys(filter as Filter).length > 0;
  const columnOf = (column: string): string => namedText(column, names).text;
  const having = isFilter(group?.having) ? [filterText(group?.having, columnOf, SQL_WORDS)] : [];
  // A query with no GROUP BY has one group only when its text has a total.
  const read = [...select, ...order].map((one) => one.column).concat(filterColumns(group?.having));
  if (group !== undefined && keys.length === 0 && !read.some((column) => names.get(column)?.total === true)) having.push(tight("COUNT(*) >= 0"));
  return {
    orders,
    lines: [
      `SELECT ${query.distinct === true ? "DISTINCT " : ""}${[...(star ? ["*"] : []), ...items].join(", ")}`,
      `FROM ${tableText(from)}`,
      ...joins.map((join) => `${join.kind === undefined ? "" : `${join.kind.toUpperCase()} `}JOIN ${tableText(join)} ON ${join.on.map((pair) => `${columnText(pair.left)} = ${columnText(pair.right)}`).join(" AND ")}`),
      ...(isFilter(where) ? [`WHERE ${filterText(where, columnOf, SQL_WORDS).text}`] : []),
      ...(keys.length > 0 ? [`GROUP BY ${keys.join(", ")}`] : []),
      ...(having.length > 0 ? [`HAVING ${joined(having, "AND", SQL_WORDS).text}`] : []),
    ],
  };
}

/**
 * This function gives the SQL text of a document. The document must be good: `checkQuery` or `parseQuery` gives such a document.
 *
 * @throws RangeError for a document with `unwind` or `windows`, and when the text is longer than `MAX_QUERY_TEXT`, which no parser reads.
 */
export function printSql(query: QueryDocument): string {
  const { sets = [], order = [], limit } = query;
  const first = selectText(query, order, sets.length > 0);
  const parts = (query.with ?? []).map(({ as, query: body, recursive }) => {
    const lines = [...selectText(body, [], false).lines, ...(recursive === undefined ? [] : [SET_WORDS[recursive.op], ...selectText(recursive.query, [], false).lines])];
    return [`${nameText(as)} AS (`, ...lines.map((line) => `  ${line}`), ")"].join("\n");
  });
  const word = query.with?.some((part) => part.recursive !== undefined) === true ? "WITH RECURSIVE" : "WITH";
  return short(
    [
      ...(parts.length > 0 ? [`${word} ${parts.join(",\n")}`] : []),
      ...first.lines,
      ...sets.flatMap(({ op, query: body }) => [SET_WORDS[op], ...selectText(body, [], true).lines]),
      ...(first.orders.length > 0 ? [`ORDER BY ${first.orders.join(", ")}`] : []),
      ...(limit === undefined ? [] : [`LIMIT ${limit}`]),
    ].join("\n"),
  );
}
