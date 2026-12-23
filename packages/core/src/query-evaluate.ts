/**
 * The reference evaluator of a query over tables (`query/1`). The result is a pure function of the document, the rows and the filter language.
 *
 * This code is the oracle of each other evaluator, for example a compiler to SQL. Thus a reader can follow each step, and speed is not its goal.
 * These rules decide the result:
 *
 * - The steps go in this order: `from`, `joins`, `unwind`, `compute`, `where`, `group` (its totals, its `compute`, its `having`), `windows`, `order`, `limit`, `select`.
 *   With `distinct` or `sets`, the order is: the rows of each query, its `select` and its `distinct`, then `sets`, `order` and `limit`.
 * - The named parts of `with` come first, in their order. A query in a query reads no row of the query around it, so it is evaluated one time.
 * - A recursive part keeps the rows of its first query. Then its step reads only the rows of the step before it, again and again, and the part keeps the new rows.
 *   With `union`, a row that the part has is not new. The part ends when a step gives no new row. The steps with new rows have a limit.
 * - `$in` with a query passes a cell that the query has. A cell with no value does not pass it, and passes `$nin`. The query has no cell without a value.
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
 * - `bucket` is `floor(x / width) * width`. For a whole width, and a number from -2^53 to 2^53, it is the exact start of the bucket, also below 0.
 *   With a width that has a fraction, for example 0.1, the start has the rounding of a product of two numbers.
 * - A total reads only the cells that have a value. With none, `count` gives 0 and each other total gives no value.
 * - With no `by`, all the rows are one group, also when there is no row.
 * - `unwind` gives the elements of a list in their order, in the place of their row.
 * - A window keeps the order of the rows. Two rows are ties when no column of its `order` tells them apart. `sum` adds the cells with a value, and with none it gives no value.
 * - The ties of `lag` go in the ascending order of the other columns, from the first column to the last one. Rows that are equal in each column can change places with no effect.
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
  MAX_QUERY_STEPS,
  plainFilter,
  QUERY_LIST_TYPE,
  ROW_ID_COLUMN,
  tablesOfQuery,
  type CheckedBody,
  type ComputeOperation,
  type FilterLanguage,
  type QueryBody,
  type QueryColumnType,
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
  type QueryPart,
  type QueryResult,
  type QueryStop,
  type QueryTable,
  type QueryTotal,
  type QueryUnwind,
  type QueryWindow,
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
  /** The most steps of a recursive part. A step that gives no new row does not count. The default is `MAX_QUERY_STEPS`. */
  readonly steps?: number | undefined;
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

/** The rows of a named part or of a query in a query, with the names of the columns. */
interface NamedRows {
  readonly names: readonly string[];
  readonly rows: readonly Tuple[];
}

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

const OPERATIONS: Readonly<Record<Exclude<ComputeOperation, "concat">, (a: number, b: number) => number>> = {
  add: (a, b) => a + b,
  subtract: (a, b) => a - b,
  multiply: (a, b) => a * b,
  // A division by 0 gives an infinity or NaN, and finite() makes it no value.
  divide: (a, b) => a / b,
  // The steps are those of the SQL text, so each evaluator rounds in the same way. floor() goes down, also below 0.
  bucket: (a, width) => Math.floor(a / width) * width,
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

/**
 * This function gives the cells of one row of a table, below the short name of the table. A cell of a wrong type has no key.
 * `lists` has the names of the list fields. Only `unwind` reads their cells, and it examines each element.
 */
export function cellsOfRow(alias: string, columns: readonly QueryColumn[], row: QueryRow, lists: readonly string[] = []): Cells {
  const cells = columns.map((column) => [column.name, fieldOf(row.values, column.name)] as const).filter(([, cell], i) => isCellOf(columns[i]!.type, cell));
  return { [alias]: { ...Object.fromEntries([...cells, ...lists.map((name) => [name, fieldOf(row.values, name)] as const)]), [ROW_ID_COLUMN]: row.id } };
}

/** This function gives a row with its computed columns. A column can read the columns before it. */
export function computed(row: Cells, columns: readonly QueryCompute[]): Cells {
  return columns.reduce<Cells>((cells, column) => withCell(cells, column.as, valueOf(column.value, cells)), row);
}

/** This function gives the object of one row of a result. A cell with no value is `null`. */
export function rowOfTuple(columns: readonly QueryColumn[], tuple: Tuple): Readonly<Record<string, QueryCell | null>> {
  return Object.fromEntries(columns.map((column, i) => [column.name, tuple[i] ?? null]));
}

/**
 * The steps of one query. Each step examines the two limits.
 * The incremental plan (query-incremental.ts) uses the same steps on the rows that changed, so the rules of a query have one copy.
 */
export class Evaluation {
  private readonly tables: ReadonlyMap<string, QueryTableData>;
  private readonly filters: FilterLanguage;
  private readonly limits: QueryLimits;
  private readonly bodies: ReadonlyMap<QueryBody, CheckedBody>;
  /** The named parts of the document. */
  private readonly named: ReadonlyMap<string, QueryPart>;
  /** The rows of each named part that a query read, below the names of its columns. */
  private readonly parts = new Map<string, NamedRows>();
  /** The rows of each query in a query. */
  private readonly nested = new Map<QueryBody, NamedRows>();
  /** The count of the steps of the recursive parts that gave new rows. */
  recursiveSteps = 0;
  /** The count of the rows that the query read from its tables. A table that it reads two times counts two times. */
  rowsRead = 0;
  /** The count of the rows that the lists of the query gave. */
  rowsUnwound = 0;
  /** The count of the windows that the query evaluated. */
  windows = 0;

  constructor(tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage, limits: QueryLimits, bodies: ReadonlyMap<QueryBody, CheckedBody>, named: readonly QueryPart[]) {
    this.named = new Map(named.map((part) => [part.as, part]));
    this.tables = tables;
    this.filters = filters;
    this.limits = limits;
    this.bodies = bodies;
  }

  /** This function stops the query when its time is at its end, or when a step has too many rows. */
  guard(rows = 0): void {
    if (rows > (this.limits.rows ?? MAX_QUERY_ROWS)) throw new Stopped("rows");
    if (this.limits.expired?.() === true) throw new Stopped("time");
  }

  /** This function gives the rows of a query in a query. */
  private rowsOf(query: QueryBody): NamedRows {
    let found = this.nested.get(query);
    if (found === undefined) {
      found = { names: this.bodies.get(query)!.columns.map((column) => column.name), rows: this.result(query) };
      this.nested.set(query, found);
    }
    return found;
  }

  /** This function gives the rows of a named part. It evaluates the part when a query reads it for the first time, so a part that no query reads has no cost. */
  private part({ as, query, recursive }: QueryPart): NamedRows {
    const own = this.parts.get(as);
    if (own !== undefined) return own;
    const names = this.bodies.get(query)!.columns.map((column) => column.name);
    const first = this.result(query);
    if (recursive === undefined) return this.keep(as, { names, rows: first });
    const seen = new Set<string>();
    const isNew = (row: Tuple): boolean => {
      if (recursive.op === "union-all") return true;
      const key = tupleKey(row);
      const added = !seen.has(key);
      seen.add(key);
      return added;
    };
    const limit = this.limits.steps ?? MAX_QUERY_STEPS;
    let fresh = first.filter(isNew);
    const all = [...fresh];
    for (let steps = 1; ; steps += 1) {
      this.keep(as, { names, rows: fresh });
      fresh = this.result(recursive.query).filter(isNew);
      if (fresh.length === 0) break;
      if (steps > limit) throw new Stopped("steps");
      this.recursiveSteps += 1;
      for (const row of fresh) all.push(row);
      this.guard(all.length);
    }
    return this.keep(as, { names, rows: all });
  }

  /** This function keeps the rows of a named part for the queries that read it. A recursive step reads only the rows of the step before it. */
  private keep(as: string, rows: NamedRows): NamedRows {
    this.parts.set(as, rows);
    return rows;
  }

  /** This function gives the rows of a table, of a part or of a query, with the cells below the short name. */
  read(ref: QueryTable): Cells[] {
    const part = ref.query === undefined ? this.named.get(ref.table) : undefined;
    const own = ref.query !== undefined ? this.rowsOf(ref.query) : part && this.part(part);
    if (own !== undefined) {
      this.guard(own.rows.length);
      return own.rows.map((row) => {
        this.guard();
        return { [aliasOf(ref)]: Object.fromEntries(own.names.map((name, i) => [name, row[i]] as const).filter(([, cell]) => cell !== undefined)) };
      });
    }
    const { fields, rows } = this.tables.get(ref.table)!;
    this.guard(rows.length);
    return rows.map(this.readerOf(ref, fields));
  }

  /** This function gives the read of one row of a table of the store. */
  readerOf(ref: QueryTable, fields: readonly QueryField[]): (row: QueryRow) => Cells {
    const alias = aliasOf(ref);
    const columns = columnsOfTable(fields);
    const lists = fields.filter((field) => field.type === QUERY_LIST_TYPE).map((field) => field.name);
    return (row) => {
      this.guard();
      this.rowsRead += 1;
      return cellsOfRow(alias, columns, row, lists);
    };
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

  /** This function gives one row for each element of a list. A cell that is not a list has no element. */
  unwind(rows: readonly Cells[], { column, as, keep }: QueryUnwind, type: QueryColumnType): Cells[] {
    const result: Cells[] = [];
    for (const row of rows) {
      const list: unknown = cellAt(row, column);
      const elements: readonly unknown[] = Array.isArray(list) ? list : [];
      if (elements.length === 0 && keep === true) result.push(row);
      for (const element of elements) result.push(withCell(row, as, isCellOf(type, element) ? element : undefined));
      this.guard(result.length);
    }
    this.rowsUnwound += result.length;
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
    const { filter: plain, members } = plainFilter(filter);
    const passes = this.filters.compileSelector(plain, FILTER_POLICY);
    const cells = members.map(({ column, query, as }) => ({ column, as, cells: new Set(this.rowsOf(query).rows.map(([cell]) => cell).filter((cell) => cell !== undefined)) }));
    return rows.filter((row) => {
      this.guard();
      return passes(cells.reduce<Cells>((all, { column, as, cells: own }) => withCell(all, as, own.has(cellAt(row, column)!)), row));
    });
  }

  /** This function gives one row for each group: the cells of `by` and the totals. */
  group(rows: readonly Cells[], group: QueryGroup): readonly Cells[] {
    const by = group.by ?? [];
    const groups = by.length === 0 ? [rows] : [...Map.groupBy(rows, (row) => keyOf(row, by)).values()];
    const totals = groups.map((members) => {
      this.guard();
      const key = by.reduce<Cells>((cells, column) => withCell(cells, column, cellAt(members[0]!, column)), {});
      return (group.totals ?? []).reduce<Cells>((cells, total) => withCell(cells, total.as, totalOf(total, members, this.filters.compareStorageValues)), key);
    });
    return totals;
  }

  /** This function adds the cell of a window to each row. `others` has the columns of the row, which decide the order of the ties of `lag`. */
  window(rows: readonly Cells[], { as, fn, column, by = [], order = [] }: QueryWindow, others: readonly string[]): Cells[] {
    this.windows += 1;
    const { compareStorageValues: compare } = this.filters;
    const cells: (QueryCell | undefined)[] = [];
    const placed = rows.map((row, place) => ({ row, place }));
    const cellOf = (one: (typeof placed)[number], name: string): QueryCell | undefined => cellAt(one.row, name);
    const sorted = fn === "lag" ? [...order, ...others.map((name) => ({ column: name }))] : order;
    for (const partition of Map.groupBy(placed, ({ row }) => keyOf(row, by)).values()) {
      const all = this.order(partition, sorted, cellOf);
      let sum: number | undefined;
      for (let start = 0, end = 0; start < all.length; start = end) {
        // The rows from start to end are ties.
        while (end < all.length && order.every((one) => compare(cellOf(all[start]!, one.column), cellOf(all[end]!, one.column)) === 0)) end += 1;
        const ties = all.slice(start, end);
        if (fn === "sum") for (const one of ties) sum = cellOf(one, column!) === undefined ? sum : (sum ?? 0) + (cellOf(one, column!) as number);
        for (const [i, { place }] of ties.entries()) {
          const before = all[start + i - 1];
          cells[place] = fn === "rank" ? start + 1 : fn === "sum" ? sum === undefined ? undefined : finite(sum) : before && cellOf(before, column!);
        }
      }
    }
    return rows.map((row, i) => withCell(row, as, cells[i]));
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

  /** This function gives the rows of one query before its order: `from`, `joins`, `unwind`, `compute`, `where`, `group` and `windows`. */
  rows(query: QueryBody): readonly Cells[] {
    let rows: readonly Cells[] = this.read(query.from);
    for (const join of query.joins ?? []) rows = this.join(rows, join);
    rows = this.passed(query, rows);
    return this.finished(query, query.group === undefined ? rows : this.group(rows, query.group));
  }

  /** This function does the steps on each joined row alone: `unwind`, `compute` and `where`. */
  passed(query: QueryBody, joined: readonly Cells[]): readonly Cells[] {
    const { elements } = this.bodies.get(query)!;
    let rows = joined;
    for (const [i, one] of (query.unwind ?? []).entries()) rows = this.unwind(rows, one, elements[i]!);
    return this.filter(this.compute(rows, query.compute ?? []), query.where);
  }

  /** This function does the steps after the totals: the `compute` and the `having` of the groups, and `windows`. */
  finished(query: QueryBody, grouped: readonly Cells[]): readonly Cells[] {
    let rows = query.group === undefined ? grouped : this.filter(this.compute(grouped, query.group.compute ?? []), query.group.having);
    const columns = [...this.bodies.get(query)!.cells];
    for (const one of query.windows ?? []) {
      rows = this.window(rows, one, columns);
      columns.push(one.as);
    }
    return rows;
  }

  /** This function gives the rows of the result of one query: the cells of its columns, one time for equal rows with `distinct`. */
  result(query: QueryBody, all: readonly Cells[] = this.rows(query)): Tuple[] {
    const { sources } = this.bodies.get(query)!;
    const rows = all.map((row) => sources.map((column) => cellAt(row, column)));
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
    const { query, columns, bodies } = checked;
    const steps = new Evaluation(tables, filters, limits, bodies, query.with ?? []);
    const result = resultOf(query, columns, bodies.get(query)!.sources, steps, limits, () => steps.rows(query));
    const recursive = query.with?.some((part) => part.recursive !== undefined) === true;
    span.end({
      outcome: result.ok ? "done" : "stopped",
      tables: tablesOfQuery(query).length,
      rowsRead: steps.rowsRead,
      rows: result.ok ? result.rows.length : 0,
      recursiveSteps: recursive ? steps.recursiveSteps : undefined,
      rowsUnwound: steps.rowsUnwound,
      windows: steps.windows,
    });
    return result;
  } catch (error) {
    span.fail(error);
    throw error;
  }
}

/** This function gives the rows of the result of a good document, each with the cells of its columns. `own` has the source of each column. */
function tuplesOf(query: QueryDocument, own: readonly string[], steps: Evaluation, all: readonly Cells[]): readonly Tuple[] {
  const order = query.order ?? [];
  if (query.distinct !== true && query.sets === undefined) {
    // The order can read a column that the result does not have, so it comes before the columns of the result.
    const rows = steps.order(all, order, cellAt).slice(0, query.limit);
    return rows.map((row) => own.map((column) => cellAt(row, column)));
  }
  let rows = steps.result(query, all);
  for (const set of query.sets ?? []) rows = steps.combine(rows, set.op, steps.result(set.query));
  return steps.order(rows, order, (row, column) => row[own.indexOf(column)]).slice(0, query.limit);
}

/** This function does the last steps of a good document on the rows of `rowsOf`: `distinct`, `sets`, `order`, `limit` and `select`. A limit that stops a step, also a step of `rowsOf`, gives a problem. */
export function resultOf(query: QueryDocument, columns: readonly QueryColumn[], sources: readonly string[], steps: Evaluation, limits: QueryLimits, rowsOf: () => readonly Cells[]): QueryResult {
  try {
    const rows = tuplesOf(query, sources, steps, rowsOf());
    return { ok: true, columns, rows: rows.map((row) => rowOfTuple(columns, row)) };
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    const problem = {
      rows: `a step of the query has more than ${limits.rows ?? MAX_QUERY_ROWS} rows. Join on a column with different values, or read a smaller table.`,
      time: "the query used all of its time. Make it smaller.",
      steps: `a recursive part has more than ${limits.steps ?? MAX_QUERY_STEPS} steps. Use the operation "union" when the data has a cycle, or give the step a filter that ends it.`,
    }[error.limit];
    return { ok: false, problems: [{ path: "", problem }], stopped: error.limit };
  }
}
