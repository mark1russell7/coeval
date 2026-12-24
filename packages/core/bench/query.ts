/*
 * The speed gates of the entry `/query` (K307, K362, D391, D394).
 *
 *   node packages/core/bench/query.ts                              the three gates
 *   node packages/core/bench/query.ts child <arm> <index of rung>  one arm of one rung, for the fresh runner
 *
 * The evaluator of `query/1` is the reference of the language, thus speed is not its goal. But a page evaluates a query in
 * its own thread with a limit of time, thus a large loss must fail here. The first gate compares it with code for one
 * query, written by hand: the arm `plain`. The three queries are a filter, a group with totals and a join, each at 10,
 * 1,000 and 10,000 rows. 10,000 is the limit of the rows of one step.
 *
 * The second gate is the record of a live query. The arm `full` evaluates the query again after a change of one row. The
 * arm `live` applies the change to the live query.
 *
 * The third gate reads the SQLite form. The arm `hand` gives SQLite the text that a person writes for the same query. The
 * arm `sqlite` compiles the document, gives SQLite that text and reads the rows. Both arms read one database in memory.
 *
 * The two arms of a rung are in one run on one machine and give the same rows. Thus a limit is a ratio, and it does not
 * depend on the machine. The job `query` of the workflow `bench.yml` starts this file. `QUERY_SLOW` repeats the work of
 * the arms `query`, `live` and `sqlite`, for a read that the gate goes red.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { random } from "@mark1russell7/rigor-generators";
import { openDatabase } from "@mark1russell7/sqlite";
// These imports do not use `src/query.ts`. That entry also loads the text forms, and the gates do not measure them.
import type { QueryCell, QueryDocument } from "../src/query-document.ts";
import { evaluateQuery, type QueryRow, type QueryTableData } from "../src/query-evaluate.ts";
import { filters } from "../src/query-filters.test-support.ts";
import { liveQuery } from "../src/query-live.ts";
import { compileSqlite, readSqliteRows, sqliteCellOf, type SqliteNames } from "../src/query-sqlite.ts";
import { GATE_ROUNDS, limitGate, type LimitRung, measureArm } from "./limit-gate.ts";

type Rows = readonly Readonly<Record<string, QueryCell | null>>[];

/** One rung: the count of the rows of the large table, and the limit of its ratio. */
export interface RowsRung extends LimitRung {
  readonly rows: number;
}

/** One rung of the first gate also has the name of its query. */
export interface QueryRung extends RowsRung {
  readonly query: keyof typeof QUERIES;
}

export type QueryArm = "plain" | "query";
export type LiveArm = "full" | "live";
export type SqliteArm = "hand" | "sqlite";

const PEOPLE = 100;
const TEAMS = 20;

const QUERIES = {
  filter: {
    format: "query/1",
    from: { table: "orders", as: "o" },
    where: { "o.cost": { $gte: 500 }, "o.open": true },
    select: [{ column: "o._id", as: "id" }, { column: "o.cost", as: "cost" }],
  },
  group: {
    format: "query/1",
    from: { table: "orders", as: "o" },
    group: { by: ["o.who"], totals: [{ as: "n", fn: "count" }, { as: "spent", fn: "sum", column: "o.cost" }] },
    order: [{ column: "o.who", direction: "asc" }],
  },
  join: {
    format: "query/1",
    from: { table: "orders", as: "o" },
    joins: [{ table: "people", as: "p", kind: "inner", on: [{ left: "o.who", right: "p._id" }] }],
    select: [{ column: "o._id", as: "id" }, { column: "p.team", as: "team" }],
  },
} as const satisfies Record<string, QueryDocument>;

/** The query of the live rungs: the ten largest open orders, as a page shows them. */
const TOP: QueryDocument = {
  format: "query/1",
  from: { table: "orders", as: "o" },
  where: { "o.open": true },
  select: [{ column: "o._id", as: "id" }, { column: "o.cost", as: "cost" }],
  order: [{ column: "o.cost", direction: "desc" }],
  limit: 10,
};

const digits = (n: number): string => String(n).padStart(5, "0");

interface Order {
  readonly id: string;
  readonly who: string;
  readonly cost: number;
  readonly open: boolean;
}

/** This function gives the orders of a rung from the seed of its count of rows, thus the two arms read the same rows. */
function ordersOf(rows: number): Order[] {
  const draw = random(`query bench ${String(rows)}`);
  return Array.from({ length: rows }, (_, n) => ({ id: `o${digits(n)}`, who: `p${digits(draw.below(PEOPLE))}`, cost: draw.below(1000), open: draw.chance(0.5) }));
}

const PERSONS = Array.from({ length: PEOPLE }, (_, n) => ({ id: `p${digits(n)}`, team: `team ${digits(n % TEAMS)}` }));

const rowOf = ({ id, ...values }: Order): QueryRow => ({ id, values });

function tablesOf(orders: readonly Order[]): Map<string, QueryTableData> {
  return new Map<string, QueryTableData>([
    ["orders", { fields: [{ name: "who", type: "ref", table: "people" }, { name: "cost", type: "number" }, { name: "open", type: "yes-no" }], rows: orders.map(rowOf) }],
    ["people", { fields: [{ name: "team", type: "text" }], rows: PERSONS.map(({ id, team }) => ({ id, values: { team } })) }],
  ]);
}

/** The code by hand of each query. It reads the same rows and gives the same cells. */
const PLAIN: Readonly<Record<keyof typeof QUERIES, (tables: ReadonlyMap<string, QueryTableData>) => Rows>> = {
  filter: (tables) => {
    const out: { id: string; cost: number }[] = [];
    for (const { id, values } of tables.get("orders")!.rows) if ((values["cost"] as number) >= 500 && values["open"] === true) out.push({ id, cost: values["cost"] as number });
    return out;
  },
  group: (tables) => {
    const groups = new Map<string, { n: number; spent: number }>();
    for (const { values } of tables.get("orders")!.rows) {
      const who = values["who"] as string;
      const group = groups.get(who);
      if (group === undefined) groups.set(who, { n: 1, spent: values["cost"] as number });
      else {
        group.n += 1;
        group.spent += values["cost"] as number;
      }
    }
    return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([who, { n, spent }]) => ({ "o.who": who, n, spent }));
  },
  join: (tables) => {
    const teams = new Map(tables.get("people")!.rows.map(({ id, values }) => [id, values["team"] as string]));
    const out: { id: string; team: string }[] = [];
    for (const { id, values } of tables.get("orders")!.rows) {
      const team = teams.get(values["who"] as string);
      if (team !== undefined) out.push({ id, team });
    }
    return out;
  },
};

/** This function gives the rows of a result. A query that a limit stops is an error of the bench. */
function rowsOf(result: ReturnType<typeof evaluateQuery>): Rows {
  if (!result.ok) throw new Error(`The query gave no rows: ${JSON.stringify(result.problems)}.`);
  return result.rows;
}

/** This function gives the work of one arm of a query rung. The rows exist before the first call. */
export function queryOf(arm: QueryArm, rung: QueryRung): () => Rows {
  const tables = tablesOf(ordersOf(rung.rows));
  const plain = PLAIN[rung.query];
  const query = QUERIES[rung.query];
  return arm === "plain" ? () => plain(tables) : () => rowsOf(evaluateQuery(query, tables, filters));
}

/** This function gives the change of one arm of a live rung. Each call gives the middle order another cost, and the result has the shown rows. */
export function liveOf(arm: LiveArm, rung: RowsRung): (cost: number) => Rows {
  const orders = ordersOf(rung.rows);
  const middle = rung.rows / 2;
  const changed = (cost: number): QueryRow => rowOf({ ...orders[middle]!, cost, open: true });
  if (arm === "full") {
    const tables = tablesOf(orders);
    const rows = tables.get("orders")!.rows as QueryRow[];
    return (cost) => {
      rows[middle] = changed(cost);
      return rowsOf(evaluateQuery(TOP, tables, filters));
    };
  }
  const start = liveQuery(TOP, tablesOf(orders), filters);
  if (!start.ok) throw new Error(`The live query did not start: ${JSON.stringify(start.problems)}.`);
  return (cost) => {
    const change = start.live.apply([{ table: "orders", ...changed(cost) }]);
    if (!change.ok || change.mode !== "incremental") throw new Error("The change was not incremental.");
    return rowsOf(start.live.result());
  };
}

/** The SQL text by hand of each query, and the names of its columns. The tables have the names of the document. */
const HAND: Readonly<Record<keyof typeof QUERIES, { readonly text: string; readonly names: readonly string[] }>> = {
  filter: { text: "SELECT _id, cost FROM orders WHERE cost >= 500 AND open = 1", names: ["id", "cost"] },
  group: { text: "SELECT who, count(*), sum(cost) FROM orders GROUP BY who ORDER BY who", names: ["o.who", "n", "spent"] },
  join: { text: "SELECT o._id, p.team FROM orders AS o JOIN people AS p ON o.who = p._id", names: ["id", "team"] },
};

/**
 * This function gives the work of one arm of a SQLite rung. The database exists before the first call. A page compiles its
 * query at each read, thus the arm `sqlite` compiles the document in each call, and both arms prepare their text.
 */
export function sqliteOf(arm: SqliteArm, rung: QueryRung): () => Rows {
  const tables = tablesOf(ordersOf(rung.rows));
  const db = openDatabase(":memory:");
  const names: SqliteNames = new Map([...tables].map(([table, { fields }]) => [table, { table, id: "_id", fields: Object.fromEntries(fields.map(({ name }) => [name, name])) }]));
  for (const [table, { fields, rows }] of tables) {
    db.exec(`CREATE TABLE ${table} (_id TEXT PRIMARY KEY, ${fields.map(({ name, type }) => `${name} ${type === "number" ? "REAL" : type === "yes-no" ? "INTEGER" : "TEXT"}`).join(", ")})`);
    const insert = db.prepare(`INSERT INTO ${table} VALUES (?${", ?".repeat(fields.length)})`);
    for (const { id, values } of rows) insert.run(id, ...fields.map(({ name, type }) => sqliteCellOf(type as "text", values[name])));
  }
  const read = (text: string, parameters: readonly (string | number)[]): unknown[][] => {
    const statement = db.prepare(text);
    statement.setReturnArrays(true);
    return statement.all(...parameters) as unknown as unknown[][];
  };
  if (arm === "hand") {
    const { text, names: columns } = HAND[rung.query];
    return () => read(text, []).map((row) => Object.fromEntries(columns.map((name, at) => [name, row[at] as QueryCell | null])));
  }
  const fields = new Map([...tables].map(([table, data]) => [table, data.fields]));
  const query = QUERIES[rung.query];
  return () => {
    const compiled = compileSqlite(query, fields, names, filters);
    if (!compiled.ok) throw new Error(`The query gave no text: ${JSON.stringify(compiled.problems)}.`);
    return readSqliteRows(compiled.sql.columns, read(compiled.sql.text, compiled.sql.parameters));
  };
}

/** This function puts rows in the order of their text. SQLite can read the tables of a join in another order for another text. */
export const sortedRows = (rows: Rows): string[] => rows.map((row) => JSON.stringify(row)).sort();

/*
 * Each limit is approximately 2.5 times the median ratio of a read in CI. Thus work that is four times as slow is beyond
 * each limit. The test of this file holds the ratios of that read. The code by hand for a filter of 10 rows takes only 10
 * to 25 ns, thus the ratio of that rung changes the most.
 */
/** The rungs of the evaluator against the code by hand. */
export const QUERY_RUNGS: readonly QueryRung[] = [
  { name: "a filter of 10 rows", query: "filter", rows: 10, limit: 950 },
  { name: "a filter of 1,000 rows", query: "filter", rows: 1000, limit: 500 },
  { name: "a filter of 10,000 rows", query: "filter", rows: 10_000, limit: 400 },
  { name: "a group of 10 rows", query: "group", rows: 10, limit: 75 },
  { name: "a group of 1,000 rows", query: "group", rows: 1000, limit: 105 },
  { name: "a group of 10,000 rows", query: "group", rows: 10_000, limit: 205 },
  { name: "a join of 10 rows", query: "join", rows: 10, limit: 80 },
  { name: "a join of 1,000 rows", query: "join", rows: 1000, limit: 155 },
  { name: "a join of 10,000 rows", query: "join", rows: 10_000, limit: 250 },
];

/** The rungs of a live query against the full evaluation. The time of a change grows slowly with the rows, so a larger rung has a lower limit. */
export const LIVE_RUNGS: readonly RowsRung[] = [
  { name: "one change in 100 rows", rows: 100, limit: 0.28 },
  { name: "one change in 1,000 rows", rows: 1000, limit: 0.028 },
  { name: "one change in 10,000 rows", rows: 10_000, limit: 0.0045 },
];

/** The rungs of the SQLite form against the SQL text by hand. */
export const SQLITE_RUNGS: readonly QueryRung[] = [
  { name: "a filter of 10 rows in SQLite", query: "filter", rows: 10, limit: 13 },
  { name: "a filter of 1,000 rows in SQLite", query: "filter", rows: 1000, limit: 3.3 },
  { name: "a filter of 10,000 rows in SQLite", query: "filter", rows: 10_000, limit: 2.7 },
  { name: "a group of 10 rows in SQLite", query: "group", rows: 10, limit: 8 },
  { name: "a group of 1,000 rows in SQLite", query: "group", rows: 1000, limit: 3.1 },
  { name: "a group of 10,000 rows in SQLite", query: "group", rows: 10_000, limit: 2.6 },
  { name: "a join of 10 rows in SQLite", query: "join", rows: 10, limit: 9.5 },
  { name: "a join of 1,000 rows in SQLite", query: "join", rows: 1000, limit: 2.7 },
  { name: "a join of 10,000 rows in SQLite", query: "join", rows: 10_000, limit: 2.5 },
];

/** This function starts the three gates. The result is `true` when each rung is within its limit. */
export async function queryGates(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const file = import.meta.url;
  const query = await limitGate(
    { file, base: "plain", candidate: "query", rungs: QUERY_RUNGS, id: "query-evaluate", title: "Query evaluator gate", intro: "The evaluator of query/1 against code by hand for the same query (K307, D391)" },
    rounds,
    run,
    flags,
  );
  const live = await limitGate(
    { file, base: "full", candidate: "live", rungs: LIVE_RUNGS, id: "query-live", title: "Live query gate", intro: "One changed row in a live query against the full evaluation (K362, D391)" },
    rounds,
    run,
    flags,
  );
  const sqlite = await limitGate(
    { file, base: "hand", candidate: "sqlite", rungs: SQLITE_RUNGS, id: "query-sqlite", title: "SQLite query gate", intro: "The SQLite form of query/1 against SQL text by hand for the same query (K307, D394)" },
    rounds,
    run,
    flags,
  );
  return query && live && sqlite;
}

/** This function repeats a work, as a change that makes it slower does. The environment variable `QUERY_SLOW` gives the count. */
export function repeated<T>(work: () => T, times: number): () => T {
  if (!Number.isInteger(times) || times < 1) throw new RangeError("QUERY_SLOW must be a whole number of 1 or more.");
  return () => {
    for (let count = 1; count < times; count += 1) work();
    return work();
  };
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "child") {
    const [arm, index] = [process.argv[3], Number(process.argv[4])];
    const slow = Number(process.env["QUERY_SLOW"] || "1");
    const [query, live, sqlite] = [QUERY_RUNGS[index], LIVE_RUNGS[index], SQLITE_RUNGS[index]];
    if ((arm === "plain" || arm === "query") && query !== undefined) measureArm(repeated(queryOf(arm, query), arm === "query" ? slow : 1));
    else if ((arm === "full" || arm === "live") && live !== undefined) {
      const change = liveOf(arm, live);
      let calls = 0;
      // Each cost is above the cost of each other order, thus each change moves a shown row. The last call has a fixed cost, thus the two arms give the same rows.
      const done = (): Rows => change(1000 + ((calls += 1) % 5));
      const work = repeated(done, arm === "live" ? slow : 1);
      measureArm(work, () => change(1005));
    } else if ((arm === "hand" || arm === "sqlite") && sqlite !== undefined) {
      const work = repeated(sqliteOf(arm, sqlite), arm === "sqlite" ? slow : 1);
      measureArm(work, () => sortedRows(work()));
    } else throw new Error("Give the arm plain, query, full, live, hand or sqlite, and the index of a rung.");
  } else if (!(await queryGates(GATE_ROUNDS, process.env["BENCH_RUN"] ?? "1"))) process.exitCode = 1;
}
