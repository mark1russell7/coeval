/**
 * The reference evaluator of a query over tables (`query/1`). The result is a pure function of the document, the rows and the filter language.
 *
 * This code is the oracle of each other evaluator, for example a compiler to SQL. Thus a reader can follow each step, and speed is not its goal.
 * These rules decide the result:
 *
 * - The steps go in this order: `from`, `joins`, `compute`, `where`, `group` (its totals, its `compute`, its `having`), `order`, `limit`, `select`.
 * - The rows keep the order of the caller. A join gives the matches of the first row first. A group has the place of its first row.
 *   `order` is stable: rows with equal values keep their order.
 * - A cell that does not agree with the type of its column has no value. In a result, no value is `null`.
 * - A join on a cell with no value has no match. In `by`, the cells with no value are one group.
 * - A join of a `ref` column with `_id` follows the link to the linked row. A ref to a row that does not exist has no match.
 *   Thus an inner join drops the row, and a left join keeps it with no values in the new columns.
 * - An operation on a cell with no value gives no value. A division by 0 and a result that is not a finite number also give no value.
 *   A division of two whole numbers keeps its fraction.
 * - A total reads only the cells that have a value. With none, `count` gives 0 and each other total gives no value.
 * - With no `by`, all the rows are one group, also when there is no row.
 * - The order of values is `compareStorageValues` of the filter language: no value first, and texts by their UTF-16 code units.
 * - A step that makes more rows than the limit stops the query. The result is then a problem, and it has no rows.
 *
 * Each evaluation makes one span (query-telemetry.ts). It has counts only: no name of a table or a column, and no value.
 */

import { mean } from "@mark1russell7/rigor-statistics";
import { fieldOf } from "@mark1russell7/optional/read";
import {
  aliasOf,
  checkQuery,
  columnsOfTable,
  FILTER_POLICY,
  isCellOf,
  MAX_QUERY_ROWS,
  ROW_ID_COLUMN,
  tablesOfQuery,
  type FilterLanguage,
  type QueryCell,
  type QueryColumn,
  type QueryCompute,
  type QueryDocument,
  type QueryExpression,
  type QueryField,
  type QueryFilter,
  type QueryGroup,
  type QueryJoin,
  type QueryResult,
  type QueryStop,
  type QueryTable,
  type QueryTotal,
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
type Cells = Readonly<Record<string, unknown>>;

class Stopped extends Error {
  readonly limit: QueryStop;

  constructor(limit: QueryStop) {
    super(limit);
    this.limit = limit;
  }
}

/** This function gives the cell of a column, for example `parts.name` or `cost`. No value gives undefined. */
function cellAt(row: Cells, column: string): QueryCell | undefined {
  return column.split(".").reduce<unknown>((value, key) => fieldOf(value, key), row) as QueryCell | undefined;
}

/** This function gives a row with one more cell. No value adds no key. */
function withCell(row: Cells, column: string, cell: QueryCell | undefined): Cells {
  if (cell === undefined) return row;
  const [first, second] = column.split(".") as [string, string?];
  return { ...row, [first]: second === undefined ? cell : { ...(fieldOf(row, first) as Cells | undefined), [second]: cell } };
}

/** This function gives one text for equal lists of cells. A cell with no value is `null` in it. */
function keyOf(row: Cells, columns: readonly string[]): string {
  return JSON.stringify(columns.map((column) => cellAt(row, column) ?? null));
}

/** This function gives a number that JSON can hold, or no value. The value -0 becomes 0. */
function finite(value: number): number | undefined {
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

/** This function gives a total of a group. The checks of the document hold the types: `sum` and `mean` read only numbers. */
function totalOf(total: QueryTotal, rows: readonly Cells[], compare: FilterLanguage["compareStorageValues"]): QueryCell | undefined {
  const { column, fn } = total;
  if (column === undefined) return rows.length;
  const cells = rows.map((row) => cellAt(row, column)).filter((cell) => cell !== undefined);
  if (fn === "count") return cells.length;
  if (cells.length === 0) return undefined;
  switch (fn) {
    case "sum":
      return finite((cells as number[]).reduce((a, b) => a + b, 0));
    case "mean":
      return finite(mean(cells as number[]));
    case "min":
      return cells.reduce((a, b) => (compare(b, a) < 0 ? b : a));
    case "max":
      return cells.reduce((a, b) => (compare(b, a) > 0 ? b : a));
  }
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
      const cells = columns.map((column) => [column.name, fieldOf(row.values, column.name)] as const).filter(([, cell], i) => isCellOf(columns[i]!.type, cell));
      return { [aliasOf(ref)]: { ...Object.fromEntries(cells), [ROW_ID_COLUMN]: row.id } };
    });
  }

  join(rows: readonly Cells[], join: QueryJoin): Cells[] {
    const lefts = join.on.map((pair) => pair.left);
    const rights = join.on.map((pair) => pair.right);
    const found = Map.groupBy(this.read(join), (row) => keyOf(row, rights));
    const result: Cells[] = [];
    for (const row of rows) {
      const matches = lefts.some((column) => cellAt(row, column) === undefined) ? [] : (found.get(keyOf(row, lefts)) ?? []);
      if (matches.length === 0 && join.kind === "left") result.push(row);
      for (const match of matches) result.push({ ...row, ...match });
      this.guard(result.length);
    }
    return result;
  }

  compute(rows: readonly Cells[], columns: readonly QueryCompute[]): Cells[] {
    return rows.map((row) => {
      this.guard();
      return columns.reduce<Cells>((cells, column) => withCell(cells, column.as, valueOf(column.value, cells)), row);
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

  order(rows: readonly Cells[], order: readonly { readonly column: string; readonly direction?: "asc" | "desc" | undefined }[]): Cells[] {
    this.guard();
    return rows.toSorted((a, b) => {
      for (const { column, direction } of order) {
        const result = this.filters.compareStorageValues(cellAt(a, column), cellAt(b, column));
        if (result !== 0) return direction === "desc" ? -result : result;
      }
      return 0;
    });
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
    const checked = checkQuery(value, new Map([...tables].map(([id, table]) => [id, table.fields])), filters);
    if (!checked.ok) {
      span.end({ outcome: "problems", tables: 0, rowsRead: 0, rows: 0 });
      return checked;
    }
    const { query, columns } = checked;
    const steps = new Evaluation(tables, filters, limits);
    const result = resultOf(query, columns, steps, limits);
    span.end({ outcome: result.ok ? "done" : "stopped", tables: tablesOfQuery(query).length, rowsRead: steps.rowsRead, rows: result.ok ? result.rows.length : 0 });
    return result;
  } catch (error) {
    span.fail(error);
    throw error;
  }
}

/** This function does the steps of a good document. A limit that stops a step gives a problem. */
function resultOf(query: QueryDocument, columns: readonly QueryColumn[], steps: Evaluation, limits: QueryLimits): QueryResult {
  try {
    let rows: readonly Cells[] = steps.read(query.from);
    for (const join of query.joins ?? []) rows = steps.join(rows, join);
    rows = steps.compute(rows, query.compute ?? []);
    rows = steps.filter(rows, query.where);
    if (query.group !== undefined) rows = steps.group(rows, query.group);
    rows = steps.order(rows, query.order ?? []).slice(0, query.limit);
    const sources = query.select?.map((one) => one.column) ?? columns.map((column) => column.name);
    return { ok: true, columns, rows: rows.map((row) => Object.fromEntries(columns.map((column, i) => [column.name, cellAt(row, sources[i]!) ?? null]))) };
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    const problem = error.limit === "rows" ? `a step of the query has more than ${limits.rows ?? MAX_QUERY_ROWS} rows. Join on a column with different values, or read a smaller table.` : "the query used all of its time. Make it smaller.";
    return { ok: false, problems: [{ path: "", problem }], stopped: error.limit };
  }
}
