/**
 * A query over tables as a document, `query/1`: its schema as data, and its checks.
 *
 * A query is JSON. The text forms, the evaluators and the hosts read this one document. The parts operate in this order:
 *
 * | Part | What it does | An example |
 * | --- | --- | --- |
 * | `from` | The first table. `as` gives it a short name. | `{ "table": "orders", "as": "o" }` |
 * | `joins` | Each join adds the columns of one more table, where the columns are equal. | `[{ "table": "parts", "as": "p", "kind": "left", "on": [{ "left": "o.part", "right": "p.name" }] }]` |
 * | `compute` | New columns of each row. A column can read the columns before it. | `[{ "as": "cost", "value": { "op": "multiply", "args": [{ "column": "o.count" }, { "column": "p.price" }] } }]` |
 * | `where` | The filter of the rows. | `{ "o.day": { "$gte": "2026-12-01" }, "cost": { "$gt": 10 } }` |
 * | `group` | One row for each group of equal values of `by`, with its totals. | `{ "by": ["o.part"], "totals": [{ "as": "spent", "fn": "sum", "column": "cost" }, { "as": "orders", "fn": "count" }] }` |
 * | `group.compute` | New columns of each group. | `[{ "as": "each", "value": { "op": "divide", "args": [{ "column": "spent" }, { "column": "orders" }] } }]` |
 * | `group.having` | The filter of the groups. | `{ "spent": { "$gte": 100 } }` |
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
 * The kinds of a join: `inner` drops each row with no match. `left` keeps those of the tables before the join, and `right` those of the new table.
 * `full` keeps those of the two sides. A row with no match has no values in the columns of the other side.
 *
 * The names of the columns:
 * - A column of a table is `<table>.<column>`, with the short name of the table when it has one. `<table>._id` is the id of the row.
 * - A computed column and a total have a name with no dot. Thus the two kinds of names are always different.
 * - After `group`, only the columns of `by`, the totals and the columns of `group.compute` exist.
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

/** One field of a table: its name and its type. The caller gives the fields, so a table of each store fits. */
export interface QueryField {
  readonly name: string;
  /** One of `QUERY_COLUMN_TYPES`, or the type of a field that a query cannot read. */
  readonly type: string;
  /** The id of the table whose rows a field of the type `ref` links to. A join of the field with the `_id` of that table follows the link. */
  readonly table?: string | undefined;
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

/** The value of one cell. A date and a link are texts. */
export type QueryCell = string | number | boolean;

/** One table of a query, with its short name. */
export interface QueryTable {
  readonly table: string;
  /** The short name of the table in the query. The default is the id of the table. */
  readonly as?: string | undefined;
}

/** One join: a table, and the pairs of columns that must be equal. */
export interface QueryJoin extends QueryTable {
  /** The default is `inner`. */
  readonly kind?: JoinKind | undefined;
  /** `left` is a column of a table before this one, and `right` is a column of this table. Each pair must agree. */
  readonly on: readonly { readonly left: string; readonly right: string }[];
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

/** One column of the result. The default name is the name of the column in the query. */
export interface QuerySelect {
  readonly column: string;
  readonly as?: string | undefined;
}

/** The parts that give the rows of one query. The document has them, and so does each query of `sets`. */
export interface QueryBody {
  readonly from: QueryTable;
  readonly joins?: readonly QueryJoin[] | undefined;
  readonly compute?: readonly QueryCompute[] | undefined;
  readonly where?: QueryFilter | undefined;
  readonly group?: QueryGroup | undefined;
  readonly select?: readonly QuerySelect[] | undefined;
  /** With true, the query gives one row for equal rows of its result. */
  readonly distinct?: boolean | undefined;
}

/** One query of `sets`: the operation on the rows before it and its rows, and the query that gives its rows. */
export interface QuerySet {
  readonly op: SetOperation;
  readonly query: QueryBody;
}

/** A query over tables: the document `query/1`. */
export interface QueryDocument extends QueryBody {
  readonly format: typeof QUERY_FORMAT;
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
  /** The parts of the document and of each query of `sets`. */
  const body: Schema = {
    from: part(["table"], { table: TABLE, as: TABLE }),
    joins: list(join(part(["table", "on"], { table: TABLE, as: TABLE, kind: { enum: JOIN_KINDS }, on: list(part(["left", "right"], { left: COLUMN, right: COLUMN }), 4) })), MAX_QUERY_JOINS),
    compute: { $ref: "#/$defs/compute" },
    where: FILTER,
    group: part([], {
      by: list(COLUMN, 10),
      totals: list(part(["as", "fn"], { as: NAME, fn: { enum: TOTAL_FUNCTIONS }, column: COLUMN, percent: { type: "number", minimum: 0, maximum: 100 } }), 40),
      compute: { $ref: "#/$defs/compute" },
      having: FILTER,
    }),
    select: list(part(["column"], { column: COLUMN, as: NAME }), MAX_QUERY_SELECT),
    distinct: { type: "boolean" },
  };
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title,
    ...part(["format", ...Object.keys(fields), "from"], {
      format: { const: QUERY_FORMAT },
      ...fields,
      ...body,
      sets: list(part(["op", "query"], { op: { enum: SET_OPERATIONS }, query: part(["from"], body) }), MAX_QUERY_SETS),
      order: list(part(["column"], { column: COLUMN, direction: { enum: ["asc", "desc"] } }), 10),
      limit: { type: "integer", minimum: 1, maximum: MAX_QUERY_ROWS },
    }),
    $defs: {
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

/** The limit that stopped a query. */
export type QueryStop = "rows" | "time";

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
    return isErr(result) ? { ok: false, problems: result.error.map(formProblem) } : { ok: true, query: result.value };
  };
}

const readQuery = /* @__PURE__ */ documentReader<QueryDocument>(QUERY_SCHEMA);

/** This function reads a document and checks its form. It needs no table, so a caller learns from it which tables to read. */
export function parseQuery(value: unknown): ParsedQuery {
  return readQuery(value);
}

/** This function gives the ids of the tables that a document names, each one time. */
export function tablesOfQuery(query: QueryDocument): string[] {
  return [...new Set([query, ...(query.sets ?? []).map((set) => set.query)].flatMap((body) => [body.from, ...(body.joins ?? [])]).map((ref) => ref.table))];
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

/** The checks of one document. Each check adds its problems to the list `problems`. */
class QueryCheck {
  readonly problems: QueryProblem[] = [];
  /** Each name of the query in small letters: the short names, the computed columns and the totals. SQL does not tell "Cost" from "cost". */
  private readonly names = new Set<string>();
  /** The short names of the tables that do not exist. Their columns give no more problems. */
  private readonly unknown = new Set<string>();
  /** The table of the rows that each `ref` column links to, and the table of each `_id` column. A `ref` field with no `table` has undefined. */
  private readonly rowsOf = new Map<string, string | undefined>();
  private readonly tables: QueryTables;
  private readonly filters: FilterLanguage;
  /** The place of this query in the document. */
  private readonly base: Path;

  constructor(tables: QueryTables, filters: FilterLanguage, base: Path = []) {
    this.tables = tables;
    this.filters = filters;
    this.base = base;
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
    const fields = this.tables.get(ref.table);
    if (fields === undefined) {
      this.unknown.add(alias);
      this.report([...path, "table"], `there is no table "${ref.table}".`);
      return;
    }
    for (const { name, type } of columnsOfTable(fields)) scope.set(`${alias}.${name}`, type);
    for (const field of fields) if (field.type === "ref") this.rowsOf.set(`${alias}.${field.name}`, field.table);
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
  private condition(condition: unknown, type: QueryColumnType, path: Path): void {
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
          else this.report(at, "give a list of values.");
          break;
        case "$exists":
          if (typeof operand !== "boolean") this.report(at, "give true or false.");
          break;
        case "$not":
          if (isRecord(operand)) this.condition(operand, type, at);
          else this.report(at, "give an object of operators.");
          break;
        default:
          this.report(at, `"${operator}" is not an operator of a column. Use one of: ${FILTER_OPERATORS.filter((one) => !LOGICAL.has(one)).join(", ")}.`);
      }
    }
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
        if (type !== undefined) this.condition(condition, type, at);
      }
    }
  }

  /** This function checks a filter: its columns and types first, then the limits of the filter language. */
  private filter(scope: Scope, filter: QueryFilter, path: Path): void {
    const before = this.problems.length;
    this.clauses(scope, filter, path);
    if (this.problems.length === before) for (const problem of this.filters.selectorProblems(filter, FILTER_POLICY)) this.report(path, `${problem}.`);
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

  /**
   * This function checks the parts that give the rows of one query. It gives the columns that `order` can name and the columns of the result.
   * For each column of the result, it gives the column of the query with its cells.
   */
  body(query: QueryBody): { readonly scope: Scope; readonly columns: QueryColumn[]; readonly sources: string[] } {
    let scope: Scope = new Map();
    this.bind(scope, query.from, ["from"]);
    for (const [i, join] of (query.joins ?? []).entries()) this.join(scope, join, ["joins", i]);
    this.compute(scope, query.compute ?? [], ["compute"]);
    if (query.where !== undefined) this.filter(scope, query.where, ["where"]);
    if (query.group !== undefined) scope = this.group(scope, query.group, ["group"]);
    // With no select, the result has each column but the ids of the rows. A group by an id keeps that id.
    if (query.select === undefined) {
      const columns = [...scope].filter(([name]) => query.group !== undefined || !name.endsWith(`.${ROW_ID_COLUMN}`)).map(([name, type]) => ({ name, type }));
      return { scope, columns, sources: columns.map((column) => column.name) };
    }
    const columns: QueryColumn[] = [];
    for (const [i, one] of query.select.entries()) {
      const name = one.as ?? one.column;
      if (columns.some((column) => column.name.toLowerCase() === name.toLowerCase())) this.report(["select", i], `the result has the name "${name}" two times. Give one of them another name with "as".`);
      const type = this.column(scope, one.column, ["select", i, "column"]);
      if (type !== undefined) columns.push({ name, type });
    }
    return { scope, columns, sources: query.select.map((one) => one.column) };
  }

  /** This function reports a query of `sets` whose columns are not those of the first query. */
  private sameColumns(first: readonly QueryColumn[], own: readonly QueryColumn[], set: number): void {
    const path = ["sets", set, "query"];
    if (own.length !== first.length) return this.report(path, `this query gives ${own.length} columns, and the first query gives ${first.length}. Name the same number of columns in "select".`);
    for (const [i, column] of own.entries()) {
      if (column.type !== first[i]!.type) this.report(path, `column ${i + 1} of this query is of the type ${column.type}, and "${first[i]!.name}" of the first query is of the type ${first[i]!.type}. Give each column the type of the first query.`);
    }
  }

  /** This function checks each part of a document. It gives the columns of its result, and the sources of the columns of each query. */
  run(query: QueryDocument): { readonly columns: QueryColumn[]; readonly sources: string[][] } {
    const first = this.body(query);
    const sources = [first.sources];
    for (const [i, set] of (query.sets ?? []).entries()) {
      const member = new QueryCheck(this.tables, this.filters, ["sets", i, "query"]);
      const own = member.body(set.query);
      sources.push(own.sources);
      // The columns of a query with a problem are not complete, so they give no more problems.
      const bad = this.problems.length > 0 || member.problems.length > 0;
      this.problems.push(...member.problems);
      if (!bad) this.sameColumns(first.columns, own.columns, i);
    }
    const onlyResult = query.distinct === true || query.sets !== undefined;
    for (const [i, order] of (query.order ?? []).entries()) {
      const type = this.column(first.scope, order.column, ["order", i, "column"]);
      if (onlyResult && type !== undefined && !first.sources.includes(order.column)) {
        this.report(["order", i, "column"], `with "distinct" or "sets", "order" reads only a column of the result. Add "${order.column}" to "select", or remove this order.`);
      }
    }
    return { columns: first.columns, sources };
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

/** A good document with the columns of its result. `sources` has, for each query of the document, the column of each column of the result. */
export type CheckedSources =
  | { readonly ok: true; readonly query: QueryDocument; readonly columns: readonly QueryColumn[]; readonly sources: readonly (readonly string[])[] }
  | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** This function does the checks of `checkQuery` for the evaluator and the compiler, which also need the sources of the columns. */
export function checkSources(value: unknown, tables: QueryTables, filters: FilterLanguage): CheckedSources {
  const parsed = parseQuery(value);
  if (!parsed.ok) return parsed;
  const check = new QueryCheck(tables, filters);
  const { columns, sources } = check.run(parsed.query);
  return check.problems.length === 0 ? { ok: true, query: parsed.query, columns, sources } : { ok: false, problems: check.problems };
}

/**
 * This function checks a document against the fields of its tables. It gives the columns of the result, or each problem with its place.
 * `filters` is the filter language: it has the last check of `where` and `having`.
 */
export function checkQuery(value: unknown, tables: QueryTables, filters: FilterLanguage): CheckedQuery {
  const checked = checkSources(value, tables, filters);
  return checked.ok ? { ok: true, query: checked.query, columns: checked.columns } : checked;
}
