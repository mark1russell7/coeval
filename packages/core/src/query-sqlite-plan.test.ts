/**
 * The indexes and the plan of a query in SQLite, with the real plans of SQLite.
 *
 * The gate: SQLite finds the rows of a condition on an indexed column in the index, and does not read each row of the table.
 */

import { SpanStatusCode } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { openDatabase } from "@mark1russell7/sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

const FIELDS: query1.QueryTables = new Map<string, readonly query1.QueryField[]>([
  ["orders", [{ name: "part", type: "ref", table: "parts" }, { name: "status", type: "text" }, { name: "due", type: "date" }, { name: "count", type: "number" }]],
  ["parts", [{ name: "name", type: "text" }, { name: "price", type: "number" }]],
]);
const NAMES: query1.SqliteNames = new Map([
  ["orders", { table: "t (1)", id: "row_id", fields: { part: "f 1", status: 'f "2"', due: "f_3", count: "f_4" } }],
  ["parts", { table: "t_2", id: "row_id", fields: { name: "f_1", price: "f_2" } }],
]);
const ORDERS = 400;

type Database = ReturnType<typeof openDatabase>;
const open: Database[] = [];

/** This function makes the two tables with rows and some indexes. */
function store(indexes: readonly query1.QueryIndex[] = []): Database {
  const db = openDatabase(":memory:");
  open.push(db);
  db.exec('CREATE TABLE "t (1)" (row_id TEXT, "f 1" TEXT, "f ""2""" TEXT, f_3 TEXT, f_4 REAL); CREATE TABLE t_2 (row_id TEXT, f_1 TEXT, f_2 REAL)');
  const order = db.prepare('INSERT INTO "t (1)" VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < ORDERS; i++) order.run(`o${i}`, `p${i % 20}`, ["open", "done", "late", null][i % 4]!, `2026-12-${String((i % 28) + 1).padStart(2, "0")}`, i);
  const part = db.prepare("INSERT INTO t_2 VALUES (?, ?, ?)");
  for (let i = 0; i < 20; i++) part.run(`p${i}`, `name ${i}`, i / 2);
  for (const index of indexes) db.exec(query1.sqliteIndexText(index, NAMES));
  return db;
}

const from = (parts: Record<string, unknown> = {}) => ({ format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" }, ...parts });
const JOIN = { table: "parts", as: "p", on: [{ left: "o.part", right: "p._id" }] };

/** This function gives the SQL of a query, its plan in SQLite and its rows. */
function planOf(db: Database, query: unknown, facts: query1.SqlitePlanFacts = {}): query1.SqliteExplanation & { readonly rows: readonly unknown[] } {
  const compiled = query1.compileSqlite(query, FIELDS, NAMES, filters);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.problems));
  const { sql } = compiled;
  const plan = db.prepare(query1.sqlitePlanText(sql)).all(...sql.parameters) as unknown as query1.SqlitePlanRow[];
  return { ...query1.explainSqlite(sql, plan, NAMES, facts), rows: db.prepare(sql.text).all(...sql.parameters) };
}

/** This function gives a list of rows in one order, so two lists of the same rows are equal. */
const bag = (rows: readonly unknown[]): string[] => rows.map((row) => JSON.stringify(row)).toSorted();

afterAll(() => {
  for (const db of open) db.close();
});

describe("a query on an indexed column", () => {
  const CASES: readonly (readonly [name: string, query: Record<string, unknown>, columns: readonly string[]])[] = [
    ["an equality", { where: { "o.status": "open" } }, ["status"]],
    ["a list of values", { where: { "o.status": { $in: ["open", "late"] } } }, ["status"]],
    ["a range", { where: { "o.due": { $gt: "2026-12-25" } } }, ["due"]],
    ["two ends of a range", { where: { "o.count": { $gte: 10, $lt: 20 } } }, ["count"]],
    ["an equality and a range", { where: { $and: [{ "o.due": { $lte: "2026-12-03" } }, { "o.status": "done" }] } }, ["status", "due"]],
    ["a range next to a condition that no index has", { where: { "o.due": { $gt: "2026-12-25" }, $nor: [{ "o.count": { $lt: 9 } }] } }, ["due"]],
    ["the id of a row", { where: { "o._id": "o7" } }, ["_id"]],
    ["the first rows of an order", { order: [{ column: "o.count", direction: "desc" }], limit: 5 }, ["count"]],
    ["a condition with a group after it", { where: { "o.status": "open" }, group: { by: ["o.part"], totals: [{ as: "n", fn: "count" }, { as: "m", fn: "median", column: "o.count" }] } }, ["status"]],
  ];

  for (const [name, parts, columns] of CASES) {
    it(`[QUERY.INDEX-READ] does not read each row of the table: ${name}`, () => {
      const plain = planOf(store(), from(parts));
      expect(plain.whole).toEqual(["orders"]);
      expect(plain.proposals).toEqual([{ table: "orders", columns }]);
      const indexed = planOf(store(plain.proposals), from(parts), { indexes: plain.proposals });
      expect(indexed.whole).toEqual([]);
      expect(indexed.proposals).toEqual([]);
      expect(indexed.steps[0]).toMatchObject({ table: "orders", index: plain.proposals[0] });
      if (parts["order"] === undefined) expect(bag(indexed.rows)).toEqual(bag(plain.rows));
      else expect(indexed.rows).toEqual(plain.rows);
      expect(plain.rows.length).toBeGreaterThan(0);
    });
  }

  const CHOICES: readonly (readonly [name: string, query: Record<string, unknown>, columns: readonly (readonly string[])[]])[] = [
    ["two columns", { where: { $or: [{ "o.status": "open" }, { "o.count": { $gte: 390 } }] } }, [["status"], ["count"]]],
    ["a part with two conditions", { where: { $or: [{ "o.status": "open", "o.due": { $lt: "2026-12-05" } }, { "o.part": "p3" }] } }, [["status", "due"], ["part"]]],
    ["an or in an or", { where: { $or: [{ $or: [{ "o.status": "late" }, { "o.part": "p3" }] }, { "o._id": "o7" }] } }, [["status"], ["part"], ["_id"]]],
    ["an or in an and", { where: { $and: [{ "o.count": { $ne: 3 } }, { $or: [{ "o.status": "open" }, { "o.part": "p3" }] }] } }, [["status"], ["part"]]],
    ["two parts with one column", { where: { $or: [{ "o.count": { $lt: 5 } }, { "o.count": { $gt: 395 } }] } }, [["count"]]],
  ];

  it.each(CHOICES)("[QUERY.INDEX-READ] reads one index for each part of an or: %s", (_name, parts, columns) => {
    const plain = planOf(store(), from(parts));
    expect(plain.whole).toEqual(["orders"]);
    expect(plain.proposals).toEqual(columns.map((list) => ({ table: "orders", columns: list })));
    const indexed = planOf(store(plain.proposals), from(parts), { indexes: plain.proposals });
    expect(indexed.whole).toEqual([]);
    expect(indexed.proposals).toEqual([]);
    expect(new Set(indexed.steps.map(({ kind }) => kind))).toEqual(new Set(["search"]));
    expect(indexed.steps.map(({ index }) => index)).toEqual(expect.arrayContaining([...plain.proposals]));
    expect(bag(indexed.rows)).toEqual(bag(plain.rows));
    expect(plain.rows.length).toBeGreaterThan(0);
  });

  it("[QUERY.INDEX-READ] proposes no index for an or when one part reads each row", () => {
    const proposals = (where: Record<string, unknown>): readonly query1.QueryIndex[] => planOf(store(), from({ where })).proposals;
    expect(proposals({ $or: [{ "o.status": "open" }, { "o.count": { $ne: 3 } }] })).toEqual([]);
    expect(proposals({ $or: [{ "o.status": "open" }, { "o.count": { $exists: false } }] })).toEqual([]);
    // A condition next to the or needs one index only.
    expect(proposals({ "o.part": "p3", $or: [{ "o.status": "open" }, { "o.count": 3 }] })).toEqual([{ table: "orders", columns: ["part"] }]);
    // The second or helps, because the first has a part with no column.
    expect(proposals({ $and: [{ $or: [{ "o.status": "open" }, { "o.count": { $ne: 3 } }] }, { $or: [{ "o.part": "p3" }, { "o._id": "o7" }] }] })).toEqual([{ table: "orders", columns: ["part"] }, { table: "orders", columns: ["_id"] }]);
  });

  it("[QUERY.INDEX-READ] proposes only the index that an or still needs", () => {
    const query = from({ where: { $or: [{ "o.status": "open" }, { "o.part": "p3" }] } });
    const indexes = [{ table: "orders", columns: ["status"] }];
    const half = planOf(store(indexes), query, { indexes });
    expect(half.whole).toEqual(["orders"]);
    expect(half.proposals).toEqual([{ table: "orders", columns: ["part"] }]);
  });

  it("[QUERY.INDEX-READ] proposes no index for an or over the columns of two tables", () => {
    const query = from({ joins: [{ ...JOIN, kind: "inner" }], where: { $or: [{ "o.status": "open" }, { "p.name": "name 3" }] } });
    const { proposals } = planOf(store(), query);
    expect(proposals.filter(({ columns }) => columns.includes("status") || columns.includes("name"))).toEqual([]);
  });

  it("[QUERY.INDEX-READ] keeps the rows with no value out of a range, and in its opposite", () => {
    const indexes = [{ table: "orders", columns: ["status"] }];
    const count = (where: Record<string, unknown>): number => planOf(store(indexes), from({ where })).rows.length;
    // 100 of the 400 rows have no status.
    expect(count({ "o.status": { $gte: "" } })).toBe(300);
    expect(count({ "o.status": { $not: { $gte: "" } } })).toBe(100);
    expect(count({ $nor: [{ "o.status": { $in: ["open"] } }] })).toBe(300);
    expect(count({ "o.status": { $in: ["open", null] } })).toBe(200);
    expect(count({ "o.status": { $in: [null] } })).toBe(100);
    expect(count({ "o.status": { $in: [] } })).toBe(0);
  });

  it("[QUERY.INDEX-READ] proposes the index of a join, in place of the index that SQLite makes for each run", () => {
    const query = from({ joins: [{ ...JOIN, kind: "left" }], where: { "o.status": "open" } });
    const plain = planOf(store(), query);
    expect(plain.steps.map(({ kind }) => kind)).toEqual(["scan", "own-index"]);
    expect(plain.proposals).toEqual([{ table: "orders", columns: ["status"] }, { table: "parts", columns: ["_id"] }]);
    const indexed = planOf(store(plain.proposals), query, { indexes: plain.proposals });
    expect(indexed.steps.map(({ kind, table }) => [kind, table])).toEqual([["search", "orders"], ["search", "parts"]]);
    expect(bag(indexed.rows)).toEqual(bag(plain.rows));
  });

  it("[QUERY.INDEX-READ] names the table of each query of sets", () => {
    const select = [{ column: "o.status", as: "word" }];
    const query = from({ select, where: { "o.status": "open" }, sets: [{ op: "union-all", query: { from: { table: "parts" }, select: [{ column: "parts.name", as: "word" }], where: { "parts.name": "name 3" } } }] });
    const plain = planOf(store(), query);
    expect(plain.whole).toEqual(["orders", "parts"]);
    expect(plain.proposals).toEqual([{ table: "orders", columns: ["status"] }, { table: "parts", columns: ["name"] }]);
    expect(planOf(store(plain.proposals), query, { indexes: plain.proposals }).whole).toEqual([]);
  });
});

describe("a query with the rows of other queries", () => {
  const OPEN = { from: { table: "orders", as: "o" }, where: { "o.status": "open" }, select: [{ column: "o.part", as: "part" }] };
  const NESTED: readonly (readonly [name: string, query: Record<string, unknown>])[] = [
    ["a named part", { format: query1.QUERY_FORMAT, with: [{ as: "waiting", query: OPEN }], from: { table: "waiting" }, limit: 200 }],
    ["a query in the place of a table", { format: query1.QUERY_FORMAT, from: { table: "waiting", query: OPEN }, limit: 200 }],
    ["a query in a filter", { format: query1.QUERY_FORMAT, from: { table: "parts" }, where: { "parts._id": { $in: { query: OPEN } } }, limit: 200 }],
  ];

  it.each(NESTED)("[QUERY.INDEX-READ] names the stored tables only, and proposes the index of the inner query: %s", (_name, query) => {
    const plain = planOf(store(), query);
    expect(plain.whole).toContain("orders");
    expect(plain.proposals).toContainEqual({ table: "orders", columns: ["status"] });
    const indexed = planOf(store(plain.proposals), query, { indexes: plain.proposals });
    expect(indexed.whole).not.toContain("orders");
    expect(bag(indexed.rows)).toEqual(bag(plain.rows));
    expect(plain.rows.length).toBeGreaterThan(0);
  });

  it("[QUERY.EXPLAIN] tells that a window reads each row, also with a limit after it", () => {
    const query = from({ windows: [{ as: "place", fn: "rank", order: [{ column: "o.count" }] }], limit: 3 });
    const indexes = [{ table: "orders", columns: ["count"] }];
    expect(planOf(store(indexes), query, { indexes }).whole).toEqual(["orders"]);
    expect(planOf(store(), query).proposals).toEqual([]);
  });
});

describe("the plan in plain words", () => {
  it("[QUERY.EXPLAIN] tells the table, the index and the count of the rows of each step", () => {
    const indexes = [{ table: "orders", columns: ["status", "due"] }];
    const db = store(indexes);
    db.exec("ANALYZE");
    const statistics = new Map((db.prepare("SELECT idx, stat FROM sqlite_stat1 WHERE idx IS NOT NULL").all() as { idx: string; stat: string }[]).map(({ idx, stat }) => [idx, stat]));
    const facts = { indexes, statistics, rows: new Map([["orders", 12_345], ["parts", 1]]) };
    const texts = (query: unknown): string[] => planOf(db, query, facts).steps.map(({ text }) => text);
    expect(texts(from({ where: { "o.status": "open" }, order: [{ column: "o.count" }] }))).toEqual(['Find the rows of "orders" with the index on "status" and "due" (about 100 rows for each value).', "Sort the rows."]);
    expect(texts(from({ where: { "o.count": 3 } }))).toEqual(['Read each row of "orders" (12,345 rows).']);
    expect(texts({ format: query1.QUERY_FORMAT, from: { table: "parts" } })).toEqual(['Read each row of "parts" (1 row).']);
    expect(texts(from({ group: { by: ["o.count"], totals: [{ as: "n", fn: "count" }] } }))).toEqual(['Read each row of "orders" (12,345 rows).', "Put the rows of each group together."]);
    expect(texts(from({ select: [{ column: "o.count" }], distinct: true }))).toEqual(['Read each row of "orders" (12,345 rows).', "Find the equal rows."]);
  });

  it("[QUERY.EXPLAIN] has no stored name of a table or an index in its words, also for an index that the host does not name", () => {
    const { steps } = planOf(store([{ table: "orders", columns: ["status"] }]), from({ where: { "o.status": "open" } }));
    expect(steps).toEqual([{ kind: "search", table: "orders", text: 'Find the rows of "orders" with an index.' }]);
  });

  it("[QUERY.EXPLAIN] tells that an index with no limit still reads each row", () => {
    const indexes = [{ table: "orders", columns: ["count"] }];
    const all = planOf(store(indexes), from({ select: [{ column: "o.count" }], order: [{ column: "o.count" }] }), { indexes });
    expect(all.steps.map(({ kind }) => kind)).toEqual(["index-scan"]);
    expect(all.whole).toEqual(["orders"]);
    expect(all.proposals).toEqual([]);
  });
});

describe("the text of an index", () => {
  it("[QUERY.INDEX-NAME] has the same name after a rename of a field, and another name for other columns", () => {
    const index = { table: "orders", columns: ["status"] };
    const own = NAMES.get("orders")!;
    const { status, ...others } = own.fields;
    const renamed: query1.SqliteNames = new Map([["jobs", { ...own, fields: { ...others, state: status! } }]]);
    expect(query1.sqliteIndexName({ table: "jobs", columns: ["state"] }, renamed)).toBe(query1.sqliteIndexName(index, NAMES));
    expect(query1.sqliteIndexName({ table: "orders", columns: ["status", "due"] }, NAMES)).not.toBe(query1.sqliteIndexName(index, NAMES));
    expect(query1.sqliteIndexText(index, NAMES)).toMatch(/^CREATE INDEX IF NOT EXISTS "ix_[0-9a-f]{24}" ON "t \(1\)" \("f ""2"""\)$/);
    const db = store([index, index]);
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'index'").all()).toEqual([{ n: 1 }]);
  });

  it("[QUERY.INDEX-NAME] refuses an index with no stored name", () => {
    expect(() => query1.sqliteIndexText({ table: "nothing", columns: ["a"] }, NAMES)).toThrow("no stored name for the table");
    expect(() => query1.sqliteIndexText({ table: "orders", columns: ["toString"] }, NAMES)).toThrow("no stored name for a column");
    expect(() => query1.sqliteIndexText({ table: "orders", columns: [] }, NAMES)).toThrow("one column or more");
  });
});

describe("the telemetry of a plan", () => {
  const telemetry = captureTelemetry();
  let unregister: () => void;
  beforeAll(() => {
    unregister = telemetry.register();
  });
  afterAll(() => unregister());
  beforeEach(() => telemetry.reset());

  it("[QUERY.EXPLAIN-SPAN] has the mode and the counts, and no name and no value", async () => {
    planOf(store(), from({ where: { "o.status": "secret" } }));
    const spans = (await telemetry.spans()).filter(({ name }) => name === query1.QUERY_EXPLAIN_SPAN);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.attributes).toMatchObject({ [query1.QUERY_ATTRIBUTES.mode]: "whole", [query1.QUERY_ATTRIBUTES.steps]: 1, [query1.QUERY_ATTRIBUTES.outcome]: "done" });
    expect(JSON.stringify(spans[0]!.attributes)).not.toMatch(/secret|orders|status/);
    const points = (await telemetry.metricPoints()).filter(({ name }) => name === query1.QUERY_EXPLAIN_DURATION);
    expect(points).toHaveLength(1);
    expect(points[0]!.attributes).toMatchObject({ [query1.QUERY_ATTRIBUTES.mode]: "whole" });
  });

  it("[QUERY.EXPLAIN-SPAN] has a log record for a thrown error", async () => {
    const compiled = query1.compileSqlite(from(), FIELDS, NAMES, filters);
    if (!compiled.ok) throw new Error("the query is good");
    expect(() => query1.explainSqlite(compiled.sql, [], NAMES, { indexes: [{ table: "secret", columns: ["a"] }] })).toThrow(RangeError);
    const [span] = (await telemetry.spans()).filter(({ name }) => name === query1.QUERY_EXPLAIN_SPAN);
    expect(span!.status.code).toBe(SpanStatusCode.ERROR);
    const records = await telemetry.logRecords();
    expect(records.map(({ eventName }) => eventName)).toEqual([query1.QUERY_EXPLAIN_FAILURE_EVENT]);
    expect(JSON.stringify(records[0]!.attributes)).not.toContain("secret");
  });
});
