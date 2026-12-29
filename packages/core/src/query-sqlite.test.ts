/**
 * The SQLite form of `query/1`: the SQL text with parameters, the stored names, the equality of rows with the evaluator, and the parts that differ by design.
 *
 * The property test loads generated tables into a SQLite file in memory. Each generated document gives the same rows in the evaluator and in SQLite.
 * Only the order of ties can differ: the test compares the rows of each tie as a bag, and the last tie before a limit as a part of the full tie.
 */

import { SpanStatusCode } from "@opentelemetry/api";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { openDatabase } from "@mark1russell7/sqlite";
import * as fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RUN_SCALE, scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { documentArb, filtersOf, hasBucket, keysIn, tablesArb, VALUES, type Values } from "./query-documents.test-support.ts";
import { filters } from "./query-filters.test-support.ts";

type Row = Readonly<Record<string, query1.QueryCell | null>>;
type Database = ReturnType<typeof openDatabase>;

/** The seeds of the property: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 sqlite") | 0]);

/** This function gives stored names that differ from the names of the query: other words, spaces, quotes and words of SQL. */
function storedNames(tables: ReadonlyMap<string, readonly query1.QueryField[]>): query1.SqliteNames {
  return new Map(
    [...tables].map(([id, fields], i) => [id, { table: `Stored "${i}" table`, id: "select", fields: Object.fromEntries(fields.map((field, n) => [field.name, `f ${n} "${field.name.length}"`])) }]),
  );
}

const fieldsOf = (tables: ReadonlyMap<string, query1.QueryTableData>): ReadonlyMap<string, readonly query1.QueryField[]> => new Map([...tables].map(([id, table]) => [id, table.fields]));

const AFFINITY: Readonly<Record<string, string>> = { number: "REAL", "yes-no": "INTEGER" };

/** This function makes the tables in a database, with their stored names and the stored form of each cell. */
function load(db: Database, tables: ReadonlyMap<string, query1.QueryTableData>, names: query1.SqliteNames): void {
  const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
  for (const [id, { fields, rows }] of tables) {
    const own = names.get(id)!;
    const columns = [own.id, ...fields.map((field) => own.fields[field.name]!)].map(quoted);
    db.exec(`CREATE TABLE ${quoted(own.table)} (${columns.map((column, i) => `${column} ${i === 0 ? "TEXT" : (AFFINITY[fields[i - 1]!.type] ?? "TEXT")}`).join(", ")})`);
    const insert = db.prepare(`INSERT INTO ${quoted(own.table)} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
    for (const row of rows) insert.run(row.id, ...fields.map((field) => query1.sqliteCellOf(field.type as query1.QueryColumnType, row.values[field.name])));
  }
}

/** This function compiles a document and gives its result in SQLite, in the form of the result of the evaluator. */
function sqliteResult(db: Database, query: unknown, tables: ReadonlyMap<string, query1.QueryTableData>, names: query1.SqliteNames): query1.QueryResult & { readonly text?: string } {
  const compiled = query1.compileSqlite(query, fieldsOf(tables), names, filters);
  if (!compiled.ok) return compiled;
  const statement = db.prepare(compiled.sql.text);
  statement.setReturnArrays(true);
  const rows = statement.all(...compiled.sql.parameters) as unknown as (readonly unknown[])[];
  return { ok: true, columns: compiled.sql.columns, rows: query1.readSqliteRows(compiled.sql.columns, rows), text: compiled.sql.text };
}

/** This function gives the rows of a result, and fails for a result with problems. */
function rowsOf(result: query1.QueryResult): readonly Row[] {
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.rows;
}

/** This function runs a document in a new database in memory. */
function inSqlite(query: unknown, tables: ReadonlyMap<string, query1.QueryTableData>, names = storedNames(fieldsOf(tables)), indexed = false): ReturnType<typeof sqliteResult> {
  const db = openDatabase(":memory:");
  try {
    load(db, tables, names);
    if (indexed) for (const [table, { fields }] of tables) for (const column of ["_id", ...fields.map(({ name }) => name)]) db.exec(query1.sqliteIndexText({ table, columns: [column] }, names));
    return sqliteResult(db, query, tables, names);
  } finally {
    db.close();
  }
}

// =============================================================================
// The equality of rows, with ties in any order
// =============================================================================

/** Two cells are equal. Two numbers are equal to 9 digits, because a sum with a fraction differs in its last bits (a difference by design). */
function sameCell(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  return a === b;
}

const sameRow = (a: Row, b: Row): boolean => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((key) => Object.hasOwn(b, key) && sameCell(a[key], b[key]));

/** This function tells if each row of `part` has its own equal row in `whole`. */
function isPartOf(part: readonly Row[], whole: readonly Row[]): boolean {
  const left = [...whole];
  return part.every((row) => {
    const i = left.findIndex((one) => sameRow(row, one));
    if (i < 0) return false;
    left.splice(i, 1);
    return true;
  });
}

const ORDER_KEY = "zzOrder";
const keyOf = (row: Row, count: number): unknown[] => Array.from({ length: count }, (_, i) => row[`${ORDER_KEY}${i}`]);
const sameKey = (a: readonly unknown[], b: readonly unknown[]): boolean => a.every((cell, i) => sameCell(cell, b[i]));

/** This function cuts a list of rows into runs of equal keys. */
function runsOf(rows: readonly Row[], count: number): Row[][] {
  const runs: Row[][] = [];
  for (const row of rows) {
    const last = runs.at(-1);
    if (last !== undefined && sameKey(keyOf(last[0]!, count), keyOf(row, count))) last.push(row);
    else runs.push([row]);
  }
  return runs;
}

/**
 * This function gives the difference of the rows of SQLite and of the evaluator, or undefined when they agree.
 * `limited` is the result of the evaluator, and `full` is its result with no limit. With `keys` order columns, the last `keys` columns of each row are the values of the order.
 */
function rowDifference(sqlite: readonly Row[], limited: readonly Row[], full: readonly Row[], keys: number): string | undefined {
  if (sqlite.length !== limited.length) return `SQLite gives ${sqlite.length} rows, and the evaluator gives ${limited.length}`;
  const cut = full.length > limited.length;
  if (keys === 0) return (cut ? isPartOf(sqlite, full) : isPartOf(sqlite, limited)) ? undefined : "the rows are not the same bag";
  const runs = runsOf(limited, keys);
  let at = 0;
  for (const [i, run] of runs.entries()) {
    const mine = sqlite.slice(at, at + run.length);
    at += run.length;
    const key = keyOf(run[0]!, keys);
    if (!mine.every((row) => sameKey(keyOf(row, keys), key))) return `the order differs in the tie ${i}`;
    const whole = cut && i === runs.length - 1 ? full.filter((row) => sameKey(keyOf(row, keys), key)) : run;
    if (!isPartOf(mine, whole)) return `the rows of the tie ${i} differ`;
  }
  return undefined;
}

/**
 * This function gives a document with the order columns at the end of its result, with the names `zzOrder0`, `zzOrder1` and on.
 * Each query of `sets` gets the column at the same place as the order column of the first query, so the sides keep the same columns.
 */
function withOrderColumns(query: query1.QueryDocument, columns: readonly query1.QueryColumn[], tables: ReadonlyMap<string, query1.QueryTableData>): query1.QueryDocument {
  const select = query.select ?? columns.map((column) => ({ column: column.name }));
  const order = query.order ?? [];
  const keys = order.map((one, i) => ({ column: one.column, as: `${ORDER_KEY}${i}` }));
  const sets = query.sets?.map(({ op, query: body }) => {
    const own = query1.checkQuery({ format: query1.QUERY_FORMAT, ...body }, fieldsOf(tables), filters);
    if (!own.ok) throw new Error(JSON.stringify(own.problems));
    const items = body.select ?? own.columns.map((column) => ({ column: column.name }));
    const places = order.map((one) => select.findIndex((item) => item.column === one.column));
    // An order column that the result does not have is good only with no `sets`, and then this code does not run.
    return { op, query: { ...body, select: [...items, ...places.map((place, i) => ({ column: items[place]!.column, as: `${ORDER_KEY}${i}` }))] } };
  });
  return { ...query, select: [...select, ...keys], ...(sets && { sets }) };
}

/** This function compares the result of SQLite with the result of the evaluator for one document, and fails on a difference. */
function expectSameRows(query: query1.QueryDocument, tables: ReadonlyMap<string, query1.QueryTableData>): { readonly rows: number } {
  const plain = query1.evaluateQuery(query, tables, filters);
  if (!plain.ok) throw new Error(JSON.stringify(plain.problems));
  const keyed = withOrderColumns(query, plain.columns, tables);
  const { limit: _, ...unlimited } = keyed;
  const [limited, full] = [query1.evaluateQuery(keyed, tables, filters), query1.evaluateQuery(unlimited, tables, filters)];
  const names = storedNames(fieldsOf(tables));
  // One half of the documents has an index on each column. An index changes the plan, and it does not change the rows.
  const indexed = JSON.stringify(query).length % 2 === 0;
  const [mine, own] = [inSqlite(keyed, tables, names, indexed), inSqlite(query, tables, names)];
  if (!limited.ok || !full.ok || !mine.ok || !own.ok) throw new Error(JSON.stringify([limited, full, mine, own]));
  expect(own.columns).toEqual(plain.columns);
  expect(own.rows.length).toBe(plain.rows.length);
  const difference = rowDifference(mine.rows, limited.rows, full.rows, query.order?.length ?? 0);
  expect(difference, `${JSON.stringify(query)}\n${mine.text}\nSQLite: ${JSON.stringify(mine.rows)}\nevaluator: ${JSON.stringify(limited.rows)}`).toBeUndefined();
  return { rows: plain.rows.length };
}

// =============================================================================
// The tests
// =============================================================================

const row = (id: string, values: Record<string, unknown>): query1.QueryRow => ({ id, values });
const SHOP = new Map<string, query1.QueryTableData>([
  [
    "orders",
    {
      fields: [{ name: "part", type: "text" }, { name: "count", type: "number" }, { name: "day", type: "date" }, { name: "paid", type: "yes-no" }],
      rows: [
        row("a", { part: "bolt", count: 4, day: "2026-12-01", paid: true }),
        row("b", { part: "nut", count: 10, day: "2026-12-02", paid: false }),
        row("c", { part: "bolt", count: 6 }),
        row("d", { count: 1, day: "2026-12-03", paid: true }),
      ],
    },
  ],
  ["parts", { fields: [{ name: "name", type: "text" }, { name: "price", type: "number" }], rows: [row("p1", { name: "bolt", price: 2 }), row("p2", { name: "nut", price: 0.5 })] }],
]);
const SHOP_NAMES: query1.SqliteNames = new Map([
  ["orders", { table: "t_7f3a", id: "row_id", fields: { part: "f_01", count: "f_02", day: "f_03", paid: "f_04" } }],
  ["parts", { table: "t_9c1e", id: "row_id", fields: { name: "f_01", price: "f_02" } }],
]);
const shop = (parts: Record<string, unknown>): query1.QueryDocument => ({ format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" }, ...parts }) as query1.QueryDocument;
const compileShop = (parts: Record<string, unknown>, names = SHOP_NAMES) => query1.compileSqlite(shop(parts), fieldsOf(SHOP), names, filters);

describe("the SQL text of compileSqlite", () => {
  it("[QUERY.SQLITE-PARAMETERS] has no value of the document in the text, and each value in the parameters", () => {
    const compiled = compileShop({
      joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }],
      compute: [{ as: "cost", value: { op: "multiply", args: [{ column: "o.count" }, { column: "p.price" }, { value: 1.25 }] } }, { as: "label", value: { op: "concat", args: [{ column: "o.part" }, { value: "-secret'; DROP TABLE t_7f3a; --" }] } }],
      where: { "o.day": { $gte: "2026-11-30" }, "o.paid": true, $or: [{ cost: { $gt: 3.5 } }, { label: { $in: ["secret label", null] } }] },
      order: [{ column: "cost", direction: "desc" }],
      limit: 777,
    });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.problems));
    const { text, parameters } = compiled.sql;
    expect(parameters).toEqual([1.25, "-secret'; DROP TABLE t_7f3a; --", "2026-11-30", 1, 3.5, "secret label", 777]);
    expect(text.match(/\?/g)).toHaveLength(parameters.length);
    for (const value of ["1.25", "secret", "2026", "3.5", "DROP", "777"]) expect(text).not.toContain(value);
    expect(text).not.toContain("'");
  });

  it("[QUERY.SQLITE-NAMES] writes the stored names of the name map, and no name that a person sees", () => {
    const compiled = compileShop({
      joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }],
      compute: [{ as: "cost", value: { op: "multiply", args: [{ column: "o.count" }, { column: "p.price" }] } }],
      group: { by: ["o.part"], totals: [{ as: "spent", fn: "sum", column: "cost" }] },
      select: [{ column: "o.part", as: "part" }, { column: "spent" }],
    });
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.problems));
    const { text } = compiled.sql;
    for (const stored of ['"t_7f3a"', '"t_9c1e"', '"f_01"', '"f_02"', '"row_id"']) expect(text).toContain(stored);
    for (const shown of ["orders", "parts", "part", "count", "price", "cost", "spent", "o.", "p."]) expect(text).not.toContain(shown);
    expect(compiled.sql.columns).toEqual([{ name: "part", type: "text" }, { name: "spent", type: "number" }]);
    const result = inSqlite(shop({ joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }], compute: [{ as: "cost", value: { op: "multiply", args: [{ column: "o.count" }, { column: "p.price" }] } }], group: { by: ["o.part"], totals: [{ as: "spent", fn: "sum", column: "cost" }] }, order: [{ column: "o.part" }] }), SHOP, SHOP_NAMES);
    expect(result).toMatchObject({ ok: true, rows: [{ "o.part": "bolt", spent: 20 }, { "o.part": "nut", spent: 5 }] });
  });

  it("[QUERY.SQLITE-NAMES] puts quotes around a stored name with a quote, a space or a word of SQL", () => {
    const names: query1.SqliteNames = new Map([["orders", { table: 'my "orders"', id: "select", fields: { part: "from", count: "a b", day: '"', paid: "paid" } }]]);
    const tables = new Map([["orders", SHOP.get("orders")!]]);
    const result = inSqlite(shop({ where: { "o.count": { $gt: 2 } }, order: [{ column: "o._id" }] }), tables, names);
    expect(result).toMatchObject({ ok: true, rows: [{ "o.part": "bolt", "o.count": 4, "o.day": "2026-12-01", "o.paid": true }, { "o.part": "nut", "o.count": 10, "o.paid": false }, { "o.part": "bolt", "o.count": 6, "o.day": null, "o.paid": null }] });
  });

  it("[QUERY.SQLITE-NAMES] gives a problem for a table or a field with no stored name", () => {
    const names: query1.SqliteNames = new Map([["orders", { table: "t_7f3a", id: "row_id", fields: { part: "f_01", count: "f_02", day: "f_03" } }]]);
    expect(compileShop({ joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }] }, names)).toEqual({
      ok: false,
      problems: [
        { path: "/from/table", problem: 'the name map has no good stored name for the field "paid" of the table "orders". Give the stored names of the catalog.' },
        { path: "/joins/0/table", problem: 'the name map has no good stored name for the table "parts" or for its column of ids. Give the stored names of the catalog.' },
      ],
    });
    expect(compileShop({}, new Map([["orders", { ...SHOP_NAMES.get("orders")!, table: "" }]]))).toMatchObject({ ok: false, problems: [{ path: "/from/table" }] });
  });

  it("gives the problems of a bad document, as checkQuery does", () => {
    expect(compileShop({ where: { "o.nothing": 1 } })).toEqual(query1.checkQuery(shop({ where: { "o.nothing": 1 } }), fieldsOf(SHOP), filters));
  });

  it("keeps the rules of the cells with no value in each operator of a filter", () => {
    const tables = new Map([["orders", SHOP.get("orders")!]]);
    const filtersToTry: query1.QueryFilter[] = [
      { "o.part": null },
      { "o.part": { $ne: "bolt" } },
      { "o.part": { $ne: "bolt", $exists: true } },
      { "o.day": { $gt: "2026-12-01" } },
      { "o.day": { $not: { $gt: "2026-12-01" } } },
      { "o.part": { $in: ["nut", null] } },
      { "o.part": { $nin: ["nut"] } },
      { "o.part": { $in: [] } },
      { "o.paid": { $nin: [] } },
      { $nor: [{ "o.paid": true }, { "o.count": { $lt: 2 } }] },
      { $and: [{ "o.count": { $lte: 6 } }, { "o.count": { $gte: 4 } }] },
      {},
    ];
    for (const where of filtersToTry) expectSameRows(shop({ where }), tables);
  });

  it("keeps the rules of the numbers: a fraction of a division, no value for a division by 0 or an infinity, and 0 for -0", () => {
    const tables = new Map([["n", { fields: [{ name: "x", type: "number" }, { name: "y", type: "number" }], rows: [row("a", { x: 7, y: 2 }), row("b", { x: 1, y: 0 }), row("c", { x: 1e308, y: 10 }), row("d", { x: -0.5, y: 0 }), row("e", { y: 3 })] }]]);
    const values = { compute: [{ as: "q", value: { op: "divide", args: [{ column: "n.x" }, { column: "n.y" }] } }, { as: "p", value: { op: "multiply", args: [{ column: "n.x" }, { column: "n.y" }] } }, { as: "back", value: { op: "divide", args: [{ value: 1 }, { op: "multiply", args: [{ column: "n.x" }, { column: "n.y" }] }] } }], select: [{ column: "q" }, { column: "p" }, { column: "back" }], order: [{ column: "n._id" }] };
    const query = { format: query1.QUERY_FORMAT, from: { table: "n" }, ...values };
    const result = inSqlite(query, tables);
    expect(result).toMatchObject({ ok: true, rows: [{ q: 3.5, p: 14, back: 1 / 14 }, { q: null, p: 0, back: null }, { q: 1e307, p: null, back: null }, { q: null, p: 0, back: null }, { q: null, p: null, back: null }] });
    expect(Object.is(rowsOf(result)[3]!["p"], 0)).toBe(true);
    expect(rowsOf(result)).toEqual(rowsOf(query1.evaluateQuery(query, tables, filters)));
  });

  it("gives one row of totals with no row, as the evaluator does", () => {
    const query = shop({ where: { "o.count": { $gt: 100 } }, group: { totals: ["count", "sum", "mean", "min", "max"].map((fn) => ({ as: fn, fn, column: "o.count" })) } });
    expect(inSqlite(query, SHOP, SHOP_NAMES)).toMatchObject({ ok: true, rows: [{ count: 0, sum: null, mean: null, min: null, max: null }] });
    expectSameRows(query, SHOP);
  });

  it("reads the stored form of the cells with sqliteCellOf and readSqliteRows", () => {
    expect([query1.sqliteCellOf("yes-no", true), query1.sqliteCellOf("yes-no", false), query1.sqliteCellOf("number", "2"), query1.sqliteCellOf("date", "2026-02-30"), query1.sqliteCellOf("text", "a")]).toEqual([1, 0, null, null, "a"]);
    expect(query1.readSqliteRows([{ name: "a", type: "yes-no" }, { name: "b", type: "number" }, { name: "c", type: "text" }], [[1, 2n, null], [0, 2.5, "x"]])).toEqual([{ a: true, b: 2, c: null }, { a: false, b: 2.5, c: "x" }]);
  });
});

describe("the parts that differ by design", () => {
  it("[QUERY.SQLITE-TIES] the order of ties: SQLite can give the rows of a tie in another order, and the test of rows accepts that", () => {
    const tables = new Map([["t", { fields: [{ name: "k", type: "number" }, { name: "v", type: "text" }], rows: ["a", "b", "c", "d"].map((v, i) => row(`r${i}`, { k: i < 3 ? 1 : 2, v })) }]]);
    const query = { format: query1.QUERY_FORMAT, from: { table: "t" }, order: [{ column: "t.k" }], limit: 2, select: [{ column: "t.v" }, { column: "t.k", as: "zzOrder0" }] } as query1.QueryDocument;
    const evaluated = rowsOf(query1.evaluateQuery(query, tables, filters));
    expect(evaluated.map((one) => one["t.v"])).toEqual(["a", "b"]);
    const { limit: _, ...unlimited } = query;
    const full = rowsOf(query1.evaluateQuery(unlimited, tables, filters));
    // A plan of SQLite can give "c" and "a" for the same document. The test of rows accepts each part of the tie, in each order.
    const other = [{ "t.v": "c", zzOrder0: 1 }, { "t.v": "a", zzOrder0: 1 }];
    expect(rowDifference(other, evaluated, full, 1)).toBeUndefined();
    expect(rowDifference([{ "t.v": "d", zzOrder0: 2 }, { "t.v": "a", zzOrder0: 1 }], evaluated, full, 1)).toBe("the order differs in the tie 0");
    expect(rowDifference([{ "t.v": "a", zzOrder0: 1 }, { "t.v": "x", zzOrder0: 1 }], evaluated, full, 1)).toBe("the rows of the tie 0 differ");
  });

  it("[QUERY.SQLITE-COLLATION] the collation of text: the evaluator sorts by UTF-16 code units, and SQLite by code points", () => {
    // U+FF5E is the code unit 0xFF5E. U+1F600 starts with the code unit 0xD83D, thus it is first in UTF-16 and last by code points.
    const tables = new Map([["t", { fields: [{ name: "w", type: "text" }], rows: [row("a", { w: "～" }), row("b", { w: "\u{1F600}" }), row("c", { w: "z" })] }]]);
    const query = (parts: Record<string, unknown>) => ({ format: query1.QUERY_FORMAT, from: { table: "t" }, ...parts });
    const words = (result: query1.QueryResult): unknown[] => (result.ok ? result.rows.map((one) => Object.values(one)[0]) : []);
    const order = query({ order: [{ column: "t.w" }], select: [{ column: "t.w" }] });
    expect(words(query1.evaluateQuery(order, tables, filters))).toEqual(["z", "\u{1F600}", "～"]);
    expect(words(inSqlite(order, tables))).toEqual(["z", "～", "\u{1F600}"]);
    const greater = query({ where: { "t.w": { $gt: "～" } }, select: [{ column: "t.w" }] });
    expect(words(query1.evaluateQuery(greater, tables, filters))).toEqual([]);
    expect(words(inSqlite(greater, tables))).toEqual(["\u{1F600}"]);
    const max = query({ group: { totals: [{ as: "top", fn: "max", column: "t.w" }] } });
    expect([words(query1.evaluateQuery(max, tables, filters)), words(inSqlite(max, tables))]).toEqual([["～"], ["\u{1F600}"]]);
    // Equality and groups do not change.
    expectSameRows(query({ group: { by: ["t.w"], totals: [{ as: "n", fn: "count" }] }, order: [{ column: "n" }] }) as query1.QueryDocument, tables);
  });

  it("[QUERY.SQLITE-SUM] a sum with a fraction: SQLite adds with compensation, and the evaluator from left to right", () => {
    const tables = new Map([["t", { fields: [{ name: "x", type: "number" }], rows: [1e16, 1, 1, 1, 1, -1e16].map((x, i) => row(`r${i}`, { x })) }]]);
    const query = { format: query1.QUERY_FORMAT, from: { table: "t" }, group: { totals: [{ as: "sum", fn: "sum", column: "t.x" }] } };
    expect(query1.evaluateQuery(query, tables, filters)).toMatchObject({ rows: [{ sum: 0 }] });
    expect(inSqlite(query, tables)).toMatchObject({ rows: [{ sum: 4 }] });
  });

  it("[QUERY.SQLITE-EMPTY] the type of an empty total does not differ: each total of no cell is null, and count is 0", () => {
    const tables = new Map([["t", { fields: [{ name: "x", type: "number" }, { name: "w", type: "text" }], rows: [row("a", {})] }]]);
    const query = { format: query1.QUERY_FORMAT, from: { table: "t" }, group: { totals: [...["count", "sum", "mean", "min", "max"].map((fn) => ({ as: fn, fn, column: "t.x" })), { as: "first", fn: "min", column: "t.w" }] } };
    const expected = { ok: true, rows: [{ count: 0, sum: null, mean: null, min: null, max: null, first: null }] };
    expect(query1.evaluateQuery(query, tables, filters)).toMatchObject(expected);
    expect(inSqlite(query, tables)).toMatchObject(expected);
  });

  it("[QUERY.SQLITE-CELLS] a cell of a wrong type: the evaluator drops it, and SQLite reads the stored cell", () => {
    const tables = new Map([["t", { fields: [{ name: "x", type: "number" }], rows: [row("a", { x: "many" })] }]]);
    const query = { format: query1.QUERY_FORMAT, from: { table: "t" } };
    expect(query1.evaluateQuery(query, tables, filters)).toMatchObject({ rows: [{ "t.x": null }] });
    const names = storedNames(fieldsOf(tables));
    const db = openDatabase(":memory:");
    try {
      load(db, tables, names);
      // sqliteCellOf keeps the bad cell out. A store that writes it anyway gives it to the result.
      expect(sqliteResult(db, query, tables, names)).toMatchObject({ rows: [{ "t.x": null }] });
      db.exec(`UPDATE "Stored ""0"" table" SET "f 0 ""1""" = 'many'`);
      expect(sqliteResult(db, query, tables, names)).toMatchObject({ rows: [{ "t.x": "many" }] });
    } finally {
      db.close();
    }
  });

  it("[QUERY.SQLITE-LIMITS] the limits: the evaluator stops a step with too many rows, and the SQL has no such limit", () => {
    expect(query1.evaluateQuery(shop({}), SHOP, filters, { rows: 2 })).toMatchObject({ ok: false, stopped: "rows" });
    expect(inSqlite(shop({}), SHOP, SHOP_NAMES)).toMatchObject({ ok: true, rows: { length: 4 } });
  });
});

// The capture of spans of this file. The property test below makes many spans, so each test of spans resets the capture first.
const capture = captureTelemetry();
let unregister: () => void;
beforeAll(() => {
  unregister = capture.register();
});
beforeEach(() => capture.reset());
afterAll(async () => {
  unregister();
  await capture.shutdown();
});

describe("the span of a compile", () => {
  it("[QUERY.SPAN] has the outcome, the count of the tables and of the parameters, and no name or value", async () => {
    compileShop({ joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }], where: { "o.part": "secret bolt" } });
    compileShop({ where: { "o.secret": 1 } });
    const spans = await capture.spans();
    expect(spans.map((span) => ({ name: span.name, attributes: span.attributes, status: span.status.code }))).toEqual([
      { name: query1.QUERY_COMPILE_SPAN, attributes: { [query1.QUERY_ATTRIBUTES.system]: "sqlite", [query1.QUERY_ATTRIBUTES.outcome]: "done", [query1.QUERY_ATTRIBUTES.tables]: 2, [query1.QUERY_ATTRIBUTES.parameters]: 1 }, status: SpanStatusCode.UNSET },
      { name: query1.QUERY_COMPILE_SPAN, attributes: { [query1.QUERY_ATTRIBUTES.system]: "sqlite", [query1.QUERY_ATTRIBUTES.outcome]: "problems", [query1.QUERY_ATTRIBUTES.tables]: 0, [query1.QUERY_ATTRIBUTES.parameters]: 0 }, status: SpanStatusCode.UNSET },
    ]);
    expect(JSON.stringify(spans.map((span) => [span.attributes, span.events]))).not.toMatch(/secret|t_7f3a|orders/);
  });

  it("[QUERY.SPAN] has an error status for a thrown error, and not its message", async () => {
    const broken: query1.FilterLanguage = {
      ...filters,
      selectorProblems: () => {
        throw new RangeError("secret value");
      },
    };
    expect(() => query1.compileSqlite(shop({ where: {} }), fieldsOf(SHOP), SHOP_NAMES, broken)).toThrow("secret value");
    const [span, ...more] = await capture.spans();
    expect(more).toEqual([]);
    expect(span).toMatchObject({ name: query1.QUERY_COMPILE_SPAN, attributes: { [query1.QUERY_ATTRIBUTES.outcome]: "error", [query1.QUERY_ATTRIBUTES.error]: "RangeError" }, status: { code: SpanStatusCode.ERROR } });
  });
});

/**
 * The values of the property. A sum of these numbers has no error of rounding in any order, so that a difference of a sum is a fault and not the compensation of SQLite.
 * No text has a character from U+E000 to U+FFFF, so that the two collations give one order.
 */
const EXACT: Values = { ...VALUES, number: fc.constantFrom(-3, -0.5, 0, 0.25, 1, 2, 10, 1024) };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** This function gives the query that counts the events of a table for each bucket of their times. */
const countBy = (width: number): query1.QueryDocument => ({
  format: query1.QUERY_FORMAT,
  from: { table: "events" },
  compute: [{ as: "start", value: { op: "bucket", args: [{ column: "events.at" }, { value: width }] } }],
  group: { by: ["start"], totals: [{ as: "n", fn: "count" }] },
  order: [{ column: "start" }],
});

/** This function gives a table of events at some times. An event with `undefined` has no time. */
const eventsAt = (times: readonly (number | undefined)[]): ReadonlyMap<string, query1.QueryTableData> =>
  new Map([["events", { fields: [{ name: "at", type: "number" }], rows: times.map((at, i) => row(`e${i}`, { at })) }]]);

describe("the time buckets", () => {
  it.each<[string, readonly (number | undefined)[], readonly Row[]]>([
    ["times below 0", [-1, -DAY, -DAY - 1, 0], [{ start: -2 * DAY, n: 1 }, { start: -DAY, n: 2 }, { start: 0, n: 1 }]],
    ["events with no time", [undefined, 5, undefined], [{ start: null, n: 2 }, { start: 0, n: 1 }]],
    ["the two ends of a day", [DAY, 2 * DAY - 1, 2 * DAY], [{ start: DAY, n: 2 }, { start: 2 * DAY, n: 1 }]],
    ["no event", [], []],
  ])("[QUERY.BUCKET] counts %s by day in the evaluator and in SQLite", (_kind, times, rows) => {
    const tables = eventsAt(times);
    expect(rowsOf(query1.evaluateQuery(countBy(DAY), tables, filters))).toEqual(rows);
    expect(rowsOf(inSqlite(countBy(DAY), tables))).toEqual(rows);
  });

  it("[QUERY.BUCKET] reads a computed value and a total, and gives no value for a number that is too large", () => {
    const tables = eventsAt([7, 8, -30, undefined, 1e308]);
    const query: query1.QueryDocument = {
      format: query1.QUERY_FORMAT,
      from: { table: "events" },
      compute: [{ as: "start", value: { op: "bucket", args: [{ op: "multiply", args: [{ column: "events.at" }, { value: 10 }] }, { value: 100 }] } }],
      group: { by: ["start"], totals: [{ as: "last", fn: "max", column: "events.at" }], compute: [{ as: "tens", value: { op: "bucket", args: [{ column: "last" }, { value: 10 }] } }] },
      where: { "events.at": { $not: { $gt: 1e300 } } },
      order: [{ column: "start" }],
    };
    const rows = [{ start: null, last: null, tens: null }, { start: -300, last: -30, tens: -30 }, { start: 0, last: 8, tens: 0 }];
    expect(rowsOf(query1.evaluateQuery(query, tables, filters))).toEqual(rows);
    expect(rowsOf(inSqlite(query, tables))).toEqual(rows);
    const tooLarge = countBy(0.01);
    expect(rowsOf(query1.evaluateQuery(tooLarge, eventsAt([1e308]), filters))).toEqual([{ start: null, n: 1 }]);
    expect(rowsOf(inSqlite(tooLarge, eventsAt([1e308])))).toEqual([{ start: null, n: 1 }]);
  });
});

describe.each(SEEDS)("the time buckets, seed %i", (seed) => {
  // Most times are near a start of a day, because a wrong direction or a wrong end changes the count only there.
  const nearArb = fc.tuple(fc.integer({ min: -3, max: 3 }), fc.constantFrom(-HOUR, -1, -0.5, 0, 0.5, 1, HOUR)).map(([day, offset]) => day * DAY + offset);
  const timeArb = fc.option(fc.oneof(nearArb, fc.integer({ min: -4 * DAY, max: 4 * DAY }), fc.integer({ min: -8.64e15, max: 8.64e15 })), { nil: undefined, freq: 8 });

  /** This function counts by whole-number division. It is not the formula of the evaluator, so the two cannot have one fault. */
  const countOf = (times: readonly (number | undefined)[], width: number): Row[] => {
    const counts = new Map<number | null, number>();
    for (const at of times) {
      let start: number | null = null;
      if (at !== undefined) {
        const whole = BigInt(Math.floor(at));
        const rest = whole % BigInt(width);
        start = Number(whole - (rest < 0n ? rest + BigInt(width) : rest));
      }
      counts.set(start, (counts.get(start) ?? 0) + 1);
    }
    return [...counts].toSorted(([a], [b]) => (a ?? Number.NEGATIVE_INFINITY) - (b ?? Number.NEGATIVE_INFINITY)).map(([start, n]) => ({ start, n }));
  };

  it("[QUERY.BUCKET] gives the same count by hour and by day in the evaluator and in SQLite, and it is the count of a division of whole numbers", async () => {
    await fc.assert(
      fc.property(fc.array(timeArb, { maxLength: 20 }), fc.constantFrom(HOUR, DAY), (times, width) => {
        const tables = eventsAt(times);
        const evaluated = rowsOf(query1.evaluateQuery(countBy(width), tables, filters));
        expect(rowsOf(inSqlite(countBy(width), tables))).toEqual(evaluated);
        expect(evaluated).toEqual(countOf(times, width));
      }),
      { seed, numRuns: scaled(300) },
    );
  }, 20_000 * RUN_SCALE);
});

describe.each(SEEDS)("the rows of SQLite and of the evaluator, seed %i", (seed) => {
  it("[QUERY.SQLITE-SAME] gives the same rows for each generated document over generated tables, with ties in any order", async () => {
    let compared = 0;
    let rows = 0;
    const covered = { joins: 0, groups: 0, orders: 0, limits: 0, filters: 0, distinct: 0, union: 0, "union-all": 0, intersect: 0, except: 0, right: 0, full: 0, median: 0, percentile: 0, bucket: 0 };
    await fc.assert(
      fc.property(documentArb(undefined, EXACT), tablesArb(EXACT), (query, tables) => {
        fc.pre(filtersOf(query).every((filter) => keysIn(filter) <= 64) && query1.evaluateQuery(query, tables, filters).ok);
        const result = expectSameRows(query, tables);
        compared++;
        rows += result.rows;
        if (result.rows === 0) return;
        if (query.joins !== undefined) covered.joins++;
        if (query.group !== undefined) covered.groups++;
        if (query.order !== undefined) covered.orders++;
        if (query.limit !== undefined && query.limit < 10) covered.limits++;
        if (query.where !== undefined || query.group?.having !== undefined) covered.filters++;
        if (query.distinct === true) covered.distinct++;
        if (hasBucket(query)) covered.bucket++;
        for (const { op } of query.sets ?? []) covered[op]++;
        for (const { kind } of query.joins ?? []) if (kind === "right" || kind === "full") covered[kind]++;
        for (const { fn } of query.group?.totals ?? []) if (fn === "median" || fn === "percentile") covered[fn]++;
      }),
      { seed, numRuns: scaled(1500), endOnFailure: true },
    );
    expect(compared).toBeGreaterThan(1100);
    expect(rows).toBeGreaterThan(1000);
    // Each part has rows in some comparisons, also the parts that are less frequent in a document.
    for (const [kind, count] of Object.entries(covered)) expect(count, kind).toBeGreaterThan(10);
    // Each comparison makes two databases, and a run with coverage is slower.
  }, 60_000 * RUN_SCALE);
});
