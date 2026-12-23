/**
 * A query over tables as a document, `query/1`: its schema as data, and its checks.
 *
 * A query is JSON. The text forms, the evaluators and the hosts read this one document. The parts operate in this order:
 *
 * | Part | What it does | An example |
 * | --- | --- | --- |
 * | `with` | The named parts: queries whose rows the other parts read as a table. | `[{ "as": "late", "query": { "from": { "table": "orders" }, "select": [{ "column": "orders.part", "as": "part" }] } }]` |
 * | `from` | The first table. `as` gives it a short name. | `{ "table": "orders", "as": "o" }` |
 * | `joins` | Each join adds the columns of one more table, where the columns are equal. | `[{ "table": "parts", "as": "p", "kind": "left", "on": [{ "left": "o.part", "right": "p.name" }] }]` |
 * | `unwind` | One row for each element of a list of the row. | `[{ "column": "o.tags", "as": "tag" }]` |
 * | `compute` | New columns of each row. A column can read the columns before it. | `[{ "as": "cost", "value": { "op": "multiply", "args": [{ "column": "o.count" }, { "column": "p.price" }] } }]` |
 * | `where` | The filter of the rows. | `{ "o.day": { "$gte": "2026-12-01" }, "cost": { "$gt": 10 } }` |
 * | `group` | One row for each group of equal values of `by`, with its totals. | `{ "by": ["o.part"], "totals": [{ "as": "spent", "fn": "sum", "column": "cost" }, { "as": "orders", "fn": "count" }] }` |
 * | `group.compute` | New columns of each group. | `[{ "as": "each", "value": { "op": "divide", "args": [{ "column": "spent" }, { "column": "orders" }] } }]` |
 * | `group.having` | The filter of the groups. | `{ "spent": { "$gte": 100 } }` |
 * | `windows` | New columns that read the other rows of the result: a rank, a running total, or a cell of the row before. | `[{ "as": "place", "fn": "rank", "by": ["o.part"], "order": [{ "column": "o.cost", "direction": "desc" }] }]` |
 * | `order` | The order of the rows. The first column sorts first. | `[{ "column": "spent", "direction": "desc" }]` |
 * | `limit` | The most rows of the result. | `10` |
 * | `select` | The columns of the result, in order, with a new name for a column. | `[{ "column": "o.part", "as": "part" }, { "column": "spent" }]` |
 * | `distinct` | One row for each group of equal rows of the result. | `true` |
 * | `sets` | More queries, whose rows join the result or leave it. | `[{ "op": "union", "query": { "from": { "table": "archive" } } }]` |
 *
 * A full document has `format` and `from`, and each other part is optional:
 *
 * ```json
 * {
 *   "format": "query/1",
 *   "from": { "table": "orders", "as": "o" },
 *   "group": { "by": ["o.part"], "totals": [{ "as": "spent", "fn": "sum", "column": "o.cost" }] },
 *   "order": [{ "column": "spent", "direction": "desc" }],
 *   "limit": 10
 * }
 * ```
 *
 * The sets of rows:
 * - Each item of `sets` has an operation `op` of `SET_OPERATIONS`, and a `query`. That query has its own `from` and its own parts up to `distinct` and `select`.
 * - `union-all` keeps each row of the two sides. `union` also keeps each row of the two sides, but one row only for equal rows.
 * - `intersect` keeps the rows that the two sides have, and `except` the rows that only the left side has. The two also give one row for equal rows.
 * - The operations go from left to right. Two rows are equal when each cell is equal, and two cells with no value are equal.
 * - Each query of `sets` gives the columns of the first query: the same number, with the same types. The names are those of the first query.
 * - `order` and `limit` are for the full result. With `sets` or `distinct`, `order` reads only a column that the result has.
 *
 * The queries in a query:
 * - A named part of `with` is a table for each part after it, for `from`, `joins` and `sets`, and for each query in them.
 *   The name hides a table of the store with that name in the full query.
 * - `from` and each join can have a `query` in the place of a table of the store: `{ "table": "late", "query": { "from": { "table": "orders" } } }`.
 *   `table` is then the name of its rows, and it has no `as`.
 * - Each column of a named part and of such a query has a name with no dot. Thus `select` gives a column of a table a new name with `as`. These rows have no `_id`.
 *   A column with the ids of the rows of a table is a `ref` column of that table there. Thus a join can follow it.
 * - In a filter, `$in` and `$nin` take `{ "query": … }` in the place of a list. The query has one column, and the list has each of its cells with a value.
 * - A query in a query reads no column of the query around it. It has no `sets`, `order` and `limit`, and its joins are plain joins.
 *
 * A recursive part walks a tree or a graph, for example each task below a task:
 *
 * ```json
 * {
 *   "as": "below",
 *   "query": { "from": { "table": "tasks", "as": "t" }, "where": { "t.name": "house" }, "select": [{ "column": "t._id", "as": "id" }] },
 *   "recursive": {
 *     "op": "union",
 *     "query": {
 *       "from": { "table": "below" },
 *       "joins": [{ "table": "tasks", "as": "t", "on": [{ "left": "below.id", "right": "t.parent" }] }],
 *       "select": [{ "column": "t._id", "as": "id" }]
 *     }
 *   }
 * }
 * ```
 *
 * - `query` gives the first rows. `recursive.query` is the step: it reads the rows of the step before it by the name of the part, and gives new rows.
 *   The part has the rows of all the steps. The steps end when a step gives no new row.
 * - With `union`, a row that the part has is not a new row. Thus a cycle in the data ends. With `union-all`, each row is new.
 * - The step names the part one time, in `from` or in an `inner` join. It has no `unwind`, `group`, `windows` or `distinct`, and no `right` or `full` join.
 * - A part with more than `MAX_QUERY_STEPS` steps stops the query, with `stopped: "steps"`.
 *
 * The elements of a list:
 * - A field of the type `list` has a list in its cell, and `items` is the type of its elements. No other part of a query reads a list, so `unwind` names it first.
 * - Each element gives one row with the other cells of its row. `as` is the column with the element. An element of a wrong type has no value.
 * - A row with no list, or with an empty list, gives no row. With `keep: true`, it gives one row with no value in the column `as`.
 *
 * The windows:
 * - A window adds a cell to each row, and it removes no row. It operates after `where` and `group`, so it reads the rows that they keep.
 *   It reads each column at that part of the query, and the windows before it. A filter on its column reads the query as a table.
 * - `by` divides the rows into partitions, and a window reads only the rows of the partition of its row. With no `by`, all the rows are one partition.
 * - `rank` is the place of the row in `order`, from 1. Rows with equal values of `order` are ties: they have one rank, and the next rank leaves a gap.
 * - `sum` with `order` is a running total: the sum from the first row to this row. Ties have one total, which has all of them. With no `order`, it is the total of the partition.
 * - `lag` is the cell of the row before this row in `order`. The first row has no value. The other columns of the row, in their order, decide the order of ties.
 *
 * The kinds of a join: `inner` drops each row with no match. `left` keeps those of the tables before the join, and `right` those of the new table.
 * `full` keeps those of the two sides. A row with no match has no values in the columns of the other side.
 *
 * The names of the columns:
 * - A column of a table is `<table>.<column>`, with the short name of the table when it has one. `<table>._id` is the id of the row.
 * - A computed column and a total have a name with no dot. Thus the two kinds of names are always different.
 * - After `group`, only the columns of `by`, the totals, the columns of `group.compute` and those of `windows` exist.
 *
 * A join through a `ref` column reads the columns of the linked row:
 * - A field of the type `ref` names the table of its rows in `table`. For example, the field `part` of `orders` has `"table": "parts"`.
 * - The join pairs the `ref` column with the column `_id` of that table: `{ "left": "o.part", "right": "p._id" }`. The pair can also go from `_id` to the `ref` column.
 * - The checks refuse a `ref` column with the `_id` of another table, and a `ref` column whose field has no `table`.
 * - `linksOfQuery` gives the links of the tables of a query, and `joinOfLink` gives the join that follows one link. A form offers the columns of the linked tables with them.
 *
 * A bucket of a number, for example of a time:
 * - The operation `bucket` gives the start of the bucket of a number. For a count by hour, compute `{ "op": "bucket", "args": [{ "column": "o.at" }, { "value": 3600000 }] }`, and put its column in `by`.
 * - The buckets start at 0. For a time in milliseconds since 1970 (UTC), a bucket of 86400000 is a day in UTC.
 * - A day of another time zone is not a bucket, because some of its days have 23 or 25 hours. The source gives such a day as a column of the type `date`.
 *
 * The rules of the values:
 * - A filter is a selector of a filter language, which the caller gives as a `FilterLanguage`. It uses the operators of `FILTER_OPERATORS`.
 * - A cell with no value is not equal to a value. In a filter, `null` agrees with a cell that has no value.
 * - The checks refuse an unknown table, an unknown column and a wrong type. Each problem names its place in the document as a JSON Pointer.
 *
 * The evaluator (query-evaluate.ts) tells the result of each part.
 */

import { isErr } from "@mark1russell7/optional";
import { isRecord, readNumber, readTime } from "@mark1russell7/optional/read";
import { pointerText, schemaChecker, type SchemaError } from "@mark1russell7/optional/schema";

/** The value of the field `format` of each document of this language. */
export const QUERY_FORMAT = "query/1";

/**
 * The types of the columns that a query can read. A `date` is a day, a `link` is the address of a page, and a `ref` is the id of a row of a table.
 * A table can have a field of another type, for example a field with a formula. Such a field is not a column of a query.
 */
export const QUERY_COLUMN_TYPES = ["text", "number", "date", "yes-no", "link", "ref"] as const;

/** One type of a column. */
export type QueryColumnType = (typeof QUERY_COLUMN_TYPES)[number];

/** The type of a field whose cell is a list. Only `unwind` reads it. */
export const QUERY_LIST_TYPE = "list";

/** One field of a table: its name and its type. The caller gives the fields, so a table of each store fits. */
export interface QueryField {
  readonly name: string;
  /** One of `QUERY_COLUMN_TYPES`, `QUERY_LIST_TYPE`, or the type of a field that a query cannot read. */
  readonly type: string;
  /** The id of the table whose rows a field of the type `ref`, or a list of them, links to. A join of the field with the `_id` of that table follows the link. */
  readonly table?: string | undefined;
  /** The type of the elements of a list, one of `QUERY_COLUMN_TYPES`. */
  readonly items?: string | undefined;
}

/** The name of the column that has the id of a row. No field of a table can have it, because a field starts with a letter. */
export const ROW_ID_COLUMN = "_id";

/** The totals of a group. `median` and `percentile` are the quantiles of the linear method. */
export const TOTAL_FUNCTIONS = ["count", "sum", "min", "max", "mean", "median", "percentile"] as const;

/** One total of a group. */
export type TotalFunction = (typeof TOTAL_FUNCTIONS)[number];

/**
 * The operations of a computed column. `concat` joins texts, and the others calculate with numbers from left to right.
 * `bucket` has two values, a number and a fixed width above 0. It gives the largest multiple of the width that is not above the number.
 */
export const COMPUTE_OPERATIONS = ["add", "subtract", "multiply", "divide", "concat", "bucket"] as const;

/** One operation of a computed column. */
export type ComputeOperation = (typeof COMPUTE_OPERATIONS)[number];

/** The kinds of a join. `inner` drops a row with no match. `left`, `right` and `full` keep such rows of one side or of the two, as in SQL. */
export const JOIN_KINDS = ["inner", "left", "right", "full"] as const;

/** One kind of a join. */
export type JoinKind = (typeof JOIN_KINDS)[number];

/** The operations of `sets` on the rows of two queries. */
export const SET_OPERATIONS = ["union", "union-all", "intersect", "except"] as const;

/** One operation on the rows of two queries. */
export type SetOperation = (typeof SET_OPERATIONS)[number];

/** The functions of a window. `sum` with an order is a running total. */
export const WINDOW_FUNCTIONS = ["rank", "sum", "lag"] as const;

/** One function of a window. */
export type WindowFunction = (typeof WINDOW_FUNCTIONS)[number];

/** The operators that a filter of a query can use. A cell is not a list, so the operators of lists are not here. */
export const FILTER_OPERATORS = ["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin", "$exists", "$not", "$and", "$or", "$nor"] as const;

/** One operator of a filter. */
export type FilterOperator = (typeof FILTER_OPERATORS)[number];

/** A filter: a selector as JSON. A key is a column with its condition, or one of `$and`, `$or` and `$nor` with a list of filters. */
export interface QueryFilter {
  readonly $and?: readonly QueryFilter[] | undefined;
  readonly $or?: readonly QueryFilter[] | undefined;
  readonly $nor?: readonly QueryFilter[] | undefined;
  readonly [column: string]: unknown;
}

/** The rules that a query gives to its filter language. */
export interface FilterPolicy {
  readonly operators: readonly FilterOperator[];
}

/** The policy of the filters of a query. The filter language also has its own limits, for example on the number of clauses. */
export const FILTER_POLICY: FilterPolicy = { operators: FILTER_OPERATORS };

/**
 * The filter language of a query, as an input. This package has no copy of it: the one copy is the entry `query` of `@procedures/client`, and that package uses this one.
 * The type is structural, so a caller gives that module as it is:
 *
 * ```ts
 * import * as filters from "@procedures/client/query";
 * evaluateQuery(query, tables, filters);
 * ```
 */
export interface FilterLanguage {
  /** This function gives the problems of a selector, each as a sentence with no period. A good selector has none. */
  readonly selectorProblems: (selector: unknown, policy: FilterPolicy) => readonly string[];
  /** This function gives the test of a good selector. A key `a.b` reads the field `b` of the field `a`. */
  readonly compileSelector: (selector: QueryFilter, policy: FilterPolicy) => (item: unknown) => boolean;
  /** This function gives the order of two values: no value first, then numbers, texts by their UTF-16 code units, and booleans. */
  readonly compareStorageValues: (a: unknown, b: unknown) => number;
}

/** The most rows that a query can read or make in one step, and thus the most rows of a limit. */
export const MAX_QUERY_ROWS: number = 10_000;

/** The deepest nesting of a document. A check of a document with more levels does not start. */
export const MAX_QUERY_DEPTH: number = 32;

/** The most joins of a document. */
export const MAX_QUERY_JOINS: number = 8;

/** The most columns that `select` can name. */
export const MAX_QUERY_SELECT: number = 100;

/** The most queries of `sets`. */
export const MAX_QUERY_SETS: number = 8;

/** The most named parts of `with`. */
export const MAX_QUERY_PARTS: number = 8;

/** The most lists that one query unwinds. */
const MAX_UNWINDS = 4;

/** The most windows of one query. */
const MAX_WINDOWS = 20;

/** The most steps of a recursive part. A step goes one level down in a tree. */
export const MAX_QUERY_STEPS: number = 1000;

/** The most columns, values and operations in the computed columns of a recursive step, when each computed column in them becomes its value. */
const MAX_STEP_SIZE = 1000;

/** The operations that join the rows of a recursive step to the rows before them. */
export const RECURSIVE_OPERATIONS = ["union", "union-all"] as const;

/** One operation of a recursive part. */
export type RecursiveOperation = (typeof RECURSIVE_OPERATIONS)[number];

/** The value of one cell. A date and a link are texts. */
export type QueryCell = string | number | boolean;

/** One table of a query, with its short name: a table of the store, a named part, or the rows of a query. */
export interface QueryTable {
  /** The id of a table or the name of a part. With `query`, the name of the rows of that query. */
  readonly table: string;
  /** The short name of the table in the query. The default is the id of the table. */
  readonly as?: string | undefined;
  /** The query whose rows are the table. The query has no `as` next to it, because `table` is its name. */
  readonly query?: QueryBody | undefined;
}

/** One join: a table, and the pairs of columns that must be equal. */
export interface QueryJoin extends QueryTable {
  /** The default is `inner`. */
  readonly kind?: JoinKind | undefined;
  /** `left` is a column of a table before this one, and `right` is a column of this table. Each pair must agree. */
  readonly on: readonly { readonly left: string; readonly right: string }[];
}

/** One list of the rows whose elements become rows. */
export interface QueryUnwind {
  /** A field of the type `list` of a table of the query. */
  readonly column: string;
  /** The name of the column with the element. */
  readonly as: string;
  /** With true, a row with no element stays, with no value in `as`. */
  readonly keep?: boolean | undefined;
}

/** The value of a computed column: a column, a fixed value, or an operation on two values or more. */
export type QueryExpression = { readonly column: string } | { readonly value: QueryCell } | { readonly op: ComputeOperation; readonly args: readonly QueryExpression[] };

/** One computed column. */
export interface QueryCompute {
  readonly as: string;
  readonly value: QueryExpression;
}

/** One total of each group. Only `count` can have no column, and then it counts the rows. */
export interface QueryTotal {
  readonly as: string;
  readonly fn: TotalFunction;
  readonly column?: string | undefined;
  /** The place of a `percentile`, from 0 to 100. Only `percentile` has it, and it must have it. */
  readonly percent?: number | undefined;
}

/** The groups of a query. With no `by`, all the rows are one group. */
export interface QueryGroup {
  readonly by?: readonly string[] | undefined;
  readonly totals?: readonly QueryTotal[] | undefined;
  readonly compute?: readonly QueryCompute[] | undefined;
  readonly having?: QueryFilter | undefined;
}

/** One column of the order. The default direction is `asc`. */
export interface QueryOrder {
  readonly column: string;
  readonly direction?: "asc" | "desc" | undefined;
}

/** One window: a new column that reads the other rows of its partition. */
export interface QueryWindow {
  readonly as: string;
  readonly fn: WindowFunction;
  /** The column that `sum` adds and `lag` reads. `rank` has none. */
  readonly column?: string | undefined;
  /** The columns whose equal values make a partition. The default is one partition with all the rows. */
  readonly by?: readonly string[] | undefined;
  /** The order of the rows in a partition. `rank` and `lag` must have it. */
  readonly order?: readonly QueryOrder[] | undefined;
}

/** One column of the result. The default name is the name of the column in the query. */
export interface QuerySelect {
  readonly column: string;
  readonly as?: string | undefined;
}

/** The parts that give the rows of one query. The document has them, and so does each query of `sets`. */
export interface QueryBody {
  readonly from: QueryTable;
  readonly joins?: readonly QueryJoin[] | undefined;
  readonly unwind?: readonly QueryUnwind[] | undefined;
  readonly compute?: readonly QueryCompute[] | undefined;
  readonly where?: QueryFilter | undefined;
  readonly group?: QueryGroup | undefined;
  readonly windows?: readonly QueryWindow[] | undefined;
  readonly select?: readonly QuerySelect[] | undefined;
  /** With true, the query gives one row for equal rows of its result. */
  readonly distinct?: boolean | undefined;
}

/** One query of `sets`: the operation on the rows before it and its rows, and the query that gives its rows. */
export interface QuerySet {
  readonly op: SetOperation;
  readonly query: QueryBody;
}

/** The step of a recursive part: a query that reads the part, and the operation that joins its rows to the rows before them. */
export interface QueryRecursion {
  readonly op: RecursiveOperation;
  readonly query: QueryBody;
}

/** One named part: a query whose rows the parts after it read as the table `as`. */
export interface QueryPart {
  readonly as: string;
  /** The rows of the part. For a recursive part, its first rows. */
  readonly query: QueryBody;
  /** The step that a recursive part does again and again, until it gives no new row. */
  readonly recursive?: QueryRecursion | undefined;
}

/** The operand of `$in` and `$nin` with the cells of a query in the place of a list. */
export interface QueryOperand {
  readonly query: QueryBody;
}

/** A query over tables: the document `query/1`. */
export interface QueryDocument extends QueryBody {
  readonly format: typeof QUERY_FORMAT;
  /** The named parts, in their order. A part reads the parts before it. */
  readonly with?: readonly QueryPart[] | undefined;
  /** The queries whose rows join the rows of this one, or leave them, from left to right. */
  readonly sets?: readonly QuerySet[] | undefined;
  readonly order?: readonly QueryOrder[] | undefined;
  readonly limit?: number | undefined;
}

/** The form of the id of a table, and of its short name. */
export const TABLE = { type: "string", pattern: "^[a-z][a-z0-9-]{0,39}$" };
/** The form of the name of a field, a computed column and a total. */
const NAME = { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]{0,39}$" };
/** The form of a reference to a column. */
export const COLUMN = { type: "string", minLength: 1, maxLength: 100 };
const NAME_FORM = /* @__PURE__ */ (() => new RegExp(NAME.pattern))();
const FILTER = { type: "object" };

type Schema = Readonly<Record<string, unknown>>;

/** This function gives the JSON Schema of an object with these fields and no other field. */
export function objectSchema(required: readonly string[], properties: Schema): Schema {
  return { type: "object", required, properties, additionalProperties: false };
}

/** The changes of the schema for another form of the document (query-names.ts). */
interface SchemaChanges {
  readonly title: string;
  /** This function gives the schema of one item of `joins` from the schema of a join. */
  readonly join: (join: Schema) => Schema;
  /** The fields that each document of the form must have, with their schemas. */
  readonly fields: Schema;
}

/** This function gives the JSON Schema of a form of the document. */
export function documentSchema({ title, join, fields }: SchemaChanges): Schema {
  const list = (items: unknown, maxItems: number, minItems = 1): Schema => ({ type: "array", items, minItems, maxItems });
  const part = objectSchema;
  const order = list(part(["column"], { column: COLUMN, direction: { enum: ["asc", "desc"] } }), 10);
  const table: Schema = { table: TABLE, as: TABLE, query: { $ref: "#/$defs/query" } };
  /** The parts of one query. `joinOf` gives the schema of an item of its joins. */
  const bodyOf = (joinOf: SchemaChanges["join"]): Schema => ({
    from: part(["table"], table),
    joins: list(joinOf(part(["table", "on"], { ...table, kind: { enum: JOIN_KINDS }, on: list(part(["left", "right"], { left: COLUMN, right: COLUMN }), 4) })), MAX_QUERY_JOINS),
    unwind: list(part(["column", "as"], { column: COLUMN, as: NAME, keep: { type: "boolean" } }), MAX_UNWINDS),
    compute: { $ref: "#/$defs/compute" },
    where: FILTER,
    group: part([], {
      by: list(COLUMN, 10),
      totals: list(part(["as", "fn"], { as: NAME, fn: { enum: TOTAL_FUNCTIONS }, column: COLUMN, percent: { type: "number", minimum: 0, maximum: 100 } }), 40),
      compute: { $ref: "#/$defs/compute" },
      having: FILTER,
    }),
    windows: list(part(["as", "fn"], { as: NAME, fn: { enum: WINDOW_FUNCTIONS }, column: COLUMN, by: list(COLUMN, 10), order }), MAX_WINDOWS),
    select: list(part(["column"], { column: COLUMN, as: NAME }), MAX_QUERY_SELECT),
    distinct: { type: "boolean" },
  });
  const body = bodyOf(join);
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    ...part(["format", ...Object.keys(fields), "from"], {
      format: { const: QUERY_FORMAT },
      ...fields,
      with: list(part(["as", "query"], { as: TABLE, query: { $ref: "#/$defs/query" }, recursive: part(["op", "query"], { op: { enum: RECURSIVE_OPERATIONS }, query: { $ref: "#/$defs/query" } }) }), MAX_QUERY_PARTS),
      ...body,
      sets: list(part(["op", "query"], { op: { enum: SET_OPERATIONS }, query: part(["from"], body) }), MAX_QUERY_SETS),
      order,
      limit: { type: "integer", minimum: 1, maximum: MAX_QUERY_ROWS },
    }),
    $defs: {
      // A query in a query has plain joins in each form of the document.
      query: part(["from"], bodyOf((one) => one)),
      compute: list(part(["as", "value"], { as: NAME, value: { $ref: "#/$defs/expression" } }), 40),
      // An expression has exactly one of column, value and op. checkQuery examines that, because an error of oneOf names each form and not the fault.
      expression: part([], { column: COLUMN, value: { type: ["string", "number", "boolean"] }, op: { enum: COMPUTE_OPERATIONS }, args: list({ $ref: "#/$defs/expression" }, 10, 2) }),
    },
  };
}

/**
 * The JSON Schema (draft 2020-12) of a document: the form of each part. `checkQuery` adds the rules that need the tables.
 * A filter is only an object here, because the filter language has its rules.
 */
export const QUERY_SCHEMA: Readonly<Record<string, unknown>> = /* @__PURE__ */ documentSchema({ title: "A query over tables", join: (join) => join, fields: {} });

/** One problem of a document: its place as a JSON Pointer (an empty text is the full document), and the problem with its fix. */
export interface QueryProblem {
  readonly path: string;
  readonly problem: string;
}

/** One column of a result: its name and its type. */
export interface QueryColumn {
  readonly name: string;
  readonly type: QueryColumnType;
}

/** The limit that stopped a query. `steps` is the limit of a recursive part. */
export type QueryStop = "rows" | "time" | "steps";

/** The result of a query: its columns and rows, or the problems. `stopped` tells that a limit stopped a good document. */
export type QueryResult =
  | { readonly ok: true; readonly columns: readonly QueryColumn[]; readonly rows: readonly Readonly<Record<string, QueryCell | null>>[] }
  | { readonly ok: false; readonly problems: readonly QueryProblem[]; readonly stopped?: QueryStop };

/** The result of the read of a document: the document, or each problem of its form. */
export type ParsedQuery = { readonly ok: true; readonly query: QueryDocument } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** The result of the checks of a document: the document with the columns of its result, or each problem. */
export type CheckedQuery = { readonly ok: true; readonly query: QueryDocument; readonly columns: readonly QueryColumn[] } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** The fields of each table that a query can name, by the id of the table. */
export type QueryTables = ReadonlyMap<string, readonly QueryField[]>;

type Path = readonly (string | number)[];
/** The columns that a part of a query can name, with their types. */
type Scope = Map<string, QueryColumnType>;

/** One query of a document with its place. */
interface PlacedBody {
  readonly path: Path;
  readonly body: QueryBody;
}

/** This function gives each operand of `$in` and `$nin` of a filter that is an object, with its place. */
function operandsOf(filter: unknown, path: Path): { readonly path: Path; readonly operand: Schema }[] {
  if (!isRecord(filter)) return [];
  return Object.entries(filter).flatMap(([key, value]) => {
    const at = [...path, key];
    if ((key === "$in" || key === "$nin") && isRecord(value)) return [{ path: at, operand: value }];
    // The other keys are a column, $not, or a list of filters.
    return Array.isArray(value) && LOGICAL.has(key) ? value.flatMap((one, i) => operandsOf(one, [...at, i])) : operandsOf(value, at);
  });
}

/** This function gives the operands of the filters of one query, with their places. */
const filterOperands = (body: QueryBody, path: Path): ReturnType<typeof operandsOf> => [...operandsOf(body.where, [...path, "where"]), ...operandsOf(body.group?.having, [...path, "group", "having"])];

/** This function gives the queries in the place of a table in one query, with their places. */
const queriesOfTables = ({ from, joins = [] }: QueryBody, path: Path): PlacedBody[] =>
  [{ ref: from, at: [...path, "from"] }, ...joins.map((ref, i) => ({ ref, at: [...path, "joins", i] }))].flatMap(({ ref, at }) => (ref.query === undefined ? [] : [{ path: [...at, "query"], body: ref.query }]));

/** This function gives the queries in one query: those in the place of a table, and those of its filters. A query in one of them is not in the list. */
export const queriesIn = (body: QueryBody): QueryBody[] => [...queriesOfTables(body, []).map((one) => one.body), ...filterOperands(body, []).map(({ operand }) => (operand as unknown as QueryOperand).query)];

/** This function gives a query and each query in it, with their places. The queries in it come first, because it reads their rows. */
function bodiesIn({ path, body }: PlacedBody): PlacedBody[] {
  const inner = [...queriesOfTables(body, path), ...filterOperands(body, path).map(({ path: at, operand }) => ({ path: [...at, "query"], body: (operand as unknown as QueryOperand).query }))];
  return [...inner.flatMap(bodiesIn), { path, body }];
}

/** This function gives the queries of the document itself: the named parts, the first query and those of `sets`. */
function ownBodies(query: QueryDocument): PlacedBody[] {
  const parts = (query.with ?? []).flatMap((one, i): PlacedBody[] => [{ path: ["with", i, "query"], body: one.query }, ...(one.recursive === undefined ? [] : [{ path: ["with", i, "recursive", "query"], body: one.recursive.query }])]);
  return [...parts, { path: [], body: query }, ...(query.sets ?? []).map((set, i) => ({ path: ["sets", i, "query"], body: set.query }))];
}

/** One table of the store that a query reads, with its place in the document. */
export interface PlacedTable {
  readonly path: Path;
  readonly ref: QueryTable;
  /** The query that reads the table. */
  readonly body: QueryBody;
}

/** This function gives each place of a document that reads a table of the store. A named part and a query in the place of a table are not in it. */
export function storedTables(query: QueryDocument): PlacedTable[] {
  const parts = new Set(query.with?.map((one) => one.as));
  const refs = ownBodies(query)
    .flatMap(bodiesIn)
    .flatMap(({ path, body }) => [{ path: [...path, "from"], ref: body.from, body }, ...(body.joins ?? []).map((ref, i) => ({ path: [...path, "joins", i], ref, body }))]);
  return refs.filter(({ ref }) => ref.query === undefined && !parts.has(ref.table));
}

/** This function tells if the operand of `$in` or `$nin` is a query. */
export const isQueryOperand = (operand: unknown): operand is QueryOperand => isRecord(operand);

/** One `$in` or `$nin` of a filter with a query: the column, the query, and the name of the cell with the answer. */
export interface QueryMember {
  readonly column: string;
  readonly query: QueryBody;
  /** The cell is true when the query has the cell of the column. */
  readonly as: string;
}

/**
 * This function gives a filter with no query in it. Each `$in` and `$nin` with a query becomes a test of a new cell, so a filter language reads a plain filter.
 * The names of the new cells start with `_`, so no column of a query has one of them.
 */
export function plainFilter(filter: QueryFilter): { readonly filter: QueryFilter; readonly members: readonly QueryMember[] } {
  if (operandsOf(filter, []).length === 0) return { filter, members: [] };
  const members: QueryMember[] = [];
  /** This function gives the filters that a condition is. All of them must pass. */
  const split = (column: string, condition: unknown): QueryFilter[] => {
    if (operandsOf(condition, []).length === 0) return [{ [column]: condition }];
    return Object.entries(condition as Schema).map(([operator, operand]) => {
      if (operator === "$not" && operandsOf(operand, []).length > 0) return { $nor: [{ $and: split(column, operand) }] };
      if ((operator !== "$in" && operator !== "$nin") || !isQueryOperand(operand)) return { [column]: { [operator]: operand } };
      const as = `_member${members.length}`;
      members.push({ column, query: operand.query, as });
      return { [as]: operator === "$in" };
    });
  };
  const plain = (one: QueryFilter): QueryFilter => ({
    $and: Object.entries(one).flatMap(([key, value]) => (LOGICAL.has(key) ? [{ [key]: (value as readonly QueryFilter[]).map((inner) => (operandsOf(inner, []).length === 0 ? inner : plain(inner))) }] : split(key, value))),
  });
  return { filter: plain(filter), members };
}

/** This function tells if a JSON value has more levels than `levels`. It stops at that level, so a deep value is safe. */
export function deeperThan(value: unknown, levels: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  return levels === 0 || Object.values(value).some((one) => deeperThan(one, levels - 1));
}

/** This function gives the words of an error of the JSON Schema. */
function formProblem(error: SchemaError): QueryProblem {
  const words: Readonly<Record<string, string>> = { required: "give a value here.", additionalProperties: "a query/1 document has no such field here. Remove it." };
  return { path: error.pointer, problem: words[error.keyword] ?? `give ${error.expected}, not ${error.found}.` };
}

/** The result of the read of one form of the document: the document, or each problem of its form. */
export type Parsed<T> = { readonly ok: true; readonly query: T } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** This function gives the reader of a form of the document from its JSON Schema. The reader checks the form only. */
export function documentReader<T>(schema: Schema): (value: unknown) => Parsed<T> {
  const checker = schemaChecker<T>(schema);
  return (value) => {
    if (isErr(checker)) throw new TypeError(`the schema of query/1 is not correct: ${checker.error.map((one) => one.problem).join(" ")}`);
    if (deeperThan(value, MAX_QUERY_DEPTH)) return { ok: false, problems: [{ path: "", problem: `the document has more than ${MAX_QUERY_DEPTH} levels. Make it simpler.` }] };
    const result = checker.value(value);
    if (isErr(result)) return { ok: false, problems: result.error.map(formProblem) };
    const problems = operandProblems(result.value as unknown as QueryDocument);
    return problems.length === 0 ? { ok: true, query: result.value } : { ok: false, problems };
  };
}

const readQuery = /* @__PURE__ */ documentReader<QueryDocument>(QUERY_SCHEMA);

/** The JSON Schema of the operand of `$in` and `$nin` with a query. A filter is only an object in the schema of a document, so the operand has its own schema. */
const OPERAND_SCHEMA: Schema = /* @__PURE__ */ (() => ({ ...objectSchema(["query"], { query: { $ref: "#/$defs/query" } }), $defs: QUERY_SCHEMA["$defs"] }))();

/** The operand as a query over nothing, so that the reader of a document also reads the queries in it. */
const readOperand = /* @__PURE__ */ documentReader<QueryOperand>(OPERAND_SCHEMA);

/** This function gives the problems of the form of each query in a filter. The document has a good form without them. */
function operandProblems(value: QueryDocument | QueryOperand): QueryProblem[] {
  const own = "from" in value ? ownBodies(value) : [{ path: ["query"], body: value.query }];
  const inTables = (one: PlacedBody): PlacedBody[] => [one, ...queriesOfTables(one.body, one.path).flatMap(inTables)];
  return own
    .flatMap(inTables)
    .flatMap(({ path, body }) => filterOperands(body, path))
    .flatMap(({ path, operand }) => {
      const read = readOperand(operand);
      return read.ok ? [] : read.problems.map((one) => ({ ...one, path: pointerText(path) + one.path }));
    });
}

/** This function reads a document and checks its form. It needs no table, so a caller learns from it which tables to read. */
export function parseQuery(value: unknown): ParsedQuery {
  return readQuery(value);
}

/** This function gives the ids of the tables of the store that a good document names, each one time. The names of its parts are not in it. */
export function tablesOfQuery(query: QueryDocument): string[] {
  return [...new Set(storedTables(query).map(({ ref }) => ref.table))];
}

/** This function gives the short name of a table in its query. */
export function aliasOf(ref: QueryTable): string {
  return ref.as ?? ref.table;
}

/** The operators that join filters. */
export const LOGICAL: ReadonlySet<string> = /* @__PURE__ */ new Set(["$and", "$or", "$nor"]);

/** The words for the values of each type. */
const TYPE_WORDS: Readonly<Record<QueryColumnType, string>> = { text: "a text", number: "a number", date: "a day that exists, as YYYY-MM-DD", "yes-no": "true or false", link: "a text", ref: "the id of a row of its table, as a text" };

/** This function gives the fields of a table that a query can read, with their types. */
export function columnsOfTable(fields: readonly QueryField[]): QueryColumn[] {
  return fields.flatMap(({ name, type }) => {
    const known = QUERY_COLUMN_TYPES.find((one) => one === type);
    return known === undefined ? [] : [{ name, type: known }];
  });
}

/** This function tells if a value is a cell of a type. */
export function isCellOf(type: QueryColumnType, value: unknown): value is QueryCell {
  if (type === "number") return readNumber(value) !== undefined;
  if (type === "yes-no") return typeof value === "boolean";
  return typeof value === "string" && (type !== "date" || (value.length === 10 && readTime(value) !== undefined));
}

/** The columns of the result of one query, and the column of the query with the cells of each one. */
export interface CheckedBody {
  readonly columns: readonly QueryColumn[];
  readonly sources: readonly string[];
  /** The type of the elements of each item of `unwind`. */
  readonly elements: readonly QueryColumnType[];
  /** The columns before the windows. They decide the order of the ties of `lag`. */
  readonly cells: readonly string[];
}

/** The tables that a query can name: those of the store, and the named parts before it. */
interface KnownTables {
  readonly stored: QueryTables;
  readonly parts: ReadonlyMap<string, readonly QueryField[]>;
  /** The names of all the named parts. A query before a part cannot read a table with the name of the part. */
  readonly names: ReadonlySet<string>;
  /** The part that a recursive step reads. A query in the step cannot read it. */
  readonly self?: { readonly name: string; readonly fields: readonly QueryField[] } | undefined;
}

/** The checks of one document. Each check adds its problems to the list `problems`. */
class QueryCheck {
  readonly problems: QueryProblem[] = [];
  /** Each name of the query in small letters: the short names, the computed columns and the totals. SQL does not tell "Cost" from "cost". */
  private readonly names = new Set<string>();
  /** The short names of the tables that do not exist. Their columns give no more problems. */
  private readonly unknown = new Set<string>();
  /** The table of the rows that each `ref` column links to, and the table of each `_id` column. A `ref` field with no `table` has undefined. */
  private readonly rowsOf = new Map<string, string | undefined>();
  /** The fields with a list, by their names in the query. */
  private readonly lists = new Map<string, QueryField>();
  private readonly tables: KnownTables;
  private readonly filters: FilterLanguage;
  /** The columns of each query of the document, which the evaluator and the compiler read. */
  private readonly bodies: Map<QueryBody, CheckedBody>;
  /** The place of this query in the document. */
  private readonly base: Path;

  constructor(tables: KnownTables, filters: FilterLanguage, bodies: Map<QueryBody, CheckedBody>, base: Path = []) {
    this.tables = tables;
    this.filters = filters;
    this.bodies = bodies;
    this.base = base;
  }

  /** This function checks another query of the document, and keeps its problems. A query with a problem gives undefined. */
  private inner(query: QueryBody, path: Path, tables: KnownTables): { readonly check: QueryCheck; readonly body: ReturnType<QueryCheck["body"]> } | undefined {
    const check = new QueryCheck(tables, this.filters, this.bodies, [...this.base, ...path]);
    const body = check.body(query);
    this.problems.push(...check.problems);
    return check.problems.length === 0 ? { check, body } : undefined;
  }

  /** This function gives the fields of the rows of a query that another query reads as a table. A query with a problem gives undefined. */
  private fieldsOf(query: QueryBody, path: Path, tables: KnownTables): QueryField[] | undefined {
    const found = this.inner(query, path, tables);
    if (found === undefined) return undefined;
    const { check, body } = found;
    const dotted = body.columns.filter(({ name }) => !NAME_FORM.test(name));
    for (const { name } of dotted) this.report([...path, ...(query.select === undefined ? [] : ["select", body.columns.findIndex((one) => one.name === name)])], `the column "${name}" of these rows needs a name with no dot. Name the columns in "select", and give this one a name with "as".`);
    return dotted.length > 0 ? undefined : body.columns.map((column, i) => ({ name: column.name, ...check.kindOf(body.sources[i]!, column.type) }));
  }

  /** This function gives the type of a column in the rows of a part. A column with the ids of the rows of a table is a `ref` column of that table. */
  private kindOf(source: string, type: QueryColumnType): { readonly type: QueryColumnType; readonly table?: string } {
    const table = this.rowsOf.get(source);
    return table === undefined ? { type } : { type: "ref", table };
  }

  private report(path: Path, problem: string): void {
    this.problems.push({ path: pointerText([...this.base, ...path]), problem });
  }

  /** This function keeps a new name, or reports a name that the query has. */
  private claim(name: string, path: Path): void {
    const key = name.toLowerCase();
    if (this.names.has(key)) this.report(path, `the query has the name "${name}" two times. Give each table, computed column and total its own name with "as".`);
    this.names.add(key);
  }

  /** This function gives the type of a column, or reports that the scope does not have it. */
  private column(scope: Scope, name: string, path: Path): QueryColumnType | undefined {
    const type = scope.get(name);
    if (type === undefined && !this.unknown.has(name.split(".")[0]!)) this.report(path, `"${name}" is not a column at this part of the query. Use one of: ${[...scope.keys()].join(", ")}.`);
    return type;
  }

  /** This function adds the columns of a table to the scope. */
  private bind(scope: Scope, ref: QueryTable, path: Path): void {
    const alias = aliasOf(ref);
    this.claim(alias, [...path, ref.as === undefined ? "table" : "as"]);
    const { stored, parts, names, self } = this.tables;
    if (ref.query !== undefined && ref.as !== undefined) this.report([...path, "as"], 'the rows of a query have the name in "table". Remove "as".');
    const own = ref.query !== undefined ? this.fieldsOf(ref.query, [...path, "query"], { stored, parts, names }) : self?.name === ref.table ? self.fields : parts.get(ref.table);
    const early = ref.query === undefined && own === undefined && names.has(ref.table);
    const fields = own ?? (ref.query === undefined && !early ? stored.get(ref.table) : undefined);
    if (fields === undefined) {
      this.unknown.add(alias);
      if (early) this.report([...path, "table"], `this query cannot read the part "${ref.table}". A query reads the parts before it, and only the step of a recursive part reads the part itself.`);
      else if (ref.query === undefined) this.report([...path, "table"], `there is no table "${ref.table}".`);
      return;
    }
    for (const { name, type } of columnsOfTable(fields)) scope.set(`${alias}.${name}`, type);
    for (const field of fields) if (field.type === "ref") this.rowsOf.set(`${alias}.${field.name}`, field.table);
    // The rows of a part and of a query have no id and no list.
    if (own !== undefined) return;
    for (const field of fields) if (field.type === QUERY_LIST_TYPE) this.lists.set(`${alias}.${field.name}`, field);
    scope.set(`${alias}.${ROW_ID_COLUMN}`, "text");
    this.rowsOf.set(`${alias}.${ROW_ID_COLUMN}`, ref.table);
  }

  /**
   * This function checks the types of one pair of a join. Two columns of one type are a good pair.
   * A pair with a `ref` column has the join rule. The other column is a `ref` or `_id` column, and the two columns name the rows of one table.
   */
  private pair(left: { name: string; type: QueryColumnType }, right: { name: string; type: QueryColumnType }, path: Path): void {
    if (left.type !== "ref" && right.type !== "ref") {
      if (left.type !== right.type) this.report(path, `"${left.name}" is of the type ${left.type}, and "${right.name}" is of the type ${right.type}. Join two columns of one type.`);
      return;
    }
    const [ref, other] = left.type === "ref" ? [left, right] : [right, left];
    const isRowId = other.type === "text" && other.name.endsWith(`.${ROW_ID_COLUMN}`) && this.rowsOf.has(other.name);
    if (other.type !== "ref" && !isRowId) {
      this.report(path, `"${left.name}" is of the type ${left.type}, and "${right.name}" is of the type ${right.type}. Join two columns of one type.`);
      return;
    }
    const [linked, otherRows] = [this.rowsOf.get(ref.name), this.rowsOf.get(other.name)];
    if (isRowId) {
      if (linked === undefined) this.report(path, `"${ref.name}" does not tell the table that it links to. Give its field the id of that table in "table".`);
      else if (linked !== otherRows) this.report(path, `"${ref.name}" links to the rows of the table "${linked}", and "${other.name}" is the id of a row of "${otherRows}". Join a ref column with the "_id" of the table that it links to.`);
    } else if (linked !== undefined && otherRows !== undefined && linked !== otherRows) {
      this.report(path, `"${left.name}" links to the rows of the table "${this.rowsOf.get(left.name)}", and "${right.name}" links to the rows of "${this.rowsOf.get(right.name)}". Join two ref columns of one table.`);
    }
  }

  private join(scope: Scope, join: QueryJoin, path: Path): void {
    const lefts = join.on.map((pair, i) => this.column(scope, pair.left, [...path, "on", i, "left"]));
    const own: Scope = new Map();
    this.bind(own, join, path);
    for (const [i, pair] of join.on.entries()) {
      const right = this.column(own, pair.right, [...path, "on", i, "right"]);
      const left = lefts[i];
      if (left !== undefined && right !== undefined) this.pair({ name: pair.left, type: left }, { name: pair.right, type: right }, [...path, "on", i]);
    }
    for (const [name, type] of own) scope.set(name, type);
  }

  /** This function adds the column of an element of a list to the scope, and gives its type. */
  private unwind(scope: Scope, { column, as }: QueryUnwind, path: Path): QueryColumnType | undefined {
    const list = this.lists.get(column);
    const type = QUERY_COLUMN_TYPES.find((one) => one === list?.items);
    if (list === undefined) {
      if (!this.unknown.has(column.split(".")[0]!)) this.report([...path, "column"], `"${column}" is not a list of a table of the query. ${this.lists.size === 0 ? "The tables of the query have no list." : `Use one of: ${[...this.lists.keys()].join(", ")}.`}`);
    } else if (type === undefined) this.report([...path, "column"], `"${column}" does not tell the type of its elements. Give its field that type in "items".`);
    this.claim(as, [...path, "as"]);
    if (type === undefined) this.unknown.add(as);
    else scope.set(as, type);
    if (type === "ref") this.rowsOf.set(as, list?.table);
    return type;
  }

  /** This function gives the type of an expression, or reports its problem. */
  private expression(scope: Scope, value: QueryExpression, path: Path): QueryColumnType | undefined {
    const forms = ["column", "value", "op"].filter((key) => Object.hasOwn(value, key));
    if (forms.length !== 1 || ("args" in value && !("op" in value))) {
      this.report(path, 'give one of "column", "value", or "op" with "args".');
      return undefined;
    }
    if ("column" in value) return this.column(scope, value.column, [...path, "column"]);
    if ("value" in value) return typeof value.value === "string" ? "text" : typeof value.value === "number" ? "number" : "yes-no";
    if (!Array.isArray(value.args)) {
      this.report([...path, "args"], "give two values or more.");
      return undefined;
    }
    const numbers = value.op !== "concat";
    const bucket = value.op === "bucket";
    if (bucket && value.args.length !== 2) this.report([...path, "args"], `"bucket" needs two values, a number and its width, not ${value.args.length}.`);
    for (const [i, arg] of value.args.entries()) {
      if (bucket && i > 0) {
        if (i === 1 && !("value" in arg && isCellOf("number", arg.value) && (arg.value as number) > 0)) this.report([...path, "args", i], 'the width of "bucket" is a fixed number above 0, for example { "value": 3600000 }.');
        continue;
      }
      const type = this.expression(scope, arg, [...path, "args", i]);
      if (type === undefined) continue;
      if (numbers && type !== "number") this.report([...path, "args", i], `"${value.op}" needs numbers, and this value is of the type ${type}.`);
      if (!numbers && (type === "number" || type === "yes-no")) this.report([...path, "args", i], `"concat" needs texts, and this value is of the type ${type}.`);
    }
    return numbers ? "number" : "text";
  }

  private compute(scope: Scope, columns: readonly QueryCompute[], path: Path): void {
    for (const [i, column] of columns.entries()) {
      const type = this.expression(scope, column.value, [...path, i, "value"]);
      this.claim(column.as, [...path, i, "as"]);
      if (type === undefined) this.unknown.add(column.as);
      else scope.set(column.as, type);
    }
  }

  /** This function checks one value of a filter against the type of its column. */
  private literal(value: unknown, type: QueryColumnType, path: Path, none: boolean): void {
    if ((none && value === null) || isCellOf(type, value)) return;
    this.report(path, `the column is of the type ${type}. Give ${TYPE_WORDS[type]}${none ? ", or null for no value" : ""}.`);
  }

  /** This function checks the condition of one column: a value, or an object of operators. */
  private condition(condition: unknown, type: QueryColumnType, path: Path, column: string): void {
    if (!isRecord(condition)) return this.literal(condition, type, path, true);
    const entries = Object.entries(condition);
    if (entries.length === 0) this.report(path, "give a value or an operator.");
    for (const [operator, operand] of entries) {
      const at = [...path, operator];
      switch (operator) {
        case "$eq":
        case "$ne":
          this.literal(operand, type, at, true);
          break;
        case "$gt":
        case "$gte":
        case "$lt":
        case "$lte":
          this.literal(operand, type, at, false);
          break;
        case "$in":
        case "$nin":
          if (Array.isArray(operand)) for (const [i, value] of operand.entries()) this.literal(value, type, [...at, i], true);
          else if (isQueryOperand(operand)) this.member(operand.query, { name: column, type }, [...at, "query"]);
          else this.report(at, "give a list of values.");
          break;
        case "$exists":
          if (typeof operand !== "boolean") this.report(at, "give true or false.");
          break;
        case "$not":
          if (isRecord(operand)) this.condition(operand, type, at, column);
          else this.report(at, "give an object of operators.");
          break;
        default:
          this.report(at, `"${operator}" is not an operator of a column. Use one of: ${FILTER_OPERATORS.filter((one) => !LOGICAL.has(one)).join(", ")}.`);
      }
    }
  }

  /** This function checks the query of `$in` or `$nin`: it has one column, with the type of the column of the filter. */
  private member(query: QueryBody, column: QueryColumn, path: Path): void {
    const { self: _, ...tables } = this.tables;
    const found = this.inner(query, path, tables);
    if (found === undefined) return;
    const { columns, sources } = found.body;
    const [own] = columns;
    if (own === undefined || columns.length > 1) return this.report(path, `the query of a filter gives one column, and this query gives ${columns.length}. Name one column in "select".`);
    const [a, b] = [this.kindOf(column.name, column.type), found.check.kindOf(sources[0]!, own.type)];
    if (own.type !== column.type && a.type !== b.type) this.report(path, `"${column.name}" is of the type ${column.type}, and "${own.name}" of this query is of the type ${own.type}. Compare two columns of one type.`);
    else if (a.table !== undefined && b.table !== undefined && a.table !== b.table) this.report(path, `"${column.name}" has rows of the table "${a.table}", and "${own.name}" of this query has rows of "${b.table}". Compare the ids of one table.`);
  }

  private clauses(scope: Scope, filter: unknown, path: Path): void {
    if (!isRecord(filter)) return this.report(path, "give an object of columns with their conditions.");
    for (const [key, condition] of Object.entries(filter)) {
      const at = [...path, key];
      if (LOGICAL.has(key)) {
        if (Array.isArray(condition) && condition.length > 0) for (const [i, one] of condition.entries()) this.clauses(scope, one, [...at, i]);
        else this.report(at, "give a list of one filter or more.");
      } else {
        const type = this.column(scope, key, at);
        if (type !== undefined) this.condition(condition, type, at, key);
      }
    }
  }

  /** This function checks a filter: its columns and types first, then the limits of the filter language. */
  private filter(scope: Scope, filter: QueryFilter, path: Path): void {
    const before = this.problems.length;
    this.clauses(scope, filter, path);
    if (this.problems.length === before) for (const problem of this.filters.selectorProblems(plainFilter(filter).filter, FILTER_POLICY)) this.report(path, `${problem}.`);
  }

  /** This function checks the groups, and gives the columns that exist after them. */
  private group(scope: Scope, group: QueryGroup, path: Path): Scope {
    const after: Scope = new Map();
    if (group.by === undefined && group.totals === undefined) this.report(path, 'give "by", "totals" or the two.');
    for (const [i, name] of (group.by ?? []).entries()) {
      const type = this.column(scope, name, [...path, "by", i]);
      if (after.has(name)) this.report([...path, "by", i], `"by" has the column "${name}" two times. Remove one.`);
      if (type !== undefined) after.set(name, type);
    }
    for (const [i, total] of (group.totals ?? []).entries()) {
      const at = [...path, "totals", i];
      const type = this.total(scope, total, at);
      this.claim(total.as, [...at, "as"]);
      if (type === undefined) this.unknown.add(total.as);
      else after.set(total.as, type);
    }
    this.compute(after, group.compute ?? [], [...path, "compute"]);
    if (group.having !== undefined) this.filter(after, group.having, [...path, "having"]);
    return after;
  }

  /** This function gives the type of a total, or reports its problem. */
  private total(scope: Scope, total: QueryTotal, path: Path): QueryColumnType | undefined {
    if (total.fn === "percentile" && total.percent === undefined) this.report([...path, "percent"], '"percentile" needs "percent", a number from 0 to 100.');
    if (total.fn !== "percentile" && total.percent !== undefined) this.report([...path, "percent"], 'only "percentile" has "percent". Remove it.');
    if (total.column === undefined) {
      if (total.fn === "count") return "number";
      this.report([...path, "column"], `"${total.fn}" needs a column. Only "count" can have none.`);
      return undefined;
    }
    const type = this.column(scope, total.column, [...path, "column"]);
    if (type === undefined || total.fn === "count") return type === undefined ? undefined : "number";
    const good: readonly QueryColumnType[] = total.fn === "min" || total.fn === "max" ? ["number", "date", "text"] : ["number"];
    if (good.includes(type)) return type;
    this.report([...path, "column"], `"${total.fn}" needs a column of the type ${good.join(", ")}, and "${total.column}" is of the type ${type}.`);
    return undefined;
  }

  /** This function checks one window, and adds its column to the scope. */
  private window(scope: Scope, { as, fn, column, by = [], order = [] }: QueryWindow, path: Path): void {
    for (const [i, name] of by.entries()) {
      this.column(scope, name, [...path, "by", i]);
      if (by.indexOf(name) < i) this.report([...path, "by", i], `"by" has the column "${name}" two times. Remove one.`);
    }
    for (const [i, one] of order.entries()) this.column(scope, one.column, [...path, "order", i, "column"]);
    if (fn !== "sum" && order.length === 0) this.report([...path, "order"], `"${fn}" needs an order of the rows. Give one column or more in "order".`);
    let type: QueryColumnType | undefined;
    if (fn === "rank") {
      if (column === undefined) type = "number";
      else this.report([...path, "column"], '"rank" reads the columns of "order" only. Remove "column".');
    } else if (column === undefined) this.report([...path, "column"], `"${fn}" needs a column.`);
    else type = this.column(scope, column, [...path, "column"]);
    if (fn === "sum" && type !== undefined && type !== "number") {
      this.report([...path, "column"], `"sum" needs a column of the type number, and "${column}" is of the type ${type}.`);
      type = undefined;
    }
    this.claim(as, [...path, "as"]);
    if (type === undefined) this.unknown.add(as);
    else scope.set(as, type);
    // The row before has a row of the same table in this cell.
    if (fn === "lag" && column !== undefined && this.rowsOf.has(column)) this.rowsOf.set(as, this.rowsOf.get(column));
  }

  /**
   * This function checks the parts that give the rows of one query. It gives the columns that `order` can name and the columns of the result.
   * For each column of the result, it gives the column of the query with its cells.
   */
  body(query: QueryBody): CheckedBody & { readonly scope: Scope } {
    const checked = this.parts(query);
    this.bodies.set(query, checked);
    return checked;
  }

  private parts(query: QueryBody): CheckedBody & { readonly scope: Scope } {
    let scope: Scope = new Map();
    this.bind(scope, query.from, ["from"]);
    for (const [i, join] of (query.joins ?? []).entries()) this.join(scope, join, ["joins", i]);
    const elements = (query.unwind ?? []).flatMap((one, i) => this.unwind(scope, one, ["unwind", i]) ?? []);
    this.compute(scope, query.compute ?? [], ["compute"]);
    if (query.where !== undefined) this.filter(scope, query.where, ["where"]);
    if (query.group !== undefined) scope = this.group(scope, query.group, ["group"]);
    const cells = [...scope.keys()];
    for (const [i, one] of (query.windows ?? []).entries()) this.window(scope, one, ["windows", i]);
    // With no select, the result has each column but the ids of the rows. A group by an id keeps that id.
    if (query.select === undefined) {
      const columns = [...scope].filter(([name]) => query.group !== undefined || !name.endsWith(`.${ROW_ID_COLUMN}`)).map(([name, type]) => ({ name, type }));
      return { scope, columns, sources: columns.map((column) => column.name), elements, cells };
    }
    const columns: QueryColumn[] = [];
    for (const [i, one] of query.select.entries()) {
      const name = one.as ?? one.column;
      if (columns.some((column) => column.name.toLowerCase() === name.toLowerCase())) this.report(["select", i], `the result has the name "${name}" two times. Give one of them another name with "as".`);
      const type = this.column(scope, one.column, ["select", i, "column"]);
      if (type !== undefined) columns.push({ name, type });
    }
    return { scope, columns, sources: query.select.map((one) => one.column), elements, cells };
  }

  /** This function reports a query of `sets` whose columns are not those of the first query. An id and a `ref` column of one table are of one type here. */
  private sameColumns(first: readonly QueryColumn[], own: readonly QueryColumn[], set: number, sameRows: (column: number) => boolean): void {
    const path = ["sets", set, "query"];
    if (own.length !== first.length) return this.report(path, `this query gives ${own.length} columns, and the first query gives ${first.length}. Name the same number of columns in "select".`);
    for (const [i, column] of own.entries()) {
      if (column.type !== first[i]!.type && !sameRows(i)) this.report(path, `column ${i + 1} of this query is of the type ${column.type}, and "${first[i]!.name}" of the first query is of the type ${first[i]!.type}. Give each column the type of the first query.`);
    }
  }

  /** This function checks the form of a recursive step: each new row comes from one row of the step before it. */
  private step(name: string, query: QueryBody, path: Path): void {
    const why = "because each new row comes from one row before it";
    if (query.group !== undefined) this.report([...path, "group"], `a recursive step has no "group", ${why}. Group the rows of the part "${name}" after it.`);
    if (query.unwind !== undefined) this.report([...path, "unwind"], `a recursive step has no "unwind". Unwind the list in a part before "${name}", and join that part in the step.`);
    if (query.windows !== undefined) this.report([...path, "windows"], `a recursive step has no "windows", ${why}. Give the windows to a query that reads the part "${name}".`);
    if (query.distinct === true) this.report([...path, "distinct"], 'a recursive step has no "distinct". Use the operation "union".');
    const joins = query.joins ?? [];
    for (const [i, { kind }] of joins.entries()) if (kind === "right" || kind === "full") this.report([...path, "joins", i, "kind"], `a recursive step has no ${kind} join, ${why}. Use "inner" or "left".`);
    const reads = [query.from, ...joins].filter((ref) => ref.query === undefined && ref.table === name).length;
    if (reads !== 1) this.report(path, `a recursive step reads the part "${name}" one time, in "from" or in "joins", and this step reads it ${reads} times.`);
    const own = joins.findIndex((join) => join.query === undefined && join.table === name && join.kind === "left");
    if (own !== -1) this.report([...path, "joins", own, "kind"], `a recursive step cannot read the part "${name}" in a left join, ${why}. Put the part in "from".`);
    const sizes = new Map<string, number>();
    const sizeOf = (value: QueryExpression): number => ("column" in value ? (sizes.get(value.column) ?? 1) : "args" in value ? value.args.reduce((sum, arg) => sum + sizeOf(arg), 1) : 1);
    for (const { as, value } of query.compute ?? []) sizes.set(as, sizeOf(value));
    if ([...sizes.values()].some((size) => size > MAX_STEP_SIZE)) this.report([...path, "compute"], "the computed columns of this step repeat one another too often. Use fewer computed columns that read other ones.");
  }

  /** This function checks one named part, and gives its fields. A part with a problem has no fields. */
  private part({ as, query, recursive }: QueryPart, path: Path, tables: KnownTables): readonly QueryField[] | undefined {
    const fields = this.fieldsOf(query, [...path, "query"], tables);
    if (fields === undefined || recursive === undefined) return fields;
    const at = [...path, "recursive", "query"];
    const before = this.problems.length;
    this.step(as, recursive.query, at);
    if (this.problems.length > before) return undefined;
    const step = this.fieldsOf(recursive.query, at, { ...tables, self: { name: as, fields } });
    if (step === undefined) return undefined;
    if (step.length !== fields.length) this.report(at, `this step gives ${step.length} columns, and the first query of the part gives ${fields.length}. Name the same number of columns in "select".`);
    for (const [i, own] of step.entries()) {
      const first = fields[i];
      if (first === undefined) break;
      if (own.type !== first.type) this.report(at, `column ${i + 1} of this step is of the type ${own.type}, and "${first.name}" of the first query is of the type ${first.type}. Give each column the type of the first query.`);
      else if (own.table !== first.table) this.report(at, `column ${i + 1} of this step has rows of the table "${own.table}", and "${first.name}" of the first query has rows of "${first.table}". Give the two the ids of one table.`);
    }
    return this.problems.length > before ? undefined : fields;
  }

  /** This function checks the named parts of a document, and gives the tables that the other parts can name. */
  static tablesOf(query: QueryDocument, stored: QueryTables, filters: FilterLanguage, bodies: Map<QueryBody, CheckedBody>): { readonly tables: KnownTables; readonly problems: readonly QueryProblem[] } {
    const parts = new Map<string, readonly QueryField[]>();
    const tables: KnownTables = { stored, parts, names: new Set(query.with?.map((one) => one.as)) };
    const check = new QueryCheck(tables, filters, bodies);
    for (const [i, part] of (query.with ?? []).entries()) {
      const at = ["with", i, "as"];
      if (query.with!.findIndex((one) => one.as === part.as) < i) check.report(at, `the query has the part "${part.as}" two times. Give each part its own name.`);
      const fields = check.part(part, ["with", i], tables);
      if (fields === undefined) break;
      parts.set(part.as, fields);
    }
    return { tables, problems: check.problems };
  }

  /** This function checks each part of a document after its named parts, and gives the columns of its result. */
  run(query: QueryDocument): readonly QueryColumn[] {
    const first = this.body(query);
    for (const [i, set] of (query.sets ?? []).entries()) {
      const before = this.problems.length;
      const own = this.inner(set.query, ["sets", i, "query"], this.tables);
      // The columns of a query with a problem are not complete, so they give no more problems.
      if (own === undefined || before > 0) continue;
      this.sameColumns(first.columns, own.body.columns, i, (column) => {
        const [mine, other] = [this.rowsOf.get(first.sources[column]!), own.check.rowsOf.get(own.body.sources[column]!)];
        return mine !== undefined && mine === other;
      });
    }
    const onlyResult = query.distinct === true || query.sets !== undefined;
    for (const [i, order] of (query.order ?? []).entries()) {
      const type = this.column(first.scope, order.column, ["order", i, "column"]);
      if (onlyResult && type !== undefined && !first.sources.includes(order.column)) {
        this.report(["order", i, "column"], `with "distinct" or "sets", "order" reads only a column of the result. Add "${order.column}" to "select", or remove this order.`);
      }
    }
    return first.columns;
  }
}

/** One link of a query: a `ref` column of a table of the query, its linked table, and the columns of that table. */
export interface QueryLink {
  /** The `ref` column, with the short name of its table. For example `o.part`. */
  readonly column: string;
  /** The id of the table that the column links to. */
  readonly table: string;
  /** The columns of that table that a query can read. A join through the link adds them. */
  readonly columns: readonly QueryColumn[];
}

/**
 * This function gives the links of the tables of a query, in the order of `from` and `joins`. A form offers the columns of each linked table with it.
 * A `ref` field with no `table`, or with a table that `tables` does not have, gives no link.
 */
export function linksOfQuery(query: QueryDocument, tables: QueryTables): QueryLink[] {
  return [query.from, ...(query.joins ?? [])].flatMap((ref) =>
    (tables.get(ref.table) ?? []).flatMap((field) => {
      const linked = field.type === "ref" && field.table !== undefined ? tables.get(field.table) : undefined;
      return linked === undefined ? [] : [{ column: `${aliasOf(ref)}.${field.name}`, table: field.table!, columns: columnsOfTable(linked) }];
    }),
  );
}

/** This function gives the join that follows a link. The linked table gets the short name `as`. The default kind is `inner`, as in each join. */
export function joinOfLink(link: QueryLink, as: string, kind?: JoinKind): QueryJoin {
  return { table: link.table, as, ...(kind !== undefined && { kind }), on: [{ left: link.column, right: `${as}.${ROW_ID_COLUMN}` }] };
}

/** A good document with the columns of its result. `bodies` has the columns of each query of the document, and also those of each query in a query. */
export type CheckedSources =
  | { readonly ok: true; readonly query: QueryDocument; readonly columns: readonly QueryColumn[]; readonly bodies: ReadonlyMap<QueryBody, CheckedBody> }
  | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** This function does the checks of `checkQuery` for the evaluator and the compiler, which also need the sources of the columns. */
export function checkSources(value: unknown, tables: QueryTables, filters: FilterLanguage): CheckedSources {
  const parsed = parseQuery(value);
  if (!parsed.ok) return parsed;
  const bodies = new Map<QueryBody, CheckedBody>();
  const known = QueryCheck.tablesOf(parsed.query, tables, filters, bodies);
  // A part with a problem has no columns, so the queries that read it would give false problems.
  if (known.problems.length > 0) return { ok: false, problems: known.problems };
  const check = new QueryCheck(known.tables, filters, bodies);
  const columns = check.run(parsed.query);
  return check.problems.length === 0 ? { ok: true, query: parsed.query, columns, bodies } : { ok: false, problems: check.problems };
}

/**
 * This function checks a document against the fields of its tables. It gives the columns of the result, or each problem with its place.
 * `filters` is the filter language: it has the last check of `where` and `having`.
 */
export function checkQuery(value: unknown, tables: QueryTables, filters: FilterLanguage): CheckedQuery {
  const checked = checkSources(value, tables, filters);
  return checked.ok ? { ok: true, query: checked.query, columns: checked.columns } : checked;
}
