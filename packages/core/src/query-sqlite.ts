/**
 * The SQLite form of `query/1`: `compileSqlite` gives SQL text with parameters, and SQLite gives the result of the reference evaluator for it.
 *
 * The SQL text of `printSql` is for a person: it has the values and the names of the document. The text of this module is for a store:
 *
 * - The text has no value of the document. Each value is a parameter `?`, in the order of the list `parameters`.
 * - The text has no name of the document. Each table and each column has its stored name from the name map of the caller (`SqliteNames`).
 *   The short names, the computed columns and the totals get new names: `t0`, `c0` and `s0`.
 * - Each part of the document is one layer of a `WITH` clause, in the order of the evaluator. Thus a computed column can read the columns before it.
 * - Each query of `sets` has its own layers, and the set operations join the last layers from left to right, as SQLite does.
 * - Each named part, and each query in a query, has its own layers before the layers that read it.
 * - A recursive part is one recursive layer. Its step is one `SELECT`, because SQLite permits the name of the part only in the `FROM` of the step.
 *   A layer after it counts its rows: more rows than the limit make SQLite throw, and `sqliteStopOf` gives the limit for that error.
 * - SQLite can be without `median` and `percentile`. Thus a layer gives each cell its rank in its group, and the total interpolates between two ranks.
 * - The result has the columns in the order of `columns`. `readSqliteRows` gives the rows of the evaluator from the rows of SQLite.
 *
 * The store keeps the cells in this form (`sqliteCellOf` gives the stored cell of a value):
 *
 * | Type | The stored cell |
 * | --- | --- |
 * | `number` | A `REAL` or an `INTEGER` |
 * | `yes-no` | `1` for true, `0` for false |
 * | `text`, `date`, `link`, `ref`, and the ids of the rows (`_id`) | A `TEXT`, in a column with the affinity `TEXT` or no affinity |
 * | `list` | The JSON text of the list, as `sqliteListOf` gives it |
 * | A cell with no value | `NULL` |
 *
 * The SQL keeps the rules of the evaluator:
 *
 * - A join through a `ref` column compares the stored ref with the stored id of the linked row. A column of ids with numbers changes the matches: SQLite then reads the ref `01` as 1.
 * - The arithmetic is on `REAL` values, from left to right. A result that is not a finite number is `NULL`, and -0 becomes 0.
 * - Each condition of a filter is 0 or 1, and not `NULL`. Thus `$not` and `$nor` keep the rules of the filter language: a cell with no value passes `$ne`, and fails `$gt`.
 * - A total with no `by` gives one row, also with no row. `count` of no cell is 0, and each other total of no cell is `NULL`.
 * - `unwind` reads the list with `json_each`. An element whose type in JSON is not the type of the column is `NULL`.
 * - A window is a window function of SQLite. `SUM` with an order has the default frame, which has all the ties of a row. `LAG` has each column of the row after its order.
 * - A `right` or `full` join needs SQLite 3.39 or newer.
 * - `bucket` needs a SQLite with its mathematical functions, because it uses `FLOOR`. The SQLite of Node.js has them.
 *
 * These parts differ by design. A test shows each one:
 *
 * | Part | The evaluator | SQLite |
 * | --- | --- | --- |
 * | The order of ties | Rows with equal values of `order` keep the order of the caller. | The rows have the order of the plan of SQLite. Thus a limit can keep other rows of the last tie. |
 * | The collation of text | Texts sort by their UTF-16 code units. | The collation `BINARY` sorts by the bytes of UTF-8, thus by the code points. |
 * | A sum with a fraction | `sum` and `mean` add from left to right. | `SUM` and `AVG` add with compensation (Kahan-Babuska-Neumaier). |
 * | A cell of a wrong type | The cell has no value. | The SQL reads the stored cell. The store must keep the form of the table above. |
 * | The limits | A step with too many rows, or a query at the end of its time, stops. | The text has a limit only on the rows of each recursive part. The host sets its limits on the connection. |
 * | The steps of a recursive part | A part with too many steps stops the query. | The text does not count the steps. A part with no end stops at the limit on its rows. SQLite does not read a part whose rows can change nothing, so that part stops nothing. |
 *
 * The collation differs only where the first different characters of two texts are one from U+E000 to U+FFFF and one above U+FFFF.
 * It changes `order`, `$gt`, `$gte`, `$lt`, `$lte`, `min` and `max`. Equality and groups do not change.
 *
 * The type of an empty total does not differ: `SUM` of no cell is `NULL`, as in the evaluator. (The pipeline form of MongoDB gives 0.)
 *
 * The filters follow the rules of the filter language of `@procedures/client/query`, the rules of MongoDB. A filter language with other rules gives other results in the evaluator.
 */

import { pointerText } from "@mark1russell7/optional/schema";
import {
  aliasOf,
  checkSources,
  isQueryOperand,
  MAX_QUERY_ROWS,
  queriesIn,
  storedTables,
  columnsOfTable,
  isCellOf,
  ROW_ID_COLUMN,
  tablesOfQuery,
  type CheckedBody,
  type ComputeOperation,
  type FilterLanguage,
  type JoinKind,
  type QueryBody,
  type QueryCell,
  type QueryColumn,
  type QueryColumnType,
  type QueryCompute,
  type QueryDocument,
  type QueryExpression,
  type QueryFilter,
  type QueryOrder,
  type QueryPart,
  type QueryProblem,
  type QueryStop,
  type QueryTable,
  type QueryTables,
  type QueryTotal,
  type QueryUnwind,
  type QueryWindow,
  type SetOperation,
} from "./query-document.ts";
import { NO_END, sourcesOf, type ReadEnd } from "./query-sqlite-keys.ts";
import { compileSpan } from "./query-telemetry.ts";

/** The stored names of one table. The catalog of the store gives them. A person does not see them. */
export interface SqliteTableNames {
  /** The stored name of the table. */
  readonly table: string;
  /** The stored name of the column with the id of each row. */
  readonly id: string;
  /** The stored name of each field, by the name of the field in the query. */
  readonly fields: Readonly<Record<string, string>>;
}

/** The stored names of each table, by the id of the table in the query. */
export type SqliteNames = ReadonlyMap<string, SqliteTableNames>;

/** One parameter of the SQL text. A yes-no value is `1` or `0`. */
export type SqliteParameter = string | number;

/** One table that the SQL text reads, by the short name of the text. */
export interface SqliteSource {
  /** The short name in the text and in the plan of SQLite, for example `t0`. */
  readonly name: string;
  /** The id of the table in the query. */
  readonly table: string;
  /** The columns of a good index for the filter: each column with an equality, and then one column with a range or the order. */
  readonly filter: readonly string[];
  /** The columns of a good index for each part of an `$or`, when each part has one. SQLite reads one index for each part. */
  readonly either?: readonly (readonly string[])[];
  /** The columns of a good index for the join. The first table of a query has none. */
  readonly join: readonly string[];
  /** This value is true when the limit of the text can end the read of the table before its last row. */
  readonly stops: boolean;
}

/** The SQL text of a document for SQLite. */
export interface SqliteQuery {
  /** The SQL text. It has no value and no name of the document. */
  readonly text: string;
  /** The values of the parameters `?` of the text, in their order. */
  readonly parameters: readonly SqliteParameter[];
  /** The columns of the result, in the order of the columns of SQLite. */
  readonly columns: readonly QueryColumn[];
  /** The tables that the text reads, in their order. `explainSqlite` reads a plan with them. */
  readonly sources: readonly SqliteSource[];
}

/** The limits of a compile. */
export interface SqliteLimits {
  /** The most rows of each recursive part. The default is `MAX_QUERY_ROWS`. */
  readonly rows?: number | undefined;
}

/** The result of a compile: the SQL text, or each problem of the document and of the name map. */
export type CompiledSqlite = { readonly ok: true; readonly sql: SqliteQuery } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** This function gives the stored cell of a value of a column. A yes-no value is `1` or `0`. No value, or a value of a wrong type, is `null`. */
export function sqliteCellOf(type: QueryColumnType, value: unknown): SqliteParameter | null {
  if (!isCellOf(type, value)) return null;
  return typeof value === "boolean" ? Number(value) : value;
}

/** This function gives the stored cell of a list: its JSON text. A value that is not a list is `null`. */
export function sqliteListOf(value: unknown): string | null {
  return Array.isArray(value) ? JSON.stringify(value) : null;
}

/** This function gives the rows of the evaluator from the rows of SQLite. Each row of SQLite is the list of its cells, in the order of `columns`. */
export function readSqliteRows(columns: readonly QueryColumn[], rows: readonly (readonly unknown[])[]): Readonly<Record<string, QueryCell | null>>[] {
  return rows.map((row) =>
    Object.fromEntries(
      columns.map(({ name, type }, i) => {
        const cell = row[i];
        if (cell === null || cell === undefined) return [name, null];
        if (type === "yes-no") return [name, cell !== 0 && cell !== 0n];
        return [name, typeof cell === "bigint" ? Number(cell) : (cell as QueryCell)];
      }),
    ),
  );
}

/**
 * This function gives the limit that an error of SQLite tells about. A recursive part with too many rows gives `rows`. Each other error gives undefined.
 * The text of `compileSqlite` makes the error `integer overflow` for this limit only, because its other arithmetic is on `REAL` values.
 */
export function sqliteStopOf(error: unknown): QueryStop | undefined {
  return error instanceof Error && error.message.includes("integer overflow") ? "rows" : undefined;
}

/** This function gives a name of SQL in double quotes. The name map can have any text but the NUL character. */
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The signs of the operations on numbers. */
const SIGNS: Readonly<Record<Exclude<ComputeOperation, "concat" | "bucket">, string>> = { add: "+", subtract: "-", multiply: "*", divide: "/" };

/** The signs of the order operators of a filter. */
const ORDER_SIGNS: Readonly<Record<string, string>> = { $gt: ">", $gte: ">=", $lt: "<", $lte: "<=" };

/** The words of SQL of each kind of a join. */
const JOIN_WORDS: Readonly<Record<JoinKind, string>> = { inner: "JOIN", left: "LEFT JOIN", right: "RIGHT JOIN", full: "FULL JOIN" };

/** The words of SQL of each set operation. */
const SET_WORDS: Readonly<Record<SetOperation, string>> = { union: "UNION", "union-all": "UNION ALL", intersect: "INTERSECT", except: "EXCEPT" };

/** The words that `json_each` has for the elements of each type. */
const JSON_WORDS: Readonly<Record<QueryColumnType, string>> = { number: "'integer', 'real'", "yes-no": "'true', 'false'", text: "'text'", date: "'text'", link: "'text'", ref: "'text'" };

/** This function gives the SQL of the direction of an order. */
const directionOf = ({ direction }: QueryOrder): string => (direction === "desc" ? "DESC" : "ASC");

/** This function gives the SQL of a finite number or `NULL`. `9e999` is an infinity in SQLite, and NaN is `NULL`. The `+ 0` makes -0 into 0. */
const finite = (sql: string): string => `(NULLIF(NULLIF(${sql}, 9e999), -9e999) + 0)`;

/** The SQL of each column. The SQL of a column can have parameters, so each use of a column asks for it again. */
type Scope = Pick<ReadonlyMap<string, string>, "get">;

/** The rows of a part or of a query in a query. It has a layer, and the column of that layer for each column of the result. */
interface NamedLayer {
  readonly layer: string;
  readonly names: readonly string[];
  readonly columns: readonly string[];
}

/** The tables of one query with their joins. */
interface JoinedTables {
  /** The text after `FROM`. */
  readonly from: string;
  /** The SQL of each column. */
  readonly stored: ReadonlyMap<string, string>;
}

/** The parts of one compile. The text grows from left to right, thus `parameters` keeps the order of the `?` marks. */
class SqliteCompile {
  readonly parameters: SqliteParameter[] = [];
  readonly sources: SqliteSource[] = [];
  private readonly layers: string[] = [];
  private readonly tables: QueryTables;
  private readonly names: SqliteNames;
  private readonly bodies: ReadonlyMap<QueryBody, CheckedBody>;
  private readonly limit: number;
  private readonly parts = new Map<string, NamedLayer>();
  private readonly nested = new Map<QueryBody, NamedLayer>();
  /** The count of the short names of the tables and the layers in `FROM`. */
  private aliases = 0;
  private columns = 0;

  constructor(tables: QueryTables, names: SqliteNames, bodies: ReadonlyMap<QueryBody, CheckedBody>, limit: number) {
    this.tables = tables;
    this.names = names;
    this.bodies = bodies;
    this.limit = limit;
  }

  /** This function adds a value as a parameter, and gives its mark. */
  private value(cell: QueryCell): string {
    this.parameters.push(typeof cell === "boolean" ? Number(cell) : cell);
    return "?";
  }

  /** This function gives a new name of a column. */
  private fresh(): string {
    return `c${this.columns++}`;
  }

  /** This function adds a layer, and gives its name. */
  private layer(body: string): string {
    this.layers.push(`s${this.layers.length} AS (${body})`);
    return `s${this.layers.length - 1}`;
  }

  /** This function gives the name of a table in SQL, and the SQL name of each of its columns. A part and a query are a layer, and `isStored` is false for them. */
  private source(ref: QueryTable): { readonly table: string; readonly columns: readonly (readonly [string, string])[]; readonly isStored: boolean } {
    const own = ref.query === undefined ? this.parts.get(ref.table) : this.nested.get(ref.query);
    if (own !== undefined) return { table: own.layer, columns: own.names.map((name, i) => [name, own.columns[i]!]), isStored: false };
    const stored = this.names.get(ref.table)!;
    const fields = columnsOfTable(this.tables.get(ref.table)!).map(({ name }) => [name, quoted(stored.fields[name]!)] as const);
    return { table: quoted(stored.table), columns: [[ROW_ID_COLUMN, quoted(stored.id)], ...fields], isStored: true };
  }

  /** This function gives the tables of a query with their joins. `end` tells how the text ends the read of the tables. */
  private joined(query: QueryBody, end: ReadEnd = NO_END): JoinedTables {
    const stored = new Map<string, string>();
    const short: (string | undefined)[] = [];
    const refs = [query.from, ...(query.joins ?? [])].map((ref) => {
      const { table, columns, isStored } = this.source(ref);
      // Each table and each layer of the text has its own short name, also in the queries of `sets`. Thus a step of a plan names one table.
      const name = `t${this.aliases++}`;
      short.push(isStored ? name : undefined);
      for (const [field, column] of columns) stored.set(`${aliasOf(ref)}.${field}`, `${name}.${column}`);
      // A list is a column of the first layer only when the query unwinds it.
      for (const { column } of query.unwind ?? []) if (column.startsWith(`${aliasOf(ref)}.`)) stored.set(column, `${name}.${quoted(this.names.get(ref.table)!.fields[column.slice(aliasOf(ref).length + 1)]!)}`);
      return `${table} AS ${name}`;
    });
    this.sources.push(...sourcesOf(query, short, end));
    const joins = (query.joins ?? []).map((join, i) => {
      const on = join.on.map((pair) => `${stored.get(pair.left)!} = ${stored.get(pair.right)!}`);
      return ` ${JOIN_WORDS[join.kind ?? "inner"]} ${refs[i + 1]!} ON ${on.join(" AND ")}`;
    });
    return { from: refs[0]! + joins.join(""), stored };
  }

  /** The first layer: the tables with their joins. Each column of each table gets a new name. */
  private first(query: QueryBody, scope: Map<string, string>, end: ReadEnd): string {
    const { from, stored } = this.joined(query, end);
    const items = [...stored].map(([name, source]) => {
      const fresh = this.fresh();
      scope.set(name, fresh);
      return `${source} AS ${fresh}`;
    });
    return this.layer(`SELECT ${items.join(", ")} FROM ${from}`);
  }

  private expression(value: QueryExpression, scope: Scope): string {
    if ("column" in value) return scope.get(value.column)!;
    if ("value" in value) return this.value(value.value);
    const { op } = value;
    if (op === "concat") return `(${value.args.map((arg) => this.expression(arg, scope)).join(" || ")})`;
    const real = value.args.map((arg) => `CAST(${this.expression(arg, scope)} AS REAL)`);
    // The text has the width two times, so its value is a parameter two times.
    if (op === "bucket") return finite(`(FLOOR(${real.join(" / ")}) * CAST(${this.expression(value.args[1]!, scope)} AS REAL))`);
    return finite(real.reduce((left, right) => `(${left} ${SIGNS[op]} ${right})`));
  }

  /** This function adds one layer for each list: a row for each element. */
  private unwind(from: string, lists: readonly QueryUnwind[], types: readonly QueryColumnType[], scope: Map<string, string>): string {
    let last = from;
    for (const [i, { column, as, keep }] of lists.entries()) {
      const type = types[i]!;
      const fresh = this.fresh();
      const value = type === "number" ? "CAST(u.value AS REAL)" : "u.value";
      last = this.layer(`SELECT ${last}.*, CASE WHEN u.type IN (${JSON_WORDS[type]}) THEN ${value} END AS ${fresh} FROM ${last} ${keep === true ? "LEFT JOIN" : "JOIN"} json_each(${last}.${scope.get(column)!}) AS u ON 1`);
      scope.set(as, fresh);
    }
    return last;
  }

  /** This function gives the SQL of one window. `others` has the columns of the row, which decide the order of the ties of `lag`. */
  private window({ fn, column, by = [], order = [] }: QueryWindow, others: readonly string[], scope: Scope): string {
    const cells = order.map((one) => `${scope.get(one.column)!} ${directionOf(one)}`);
    if (fn === "lag") cells.push(...others.filter((name) => !order.some((one) => one.column === name)).map((name) => scope.get(name)!));
    const partition = by.length === 0 ? [] : [`PARTITION BY ${by.map((name) => scope.get(name)!).join(", ")}`];
    const over = `OVER (${[...partition, ...(cells.length === 0 ? [] : [`ORDER BY ${cells.join(", ")}`])].join(" ")})`;
    if (fn === "rank") return `RANK() ${over}`;
    return fn === "lag" ? `LAG(${scope.get(column!)!}) ${over}` : finite(`SUM(CAST(${scope.get(column!)!} AS REAL)) ${over}`);
  }

  /** This function adds one layer for each window. */
  private windows(from: string, windows: readonly QueryWindow[], columns: readonly string[], scope: Map<string, string>): string {
    let last = from;
    const others = [...columns];
    for (const one of windows) {
      const fresh = this.fresh();
      last = this.layer(`SELECT *, ${this.window(one, others, scope)} AS ${fresh} FROM ${last}`);
      scope.set(one.as, fresh);
      others.push(one.as);
    }
    return last;
  }

  /** This function adds one layer for each computed column. */
  private compute(from: string, columns: readonly QueryCompute[], scope: Map<string, string>): string {
    let last = from;
    for (const column of columns) {
      const value = this.expression(column.value, scope);
      const fresh = this.fresh();
      scope.set(column.as, fresh);
      last = this.layer(`SELECT *, ${value} AS ${fresh} FROM ${last}`);
    }
    return last;
  }

  /** This function gives the SQL of `cell IS value`, which is 0 or 1. */
  private equal(column: () => string, value: unknown): string {
    return value === null ? `(${column()} IS NULL)` : `(${column()} IS ${this.value(value as QueryCell)})`;
  }

  /** This function gives the SQL that tells if a query has the cell of a column. The SQL is 0 or 1. */
  private member(column: () => string, query: QueryBody): string {
    const { layer, columns } = this.nested.get(query)!;
    return `COALESCE(${column()} IN (SELECT ${columns[0]!} FROM ${layer} WHERE ${columns[0]!} IS NOT NULL), 0)`;
  }

  /** This function gives the SQL that keeps the rows with one of some values. SQLite finds the rows of an `IN` in one step of an index. */
  private oneOf(column: () => string, list: readonly unknown[]): string {
    const values = list.filter((one) => one !== null);
    const parts: string[] = [];
    // The text of a column can have parameters, so it comes before the values.
    if (values.length > 0) parts.push(`${column()} IN (${values.map((one) => this.value(one as QueryCell)).join(", ")})`);
    if (values.length < list.length) parts.push(`${column()} IS NULL`);
    return parts.length === 0 ? "0" : `(${parts.join(" OR ")})`;
  }

  /**
   * This function gives the SQL of the condition of one column. With `exact`, the SQL is 0 or 1.
   * Else a comparison with no value can be `NULL`, and `WHERE` drops that row too. SQLite then finds the rows of the comparison in an index.
   */
  private condition(column: () => string, condition: unknown, exact: boolean): string {
    if (typeof condition !== "object" || condition === null) return this.equal(column, condition);
    const parts = Object.entries(condition).map(([operator, operand]) => {
      switch (operator) {
        case "$eq":
          return this.equal(column, operand);
        case "$ne":
          return `(NOT ${this.equal(column, operand)})`;
        case "$in":
        case "$nin": {
          const list = operand as readonly unknown[];
          if (operator === "$in" && !exact && !isQueryOperand(operand)) return this.oneOf(column, list);
          const any = isQueryOperand(operand) ? this.member(column, operand.query) : list.length === 0 ? "0" : `(${list.map((one) => this.equal(column, one)).join(" OR ")})`;
          return operator === "$in" ? any : `(NOT ${any})`;
        }
        case "$exists":
          return `(${column()} IS ${operand === true ? "NOT NULL" : "NULL"})`;
        case "$not":
          return `(NOT ${this.condition(column, operand, true)})`;
        default: {
          const compare = `${column()} ${ORDER_SIGNS[operator]!} ${this.value(operand as QueryCell)}`;
          return exact ? `COALESCE(${compare}, 0)` : `(${compare})`;
        }
      }
    });
    return `(${parts.join(" AND ")})`;
  }

  /** This function gives the SQL of a filter. With `exact`, the SQL is 0 or 1, because a `NOT` reads it. */
  private filter(filter: QueryFilter, scope: Scope, exact = false): string {
    const parts = Object.entries(filter).map(([key, condition]) => {
      if (key !== "$and" && key !== "$or" && key !== "$nor") return this.condition(() => scope.get(key)!, condition, exact);
      const list = (condition as readonly QueryFilter[]).map((one) => this.filter(one, scope, exact || key === "$nor"));
      if (key === "$and") return `(${list.join(" AND ")})`;
      const any = `(${list.join(" OR ")})`;
      return key === "$or" ? any : `(NOT ${any})`;
    });
    return parts.length === 0 ? "1" : `(${parts.join(" AND ")})`;
  }

  private total({ fn, column }: QueryTotal, scope: ReadonlyMap<string, string>): string {
    if (column === undefined) return "COUNT(*)";
    const cell = scope.get(column)!;
    switch (fn) {
      case "count":
        return `COUNT(${cell})`;
      case "sum":
        return finite(`SUM(CAST(${cell} AS REAL))`);
      case "mean":
        return finite(`AVG(CAST(${cell} AS REAL))`);
      default:
        return `${fn.toUpperCase()}(${cell})`;
    }
  }

  /**
   * This function adds the layer of one quantile: the rank of each cell in its group, and the place of the quantile between two ranks.
   * It gives that layer, and the total of a group over it. The formula is that of the linear method of the evaluator.
   */
  private quantile(from: string, cell: string, by: readonly string[], share: number): { readonly layer: string; readonly total: string } {
    const [rank, at] = [this.fresh(), this.fresh()];
    // The cells with no value are their own partition, so they have no rank among the cells with a value.
    const window = `PARTITION BY ${[...by, `${cell} IS NULL`].join(", ")}`;
    const layer = this.layer(`SELECT *, ROW_NUMBER() OVER (${window} ORDER BY ${cell}) AS ${rank}, (COUNT(${cell}) OVER (${window}) - 1) * ${this.value(share)} AS ${at} FROM ${from}`);
    const low = `CAST(${at} AS INTEGER)`;
    const pick = (place: string): string => `MAX(CASE WHEN ${cell} IS NOT NULL AND ${rank} = ${place} THEN CAST(${cell} AS REAL) END)`;
    const part = `MAX(CASE WHEN ${cell} IS NOT NULL THEN ${at} - ${low} END)`;
    const [a, b] = [pick(`${low} + 1`), pick(`${low} + 1 + (${at} > ${low})`)];
    return { layer, total: finite(`${a} + ${part} * (${b} - ${a})`) };
  }

  /** This function adds the layers of each query in a query. They come before the layers of the query, so the parameters keep their order. */
  private prepare(query: QueryBody): void {
    for (const one of queriesIn(query)) if (!this.nested.has(one)) this.nested.set(one, this.named(one));
  }

  /** This function adds the layers of a query whose rows another query reads. */
  private named(query: QueryBody): NamedLayer {
    const { last, scope } = this.body(query);
    const { columns, sources } = this.bodies.get(query)!;
    const cells = sources.map((name) => scope.get(name)!);
    const names = columns.map((column) => column.name);
    if (query.distinct !== true) return { layer: last, names, columns: cells };
    const fresh = cells.map(() => this.fresh());
    return { layer: this.layer(`SELECT DISTINCT ${cells.map((cell, i) => `${cell} AS ${fresh[i]!}`).join(", ")} FROM ${last}`), names, columns: fresh };
  }

  /** This function gives the step of a recursive part as one `SELECT`. The value of a computed column is in each place that reads the column. */
  private step(query: QueryBody): string {
    const { from, stored } = this.joined(query);
    const computed = new Map((query.compute ?? []).map((column) => [column.as, column.value]));
    const scope: Scope = { get: (name) => (computed.has(name) ? this.expression(computed.get(name)!, scope) : stored.get(name)) };
    const items = this.bodies.get(query)!.sources.map((name) => scope.get(name)!);
    return `SELECT ${items.join(", ")} FROM ${from}${query.where === undefined ? "" : ` WHERE ${this.filter(query.where, scope)}`}`;
  }

  /** This function adds the layers of one named part. */
  private part({ as, query, recursive }: QueryPart): void {
    const first = this.named(query);
    this.parts.set(as, first);
    if (recursive === undefined) return;
    this.prepare(recursive.query);
    const [all, columns] = [`s${this.layers.length}`, first.columns.map(() => this.fresh())];
    this.parts.set(as, { layer: all, names: first.names, columns });
    // The limit of the recursive layer keeps one row too many, which the next layer then finds.
    const step = `${SET_WORDS[recursive.op]} ${this.step(recursive.query)} LIMIT ${this.value(this.limit + 1)}`;
    this.layers.push(`${all}(${columns.join(", ")}) AS (SELECT ${first.columns.join(", ")} FROM ${first.layer} ${step})`);
    // abs() of the smallest integer throws. The count is the outer loop of the join, so SQLite counts the rows before it reads one of them.
    const count = `SELECT abs(-9223372036854775807 - (COUNT(*) > ${this.value(this.limit)})) AS n FROM ${all}`;
    this.parts.set(as, { layer: this.layer(`SELECT ${columns.map((column) => `${all}.${column}`).join(", ")} FROM (${count}) AS g CROSS JOIN ${all} WHERE g.n > 0`), names: first.names, columns });
  }

  /** This function adds the layers of one query, and gives its last layer and the name of each column of the query in it. */
  private body(query: QueryBody, end: ReadEnd = NO_END): { readonly last: string; readonly scope: ReadonlyMap<string, string> } {
    this.prepare(query);
    let scope = new Map<string, string>();
    const { elements, cells } = this.bodies.get(query)!;
    let last = this.unwind(this.first(query, scope, end), query.unwind ?? [], elements, scope);
    last = this.compute(last, query.compute ?? [], scope);
    if (query.where !== undefined) last = this.layer(`SELECT * FROM ${last} WHERE ${this.filter(query.where, scope)}`);
    const { group } = query;
    if (group !== undefined) {
      const after = new Map<string, string>();
      const by = (group.by ?? []).map((name) => {
        after.set(name, scope.get(name)!);
        return scope.get(name)!;
      });
      const quantiles = new Map<QueryTotal, string>();
      for (const total of group.totals ?? []) {
        if (total.fn !== "median" && total.fn !== "percentile") continue;
        const { layer, total: sql } = this.quantile(last, scope.get(total.column!)!, by, total.fn === "median" ? 0.5 : total.percent! / 100);
        last = layer;
        quantiles.set(total, sql);
      }
      const totals = (group.totals ?? []).map((total) => {
        const sql = quantiles.get(total) ?? this.total(total, scope);
        const fresh = this.fresh();
        after.set(total.as, fresh);
        return `${sql} AS ${fresh}`;
      });
      last = this.layer(`SELECT ${[...by, ...totals].join(", ")} FROM ${last}${by.length > 0 ? ` GROUP BY ${by.join(", ")}` : ""}`);
      scope = after;
      last = this.compute(last, group.compute ?? [], scope);
      if (group.having !== undefined) last = this.layer(`SELECT * FROM ${last} WHERE ${this.filter(group.having, scope)}`);
    }
    last = this.windows(last, query.windows ?? [], cells, scope);
    return { last, scope };
  }

  /** This function gives the SQL text of a good document whose tables each have their stored names. */
  run(query: QueryDocument): string {
    for (const part of query.with ?? []) this.part(part);
    const { sources } = this.bodies.get(query)!;
    /** A limit stops the read of a table only when no window reads each row. */
    const stops = (body: QueryBody): boolean => query.limit !== undefined && body.windows === undefined;
    // An index gives the first rows of an order only when no later step needs each row.
    const early = stops(query) && query.group === undefined && query.distinct !== true && query.sets === undefined;
    const first = this.body(query, { order: early ? query.order?.[0]?.column : undefined, stops: stops(query) });
    const bodies = [first, ...(query.sets ?? []).map((set) => this.body(set.query, { stops: stops(set.query) }))];
    const selects = [query, ...(query.sets ?? []).map((set) => set.query)].map((one, i) => {
      const { last, scope } = bodies[i]!;
      return `SELECT ${one.distinct === true ? "DISTINCT " : ""}${this.bodies.get(one)!.sources.map((name) => scope.get(name)!).join(", ")} FROM ${last}`;
    });
    const joined = selects.map((select, i) => (i === 0 ? select : `${SET_WORDS[query.sets![i - 1]!.op]} ${select}`)).join(" ");
    const recursive = query.with?.some((part) => part.recursive !== undefined) === true;
    let text = `WITH ${recursive ? "RECURSIVE " : ""}${this.layers.join(", ")} ${joined}`;
    // With distinct or sets, the order reads the columns of the result. SQL names them by their places. Else the order can read each column.
    const onlyResult = query.distinct === true || query.sets !== undefined;
    const place = (column: string): string => (onlyResult ? String(sources.indexOf(column) + 1) : first.scope.get(column)!);
    if (query.order !== undefined) text += ` ORDER BY ${query.order.map((one) => `${place(one.column)} ${directionOf(one)}`).join(", ")}`;
    if (query.limit !== undefined) text += ` LIMIT ${this.value(query.limit)}`;
    return text;
  }
}

/** This function gives the problems of the stored names of the tables of a good document. */
function nameProblems(query: QueryDocument, tables: QueryTables, names: SqliteNames): QueryProblem[] {
  const problems: QueryProblem[] = [];
  const bad = (name: unknown): boolean => typeof name !== "string" || name === "" || name.includes("\0");
  for (const { path: at, ref, body } of storedTables(query)) {
    const path = pointerText([...at, "table"]);
    const own = names.get(ref.table);
    if (own === undefined || bad(own.table) || bad(own.id)) {
      problems.push({ path, problem: `the name map has no good stored name for the table "${ref.table}" or for its column of ids. Give the stored names of the catalog.` });
      continue;
    }
    const lists = body.unwind?.filter(({ column }) => column.startsWith(`${aliasOf(ref)}.`)).map(({ column }) => ({ name: column.slice(aliasOf(ref).length + 1) })) ?? [];
    for (const { name } of [...columnsOfTable(tables.get(ref.table)!), ...lists]) {
      if (!Object.hasOwn(own.fields, name) || bad(own.fields[name])) problems.push({ path, problem: `the name map has no good stored name for the field "${name}" of the table "${ref.table}". Give the stored names of the catalog.` });
    }
  }
  return problems;
}

/**
 * This function checks a document, and gives its SQL text for SQLite with parameters. SQLite gives the result of `evaluateQuery` for the text, except for the parts that differ by design.
 *
 * `tables` has the fields of each table, as for `checkQuery`. `names` has the stored names of the tables and their columns.
 * `filters` is the filter language, which has the last check of `where` and `having`. A bad document or a name map with no stored name gives problems.
 * `limits` has the most rows of each recursive part.
 */
export function compileSqlite(value: unknown, tables: QueryTables, names: SqliteNames, filters: FilterLanguage, limits: SqliteLimits = {}): CompiledSqlite {
  const span = compileSpan();
  try {
    const checked = checkSources(value, tables, filters);
    const problems = checked.ok ? nameProblems(checked.query, tables, names) : checked.problems;
    if (!checked.ok || problems.length > 0) {
      span.end({ outcome: "problems", tables: 0, parameters: 0 });
      return { ok: false, problems };
    }
    const compile = new SqliteCompile(tables, names, checked.bodies, limits.rows ?? MAX_QUERY_ROWS);
    const text = compile.run(checked.query);
    span.end({ outcome: "done", tables: tablesOfQuery(checked.query).length, parameters: compile.parameters.length });
    return { ok: true, sql: { text, parameters: compile.parameters, columns: checked.columns, sources: compile.sources } };
  } catch (error) {
    span.fail(error);
    throw error;
  }
}
