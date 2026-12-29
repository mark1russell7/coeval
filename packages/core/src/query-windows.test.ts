/**
 * The windows and the lists of `query/1`: `windows` (a rank, a running total, the row before) and `unwind` (a row for each element of a list).
 *
 * Each example has the rows of the reference evaluator, of SQLite and of the pipeline form. The property test makes tables with many ties, cells with no value
 * and bad lists. It holds that the evaluator, `compileSqlite` and the parse of `printPipeline` give one bag of rows.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { openDatabase } from "@mark1russell7/sqlite";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { floorOf, scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

type Tables = ReadonlyMap<string, query1.QueryTableData>;
type Parts = Record<string, unknown>;

/** The seeds of the property: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 windows") | 0]);

const row = (id: string, values: Record<string, unknown>): query1.QueryRow => ({ id, values });
const ORDER_FIELDS: readonly query1.QueryField[] = [
  { name: "part", type: "text" },
  { name: "day", type: "date" },
  { name: "cost", type: "number" },
  { name: "who", type: "ref", table: "people" },
  { name: "tags", type: "list", items: "text" },
  { name: "sizes", type: "list", items: "number" },
  { name: "flags", type: "list", items: "yes-no" },
  { name: "team", type: "list", items: "ref", table: "people" },
  { name: "other", type: "list" },
];
const PEOPLE: query1.QueryTableData = { fields: [{ name: "name", type: "text" }], rows: [row("p1", { name: "Ann" }), row("p2", { name: "Bo" })] };
const order = (id: string, part: string | undefined, day: number, cost: number | undefined, more: Parts = {}): query1.QueryRow =>
  row(id, { ...(part !== undefined && { part }), day: `2026-12-0${day}`, ...(cost !== undefined && { cost }), ...more });
/** Two orders of the bolt have one day, so they are ties in an order by the day. */
const ORDERS: Tables = new Map([
  ["orders", { fields: ORDER_FIELDS, rows: [order("o3", "bolt", 2, 7, { tags: ["new", "red"], team: ["p1", "p2"] }), order("o1", "bolt", 1, 5, { tags: ["red"], who: "p1" }), order("o2", "bolt", 2, 1, { tags: [] }), order("o4", "nut", 1, undefined, { sizes: [2, "x", 0.5], flags: [true, false] }), order("o5", "nut", 3, 4, { tags: "red" }), order("o6", "bolt", 4, 2, { tags: ["red", 3, null] })] }],
  ["people", PEOPLE],
]);

const fieldsOf = (tables: Tables): query1.QueryTables => new Map([...tables].map(([id, table]) => [id, table.fields]));
const NAMES: query1.SqliteNames = new Map([...ORDERS].map(([id, { fields }]) => [id, { table: `stored ${id}`, id: "row", fields: Object.fromEntries(fields.map(({ name }, i) => [name, `f ${i}`])) }]));

const document = (parts: Parts): query1.QueryDocument => ({ format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" }, ...parts }) as query1.QueryDocument;
const cellsOf = (rows: readonly object[]): unknown[][] => rows.map((one) => Object.values(one));
const bag = (rows: readonly unknown[][]): string[] => rows.map((one) => JSON.stringify(one)).toSorted();

function evaluated(query: query1.QueryDocument, tables: Tables = ORDERS): unknown[][] {
  const result = query1.evaluateQuery(query, tables, filters);
  if (!result.ok) throw new Error(`${JSON.stringify(result.problems)}\n${JSON.stringify(query)}`);
  return cellsOf(result.rows);
}

/** This function gives the rows of SQLite for the compiled text of a document. */
function compiled(query: query1.QueryDocument, tables: Tables = ORDERS): unknown[][] {
  const result = query1.compileSqlite(query, fieldsOf(tables), NAMES, filters);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  const { text, parameters, columns } = result.sql;
  const db = openDatabase(":memory:");
  try {
    for (const [id, { fields, rows }] of tables) {
      const own = NAMES.get(id)!;
      db.exec(`CREATE TABLE "${own.table}" (row TEXT, ${fields.map((field) => `"${own.fields[field.name]!}" ${field.type === "number" ? "REAL" : "TEXT"}`).join(", ")})`);
      const insert = db.prepare(`INSERT INTO "${own.table}" VALUES (?${", ?".repeat(fields.length)})`);
      for (const one of rows) insert.run(one.id, ...fields.map(({ name, type }) => (type === query1.QUERY_LIST_TYPE ? query1.sqliteListOf(one.values[name]) : query1.sqliteCellOf(type as query1.QueryColumnType, one.values[name]))));
    }
    const statement = db.prepare(text);
    statement.setReturnArrays(true);
    return cellsOf(query1.readSqliteRows(columns, statement.all(...parameters) as unknown as unknown[][]));
  } catch (error) {
    throw new Error(`${String(error)}\n${text}`, { cause: error });
  } finally {
    db.close();
  }
}

/** This function gives the document of the printed pipeline of a document, after it examines that the text is a fixed point. */
function throughPipeline(query: query1.QueryDocument): query1.QueryDocument {
  const text = query1.printPipeline(query);
  const back = query1.parsePipeline(text);
  if (!back.ok) throw new Error(`${JSON.stringify(back.problems)}\n${text}`);
  expect(query1.printPipeline(back.query)).toBe(text);
  return back.query;
}

/** This function gives the rows of the evaluator, after it compares them with those of SQLite. */
function same(query: query1.QueryDocument, tables: Tables = ORDERS): unknown[][] {
  const rows = evaluated(query, tables);
  expect(bag(compiled(query, tables))).toEqual(bag(rows));
  return rows;
}

const problemsOf = (parts: Parts, tables: Tables = ORDERS): readonly query1.QueryProblem[] => {
  const checked = query1.checkQuery(document(parts), fieldsOf(tables), filters);
  return checked.ok ? [] : checked.problems;
};

const ID = { column: "o._id", as: "id" };
const BY = { by: ["o.part"], order: [{ column: "o.day" }] };
/** This function gives the ids of the rows with the cell of one window. */
const windowed = (window: Parts, more: Parts = {}): unknown[][] => same(document({ windows: [{ as: "w", ...window }], select: [ID, { column: "w" }], order: [{ column: "o._id" }], ...more }));

describe("the windows", () => {
  it("[QUERY.WINDOW-TIES] gives ties one rank with a gap after them, and one running total with all of them", () => {
    expect(windowed({ fn: "rank", ...BY })).toEqual([["o1", 1], ["o2", 2], ["o3", 2], ["o4", 1], ["o5", 2], ["o6", 4]]);
    expect(windowed({ fn: "sum", column: "o.cost", ...BY })).toEqual([["o1", 5], ["o2", 13], ["o3", 13], ["o4", null], ["o5", 4], ["o6", 15]]);
  });

  it("[QUERY.WINDOW-TIES] orders the ties of lag by the other columns of the row", () => {
    // The first column that differs is the id: o2 comes before o3, and the caller gives o3 first.
    expect(windowed({ fn: "lag", column: "o._id", ...BY })).toEqual([["o1", null], ["o2", "o1"], ["o3", "o2"], ["o4", null], ["o5", "o4"], ["o6", "o3"]]);
    expect(windowed({ fn: "lag", column: "o.cost", ...BY })).toEqual([["o1", null], ["o2", 5], ["o3", 1], ["o4", null], ["o5", null], ["o6", 7]]);
  });

  it("[QUERY.WINDOW] reads all the rows with no by, and gives the total of the partition with no order", () => {
    expect(windowed({ fn: "sum", column: "o.cost" })).toEqual(["o1", "o2", "o3", "o4", "o5", "o6"].map((id) => [id, 19]));
    expect(windowed({ fn: "rank", order: [{ column: "o.cost", direction: "desc" }] })).toEqual([["o1", 2], ["o2", 5], ["o3", 1], ["o4", 6], ["o5", 3], ["o6", 4]]);
  });

  it("[QUERY.WINDOW] operates after where and after the groups, and reads the window before it", () => {
    expect(windowed({ fn: "rank", ...BY }, { where: { "o._id": { $ne: "o1" } } })).toEqual([["o2", 1], ["o3", 1], ["o4", 1], ["o5", 2], ["o6", 3]]);
    const windows = [
      { as: "before", fn: "lag", column: "spent", order: [{ column: "o.day" }] },
      { as: "all", fn: "sum", column: "before", order: [{ column: "o.day" }] },
    ];
    expect(same(document({ group: { by: ["o.day"], totals: [{ as: "spent", fn: "sum", column: "o.cost" }] }, windows, order: [{ column: "o.day" }] }))).toEqual([["2026-12-01", 5, null, null], ["2026-12-02", 8, 5, 5], ["2026-12-03", 4, 8, 13], ["2026-12-04", 2, 4, 17]]);
  });

  it("[QUERY.WINDOW] gives the best row of each part when a query reads the windows as a table", () => {
    const query = { from: { table: "orders", as: "o" }, windows: [{ as: "place", fn: "rank", by: ["o.part"], order: [{ column: "o.cost", direction: "desc" }] }], select: [ID, { column: "place" }] };
    expect(same(document({ from: { table: "ranked", query }, where: { "ranked.place": 1 }, select: [{ column: "ranked.id" }] }))).toEqual([["o3"], ["o5"]]);
  });

  it("[QUERY.WINDOW] keeps the link of a ref column in lag", () => {
    const query = { from: { table: "orders", as: "o" }, windows: [{ as: "last", fn: "lag", column: "o.who", order: [{ column: "o._id" }] }], select: [ID, { column: "last" }] };
    expect(same(document({ from: { table: "seen", query }, joins: [{ table: "people", as: "p", on: [{ left: "seen.last", right: "p._id" }] }], select: [{ column: "seen.id" }, { column: "p.name" }] }))).toEqual([["o2", "Ann"]]);
  });
});

describe("the elements of a list", () => {
  const unwound = (one: Parts, more: Parts = {}): unknown[][] => same(document({ unwind: [{ as: "e", ...one }], select: [ID, { column: "e" }], ...more }));

  it("[QUERY.UNWIND] gives a row for each element, and drops a row with no element", () => {
    expect(unwound({ column: "o.tags" })).toEqual([["o3", "new"], ["o3", "red"], ["o1", "red"], ["o6", "red"], ["o6", null], ["o6", null]]);
    expect(unwound({ column: "o.sizes" })).toEqual([["o4", 2], ["o4", null], ["o4", 0.5]]);
    expect(unwound({ column: "o.flags" })).toEqual([["o4", true], ["o4", false]]);
  });

  it("[QUERY.UNWIND] keeps a row with no element with keep", () => {
    expect(unwound({ column: "o.tags", keep: true }, { where: { e: null } })).toEqual([["o2", null], ["o4", null], ["o5", null], ["o6", null], ["o6", null]]);
  });

  it("[QUERY.UNWIND] counts the rows of each element, and joins the elements of a list of links", () => {
    expect(same(document({ unwind: [{ column: "o.tags", as: "tag" }], group: { by: ["tag"], totals: [{ as: "n", fn: "count" }] } }))).toEqual([["new", 1], ["red", 3], [null, 2]]);
    const query = { from: { table: "orders", as: "o" }, unwind: [{ column: "o.team", as: "one" }], select: [{ column: "one" }] };
    expect(same(document({ from: { table: "team", query }, joins: [{ table: "people", as: "p", on: [{ left: "team.one", right: "p._id" }] }], select: [{ column: "p.name" }] }))).toEqual([["Ann"], ["Bo"]]);
  });

  it("[QUERY.UNWIND] stops at the limit on the rows", () => {
    const query = document({ unwind: [{ column: "o.tags", as: "a", keep: true }, { column: "o.tags", as: "b", keep: true }] });
    expect(query1.evaluateQuery(query, ORDERS, filters, { rows: 17 })).toMatchObject({ ok: true });
    expect(query1.evaluateQuery(query, ORDERS, filters, { rows: 16 })).toMatchObject({ ok: false, stopped: "rows" });
  });

  it("[QUERY.SQLITE-NAMES] needs the stored name of a list that the query unwinds, and of no other list", () => {
    const { tags: _, ...some } = NAMES.get("orders")!.fields;
    const names: query1.SqliteNames = new Map([...NAMES, ["orders", { ...NAMES.get("orders")!, fields: some }]]);
    expect(query1.compileSqlite(document({}), fieldsOf(ORDERS), names, filters).ok).toBe(true);
    expect(query1.compileSqlite(document({ unwind: [{ column: "o.tags", as: "tag" }] }), fieldsOf(ORDERS), names, filters)).toEqual({ ok: false, problems: [{ path: "/from/table", problem: 'the name map has no good stored name for the field "tags" of the table "orders". Give the stored names of the catalog.' }] });
  });

  it("keeps a list as its JSON text", () => {
    expect(query1.sqliteListOf([1, "a", null, Number.NaN])).toBe('[1,"a",null,null]');
    expect([query1.sqliteListOf("a"), query1.sqliteListOf(undefined), query1.sqliteListOf({})]).toEqual([null, null, null]);
  });
});

describe("the checks", () => {
  it.each<[string, Parts, string, string]>([
    ["a cell that is not a list", { unwind: [{ column: "o.part", as: "e" }] }, "/unwind/0/column", '"o.part" is not a list of a table of the query. Use one of: o.tags, o.sizes, o.flags, o.team, o.other.'],
    ["a table with no list", { from: { table: "people", as: "p" }, unwind: [{ column: "p.name", as: "e" }] }, "/unwind/0/column", '"p.name" is not a list of a table of the query. The tables of the query have no list.'],
    ["a list with no type", { unwind: [{ column: "o.other", as: "e" }], where: { e: 1 } }, "/unwind/0/column", '"o.other" does not tell the type of its elements. Give its field that type in "items".'],
    ["a name two times", { unwind: [{ column: "o.tags", as: "O" }] }, "/unwind/0/as", 'the query has the name "O" two times. Give each table, computed column and total its own name with "as".'],
    ["a rank with no order", { windows: [{ as: "w", fn: "rank" }] }, "/windows/0/order", '"rank" needs an order of the rows. Give one column or more in "order".'],
    ["a lag with no order", { windows: [{ as: "w", fn: "lag", column: "o.cost" }] }, "/windows/0/order", '"lag" needs an order of the rows. Give one column or more in "order".'],
    ["a rank with a column", { windows: [{ as: "w", fn: "rank", column: "o.cost", order: [{ column: "o.day" }] }] }, "/windows/0/column", '"rank" reads the columns of "order" only. Remove "column".'],
    ["a sum with no column", { windows: [{ as: "w", fn: "sum" }] }, "/windows/0/column", '"sum" needs a column.'],
    ["a sum of texts", { windows: [{ as: "w", fn: "sum", column: "o.part" }] }, "/windows/0/column", '"sum" needs a column of the type number, and "o.part" is of the type text.'],
    ["a column two times in by", { windows: [{ as: "w", fn: "sum", column: "o.cost", by: ["o.part", "o.part"] }] }, "/windows/0/by/1", '"by" has the column "o.part" two times. Remove one.'],
  ])("[QUERY.WINDOW-CHECK] reports %s", (_, parts, path, problem) => {
    expect(problemsOf(parts)).toEqual([{ path, problem }]);
  });

  it("[QUERY.WINDOW-CHECK] reports a list or a window out of its place", () => {
    const paths = (parts: Parts): string[] => problemsOf(parts).map((one) => one.path);
    expect(paths({ where: { "o.tags": "red" } })).toEqual(["/where/o.tags"]);
    expect(paths({ windows: [{ as: "w", fn: "rank", ...BY }], where: { w: 1 } })).toEqual(["/where/w"]);
    expect(paths({ windows: [{ as: "a", fn: "sum", column: "b" }, { as: "b", fn: "rank", ...BY }] })).toEqual(["/windows/0/column"]);
    expect(paths({ group: { by: ["o.part"] }, windows: [{ as: "w", fn: "rank", ...BY }] })).toEqual(["/windows/0/order/0/column"]);
    expect(paths({ unwind: [], windows: [{ as: "w", fn: "mean" }] })).toEqual(["/unwind", "/windows/0/fn"]);
  });

  it("[QUERY.WINDOW-CHECK] refuses a list and a window in a recursive step", () => {
    const query = { from: { table: "orders", as: "o" }, select: [ID] };
    const step = { from: { table: "all" }, joins: [{ table: "orders", as: "o", on: [{ left: "all.id", right: "o._id" }] }], unwind: [{ column: "o.tags", as: "e" }], windows: [{ as: "w", fn: "rank", ...BY }], select: [ID] };
    expect(problemsOf({ with: [{ as: "all", query, recursive: { op: "union", query: step } }] }).map((one) => one.path)).toEqual(["/with/0/recursive/query/unwind", "/with/0/recursive/query/windows"]);
  });
});

describe("the text forms", () => {
  const full = document({
    unwind: [{ column: "o.tags", as: "tag" }, { column: "o.sizes", as: "size", keep: true }],
    where: { tag: "red" },
    windows: [{ as: "place", fn: "rank", by: ["o.part", "tag"], order: [{ column: "o.cost", direction: "desc" }] }, { as: "run", fn: "sum", column: "o.cost", by: ["o.part"], order: [{ column: "o.day" }] }, { as: "all", fn: "sum", column: "o.cost" }, { as: "last", fn: "lag", column: "place", order: [{ column: "o.day" }, { column: "o.cost" }] }],
    order: [{ column: "place" }],
  });

  it("[QUERY.PIPELINE-WINDOWS] prints and reads $unwind and $setWindowFields", () => {
    const text = query1.printPipeline(full);
    expect(text.split("\n").slice(2, -1).map((line) => line.trim().replace(/,$/, ""))).toEqual([
      '{ $addFields: { tag: "$o.tags" } }',
      '{ $unwind: "$tag" }',
      '{ $addFields: { size: "$o.sizes" } }',
      '{ $unwind: { path: "$size", preserveNullAndEmptyArrays: true } }',
      '{ $match: { tag: "red" } }',
      '{ $setWindowFields: { partitionBy: { part: "$o.part", tag: "$tag" }, sortBy: { "o.cost": -1 }, output: { place: { $rank: {} } } } }',
      '{ $setWindowFields: { partitionBy: "$o.part", sortBy: { "o.day": 1 }, output: { run: { $sum: "$o.cost", window: { range: ["unbounded", "current"] } } } } }',
      '{ $setWindowFields: { output: { all: { $sum: "$o.cost" } } } }',
      '{ $setWindowFields: { sortBy: { "o.day": 1, "o.cost": 1 }, output: { last: { $shift: { output: "$place", by: -1 } } } } }',
      "{ $sort: { place: 1 } }",
    ]);
    const read = query1.parsePipeline(text);
    expect(read.ok && read.query).toEqual(full);
  });

  it("[QUERY.PIPELINE-WINDOWS] reads the path of a list in $unwind, and the later path is the element", () => {
    const read = query1.parsePipeline('db.orders.aggregate([{ $unwind: "$tags" }, { $match: { tags: "red" } }, { $group: { _id: "$tags", n: { $sum: 1 } } }])');
    expect(read.ok && read.query).toEqual({ format: "query/1", from: { table: "orders" }, unwind: [{ column: "orders.tags", as: "tags_2" }], where: { tags_2: "red" }, group: { by: ["tags_2"], totals: [{ as: "n", fn: "count" }] } });
    if (read.ok) expect(same(read.query)).toEqual([["red", 3]]);
  });

  it("[QUERY.PIPELINE-WINDOWS] prints the windows of groups and of a union", () => {
    const query = document({ group: { by: ["o.part"], totals: [{ as: "n", fn: "count" }] }, windows: [{ as: "place", fn: "rank", order: [{ column: "n" }, { column: "n" }] }] });
    expect(query1.printPipeline(query)).toContain('{ $setWindowFields: { sortBy: { n: 1 }, output: { place: { $rank: {} } } } }');
    expect(evaluated(throughPipeline(query))).toEqual(evaluated(query));
    const { format: _, ...body } = query;
    const union = { ...query, sets: [{ op: "union-all" as const, query: body }] };
    expect(evaluated(throughPipeline(union))).toEqual(evaluated(union));
  });

  it.each([
    ["{ $unwind: \"$cost.x\" }", "a field in a cell"],
    ["{ $group: { _id: null } }, { $addFields: { t: \"$_id\" } }, { $unwind: \"$t\" }", "$unwind after $group"],
    ["{ $addFields: { t: \"$tags\", u: 1 } }, { $unwind: \"$t\" }", "Put $unwind after the $lookup of its table, or after a $addFields with only the list."],
    ["{ $setWindowFields: { output: { w: { $rank: {} } } } }", "$rank needs one field in sortBy, not 0."],
    ["{ $setWindowFields: { sortBy: { day: 1 } } }", "needs the field output"],
    ["{ $setWindowFields: { sort: { day: 1 }, output: {} } }", 'has no field "sort"'],
    ["{ $setWindowFields: { sortBy: { day: 1 }, output: { w: { $sum: \"$cost\", window: { documents: [\"unbounded\", \"current\"] } } } } }", "a window of $sum with other bounds"],
    ["{ $setWindowFields: { sortBy: { day: 1, cost: 1 }, output: { w: { $sum: \"$cost\", window: { range: [\"unbounded\", \"current\"] } } } } }", "a window with range needs one field in sortBy, not 2."],
    ["{ $setWindowFields: { sortBy: { day: 1 }, output: { w: { $shift: { output: \"$cost\", by: 1 } } } } }", "$shift of another row than the row before"],
    ["{ $setWindowFields: { sortBy: { day: 1 }, output: { w: { $shift: { output: \"$cost\", by: -1, default: 0 } } } } }", "default of $shift"],
    ["{ $setWindowFields: { sortBy: { day: 1 }, output: { w: { $avg: \"$cost\" } } } }", "Use one of: $rank, $sum, $shift."],
    ["{ $setWindowFields: { sortBy: { day: 1 }, output: { w: { $rank: {}, window: {} } } } }", "$rank has no window."],
    ["{ $setWindowFields: { sortBy: { day: 1 }, output: { w: { $rank: {} } } } }, { $match: { w: 1 } }", "$match after $setWindowFields"],
  ])("[QUERY.PIPELINE-WINDOWS] refuses %s", (stages, problem) => {
    const read = query1.parsePipeline(`db.orders.aggregate([${stages}])`);
    expect(read.ok ? [] : read.problems.map((one) => one.problem)).toEqual([expect.stringContaining(problem)]);
  });

  it("[QUERY.WINDOW-FORMS] refuses the parts in a form that does not have them", () => {
    const parts = { unwind: [{ column: "o.tags", as: "tag" }], windows: [{ as: "w", fn: "rank", order: [{ column: "o.day" }, { column: "o.cost" }] }] };
    for (const [part, value] of Object.entries(parts)) {
      expect(() => query1.printSql(document({ [part]: value }))).toThrow(new RangeError(`the SQL form does not have "${part}". Use the pipeline form of the document.`));
      expect(() => query1.printCypher(document({ [part]: value }))).toThrow(`the Cypher form has no "${part}"`);
    }
    expect(() => query1.printPipeline(document(parts))).toThrow('the pipeline form of MongoDB does not have a window "rank" with more than one column in "order".');
    expect(query1.parseSql("SELECT part, RANK() OVER (ORDER BY day) AS w FROM orders")).toMatchObject({ ok: false, problems: [{ kind: "unsupported", part: "the function RANK" }] });
  });
});

describe("the names and the ids", () => {
  const CATALOG: query1.QueryCatalog = {
    tables: [{ id: "t-1", name: "orders" }, { id: "t-2", name: "people" }],
    columns: [{ id: "c-1", table: "t-1", name: "part", type: "text" }, { id: "c-2", table: "t-1", name: "cost", type: "number" }, { id: "c-3", table: "t-1", name: "tags", type: "list", items: "text" }],
    links: [],
  };
  it("[QUERY.WINDOW-NAMES] changes the names of the two parts to ids, and gives the current names back", () => {
    const query = document({ from: { table: "orders" }, unwind: [{ column: "orders.tags", as: "tag" }], windows: [{ as: "w", fn: "sum", column: "orders.cost", by: ["orders.part", "tag"], order: [{ column: "orders.part" }] }] });
    const stored = query1.bindQuery(query, CATALOG);
    if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
    expect(stored.query).toMatchObject({ unwind: [{ column: "t-1.c-3", as: "tag" }], windows: [{ column: "t-1.c-2", by: ["t-1.c-1", "tag"], order: [{ column: "t-1.c-1" }] }] });
    expect(query1.nameQuery(stored.query, CATALOG)).toEqual({ ok: true, query });
    const plain = query1.expandQuery(stored.query, CATALOG);
    expect(plain.ok && query1.checkQuery(plain.query, query1.tablesOfCatalog(CATALOG, "ids"), filters)).toMatchObject({ ok: true });
    // The new name of the table is the name of a window, so the table gets a short name.
    const renamed = { ...CATALOG, tables: [{ id: "t-1", name: "w" }] };
    expect(query1.nameQuery(stored.query, renamed)).toMatchObject({ ok: true, query: { from: { table: "w", as: "w-2" }, unwind: [{ column: "w-2.tags" }] } });
    expect(query1.bindQuery({ ...query, unwind: [{ column: "orders.gone", as: "tag" }] }, CATALOG)).toMatchObject({ ok: false, problems: [{ path: "/unwind/0/column" }] });
  });
});

it("[QUERY.SPAN] has the count of the windows and of the unwound rows, and only for a query with them", async () => {
  const capture = captureTelemetry();
  const unregister = capture.register();
  try {
    evaluated(document({ unwind: [{ column: "o.tags", as: "tag" }], windows: [{ as: "a", fn: "sum", column: "o.cost" }, { as: "b", fn: "rank", ...BY }] }));
    evaluated(document({}));
    const spans = await capture.spans();
    expect(spans.map(({ attributes }) => [attributes[query1.QUERY_ATTRIBUTES.windows], attributes[query1.QUERY_ATTRIBUTES.rowsUnwound]])).toEqual([[2, 6], [undefined, undefined]]);
  } finally {
    unregister();
    await capture.shutdown();
  }
});

type Type = "text" | "number" | "date" | "yes-no" | "ref";
interface Column {
  readonly name: string;
  readonly type: Type;
}

/** The maker of one document from draws. It keeps the kinds of the parts that it made. */
class MakeWindows {
  readonly kinds = new Set<string>();
  private readonly pick: fc.GeneratorValue;
  private names = 0;

  constructor(pick: fc.GeneratorValue) {
    this.pick = pick;
  }
  private int(max: number): number {
    return this.pick(fc.nat, { max });
  }
  private one<T>(list: readonly T[]): T {
    return list[this.int(list.length - 1)]!;
  }
  private fresh(): string {
    return `v${this.names++}`;
  }
  private value(type: Type): unknown {
    return this.one<unknown>({ text: ["a", "b"], number: [0, 1, 2.5], date: ["2026-12-01", "2026-12-02"], "yes-no": [true, false], ref: ["p1", "p2"] }[type]);
  }
  private filter(scope: readonly Column[]): Parts {
    const { name, type } = this.one(scope);
    return { [name]: this.one([this.value(type), { $ne: this.value(type) }, { $exists: true }]) };
  }

  private windows(scope: Column[]): Parts[] {
    return Array.from({ length: 1 + this.int(3) }, () => {
      const numbers = scope.filter((one) => one.type === "number");
      const fn = this.one<string>(numbers.length === 0 ? ["rank", "lag"] : ["rank", "sum", "sum", "lag"]);
      const column = fn === "rank" ? undefined : this.one(fn === "sum" ? numbers : scope);
      const by = [...new Set(Array.from({ length: this.int(2) }, () => this.one(scope).name))];
      const count = fn === "sum" ? this.int(2) : 1 + this.int(1);
      const sorts = Array.from({ length: count }, () => ({ column: this.one(scope).name, ...(this.int(1) === 0 && { direction: this.one(["asc", "desc"]) }) }));
      this.kinds.add(fn === "sum" && count === 0 ? "total" : fn);
      const as = this.fresh();
      scope.push({ name: as, type: column?.type ?? "number" });
      return { as, fn, ...(column && { column: column.name }), ...(by.length > 0 && { by }), ...(count > 0 && { order: sorts }) };
    });
  }

  private body(): { readonly body: Parts; readonly scope: readonly Column[] } {
    let scope: Column[] = [{ name: "o._id", type: "text" }, { name: "o.part", type: "text" }, { name: "o.day", type: "date" }, { name: "o.cost", type: "number" }, { name: "o.who", type: "ref" }];
    const joined = this.int(2) === 0;
    if (joined) scope.push({ name: "p.name", type: "text" });
    const lists = [["o.tags", "text"], ["o.sizes", "number"], ["o.flags", "yes-no"], ["o.team", "ref"]] as const;
    const unwind = Array.from({ length: Math.max(0, this.int(3) - 1) }, () => {
      const [column, type] = this.one(lists);
      const as = this.fresh();
      scope.push({ name: as, type });
      this.kinds.add("unwind");
      return { column, as, ...(this.int(1) === 0 && { keep: this.int(3) > 0 }) };
    });
    const where = this.int(2) === 0 && { where: this.filter(scope) };
    const parts = { ...(joined && { joins: [{ table: "people", as: "p", kind: this.one(["inner", "left", "right", "full"]), on: [{ left: "o.who", right: "p._id" }] }] }), ...(unwind.length > 0 && { unwind }), ...where };
    let group: Parts | false = false;
    if (this.int(2) === 0) {
      this.kinds.add("group");
      const by = [...new Map(Array.from({ length: 1 + this.int(1) }, () => this.one(scope)).map((one) => [one.name, one])).values()];
      const [count, sum] = [this.fresh(), this.fresh()];
      group = { by: by.map((one) => one.name), totals: [{ as: count, fn: "count" }, { as: sum, fn: "sum", column: "o.cost" }] };
      scope = [...by, { name: count, type: "number" }, { name: sum, type: "number" }];
    }
    const windows = this.windows(scope);
    const select = [...new Set([...scope.slice(-windows.length), this.one(scope), this.one(scope)])];
    const body = { from: { table: "orders", as: "o" }, ...parts, ...(group && { group }), windows, select: select.map((one, i) => ({ column: one.name, as: `k${i}` })), ...(this.int(4) === 0 && { distinct: true }) };
    return { body, scope: select.map((one, i) => ({ name: `k${i}`, type: one.type })) };
  }

  document(): query1.QueryDocument {
    const { body, scope } = this.body();
    if (this.int(3) > 0) return { format: query1.QUERY_FORMAT, ...body } as unknown as query1.QueryDocument;
    this.kinds.add("source");
    return { format: query1.QUERY_FORMAT, from: { table: "all", query: body }, where: this.filter(scope.map((one) => ({ ...one, name: `all.${one.name}` }))) } as unknown as query1.QueryDocument;
  }
}

/** A cell with few values, so that an order has many ties. A cell can have no value or a wrong value. */
const cellArb = (...values: readonly unknown[]): fc.Arbitrary<unknown> => fc.constantFrom(...values, undefined);
const listArb = (...values: readonly unknown[]): fc.Arbitrary<unknown> => fc.oneof({ weight: 4, arbitrary: fc.array(fc.constantFrom(...values, null, 7, "7", true, ["a"], { a: 1 }), { maxLength: 3 }) }, { weight: 1, arbitrary: fc.constantFrom(undefined, "a", 1) });
const ordersArb: fc.Arbitrary<query1.QueryRow[]> = fc
  .array(fc.record({ part: cellArb("a", "b"), day: cellArb("2026-12-01", "2026-12-02"), cost: cellArb(0, 1, 2.5, -1), who: cellArb("p1", "p2", "gone"), tags: listArb("a", "b"), sizes: listArb(1, 2.5), flags: listArb(false), team: listArb("p1") }), { maxLength: 9 })
  .map((rows) => rows.map((values, i) => row(`o${i}`, values)));

describe.each(SEEDS)("the windows and the lists, seed %i", (seed) => {
  it("[QUERY.WINDOW-SAME] gives one bag of rows in the evaluator, in SQLite and through the pipeline form, with ties in each order", async () => {
    const seen = new Map<string, number>();
    const count = (key: string): void => void seen.set(key, (seen.get(key) ?? 0) + 1);
    const documentArb = fc.gen().map((pick) => {
      const make = new MakeWindows(pick);
      return { query: make.document(), kinds: make.kinds };
    });
    await fc.assert(
      fc.property(documentArb, ordersArb, ({ query, kinds }, rows) => {
        const tables: Tables = new Map([["orders", { fields: ORDER_FIELDS, rows }], ["people", PEOPLE]]);
        const result = same(query, tables);
        for (const kind of kinds) count(kind);
        if (result.length > 0) count("rows");
        let back: query1.QueryDocument;
        try {
          back = throughPipeline(query);
        } catch (error) {
          if (error instanceof RangeError) return;
          throw error;
        }
        count("pipeline");
        expect(evaluated(back, tables)).toEqual(result);
      }),
      { seed, numRuns: scaled(300) },
    );
    for (const [kind, least] of [["rank", 60], ["sum", 60], ["total", 30], ["lag", 60], ["unwind", 60], ["group", 40], ["source", 30], ["rows", 150], ["pipeline", 30]] as const) expect(seen.get(kind) ?? 0, kind).toBeGreaterThan(floorOf(least));
  });
});
