/**
 * The queries in a query of `query/1`: the named parts of `with`, the recursive parts, and a query in the place of a table or of a list.
 *
 * Each example has the rows of the reference evaluator, of SQLite and of the SQL form. The property test makes trees, trees with a cycle and
 * documents with parts, and holds that the four forms of a document give one bag of rows: the evaluator, `compileSqlite`, `printSql` in SQLite, and the parse of `printSql`.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { openDatabase } from "@mark1russell7/sqlite";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_RUN, floorOf, scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

type Tables = ReadonlyMap<string, query1.QueryTableData>;
type Parts = Record<string, unknown>;
/** The rows of a result as lists of cells, or the limit that stopped the query. */
type Outcome = readonly unknown[][] | query1.QueryStop;

/** The seeds of the property: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 parts") | 0]);

const row = (id: string, values: Record<string, unknown>): query1.QueryRow => ({ id, values });
const TASK_FIELDS: readonly query1.QueryField[] = [{ name: "name", type: "text" }, { name: "parent", type: "ref", table: "tasks" }, { name: "hours", type: "number" }];
const task = (name: string, parent: string | undefined, hours?: number): query1.QueryRow => row(name, { name, ...(parent !== undefined && { parent }), ...(hours !== undefined && { hours }) });
/** A tree: a house with walls and a roof, and a garden next to it. */
const HOUSE: Tables = new Map([
  ["tasks", { fields: TASK_FIELDS, rows: [task("house", undefined, 1), task("walls", "house", 5), task("roof", "house"), task("bricks", "walls", 3), task("tiles", "roof", 8), task("garden", undefined, 2), task("pond", "garden", 4)] }],
  ["people", { fields: [{ name: "name", type: "text" }, { name: "task", type: "ref", table: "tasks" }], rows: [row("p1", { name: "Ann", task: "walls" }), row("p2", { name: "Bo", task: "pond" }), row("p3", { name: "Cy" }), row("p4", { name: "Di", task: "gone" })] }],
]);

const fieldsOf = (tables: Tables): query1.QueryTables => new Map([...tables].map(([id, table]) => [id, table.fields]));
const NAMES: query1.SqliteNames = new Map([
  ["tasks", { table: "stored tasks", id: "row", fields: { name: "f 0", parent: "f 1", hours: "f 2" } }],
  ["people", { table: "stored people", id: "row", fields: { name: "f 0", task: "f 1" } }],
]);
/** The names of the tables for the text of `printSql`, which has the names of the document. */
const PLAIN: query1.SqliteNames = new Map([...HOUSE].map(([id, { fields }]) => [id, { table: id, id: "_id", fields: Object.fromEntries(fields.map(({ name }) => [name, name])) }]));

const document = (parts: Parts): query1.QueryDocument => ({ format: query1.QUERY_FORMAT, from: { table: "tasks", as: "t" }, ...parts }) as query1.QueryDocument;
const cellsOf = (rows: readonly object[]): unknown[][] => rows.map((one) => Object.values(one));
const bag = (rows: Outcome): Outcome | string[] => (typeof rows === "string" ? rows : rows.map((one) => JSON.stringify(one)).toSorted());

function evaluated(query: query1.QueryDocument, tables: Tables = HOUSE, limits?: query1.QueryLimits): Outcome {
  const result = query1.evaluateQuery(query, tables, filters, limits);
  if (result.ok) return cellsOf(result.rows);
  if (result.stopped === undefined) throw new Error(`${JSON.stringify(result.problems)}\n${JSON.stringify(query)}`);
  return result.stopped;
}

/** This function runs a text in a new database with the tables. An error for a limit gives the limit. */
function inSqlite(text: string, parameters: readonly query1.SqliteParameter[], columns: readonly query1.QueryColumn[], tables: Tables, names: query1.SqliteNames): Outcome {
  const db = openDatabase(":memory:");
  try {
    for (const [id, { fields, rows }] of tables) {
      const own = names.get(id)!;
      db.exec(`CREATE TABLE "${own.table}" ("${own.id}" TEXT, ${fields.map((field) => `"${own.fields[field.name]!}" ${field.type === "number" ? "REAL" : "TEXT"}`).join(", ")})`);
      const insert = db.prepare(`INSERT INTO "${own.table}" VALUES (?${", ?".repeat(fields.length)})`);
      for (const one of rows) insert.run(one.id, ...fields.map((field) => query1.sqliteCellOf(field.type as query1.QueryColumnType, one.values[field.name])));
    }
    const statement = db.prepare(text);
    statement.setReturnArrays(true);
    return cellsOf(query1.readSqliteRows(columns, statement.all(...parameters) as unknown as unknown[][]));
  } catch (error) {
    const stop = query1.sqliteStopOf(error);
    if (stop === undefined) throw new Error(`${String(error)}\n${text}`, { cause: error });
    return stop;
  } finally {
    db.close();
  }
}

function compiled(query: query1.QueryDocument, tables: Tables = HOUSE, limits?: query1.SqliteLimits): Outcome {
  const result = query1.compileSqlite(query, fieldsOf(tables), NAMES, filters, limits);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  expect(result.sql.text.match(/\?/g) ?? []).toHaveLength(result.sql.parameters.length);
  return inSqlite(result.sql.text, result.sql.parameters, result.sql.columns, tables, NAMES);
}

function parsed(text: string): query1.QueryDocument {
  const result = query1.parseSql(text);
  if (!result.ok) throw new Error(`${JSON.stringify(result.problems)}\n${text}`);
  return result.query;
}

/** This function gives the rows of the evaluator, after it compares them with those of SQLite and of the SQL text. */
function same(query: query1.QueryDocument, tables: Tables = HOUSE): Outcome {
  const rows = evaluated(query, tables);
  expect(bag(compiled(query, tables))).toEqual(bag(rows));
  const text = query1.printSql(query);
  const back = parsed(text);
  expect(evaluated(back, tables), text).toEqual(rows);
  expect(query1.printSql(back)).toBe(text);
  const checked = query1.checkQuery(back, fieldsOf(tables), filters);
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
  if (typeof rows !== "string") expect(bag(inSqlite(text, [], checked.columns, tables, PLAIN)), text).toEqual(bag(rows));
  return rows;
}

const problemsOf = (parts: Parts): readonly query1.QueryProblem[] => {
  const checked = query1.checkQuery(document(parts), fieldsOf(HOUSE), filters);
  return checked.ok ? [] : checked.problems;
};

const ID = [{ column: "t._id", as: "id" }];
/** The part with a task and each task below it. */
const below = (name: string, op: query1.RecursiveOperation = "union"): Parts => ({
  as: "below",
  query: { from: { table: "tasks", as: "t" }, where: { "t.name": name }, select: ID },
  recursive: { op, query: { from: { table: "below" }, joins: [{ table: "tasks", as: "t", on: [{ left: "below.id", right: "t.parent" }] }], select: ID } },
});
const ALL_BELOW = { from: { table: "below" }, joins: [{ table: "tasks", as: "t", on: [{ left: "below.id", right: "t._id" }] }] };

describe("the named parts", () => {
  it("[QUERY.PARTS] reads a part in from, in a join, in a later part and in sets", () => {
    const big = { as: "big", query: { from: { table: "tasks", as: "t" }, where: { "t.hours": { $gte: 4 } }, select: [...ID, { column: "t.hours", as: "hours" }] } };
    const total = { as: "total", query: { from: { table: "big" }, group: { totals: [{ as: "sum", fn: "sum", column: "big.hours" }] } } };
    expect(same(document({ with: [big], from: { table: "big" } }))).toEqual([["walls", 5], ["tiles", 8], ["pond", 4]]);
    expect(same(document({ with: [big, total], from: { table: "total" } }))).toEqual([[17]]);
    expect(same(document({ with: [big], from: { table: "people", as: "p" }, joins: [{ table: "big", as: "b", on: [{ left: "p.task", right: "b.id" }] }], select: [{ column: "p.name" }, { column: "b.hours" }] }))).toEqual([["Ann", 5], ["Bo", 4]]);
    const sets = [{ op: "except", query: { from: { table: "big" }, select: [{ column: "big.id", as: "id" }] } }];
    expect(same(document({ with: [big], select: ID, sets }))).toEqual([["house"], ["roof"], ["bricks"], ["garden"]]);
  });

  it("[QUERY.PARTS] hides a table with the name of the part, and a query before the part cannot read the name", () => {
    const people = { as: "people", query: { from: { table: "tasks", as: "t" }, where: { "t.hours": 8 }, select: ID } };
    expect(evaluated(document({ with: [people], from: { table: "people" } }))).toEqual([["tiles"]]);
    expect(compiled(document({ with: [people], from: { table: "people" } }))).toEqual([["tiles"]]);
    const early = { as: "early", query: { from: { table: "people" }, select: [{ column: "people._id", as: "id" }] } };
    expect(problemsOf({ with: [early, people] })).toEqual([{ path: "/with/0/query/from/table", problem: 'this query cannot read the part "people". A query reads the parts before it, and only the step of a recursive part reads the part itself.' }]);
  });

  it("[QUERY.SUBQUERY] reads the rows of a query in the place of a table, in from and in a join", () => {
    const counts = { table: "counts", query: { from: { table: "tasks", as: "c" }, group: { by: ["c.parent"], totals: [{ as: "n", fn: "count" }] }, select: [{ column: "c.parent", as: "parent" }, { column: "n" }] } };
    expect(same(document({ from: counts, where: { "counts.n": { $gt: 1 } } }))).toEqual([["house", 2], [null, 2]].toReversed());
    expect(same(document({ joins: [{ ...counts, kind: "left", on: [{ left: "t._id", right: "counts.parent" }] }], select: [{ column: "t.name" }, { column: "counts.n" }] }))).toEqual([["house", 2], ["walls", 1], ["roof", 1], ["bricks", null], ["tiles", null], ["garden", 1], ["pond", null]]);
  });

  it("[QUERY.SUBQUERY] compares a column with the cells of a query, and no value is not in the query", () => {
    const taken = { query: { from: { table: "people", as: "p" }, select: [{ column: "p.task" }] } };
    expect(same(document({ where: { "t._id": { $in: taken } }, select: ID }))).toEqual([["walls"], ["pond"]]);
    // The query has a cell with no value. SQL would give no row for NOT IN here.
    expect(same(document({ where: { "t._id": { $nin: taken } }, select: ID }))).toHaveLength(5);
    expect(same(document({ where: { "t.parent": { $nin: taken } }, select: ID }))).toEqual([["house"], ["walls"], ["roof"], ["tiles"], ["garden"], ["pond"]]);
    expect(same(document({ where: { "t.parent": { $nin: taken, $exists: true } }, select: ID }))).toEqual([["walls"], ["roof"], ["tiles"], ["pond"]]);
    expect(same(document({ where: { "t.parent": { $not: { $in: taken } }, $or: [{ "t.hours": { $gt: 4 } }, { "t._id": { $in: taken } }] }, select: ID }))).toEqual([["walls"], ["tiles"], ["pond"]]);
  });

  it("[QUERY.SUBQUERY] compares a total in having with the cells of a query", () => {
    const hours = { query: { from: { table: "tasks", as: "x" }, where: { "x.name": { $in: ["walls", "tiles"] } }, select: [{ column: "x.hours" }] } };
    expect(same(document({ group: { by: ["t.parent"], totals: [{ as: "sum", fn: "sum", column: "t.hours" }], having: { sum: { $in: hours } } } }))).toEqual([["house", 5], ["roof", 8]]);
  });
});

describe("a recursive part", () => {
  it("[QUERY.RECURSIVE] gives each task below a task, level by level", () => {
    expect(same(document({ with: [below("house")], from: { table: "below" } }))).toEqual([["house"], ["walls"], ["roof"], ["bricks"], ["tiles"]]);
    expect(same(document({ with: [below("house")], ...ALL_BELOW, group: { totals: [{ as: "hours", fn: "sum", column: "t.hours" }] } }))).toEqual([[17]]);
  });

  it("[QUERY.RECURSIVE] counts the level in a computed column, and a filter of the step ends it", () => {
    const depth = {
      as: "below",
      query: { from: { table: "tasks", as: "t" }, compute: [{ as: "level", value: { value: 0 } }], where: { "t.parent": null }, select: [...ID, { column: "level" }] },
      recursive: {
        op: "union-all",
        query: { from: { table: "tasks", as: "t" }, joins: [{ table: "below", as: "b", on: [{ left: "t.parent", right: "b.id" }] }], compute: [{ as: "level", value: { op: "add", args: [{ column: "b.level" }, { value: 1 }] } }], where: { level: { $lt: 2 } }, select: [...ID, { column: "level" }] },
      },
    };
    expect(same(document({ with: [depth], from: { table: "below" } }))).toEqual([["house", 0], ["garden", 0], ["walls", 1], ["roof", 1], ["pond", 1]]);
  });

  const LOOP: Tables = new Map([...HOUSE, ["tasks", { fields: TASK_FIELDS, rows: [task("a", "c"), task("b", "a"), task("c", "b"), task("d", "c")] }]]);

  it("[QUERY.RECURSIVE] ends in a cycle with union, because a row that the part has is not new", () => {
    expect(same(document({ with: [below("a")], from: { table: "below" } }), LOOP)).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });

  it("[QUERY.STEPS] stops a part with no end with a typed problem, and SQLite throws an error for its limit on rows", () => {
    const query = document({ with: [below("a", "union-all")], from: { table: "below" }, limit: 1 });
    expect(query1.evaluateQuery(query, LOOP, filters)).toEqual({
      ok: false,
      problems: [{ path: "", problem: 'a recursive part has more than 1000 steps. Use the operation "union" when the data has a cycle, or give the step a filter that ends it.' }],
      stopped: "steps",
    });
    expect(compiled(query, LOOP)).toBe("rows");
    // The outer query reads no row of the cut part, but the part is cut. Thus the text also throws here.
    expect(compiled({ ...query, where: { "below.id": "nothing" } }, LOOP)).toBe("rows");
  });

  it("[QUERY.STEPS] counts only the steps with a new row, and the limit of the caller has effect", () => {
    const chain: Tables = new Map([...HOUSE, ["tasks", { fields: TASK_FIELDS, rows: Array.from({ length: 6 }, (_, i) => task(`n${i}`, i === 0 ? undefined : `n${i - 1}`)) }]]);
    const query = document({ with: [below("n0")], from: { table: "below" } });
    expect(evaluated(query, chain, { steps: 5 })).toHaveLength(6);
    expect(evaluated(query, chain, { steps: 4 })).toBe("steps");
    expect(evaluated(query, chain, { rows: 5 })).toBe("rows");
    expect(compiled(query, chain, { rows: 6 })).toHaveLength(6);
    expect(compiled(query, chain, { rows: 5 })).toBe("rows");
  });

  it("gives undefined for each other error of SQLite", () => {
    expect(query1.sqliteStopOf(new Error("no such table: x"))).toBeUndefined();
    expect(query1.sqliteStopOf("integer overflow")).toBeUndefined();
  });

  it("[QUERY.SPAN] has the count of the steps, and only for a query with a recursive part", async () => {
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      evaluated(document({ with: [below("house")], from: { table: "below" } }));
      evaluated(document({ with: [below("a", "union-all")], from: { table: "below" } }), LOOP, { steps: 7 });
      evaluated(document({}));
      const spans = await capture.spans();
      expect(spans.map(({ attributes }) => [attributes[query1.QUERY_ATTRIBUTES.outcome], attributes[query1.QUERY_ATTRIBUTES.recursiveSteps]])).toEqual([["done", 2], ["stopped", 7], ["done", undefined]]);
      expect(Object.keys(spans[2]!.attributes)).not.toContain(query1.QUERY_ATTRIBUTES.recursiveSteps);
      expect(spans[0]!.attributes[query1.QUERY_ATTRIBUTES.tables]).toBe(1);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});

describe("the checks of the queries in a query", () => {
  const part = (query: Parts, recursive?: Parts): Parts => ({ with: [{ as: "p", query: { from: { table: "tasks", as: "t" }, ...query }, ...(recursive && { recursive: { op: "union", query: recursive } }) }] });
  const step = (more: Parts): Parts => part({ select: ID }, { from: { table: "p" }, joins: [{ table: "tasks", as: "t", on: [{ left: "p.id", right: "t.parent" }] }], select: ID, ...more });
  const P = "/with/0/recursive/query";
  it.each<[string, Parts, string, string]>([
    ["a column of a part with a dot", part({ select: [{ column: "t.name" }] }), "/with/0/query/select/0", 'the column "t.name" of these rows needs a name with no dot'],
    ["a part with no select", part({}), "/with/0/query", 'the column "t.name" of these rows needs a name with no dot'],
    ["two parts with one name", { with: [...(part({ select: ID })["with"] as unknown[]), ...(part({ select: ID })["with"] as unknown[])] }, "/with/1/as", 'the query has the part "p" two times'],
    ["a part that reads itself with no step", part({ from: { table: "p" }, select: [{ column: "p.id" }] }), "/with/0/query/from/table", 'this query cannot read the part "p"'],
    ["a problem in a part", part({ where: { "t.nothing": 1 }, select: ID }), "/with/0/query/where/t.nothing", ""],
    ["an id of a part", { ...part({ select: ID }), from: { table: "p" }, select: [{ column: "p._id" }] }, "/select/0/column", ""],
    ["a query with as", { from: { table: "x", as: "y", query: { from: { table: "tasks", as: "t" }, select: ID } } }, "/from/as", 'the rows of a query have the name in "table"'],
    ["a problem in the query of a join", { joins: [{ table: "x", query: { from: { table: "gone" } }, on: [{ left: "t._id", right: "x.id" }] }] }, "/joins/0/query/from/table", 'there is no table "gone"'],
    ["two columns in a filter", { where: { "t.name": { $in: { query: { from: { table: "tasks", as: "u" }, select: [{ column: "u.name" }, { column: "u.hours" }] } } } } }, "/where/t.name/$in/query", "this query gives 2"],
    ["another type in a filter", { where: { "t.name": { $nin: { query: { from: { table: "tasks", as: "u" }, select: [{ column: "u.hours" }] } } } } }, "/where/t.name/$nin/query", '"t.name" is of the type text, and "u.hours" of this query is of the type number'],
    ["the ids of another table in a filter", { where: { "t._id": { $in: { query: { from: { table: "people", as: "u" }, select: [{ column: "u._id" }] } } } } }, "/where/t._id/$in/query", '"t._id" has rows of the table "tasks", and "u._id" of this query has rows of "people"'],
    ["a column of the query around it", { where: { "t._id": { $in: { query: { from: { table: "people", as: "u" }, where: { "t.name": "a" }, select: [{ column: "u.task" }] } } } } }, "/where/t._id/$in/query/where/t.name", ""],
    ["a bad form in a filter", { where: { $or: [{ "t._id": { $not: { $in: { query: { from: {} } } } } }] } }, "/where/$or/0/t._id/$not/$in/query/from/table", ""],
    ["a step with a group", step({ group: { by: ["t._id"] } }), `${P}/group`, 'a recursive step has no "group"'],
    ["a step with distinct", step({ distinct: true }), `${P}/distinct`, 'Use the operation "union"'],
    ["a step with a full join", step({ joins: [{ table: "tasks", as: "t", kind: "full", on: [{ left: "p.id", right: "t.parent" }] }] }), `${P}/joins/0/kind`, "a recursive step has no full join"],
    ["a step that does not read the part", step({ from: { table: "tasks", as: "t" }, joins: [{ table: "people", as: "w", on: [{ left: "t._id", right: "w.task" }] }] }), P, "this step reads it 0 times"],
    ["a step that reads the part two times", step({ joins: [{ table: "p", as: "t", on: [{ left: "p.id", right: "t.id" }] }], select: [{ column: "t.id" }] }), P, "this step reads it 2 times"],
    ["a step with the part in a left join", step({ from: { table: "tasks", as: "t" }, joins: [{ table: "p", kind: "left", on: [{ left: "t.parent", right: "p.id" }] }] }), `${P}/joins/0/kind`, "cannot read the part"],
    ["a step that reads the part in a filter", step({ where: { "t._id": { $in: { query: { from: { table: "p" }, select: [{ column: "p.id" }] } } } } }), `${P}/where/t._id/$in/query/from/table`, 'this query cannot read the part "p"'],
    ["a step with more columns", step({ select: [...ID, { column: "t.name", as: "name" }] }), P, "this step gives 2 columns"],
    ["a step with another type", step({ select: [{ column: "t.hours", as: "id" }] }), P, "column 1 of this step is of the type number"],
    ["a step with the ids of another table", step({ joins: [{ table: "people", as: "t", on: [{ left: "p.id", right: "t.task" }] }] }), P, 'column 1 of this step has rows of the table "people"'],
  ])("[QUERY.PARTS-CHECK] reports %s", (_kind, parts, path, words) => {
    const [first] = problemsOf(parts);
    expect(first?.path).toBe(path);
    expect(first?.problem).toContain(words);
  });

  it("[QUERY.PARTS-CHECK] reports a step whose computed columns grow too large", () => {
    const compute = Array.from({ length: 12 }, (_, i) => ({ as: `x${i}`, value: { op: "add", args: [{ column: i === 0 ? "t.hours" : `x${i - 1}` }, { column: i === 0 ? "t.hours" : `x${i - 1}` }] } }));
    expect(problemsOf(step({ compute }))).toMatchObject([{ path: `${P}/compute` }]);
  });

  it("keeps the names of the tables of the store, and not those of the parts", () => {
    const taken = { query: { from: { table: "people", as: "p" }, select: [{ column: "p.task" }] } };
    expect(query1.tablesOfQuery(document({ with: [below("house")], from: { table: "below" } }))).toEqual(["tasks"]);
    expect(query1.tablesOfQuery(document({ from: { table: "x", query: { from: { table: "tasks", as: "t" }, where: { "t._id": { $in: taken } }, select: ID } } })).toSorted()).toEqual(["people", "tasks"]);
  });
});

describe("the text forms of the queries in a query", () => {
  it("[QUERY.PARTS-TEXT] prints and reads WITH RECURSIVE", () => {
    const text = ["WITH RECURSIVE below AS (", "  SELECT t._id AS id", "  FROM tasks AS t", "  WHERE t.name = 'house'", "  UNION", "  SELECT t._id AS id", "  FROM below", "  JOIN tasks AS t ON below.id = t.parent", ")", "SELECT below.id", "FROM below"].join("\n");
    const query = document({ with: [below("house")], from: { table: "below" }, select: [{ column: "below.id" }] });
    expect(query1.printSql(query)).toBe(text);
    expect(parsed(text)).toEqual(query);
  });

  it("[QUERY.PARTS-TEXT] prints and reads a SELECT in the place of a table and in IN", () => {
    const text = ["SELECT big.name", "FROM (SELECT t.name AS name FROM tasks AS t WHERE t.hours > 3) AS big", "WHERE big.name IN (SELECT p.name FROM people AS p) OR (big.name IN (SELECT p.name FROM people AS p)) IS NOT TRUE"].join("\n");
    const names = { query: { from: { table: "people", as: "p" }, select: [{ column: "p.name" }] } };
    const query = document({ from: { table: "big", query: { from: { table: "tasks", as: "t" }, where: { "t.hours": { $gt: 3 } }, select: [{ column: "t.name", as: "name" }] } }, where: { $or: [{ "big.name": { $in: names } }, { "big.name": { $nin: names } }] }, select: [{ column: "big.name" }] });
    expect(query1.printSql(query)).toBe(text);
    expect(parsed(text)).toEqual(query);
    expect(parsed("SELECT name FROM tasks WHERE name NOT IN (SELECT name FROM people)").where).toEqual({ "tasks.name": { $nin: { query: { from: { table: "people" }, select: [{ column: "people.name", as: "name" }] } }, $exists: true } });
    // A column in a part has the name that SQL gives it, and RECURSIVE can be a name.
    expect(parsed("WITH recursive AS (SELECT t.name FROM tasks t) SELECT * FROM recursive").with).toEqual([{ as: "recursive", query: { from: { table: "tasks", as: "t" }, select: [{ column: "t.name", as: "name" }] } }]);
  });

  it.each([
    ["WITH a AS (SELECT * FROM tasks) SELECT * FROM a", "* in a SELECT in a query", "*"],
    ["WITH a(x) AS (SELECT name FROM tasks) SELECT * FROM a", "a list of columns after the name of a part", "("],
    ["WITH a AS (SELECT name FROM tasks UNION SELECT name FROM people) SELECT * FROM a", "a set operation in a part that does not read itself", "UNION"],
    ["WITH a AS (SELECT name FROM tasks INTERSECT SELECT name FROM a) SELECT * FROM a", "a set operation in a part that does not read itself", "INTERSECT"],
    ["WITH a AS (SELECT name FROM tasks ORDER BY name) SELECT * FROM a", "ORDER BY", "ORDER BY"],
    ["SELECT * FROM (SELECT name FROM tasks LIMIT 3) AS a", "LIMIT", "LIMIT"],
    ["SELECT * FROM (WITH a AS (SELECT name FROM tasks) SELECT name FROM a) AS a", "WITH in a subquery", "WITH"],
    ["SELECT name FROM tasks WHERE hours > (SELECT hours FROM tasks)", "a subquery as a value", "SELECT"],
  ])("names the unsupported part of %s", (text, part, at) => {
    const result = query1.parseSql(text);
    if (result.ok) throw new Error("the text has no problem");
    expect(result.problems).toMatchObject([{ kind: "unsupported", part }]);
    const { start, end } = result.problems[0]!.place;
    expect(text.slice(start, end)).toBe(at);
  });

  it("[QUERY.PARTS-TEXT] gives a problem of a query in a query its place in the text", () => {
    const text = "WITH a AS (SELECT gone FROM tasks) SELECT * FROM a";
    const result = query1.parseSql(text);
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    const checked = query1.checkQuery(result.query, fieldsOf(HOUSE), filters);
    if (checked.ok) throw new Error("the document has no problem");
    const [problem] = query1.problemsInText(result.places, checked.problems);
    expect(text.slice(problem!.place.start, problem!.place.end)).toBe("gone");
  });

  it("refuses each query in a query in the pipeline form and in the Cypher form", () => {
    const query = { query: { from: { table: "people", as: "p" }, select: [{ column: "p.task" }] } };
    for (const parts of [{ with: [below("house")] }, { from: { table: "x", ...query } }, { where: { "t._id": { $in: query } } }]) {
      expect(() => query1.printPipeline(document(parts))).toThrow(RangeError);
      expect(() => query1.printCypher(document(parts))).toThrow(TypeError);
    }
  });
});

describe("the names and the ids of the queries in a query", () => {
  const catalog = (tasks: string, name: string): query1.QueryCatalog => ({
    tables: [{ id: "t1", name: tasks }, { id: "t2", name: "people" }],
    columns: [{ id: "c1", table: "t1", name, type: "text" }, { id: "c2", table: "t1", name: "parent", type: "ref", link: "l1", side: "left" }, { id: "c3", table: "t1", name: "hours", type: "number" }, { id: "c4", table: "t2", name: "task", type: "ref", link: "l2", side: "left" }],
    links: [{ id: "l1", cardinality: "one-to-many", left: { table: "t1", name: "children" }, right: { table: "t1" } }, { id: "l2", cardinality: "one-to-many", left: { table: "t1", name: "people" }, right: { table: "t2" } }],
  });
  const taken = { query: { from: { table: "people" }, select: [{ column: "people.task" }] } };
  const query = document({ with: [below("house")], ...ALL_BELOW, where: { $or: [{ "t._id": { $not: { $in: taken } } }] }, sets: [{ op: "union", query: { from: { table: "tasks", as: "t" }, joins: [{ table: "below", on: [{ left: "t._id", right: "below.id" }] }], select: [{ column: "below.id" }, { column: "t.name" }, { column: "t.parent" }, { column: "t.hours" }] } }] });

  it("[QUERY.PARTS-NAMES] changes the names in each query to ids, and gives the current names back", () => {
    const stored = query1.bindQuery(query, catalog("tasks", "name"));
    if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
    expect(JSON.stringify(stored.query)).not.toMatch(/tasks|people|parent|t\.name/);
    expect(query1.nameQuery(stored.query, catalog("tasks", "name"))).toEqual({ ok: true, query });
    const renamed = query1.nameQuery(stored.query, catalog("jobs", "title"));
    if (!renamed.ok) throw new Error(JSON.stringify(renamed.problems));
    expect(renamed.query.with![0]!.query).toMatchObject({ from: { table: "jobs", as: "t" }, where: { "t.title": "house" } });
    const plain = query1.expandQuery(stored.query, catalog("jobs", "title"));
    if (!plain.ok) throw new Error(JSON.stringify(plain.problems));
    expect(query1.checkQuery(plain.query, query1.tablesOfCatalog(catalog("jobs", "title"), "ids"), filters)).toMatchObject({ ok: true });
  });

  it("[QUERY.PARTS-NAMES] reports a table that now has the name of a part, a bad name in a query in a query, and a step from a part", () => {
    const stored = query1.bindQuery(query, catalog("tasks", "name"));
    if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
    const clash = query1.nameQuery(stored.query, catalog("below", "name"));
    expect(clash.ok ? [] : clash.problems.map((one) => one.path)).toContain("/with/0/query/from/table");
    const bad = query1.bindQuery(document({ where: { "t._id": { $in: { query: { from: { table: "people" }, select: [{ column: "people.job" }] } } } } }), catalog("tasks", "name"));
    expect(bad).toMatchObject({ ok: false, problems: [{ path: "/where/t._id/$in/query/select/0/column" }] });
    const step = query1.expandQuery(document({ with: [below("house")], from: { table: "below" }, joins: [{ of: "below", via: "children", as: "c" }] }), catalog("tasks", "name"));
    expect(step).toMatchObject({ ok: false, problems: [{ path: "/joins/0/of" }] });
  });
});

// =============================================================================
// The property
// =============================================================================

/** The rows of a tree, or of a tree with some links that make a cycle. A link can also go to a task that does not exist. */
const tasksArb = fc.tuple(fc.boolean(), fc.array(fc.record({ up: fc.nat(11), name: fc.constantFrom("a", "b", "c", undefined), hours: fc.constantFrom(-1, 0, 1, 2.5, undefined) }), { maxLength: 12 })).map(([isTree, list]): readonly query1.QueryRow[] =>
  list.map(({ up, name, hours }, i) => {
    const parent = isTree ? (i === 0 || up === 11 ? undefined : `n${up % i}`) : `n${up}`;
    return row(`n${i}`, { ...(name !== undefined && { name }), ...(parent !== undefined && { parent }), ...(hours !== undefined && { hours }) });
  }),
);

type Type = "text" | "number" | "ref";
interface Column {
  readonly name: string;
  readonly type: Type;
}

/** The choices of one document with parts. Each table of the document has the rows of the tasks. */
class MakeParts {
  private readonly pick: fc.GeneratorValue;
  private readonly parts: { readonly name: string; readonly columns: readonly Column[] }[] = [];
  readonly kinds = new Set<string>();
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
  private value(type: Type): unknown {
    return type === "number" ? this.one([-1, 0, 1, 2, 2.5]) : this.one(type === "text" ? ["a", "b", "c"] : ["n0", "n1", "n2", "n5"]);
  }

  /** This function gives a table with a short name, and its columns. */
  private table(alias: string, depth: number): { readonly ref: Parts; readonly columns: readonly Column[] } {
    const named = (columns: readonly Column[]): Column[] => columns.map((one) => ({ ...one, name: `${alias}.${one.name}` }));
    const choice = this.int(3);
    if (choice === 0 && this.parts.length > 0) {
      const part = this.one(this.parts);
      return { ref: { table: part.name, as: alias }, columns: named(part.columns) };
    }
    if (choice === 1 && depth > 0) {
      this.kinds.add("source");
      const { query, columns } = this.query(depth - 1);
      return { ref: { table: alias, query }, columns: named(columns) };
    }
    return { ref: { table: "tasks", as: alias }, columns: named([{ name: "_id", type: "ref" }, { name: "name", type: "text" }, { name: "parent", type: "ref" }, { name: "hours", type: "number" }]) };
  }

  private condition(type: Type, depth: number): unknown {
    const choice = this.int(depth > 0 ? 6 : 3);
    if (choice === 0) return this.value(type);
    if (choice === 1) return { $ne: this.value(type) };
    if (choice === 2) return { $exists: this.int(1) === 0 };
    if (choice === 3) return type === "ref" ? { $in: [this.value(type)] } : { $not: { $gt: this.value(type) } };
    this.kinds.add("filter");
    const operand = { query: this.query(depth - 1, [type]).query };
    return choice === 4 ? { $in: operand } : choice === 5 ? { $nin: operand, ...(this.int(1) === 0 && { $exists: true }) } : { $not: { $in: operand, $ne: this.value(type) } };
  }

  private filter(scope: readonly Column[], depth: number): Parts {
    const one = (): Parts => {
      const column = this.one(scope);
      return { [column.name]: this.condition(column.type, depth) };
    };
    const key = this.one(["", "$and", "$or", "$nor"]);
    return key === "" ? one() : { ...one(), [key]: [one(), one()] };
  }

  /** This function gives the columns of a query with these types. A type with no column gives a computed column. */
  private select(scope: readonly Column[], types: readonly Type[], compute: Parts[], prefix: string): Parts[] {
    return types.map((type, i) => {
      const columns = scope.filter((one) => one.type === type);
      if (columns.length > 0) return { column: this.one(columns).name, as: `${prefix}${i}` };
      const as = `v${this.names++}`;
      compute.push({ as, value: { value: this.value(type) } });
      return { column: as, as: `${prefix}${i}` };
    });
  }

  /** This function gives a query, and the columns of its rows. A query with fixed types gives a column of each one. */
  query(depth: number, fixed?: readonly Type[]): { readonly query: Parts; readonly columns: readonly Column[] } {
    const first = this.table("x", depth);
    let scope = [...first.columns];
    const joins: Parts[] = [];
    if (this.int(1) === 0) {
      const next = this.table("y", 0);
      const right = this.one(next.columns);
      const lefts = scope.filter((one) => one.type === right.type);
      if (lefts.length > 0) {
        joins.push({ ...next.ref, kind: this.one(["inner", "left", "right", "full"]), on: [{ left: this.one(lefts).name, right: right.name }] });
        scope = [...scope, ...next.columns];
      }
    }
    const compute: Parts[] = [];
    // A ref column is only from a table, so a query with no ref column gives other types.
    const types = fixed ?? this.one([["ref", "number"], ["text", "ref"], ["number", "text"], ["ref"]] as const).filter((type) => type !== "ref" || scope.some((one) => one.type === "ref"));
    const from = fixed?.includes("ref") === true && !scope.some((one) => one.type === "ref") ? { ref: { table: "tasks", as: "x" }, columns: [{ name: "x._id", type: "ref" as const }] } : undefined;
    if (from !== undefined) {
      scope = [...from.columns];
      joins.length = 0;
    }
    const own = types.length === 0 ? (["number"] as const) : types;
    const where = this.int(1) === 0 ? this.filter(scope, depth) : undefined;
    const base = { from: from?.ref ?? first.ref, ...(joins.length > 0 && { joins }) };
    if (fixed === undefined && this.int(3) === 0) {
      const by = this.one(scope);
      const numbers = scope.filter((one) => one.type === "number");
      const total = numbers.length === 0 ? { as: "n", fn: "count" } : { as: "n", fn: this.one(["count", "sum", "min"]), column: this.one(numbers).name };
      const having = this.int(1) === 0 ? { having: this.filter([{ name: "n", type: "number" }], depth) } : {};
      return { query: { ...base, ...(where && { where }), group: { by: [by.name], totals: [total], ...having }, select: [{ column: by.name, as: "g" }, { column: "n" }] }, columns: [{ name: "g", type: by.type }, { name: "n", type: "number" }] };
    }
    const select = this.select(scope, own, compute, "k");
    return { query: { ...base, ...(compute.length > 0 && { compute }), ...(where && { where }), select, ...(this.int(3) === 0 && { distinct: true }) }, columns: own.map((type, i) => ({ name: `k${i}`, type })) };
  }

  /** This function gives a recursive part: the tasks below or above some tasks, with the level or with no level. */
  private recursive(name: string): Parts {
    const op = this.one(["union", "union-all"]);
    this.kinds.add(op);
    const hasLevel = this.int(1) === 0;
    const down = this.int(1) === 0;
    const id = { column: "t._id", as: "id" };
    const level = hasLevel ? [{ column: "level" }] : [];
    // The step goes to a child or to the parent.
    const pair = down ? ["p.id", "t.parent"] : ["p.up", "t._id"];
    const up = down ? [] : [{ column: "t.parent", as: "up" }];
    const step = this.int(1) === 0 ? { from: { table: name, as: "p" }, joins: [{ table: "tasks", as: "t", on: [{ left: pair[0], right: pair[1] }] }] } : { from: { table: "tasks", as: "t" }, joins: [{ table: name, as: "p", on: [{ left: pair[1], right: pair[0] }] }] };
    const limit = hasLevel && this.int(2) > 0 ? { level: { $lt: this.int(5) } } : {};
    const scope: Column[] = [{ name: "t.name", type: "text" }, { name: "t.hours", type: "number" }, { name: "p.id", type: "ref" }];
    const where = this.int(1) === 0 ? { ...limit, ...this.filter(scope, 1) } : limit;
    const compute = (value: unknown): Parts => (hasLevel ? { compute: [{ as: "level", value }] } : {});
    const query = { from: { table: "tasks", as: "t" }, ...compute({ value: 0 }), where: this.filter([{ name: "t._id", type: "ref" }, ...scope.slice(0, 2)], 1), select: [id, ...up, ...level] };
    this.parts.push({ name, columns: [{ name: "id", type: "ref" }, ...(down ? [] : [{ name: "up", type: "ref" as const }]), ...(hasLevel ? [{ name: "level", type: "number" as const }] : [])] });
    return { as: name, query, recursive: { op, query: { ...step, ...compute({ op: "add", args: [{ column: "p.level" }, { value: 1 }] }), where, select: [id, ...up, ...level] } } };
  }

  document(): query1.QueryDocument {
    const parts = Array.from({ length: this.int(3) }, (_, i) => {
      const name = `part-${i}`;
      if (this.int(1) === 0) return this.recursive(name);
      const { query, columns } = this.query(1);
      this.parts.push({ name, columns });
      return { as: name, query };
    });
    const { query, columns } = this.query(2);
    const sets = this.int(2) === 0 ? [{ op: this.one(query1.SET_OPERATIONS), query: this.query(1, columns.map((one) => one.type)).query }] : [];
    return { format: query1.QUERY_FORMAT, ...(parts.length > 0 && { with: parts }), ...query, ...(sets.length > 0 && { sets }) } as unknown as query1.QueryDocument;
  }
}

describe.each(SEEDS)("the queries in a query, seed %i", (seed) => {
  it("[QUERY.PARTS-SAME] gives one bag of rows in the evaluator, in SQLite and through the SQL form, for trees and for cycles", async () => {
    const seen = new Map<string, number>();
    const count = (key: string, by = 1): void => void seen.set(key, (seen.get(key) ?? 0) + by);
    const documentArb = fc.gen().map((pick) => {
      const make = new MakeParts(pick);
      return { query: make.document(), kinds: make.kinds };
    });
    const limits = { rows: 2000 };
    await fc.assert(
      fc.property(documentArb, tasksArb, ({ query, kinds }, rows) => {
        const tables: Tables = new Map([["tasks", { fields: TASK_FIELDS, rows }]]);
        const result = evaluated(query, tables, limits);
        const stopped = typeof result === "string";
        const mine = compiled(query, tables, limits);
        // A part with no end stops the two, but SQLite does not read a part whose rows can change nothing. Thus a stopped evaluator only counts here.
        if (!stopped) expect(bag(mine), JSON.stringify(query)).toEqual(bag(result));
        const text = query1.printSql(query);
        const back = parsed(text);
        expect(evaluated(back, tables, limits), text).toEqual(result);
        const settled = parsed(query1.printSql(back));
        expect(parsed(query1.printSql(settled))).toEqual(settled);
        const checked = query1.checkQuery(back, fieldsOf(tables), filters);
        if (!checked.ok) throw new Error(JSON.stringify(checked.problems));
        // The printed text has no limit, so a part with no end would not end in it.
        if (!stopped) expect(bag(inSqlite(text, [], checked.columns, tables, PLAIN)), text).toEqual(bag(result));
        for (const kind of kinds) count(kind);
        count("steps", Number(result === "steps"));
        count("cut", Number(result === "steps" && mine === "rows"));
        count("rows", stopped ? 0 : result.length);
      }),
      { seed, numRuns: scaled(300), endOnFailure: true },
    );
    // Each kind of a query in a query is in the documents, and results with no row show nothing.
    for (const kind of ["source", "filter", "union", "union-all"]) expect(seen.get(kind), kind).toBeGreaterThan(floorOf(30));
    // A run with another seed can have no document that stops at the steps, so only the default run examines the share of the cuts.
    if (DEFAULT_RUN) expect(seen.get("cut")).toBeGreaterThan(seen.get("steps")! * 0.7);
    expect(seen.get("rows")).toBeGreaterThan(floorOf(300));
  });
});
