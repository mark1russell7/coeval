// The parts of query/1 that change the set of rows: distinct, sets, right and full joins, and the totals median and percentile.
// Each part has an example with the rows of the reference evaluator, of SQLite and of the text forms. The properties are in query-sqlite.test.ts.
import { openDatabase } from "@mark1russell7/sqlite";
import { describe, expect, it } from "vitest";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

type Row = Readonly<Record<string, query1.QueryCell | null>>;
type Parts = Record<string, unknown>;

const row = (id: string, values: Record<string, unknown>): query1.QueryRow => ({ id, values });
const sale = [{ name: "part", type: "text" }, { name: "count", type: "number" }] as const;
const TABLES = new Map<string, query1.QueryTableData>([
  ["orders", { fields: sale, rows: [row("a", { part: "bolt", count: 4 }), row("b", { part: "nut", count: 10 }), row("c", { part: "bolt", count: 6 }), row("d", { count: 1 }), row("e", { part: "washer", count: 2 })] }],
  ["archive", { fields: sale, rows: [row("f", { part: "bolt", count: 4 }), row("g", { part: "nut", count: 3 }), row("h", { part: "bolt", count: 4 }), row("i", { count: 1 })] }],
  ["parts", { fields: [{ name: "name", type: "text" }, { name: "price", type: "number" }], rows: [row("p1", { name: "bolt", price: 2 }), row("p2", { name: "nut", price: 0.5 }), row("p3", { name: "screw", price: 1 })] }],
]);
const FIELDS: query1.QueryTables = new Map([...TABLES].map(([id, table]) => [id, table.fields]));
const NAMES: query1.SqliteNames = new Map([...TABLES].map(([id, { fields }], i) => [id, { table: `t_${i}`, id: "row_id", fields: Object.fromEntries(fields.map((field, n) => [field.name, `f_${n}`])) }]));

const document = (parts: Parts): query1.QueryDocument => ({ format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" }, ...parts }) as query1.QueryDocument;
const BOTH = [{ column: "o.part", as: "part" }, { column: "o.count", as: "count" }];
const archived = (op: query1.SetOperation): Parts => ({ op, query: { from: { table: "archive", as: "a" }, select: [{ column: "a.part" }, { column: "a.count" }] } });
/** The rows as pairs of part and count. */
const pairs = (rows: readonly Row[]): unknown[] => rows.map((one) => Object.values(one));
const bag = (rows: readonly unknown[]): string[] => rows.map((one) => JSON.stringify(one)).toSorted();

function evaluated(query: query1.QueryDocument): readonly Row[] {
  const result = query1.evaluateQuery(query, TABLES, filters);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.rows;
}

/** This function gives the rows of SQLite for the text of compileSqlite. */
function compiled(query: query1.QueryDocument): readonly Row[] {
  const sql = query1.compileSqlite(query, FIELDS, NAMES, filters);
  if (!sql.ok) throw new Error(JSON.stringify(sql.problems));
  const db = openDatabase(":memory:");
  try {
    for (const [id, { fields, rows }] of TABLES) {
      const own = NAMES.get(id)!;
      db.exec(`CREATE TABLE ${own.table} (${own.id} TEXT, ${fields.map((field) => `${own.fields[field.name]!} ${field.type === "number" ? "REAL" : "TEXT"}`).join(", ")})`);
      const insert = db.prepare(`INSERT INTO ${own.table} VALUES (?${", ?".repeat(fields.length)})`);
      for (const one of rows) insert.run(one.id, ...fields.map((field) => query1.sqliteCellOf(field.type as query1.QueryColumnType, one.values[field.name])));
    }
    const statement = db.prepare(sql.sql.text);
    statement.setReturnArrays(true);
    return query1.readSqliteRows(sql.sql.columns, statement.all(...sql.sql.parameters) as unknown as unknown[][]);
  } finally {
    db.close();
  }
}

/** This function gives the rows of the evaluator, after it compares them with the rows of SQLite in any order. */
function same(query: query1.QueryDocument): unknown[] {
  const rows = pairs(evaluated(query));
  expect(bag(pairs(compiled(query)))).toEqual(bag(rows));
  return rows;
}

const problemsOf = (parts: Parts): readonly query1.QueryProblem[] => {
  const checked = query1.checkQuery(document(parts), FIELDS, filters);
  return checked.ok ? [] : checked.problems;
};

describe("distinct", () => {
  it("[QUERY.DISTINCT] gives one row for equal rows of the result, in the order of the first ones, and two cells with no value are equal", () => {
    const parts = { select: [{ column: "o.part" }] };
    expect(evaluated(document(parts))).toHaveLength(5);
    expect(same(document({ ...parts, distinct: true }))).toEqual([["bolt"], ["nut"], [null], ["washer"]]);
  });

  it("[QUERY.DISTINCT] is for its own query of sets", () => {
    const set = { op: "union-all", query: { from: { table: "archive", as: "a" }, select: [{ column: "a.part" }], distinct: true } };
    expect(same(document({ select: [{ column: "o.part" }], sets: [set] }))).toHaveLength(8);
  });

  it("orders the rows after it, and the limit takes the first of them", () => {
    const query = document({ select: [{ column: "o.part" }], distinct: true, order: [{ column: "o.part", direction: "desc" }], limit: 2 });
    expect(pairs(compiled(query))).toEqual([["washer"], ["nut"]]);
    expect(pairs(evaluated(query))).toEqual([["washer"], ["nut"]]);
  });
});

describe("sets", () => {
  it.each([
    ["union", [["bolt", 4], ["nut", 10], ["bolt", 6], [null, 1], ["washer", 2], ["nut", 3]]],
    ["union-all", [["bolt", 4], ["nut", 10], ["bolt", 6], [null, 1], ["washer", 2], ["bolt", 4], ["nut", 3], ["bolt", 4], [null, 1]]],
    ["intersect", [["bolt", 4], [null, 1]]],
    ["except", [["nut", 10], ["bolt", 6], ["washer", 2]]],
  ] as const)("[QUERY.SETS] gives the rows of %s, with the names of the first query", (op, expected) => {
    const query = document({ select: BOTH, sets: [archived(op)] });
    expect(same(query)).toEqual(expected);
    expect(Object.keys(evaluated(query)[0]!)).toEqual(["part", "count"]);
  });

  it("[QUERY.SETS] does the operations from left to right", () => {
    expect(same(document({ select: BOTH, sets: [archived("union"), archived("except")] }))).toEqual([["nut", 10], ["bolt", 6], ["washer", 2]]);
    expect(same(document({ select: BOTH, sets: [archived("except"), archived("union")] }))).toHaveLength(6);
  });

  it("[QUERY.SETS] orders and limits the full result by a column of the first query", () => {
    const query = document({ select: BOTH, sets: [archived("union-all")], order: [{ column: "o.count", direction: "desc" }, { column: "o.part" }], limit: 3 });
    const expected = [["nut", 10], ["bolt", 6], ["bolt", 4]];
    expect(pairs(evaluated(query))).toEqual(expected);
    expect(pairs(compiled(query))).toEqual(expected);
  });

  it("[QUERY.SETS] reports columns that are not those of the first query, and an order by another column", () => {
    const query = (select: readonly Parts[]) => ({ op: "union", query: { from: { table: "archive", as: "a" }, select } });
    expect(problemsOf({ select: BOTH, sets: [query([{ column: "a.part" }])] })).toEqual([{ path: "/sets/0/query", problem: 'this query gives 1 columns, and the first query gives 2. Name the same number of columns in "select".' }]);
    expect(problemsOf({ select: BOTH, sets: [query([{ column: "a.count" }, { column: "a.count", as: "again" }])] })).toEqual([{ path: "/sets/0/query", problem: 'column 1 of this query is of the type number, and "part" of the first query is of the type text. Give each column the type of the first query.' }]);
    expect(problemsOf({ select: BOTH, sets: [query([{ column: "a.part" }, { column: "a.nothing" }])] })).toMatchObject([{ path: "/sets/0/query/select/1/column" }]);
    expect(problemsOf({ select: [{ column: "o.part" }], sets: [query([{ column: "a.part" }])], order: [{ column: "o.count" }] })).toEqual([{ path: "/order/0/column", problem: 'with "distinct" or "sets", "order" reads only a column of the result. Add "o.count" to "select", or remove this order.' }]);
    expect(problemsOf({ select: [{ column: "o.part" }], distinct: true, order: [{ column: "o.count" }] })).toMatchObject([{ path: "/order/0/column" }]);
    // With no distinct and no sets, the order can read each column.
    expect(problemsOf({ select: [{ column: "o.part" }], order: [{ column: "o.count" }] })).toEqual([]);
  });

  it("names the tables of each query, and stops a result with too many rows", () => {
    const query = document({ select: BOTH, sets: [archived("union-all")] });
    expect(query1.tablesOfQuery(query)).toEqual(["orders", "archive"]);
    expect(query1.evaluateQuery(query, TABLES, filters, { rows: 8 })).toMatchObject({ ok: false, stopped: "rows" });
    expect(query1.compileSqlite(query, FIELDS, new Map([["orders", NAMES.get("orders")!]]), filters)).toMatchObject({ ok: false, problems: [{ path: "/sets/0/query/from/table" }] });
  });
});

describe("a right join and a full join", () => {
  const join = (kind: query1.JoinKind): query1.QueryDocument => document({ joins: [{ table: "parts", as: "p", kind, on: [{ left: "o.part", right: "p.name" }] }], select: [{ column: "o._id" }, { column: "p.name" }] });

  it("[QUERY.OUTER-JOIN] keeps the rows of the new table with no match, at the end", () => {
    expect(same(join("right"))).toEqual([["a", "bolt"], ["b", "nut"], ["c", "bolt"], [null, "screw"]]);
  });

  it("[QUERY.OUTER-JOIN] keeps the rows of the two sides with no match", () => {
    expect(same(join("full"))).toEqual([["a", "bolt"], ["b", "nut"], ["c", "bolt"], ["d", null], ["e", null], [null, "screw"]]);
  });
});

describe("median and percentile", () => {
  const totals = [{ as: "middle", fn: "median", column: "o.count" }, { as: "high", fn: "percentile", column: "o.count", percent: 90 }, { as: "low", fn: "percentile", column: "o.count", percent: 25 }];

  it("[QUERY.QUANTILE] gives the quantile of the linear method, for all rows and for each group", () => {
    expect(same(document({ group: { totals } }))).toEqual([[4, 8.4, 2]]);
    expect(same(document({ group: { by: ["o.part"], totals } }))).toEqual([["bolt", 5, 5.8, 4.5], ["nut", 10, 10, 10], [null, 1, 1, 1], ["washer", 2, 2, 2]]);
  });

  it("[QUERY.QUANTILE] reads only the cells with a value, and gives no value for none", () => {
    const sparse = new Map([["orders", { fields: sale, rows: [row("a", { count: 7 }), row("b", {}), row("c", { count: 1 }), row("d", {})] }]]);
    const query = document({ group: { totals } });
    expect(query1.evaluateQuery(query, sparse, filters)).toMatchObject({ rows: [{ middle: 4, high: 6.4, low: 2.5 }] });
    expect(same(document({ where: { "o.count": { $gt: 100 } }, group: { totals } }))).toEqual([[null, null, null]]);
    expect(same(document({ compute: [{ as: "none", value: { op: "divide", args: [{ column: "o.count" }, { value: 0 }] } }], group: { totals: [{ as: "middle", fn: "median", column: "none" }] } }))).toEqual([[null]]);
  });

  it("[QUERY.QUANTILE] needs numbers, and only percentile has a percent", () => {
    const paths = (total: Parts): string[] => problemsOf({ group: { totals: [{ as: "x", column: "o.count", ...total }] } }).map((one) => one.path);
    expect(paths({ fn: "percentile" })).toEqual(["/group/totals/0/percent"]);
    expect(paths({ fn: "median", percent: 50 })).toEqual(["/group/totals/0/percent"]);
    expect(paths({ fn: "percentile", percent: 101 })).toEqual(["/group/totals/0/percent"]);
    expect(paths({ fn: "median", column: "o.part" })).toEqual(["/group/totals/0/column"]);
  });
});

describe("the SQL form of these parts", () => {
  const TEXT = `SELECT DISTINCT o.part AS part, o.count AS count
FROM orders AS o
FULL JOIN parts AS p ON o.part = p.name
UNION ALL
SELECT a.part, a.count
FROM archive AS a
ORDER BY count DESC
LIMIT 3`;

  it("has DISTINCT, the set operations and the outer joins, and ORDER BY after the last SELECT", () => {
    const query = document({
      joins: [{ table: "parts", as: "p", kind: "full", on: [{ left: "o.part", right: "p.name" }] }],
      distinct: true,
      select: BOTH,
      sets: [{ op: "union-all", query: { from: { table: "archive", as: "a" }, select: [{ column: "a.part" }, { column: "a.count" }] } }],
      order: [{ column: "o.count", direction: "desc" }],
      limit: 3,
    });
    expect(query1.printSql(query)).toBe(TEXT);
    const parsed = query1.parseSql(TEXT.replace("FULL JOIN", "full outer join"));
    // A column with its table in front has that name in the result, and the text gives the names of the second SELECT in that way.
    expect(parsed.ok && parsed.query).toEqual(query);
  });

  it("has MEDIAN and PERCENTILE", () => {
    const query = document({ group: { totals: [{ as: "middle", fn: "median", column: "o.count" }, { as: "high", fn: "percentile", column: "o.count", percent: 90 }] } });
    const text = "SELECT MEDIAN(o.count) AS middle, PERCENTILE(o.count, 90) AS high\nFROM orders AS o";
    expect(query1.printSql(query)).toBe(text);
    const parsed = query1.parseSql(text);
    expect(parsed.ok && parsed.query).toEqual(query);
  });

  it.each(["UNION", "INTERSECT", "EXCEPT"])("refuses ORDER BY before %s", (word) => {
    const parsed = query1.parseSql(`SELECT part FROM orders ORDER BY part ${word} SELECT part FROM archive`);
    expect(parsed.ok ? "" : parsed.problems[0]!.problem).toBe(`${word} is not at its place. Write ORDER BY and LIMIT after the last SELECT.`);
  });
});

describe("the pipeline form of these parts", () => {
  const union = document({
    select: BOTH,
    sets: [{ op: "union-all", query: { from: { table: "archive", as: "a" }, select: [{ column: "a.part" }, { column: "a.count" }] } }],
    order: [{ column: "o.count", direction: "desc" }],
    limit: 3,
  });
  const TEXT = `db.orders.aggregate([
  { $project: { _id: 0, o: "$$ROOT" } },
  { $project: { part: "$o.part", count: "$o.count" } },
  { $unionWith: { coll: "archive", pipeline: [{ $project: { _id: 0, a: "$$ROOT" } }, { $project: { part: "$a.part", count: "$a.count" } }] } },
  { $sort: { count: -1 } },
  { $limit: 3 }
])`;

  it("[QUERY.PIPELINE-PARTS] has union-all as $unionWith, with the fields of the first query on each side", () => {
    expect(query1.printPipeline(union)).toBe(TEXT);
    const parsed = query1.parsePipeline(TEXT);
    expect(parsed.ok && parsed.query).toEqual(union);
  });

  it("[QUERY.PIPELINE-PARTS] has $median and $percentile, and keeps the digits of a percent", () => {
    const query = document({ group: { totals: [{ as: "middle", fn: "median", column: "o.count" }, { as: "high", fn: "percentile", column: "o.count", percent: 7 }] } });
    const text = query1.printPipeline(query);
    expect(text).toContain('middle: { $median: { input: "$o.count", method: "approximate" } }, high: { $percentile: { input: "$o.count", p: [0.07], method: "approximate" } }');
    const parsed = query1.parsePipeline(text);
    expect(parsed.ok && parsed.query).toEqual(query);
  });

  it.each([
    ["distinct", { distinct: true }],
    ["a right join", { joins: [{ table: "parts", as: "p", kind: "right", on: [{ left: "o.part", right: "p.name" }] }] }],
    ["a full join", { joins: [{ table: "parts", as: "p", kind: "full", on: [{ left: "o.part", right: "p.name" }] }] }],
    ['"union"', { select: BOTH, sets: [archived("union")] }],
    ['"intersect"', { select: BOTH, sets: [archived("intersect")] }],
    ['"except"', { select: BOTH, sets: [archived("except")] }],
    ['a "union-all" of a query with no "select" and no "group"', { sets: [{ op: "union-all", query: { from: { table: "archive" } } }] }],
  ])("[QUERY.PIPELINE-PARTS] refuses %s, which the form does not have", (part, parts) => {
    expect(() => query1.printPipeline(document(parts))).toThrow(new RangeError(`the pipeline form of MongoDB does not have ${part}. Use the SQL form of the document.`));
  });

  const PART = "{ $project: { _id: 0, part: 1 } }";
  const UNION = (pipeline: string): string => `{ $unionWith: { coll: "archive", pipeline: [${pipeline}] } }`;
  it.each([
    ["no $project before it", UNION(PART), "$unionWith with no $project before it"],
    ["$sort before it", `{ $sort: { part: 1 } }, ${PART}, ${UNION(PART)}`, "$sort or $limit before $unionWith"],
    ["other fields", `${PART}, ${UNION("{ $project: { _id: 0, count: 1 } }")}`, "with the fields of the first one: part."],
    ["$limit in its pipeline", `${PART}, ${UNION(`{ $limit: 1 }, ${PART}`)}`, "Put them in the first pipeline"],
    ["an unknown field of $sort after it", `${PART}, ${UNION(PART)}, { $sort: { count: 1 } }`, 'the result has no field "count"'],
  ])("reports a $unionWith with %s", (_, stages, problem) => {
    const parsed = query1.parsePipeline(`db.orders.aggregate([${stages}])`);
    expect(parsed.ok ? "" : parsed.problems[0]!.problem).toContain(problem);
  });
});

describe("the stored form of a query with sets", () => {
  const catalog = (archive: string, part: string): query1.QueryCatalog => ({
    tables: [{ id: "tbl-orders", name: "orders" }, { id: "tbl-old", name: archive }],
    columns: [
      { id: "col-1", table: "tbl-orders", name: "part", type: "text" },
      { id: "col-2", table: "tbl-old", name: part, type: "text" },
    ],
    links: [],
  });
  const named = (archive: string, part: string): query1.NamedQuery => ({ format: "query/1", from: { table: "orders" }, select: [{ column: "orders.part" }], sets: [{ op: "union", query: { from: { table: archive }, select: [{ column: `${archive}.${part}` }] } }] });

  it("has the ids of each query, and a rename changes the names of each one", () => {
    const bound = query1.bindQuery(named("archive", "part"), catalog("archive", "part"));
    expect(bound.ok && bound.query).toEqual({
      format: "query/1",
      bound: true,
      from: { table: "tbl-orders" },
      select: [{ column: "tbl-orders.col-1" }],
      sets: [{ op: "union", query: { from: { table: "tbl-old" }, select: [{ column: "tbl-old.col-2" }] } }],
    });
    const renamed = query1.nameQuery(bound.ok && bound.query, catalog("old-orders", "item"));
    expect(renamed.ok && renamed.query).toEqual(named("old-orders", "item"));
    const plain = query1.expandQuery(bound.ok && bound.query, catalog("old-orders", "item"));
    expect(plain.ok && plain.query.sets).toEqual([{ op: "union", query: { from: { table: "tbl-old" }, select: [{ column: "tbl-old.col-2" }] } }]);
  });

  it("reports a problem of a query of sets at its place", () => {
    expect(query1.bindQuery(named("archive", "nothing"), catalog("archive", "part"))).toMatchObject({ ok: false, problems: [{ path: "/sets/0/query/select/0/column" }] });
  });
});
