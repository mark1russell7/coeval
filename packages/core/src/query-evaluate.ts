/**
 * The reference evaluator of a query over tables (`query/1`). The result is a pure function of the document, the rows and the filter language.
 *
 * This code is the oracle of each other evaluator, for example a compiler to SQL. Thus a reader can follow each step, and speed is not its goal.
 * These rules decide the result:
 *
 * - The steps go in this order: `from`, `joins`, `compute`, `where`, `group` (its totals, its `compute`, its `having`), `order`, `limit`, `select`.
 *   With `distinct` or `sets`, the order is: the rows of each query, its `select` and its `distinct`, then `sets`, `order` and `limit`.
 * - The rows keep the order of the caller. A join gives the matches of the first row first. A group has the place of its first row.
 *   `order` is stable: rows with equal values keep their order.
 * - A `right` or `full` join gives the rows of the new table with no match at the end, in their order.
 * - `distinct` and the set operations keep the first of equal rows. A set operation reads the rows of the left side before those of the right side.
 * - A cell that does not agree with the type of its column has no value. In a result, no value is `null`.
 * - A join on a cell with no value has no match. In `by`, the cells with no value are one group.
 * - A join of a `ref` column with `_id` follows the link to the linked row. A ref to a row that does not exist has no match.
 *   Thus an inner join drops the row, and a left join keeps it with no values in the new columns.
 * - An operation on a cell with no value gives no value. A division by 0 and a result that is not a finite number also give no value.
 *   A division of two whole numbers keeps its fraction.
 * - A total reads only the cells that have a value. With none, `count` gives 0 and each other total gives no value.
 * - With no `by`, all the rows are one group, also when there is no row.
 * - `median` and `percentile` are the quantiles of the linear method of `@mark1russell7/rigor-statistics`. `median` is the place 50.
 * - The order of values is `compareStorageValues` of the filter language: no value first, and texts by their UTF-16 code units.
 * - A step that makes more rows than the limit stops the query. The result is then a problem, and it has no rows.
 *
 * Each evaluation makes one span (query-telemetry.ts). It has counts only: no name of a table or a column, and no value.
 */

import { mean, quantile } from "@mark1russell7/rigor-statistics";
import { fieldOf } from "@mark1russell7/optional/read";
import {
  aliasOf,
  checkSources,
  columnsOfTable,
  FILTER_POLICY,
  isCellOf,
  MAX_QUERY_ROWS,
  ROW_ID_COLUMN,
  tablesOfQuery,
  type FilterLanguage,
  type QueryBody,
  type QueryCell,
  type QueryColumn,
  type QueryCompute,
  type QueryDocument,
  type QueryExpression,
  type QueryField,
  type QueryFilter,
  type QueryGroup,
  type QueryJoin,
  type QueryOrder,
  type QueryResult,
  type QueryStop,
  type QueryTable,
  type QueryTotal,
  type SetOperation,
} from "./query-document.ts";
import { evaluationSpan } from "./query-telemetry.ts";

/** One row of a table: its id and its cells by the name of the column. */
export interface QueryRow {
  readonly id: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** A table that a query reads: its fields and its rows. */
export interface QueryTableData {
  readonly fields: readonly QueryField[];
  readonly rows: readonly QueryRow[];
}

/** The limits of one evaluation. */
export interface QueryLimits {
  /** The most rows that a step reads or makes. The default is `MAX_QUERY_ROWS`. */
  readonly rows?: number | undefined;
  /** This function tells if the time of the query is at its end. The caller has the clock, so the result does not depend on a clock here. The default has no time limit. */
  readonly expired?: (() => boolean) | undefined;
}

/** The cells of one row during the query: a record for each table, and a cell for each computed column and total. A cell with no value has no key. */
export type Cells = Readonly<Record<string, unknown>>;

/** The error that stops the steps of a query at a limit. It does not leave the entry: the result has `stopped`. */
export class Stopped extends Error {
  readonly limit: QueryStop;

  constructor(limit: QueryStop) {
    super(limit);
    this.limit = limit;
  }
}

/** The cells of one row of a result, in the order of its columns. */
export type Tuple = readonly (QueryCell | undefined)[];

/** This function gives one text for equal rows of a result. */
export const tupleKey = (row: Tuple): string => JSON.stringify(row.map((cell) => cell ?? null));

/** This function gives the first of each group of equal rows, in the order of those rows. */
function unique(rows: readonly Tuple[]): Tuple[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = tupleKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** This function gives the cell of a column, for example `parts.name` or `cost`. No value gives undefined. */
export function cellAt(row: Cells, column: string): QueryCell | undefined {
  return column.split(".").reduce<unknown>((value, key) => fieldOf(value, key), row) as QueryCell | undefined;
}

/** This function gives a row with one more cell. No value adds no key. */
export function withCell(row: Cells, column: string, cell: QueryCell | undefined): Cells {
  if (cell === undefined) return row;
  const [first, second] = column.split(".") as [string, string?];
  return { ...row, [first]: second === undefined ? cell : { ...(fieldOf(row, first) as Cells | undefined), [second]: cell } };
}

/** This function gives one text for equal lists of cells. A cell with no value is `null` in it. */
export function keyOf(row: Cells, columns: readonly string[]): string {
  return JSON.stringify(columns.map((column) => cellAt(row, column) ?? null));
}

/** This function gives a number that JSON can hold, or no value. The value -0 becomes 0. */
export function finite(value: number): number | undefined {
  return Number.isFinite(value) ? value + 0 : undefined;
}

const OPERATIONS: Readonly<Record<"add" | "subtract" | "multiply" | "divide", (a: number, b: number) => number>> = {
  add: (a, b) => a + b,
  subtract: (a, b) => a - b,
  multiply: (a, b) => a * b,
  // A division by 0 gives an infinity or NaN, and finite() makes it no value.
  divide: (a, b) => a / b,
};

/** This function gives the value of an expression for one row. */
function valueOf(expression: QueryExpression, row: Cells): QueryCell | undefined {
  if ("column" in expression) return cellAt(row, expression.column);
  if ("value" in expression) return expression.value;
  const { op } = expression;
  const args = expression.args.map((arg) => valueOf(arg, row));
  if (args.some((arg) => arg === undefined)) return undefined;
  return op === "concat" ? args.join("") : finite((args as number[]).reduce(OPERATIONS[op]));
}

/** This function gives a total of a group. The checks of the document hold the types: `sum`, `mean`, `median` and `percentile` read only numbers. */
export function totalOf(total: QueryTotal, rows: readonly Cells[], compare: FilterLanguage["compareStorageValues"]): QueryCell | undefined {
  const { column, fn, percent } = total;
  if (column === undefined) return rows.length;
  const cells = rows.map((row) => cellAt(row, column)).filter((cell) => cell !== undefined);
  if (fn === "count") return cells.length;
  if (cells.length === 0) return undefined;
  switch (fn) {
    case "sum":
      return finite((cells as number[]).reduce((a, b) => a + b, 0));
    case "mean":
      return finite(mean(cells as number[]));
    case "median":
      return finite(quantile(cells as number[], 0.5));
    case "percentile":
      return finite(quantile(cells as number[], percent! / 100));
    case "min":
      return cells.reduce((a, b) => (compare(b, a) < 0 ? b : a));
    case "max":
      return cells.reduce((a, b) => (compare(b, a) > 0 ? b : a));
  }
}

/** This function gives the cells of one row of a table, below the short name of the table. A cell of a wrong type has no key. */
export function cellsOfRow(alias: string, columns: readonly QueryColumn[], row: QueryRow): Cells {
  const cells = columns.map((column) => [column.name, fieldOf(row.values, column.name)] as const).filter(([, cell], i) => isCellOf(columns[i]!.type, cell));
  return { [alias]: { ...Object.fromEntries(cells), [ROW_ID_COLUMN]: row.id } };
}

/** This function gives a row with its computed columns. A column can read the columns before it. */
export function computed(row: Cells, columns: readonly QueryCompute[]): Cells {
  return columns.reduce<Cells>((cells, column) => withCell(cells, column.as, valueOf(column.value, cells)), row);
}

/** This function gives the object of one row of a result. A cell with no value is `null`. */
export function rowOfTuple(columns: readonly QueryColumn[], tuple: Tuple): Readonly<Record<string, QueryCell | null>> {
  return Object.fromEntries(columns.map((column, i) => [column.name, tuple[i] ?? null]));
}

/** The steps of one query. Each step examines the two limits. */
class Evaluation {
  private readonly tables: ReadonlyMap<string, QueryTableData>;
  private readonly filters: FilterLanguage;
  private readonly limits: QueryLimits;
  /** The count of the rows that the query read from its tables. A table that it reads two times counts two times. */
  rowsRead = 0;

  constructor(tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage, limits: QueryLimits) {
    this.tables = tables;
    this.filters = filters;
    this.limits = limits;
  }

  /** This function stops the query when its time is at its end, or when a step has too many rows. */
  private guard(rows = 0): void {
    if (rows > (this.limits.rows ?? MAX_QUERY_ROWS)) throw new Stopped("rows");
    if (this.limits.expired?.() === true) throw new Stopped("time");
  }

  /** This function gives the rows of a table, with the cells below the short name of the table. */
  read(ref: QueryTable): Cells[] {
    const { fields, rows } = this.tables.get(ref.table)!;
    const columns = columnsOfTable(fields);
    this.guard(rows.length);
    return rows.map((row) => {
      this.guard();
      this.rowsRead += 1;
      return cellsOfRow(aliasOf(ref), columns, row);
    });
  }

  join(rows: readonly Cells[], join: QueryJoin): Cells[] {
    const lefts = join.on.map((pair) => pair.left);
    const rights = join.on.map((pair) => pair.right);
    const table = this.read(join);
    const found = Map.groupBy(table, (row) => keyOf(row, rights));
    const result: Cells[] = [];
    const matched = new Set<Cells>();
    const keepLeft = join.kind === "left" || join.kind === "full";
    for (const row of rows) {
      const matches = lefts.some((column) => cellAt(row, column) === undefined) ? [] : (found.get(keyOf(row, lefts)) ?? []);
      if (matches.length === 0 && keepLeft) result.push(row);
      for (const match of matches) {
        matched.add(match);
        result.push({ ...row, ...match });
      }
      this.guard(result.length);
    }
    if (join.kind === "right" || join.kind === "full") {
      for (const row of table) if (!matched.has(row)) result.push(row);
      this.guard(result.length);
    }
    return result;
  }

  compute(rows: readonly Cells[], columns: readonly QueryCompute[]): Cells[] {
    return rows.map((row) => {
      this.guard();
      return computed(row, columns);
    });
  }

  filter(rows: readonly Cells[], filter: QueryFilter | undefined): readonly Cells[] {
    if (filter === undefined) return rows;
    const passes = this.filters.compileSelector(filter, FILTER_POLICY);
    return rows.filter((row) => {
      this.guard();
      return passes(row);
    });
  }

  group(rows: readonly Cells[], group: QueryGroup): readonly Cells[] {
    const by = group.by ?? [];
    const groups = by.length === 0 ? [rows] : [...Map.groupBy(rows, (row) => keyOf(row, by)).values()];
    const totals = groups.map((members) => {
      this.guard();
      const key = by.reduce<Cells>((cells, column) => withCell(cells, column, cellAt(members[0]!, column)), {});
      return (group.totals ?? []).reduce<Cells>((cells, total) => withCell(cells, total.as, totalOf(total, members, this.filters.compareStorageValues)), key);
    });
    return this.filter(this.compute(totals, group.compute ?? []), group.having);
  }

  /** This function sorts rows. `cellOf` gives the cell of a column of `order` in one row. */
  order<T>(rows: readonly T[], order: readonly QueryOrder[], cellOf: (row: T, column: string) => QueryCell | undefined): T[] {
    this.guard();
    return rows.toSorted((a, b) => {
      for (const { column, direction } of order) {
        const result = this.filters.compareStorageValues(cellOf(a, column), cellOf(b, column));
        if (result !== 0) return direction === "desc" ? -result : result;
      }
      return 0;
    });
  }

  /** This function gives the rows of one query before its order: `from`, `joins`, `compute`, `where` and `group`. */
  rows(query: QueryBody): readonly Cells[] {
    let rows: readonly Cells[] = this.read(query.from);
    for (const join of query.joins ?? []) rows = this.join(rows, join);
    rows = this.compute(rows, query.compute ?? []);
    rows = this.filter(rows, query.where);
    return query.group === undefined ? rows : this.group(rows, query.group);
  }

  /** This function gives the rows of the result of one query: the cells of the columns `sources`, one time for equal rows with `distinct`. */
  result(query: QueryBody, sources: readonly string[]): Tuple[] {
    const rows = this.rows(query).map((row) => sources.map((column) => cellAt(row, column)));
    return query.distinct === true ? unique(rows) : rows;
  }

  /** This function does one set operation on the rows of the two sides. */
  combine(left: readonly Tuple[], op: SetOperation, right: readonly Tuple[]): Tuple[] {
    this.guard();
    if (op === "union" || op === "union-all") {
      const all = [...left, ...right];
      const result = op === "union" ? unique(all) : all;
      this.guard(result.length);
      return result;
    }
    const others = new Set(right.map(tupleKey));
    return unique(left.filter((row) => others.has(tupleKey(row)) === (op === "intersect")));
  }
}

/**
 * This function checks a document and evaluates it over the rows of its tables. It gives the same result for the same input, and it changes nothing.
 * A bad document gives its problems, and a query over a limit gives one problem with `stopped`.
 *
 * `filters` is the filter language of `where` and `having`. It also gives the order of the values.
 */
export function evaluateQuery(value: unknown, tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage, limits: QueryLimits = {}): QueryResult {
  const span = evaluationSpan();
  try {
    const checked = checkSources(value, new Map([...tables].map(([id, table]) => [id, table.fields])), filters);
    if (!checked.ok) {
      span.end({ outcome: "problems", tables: 0, rowsRead: 0, rows: 0 });
      return checked;
    }
    const { query, columns, sources } = checked;
    const steps = new Evaluation(tables, filters, limits);
    const result = resultOf(query, columns, sources, steps, limits);
    span.end({ outcome: result.ok ? "done" : "stopped", tables: tablesOfQuery(query).length, rowsRead: steps.rowsRead, rows: result.ok ? result.rows.length : 0 });
    return result;
  } catch (error) {
    span.fail(error);
    throw error;
  }
}

/** This function gives the rows of the result of a good document, each with the cells of its columns. */
function tuplesOf(query: QueryDocument, sources: readonly (readonly string[])[], steps: Evaluation): readonly Tuple[] {
  const own = sources[0]!;
  const order = query.order ?? [];
  if (query.distinct !== true && query.sets === undefined) {
    // The order can read a column that the result does not have, so it comes before the columns of the result.
    const rows = steps.order(steps.rows(query), order, cellAt).slice(0, query.limit);
    return rows.map((row) => own.map((column) => cellAt(row, column)));
  }
  let rows = steps.result(query, own);
  for (const [i, set] of (query.sets ?? []).entries()) rows = steps.combine(rows, set.op, steps.result(set.query, sources[i + 1]!));
  return steps.order(rows, order, (row, column) => row[own.indexOf(column)]).slice(0, query.limit);
}

/** This function does the steps of a good document. A limit that stops a step gives a problem. */
function resultOf(query: QueryDocument, columns: readonly QueryColumn[], sources: readonly (readonly string[])[], steps: Evaluation, limits: QueryLimits): QueryResult {
  try {
    const rows = tuplesOf(query, sources, steps);
    return { ok: true, columns, rows: rows.map((row) => rowOfTuple(columns, row)) };
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    const problem = error.limit === "rows" ? `a step of the query has more than ${limits.rows ?? MAX_QUERY_ROWS} rows. Join on a column with different values, or read a smaller table.` : "the query used all of its time. Make it smaller.";
    return { ok: false, problems: [{ path: "", problem }], stopped: error.limit };
  }
}
