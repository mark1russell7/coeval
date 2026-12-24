/**
 * The indexes of a table in SQLite, and the plan of a query in plain words.
 *
 * - `sqliteIndexText` gives the SQL that makes an index. Its name comes from the stored names, so two hosts make the same index one time.
 * - `explainSqlite` reads the rows of `EXPLAIN QUERY PLAN` for a text of `compileSqlite`. It tells for each step the table, the index and the count of the rows.
 * - The result also has a proposal of an index for each table that SQLite reads as a whole.
 *
 * The module has no I/O. The host runs `EXPLAIN QUERY PLAN` on its connection, and gives the counts and the statistics that it has.
 * SQLite does not give the time of a step. The count of the rows that a step reads tells where the time goes.
 *
 * | The words of SQLite | The kind of the step |
 * | --- | --- |
 * | `SCAN t0` | `scan`: the step reads each row of the table |
 * | `SCAN t0 USING INDEX` | `index-scan`: the step reads the rows in the order of an index |
 * | `SEARCH t0 USING INDEX` | `search`: the step finds its rows in an index |
 * | `SEARCH t0 USING AUTOMATIC INDEX` | `own-index`: SQLite reads each row, and makes an index for this query only |
 * | `USE TEMP B-TREE` | `sort`: the step sorts rows, or puts equal rows together |
 *
 * A step over the rows of another step, for example `SCAN s1`, reads no table. The result leaves it out.
 */

import { canonicalHash } from "@mark1russell7/rigor-generators";
import { ROW_ID_COLUMN } from "./query-document.ts";
import type { SqliteNames, SqliteQuery, SqliteSource } from "./query-sqlite.ts";
import { observeExplain } from "./query-telemetry.ts";

/** One index of a table, with the names of the query. */
export interface QueryIndex {
  /** The id of the table. */
  readonly table: string;
  /** The names of the fields, in the order of the index. `_id` is the column of the ids. */
  readonly columns: readonly string[];
}

/** One row of `EXPLAIN QUERY PLAN`. */
export interface SqlitePlanRow {
  readonly detail: string;
}

/** The kind of one step of a plan. */
export type SqliteStepKind = "scan" | "index-scan" | "search" | "own-index" | "sort";

/** One step of a plan, in the order of SQLite. */
export interface SqliteStep {
  readonly kind: SqliteStepKind;
  /** The id of the table that the step reads. A sort has none. */
  readonly table?: string;
  /** The index of the step, when it is one of the indexes of the host. */
  readonly index?: QueryIndex;
  /**
   * The count of the rows that the step reads, when the host gives the counts.
   * For a `search`, it is the mean count for one value from the statistics of SQLite.
   */
  readonly rows?: number;
  /** The step in plain words, with the names of the query. */
  readonly text: string;
}

/** The plan of a query. */
export interface SqliteExplanation {
  readonly steps: readonly SqliteStep[];
  /** The ids of the tables that a step reads as a whole. With no table here, each table has a good index. */
  readonly whole: readonly string[];
  /**
   * A good index for each table of `whole` with a condition, a join or an order. The host makes one, and reads the plan again.
   * A table with an `$or` only has one index for each part of it, and SQLite uses them when all of them exist.
   */
  readonly proposals: readonly QueryIndex[];
}

/** What the host knows of its tables. Each part is optional. */
export interface SqlitePlanFacts {
  /** The indexes that the host made with `sqliteIndexText`. */
  readonly indexes?: readonly QueryIndex[];
  /** The count of the rows of each table, by the id of the table. */
  readonly rows?: ReadonlyMap<string, number>;
  /** The column `stat` of the table `sqlite_stat1`, by the name of the index. `ANALYZE` makes that table. */
  readonly statistics?: ReadonlyMap<string, string>;
}

/** This function gives the stored names of an index. A table or a field with no stored name is a fault of the host. */
function storedOf(index: QueryIndex, names: SqliteNames): { readonly table: string; readonly columns: readonly string[] } {
  const own = names.get(index.table);
  if (own === undefined) throw new RangeError("the name map has no stored name for the table of the index");
  if (index.columns.length === 0) throw new RangeError("an index needs one column or more");
  const columns = index.columns.map((column) => {
    if (column === ROW_ID_COLUMN) return own.id;
    if (!Object.hasOwn(own.fields, column)) throw new RangeError("the name map has no stored name for a column of the index");
    return own.fields[column]!;
  });
  return { table: own.table, columns };
}

/** This function gives the name of an index in SQLite. A rename of a table or a field does not change it, because it comes from the stored names. */
export function sqliteIndexName(index: QueryIndex, names: SqliteNames): string {
  return `ix_${canonicalHash(storedOf(index, names)).slice(0, 24)}`;
}

/** This function gives the SQL that makes an index. The SQL does nothing when the index exists. */
export function sqliteIndexText(index: QueryIndex, names: SqliteNames): string {
  const { table, columns } = storedOf(index, names);
  const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;
  return `CREATE INDEX IF NOT EXISTS "${sqliteIndexName(index, names)}" ON ${quoted(table)} (${columns.map(quoted).join(", ")})`;
}

/** This function gives the SQL that asks SQLite for the plan of a query. Its parameters are those of the query. */
export function sqlitePlanText(sql: SqliteQuery): string {
  return `EXPLAIN QUERY PLAN ${sql.text}`;
}

/** This function gives a count with its noun, for example `1,200 rows`. */
const rowsText = (count: number): string => `${count.toLocaleString("en-US")} ${count === 1 ? "row" : "rows"}`;

/** This function gives the columns of an index in words. */
const columnsText = ({ columns }: QueryIndex): string => columns.map((column) => `"${column}"`).join(" and ");

const STEP = /^(SCAN|SEARCH) (t\d+)(?: |$)(.*)$/;
const INDEX = /USING (?:COVERING )?INDEX (ix_[0-9a-f]+)/;
const SORTS: Readonly<Record<string, string>> = { "ORDER BY": "Sort the rows.", "GROUP BY": "Put the rows of each group together.", DISTINCT: "Find the equal rows." };

/**
 * This function gives the count of the rows for one value from the statistics of an index.
 * The first number is the count of the rows, and each next one is the mean for one more column.
 */
function meanRows(statistic: string | undefined, detail: string): number | undefined {
  const equalities = detail.match(/=\?/g)?.length ?? 0;
  const value = equalities === 0 ? undefined : statistic?.split(" ")[equalities];
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** This function reads one step of a table. */
function tableStep(verb: string, source: SqliteSource, detail: string, known: ReadonlyMap<string, QueryIndex>, facts: SqlitePlanFacts): SqliteStep {
  const { table } = source;
  const all = facts.rows?.get(table);
  const count = all === undefined ? "" : ` (${rowsText(all)})`;
  const counted = all === undefined ? {} : { rows: all };
  if (detail.includes("USING AUTOMATIC")) return { kind: "own-index", table, ...counted, text: `Read each row of "${table}"${count}, and make an index for this query only.` };
  const name = INDEX.exec(detail)?.[1];
  const index = name === undefined ? undefined : known.get(name);
  const words = index === undefined ? "an index" : `the index on ${columnsText(index)}`;
  const found = index === undefined ? {} : { index };
  if (verb === "SCAN") {
    if (!detail.includes("INDEX")) return { kind: "scan", table, ...counted, text: `Read each row of "${table}"${count}.` };
    return { kind: "index-scan", table, ...found, ...counted, text: `Read the rows of "${table}"${count} in the order of ${words}.` };
  }
  const mean = meanRows(name === undefined ? undefined : facts.statistics?.get(name), detail);
  return { kind: "search", table, ...found, ...(mean === undefined ? {} : { rows: mean }), text: `Find the rows of "${table}" with ${words}${mean === undefined ? "" : ` (about ${rowsText(mean)} for each value)`}.` };
}

/** This function reads the plan. */
function readPlan(sql: SqliteQuery, plan: readonly SqlitePlanRow[], names: SqliteNames, facts: SqlitePlanFacts): SqliteExplanation {
  const known = new Map((facts.indexes ?? []).map((index) => [sqliteIndexName(index, names), index] as const));
  const sources = new Map(sql.sources.map((source) => [source.name, source]));
  const sorts = plan.some(({ detail }) => detail.startsWith("USE TEMP B-TREE"));
  const steps: SqliteStep[] = [];
  const whole = new Set<string>();
  const proposals = new Map<string, QueryIndex>();
  const reads = new Set<string>();
  for (const { detail } of plan) {
    const [, verb, name, rest] = STEP.exec(detail) ?? [];
    const source = name === undefined ? undefined : sources.get(name);
    if (source === undefined) {
      const sort = Object.entries(SORTS).find(([words]) => detail.startsWith("USE TEMP B-TREE") && detail.endsWith(words));
      if (sort !== undefined) steps.push({ kind: "sort", text: sort[1] });
      continue;
    }
    const step = tableStep(verb!, source, rest!, known, facts);
    steps.push(step);
    // With a limit and no sort, a step in the order of an index stops at the limit.
    const all = step.kind === "scan" || step.kind === "own-index" || (step.kind === "index-scan" && (sorts || !source.stops));
    if (all) whole.add(source.table);
    if (step.kind === "scan" || step.kind === "own-index") {
      // The first table of a join has no value to search for, so only its filter helps. A later one also has the values of the join.
      const columns = step.kind === "own-index" || (source.filter.length === 0 && reads.size > 0) ? source.join : source.filter;
      // An `$or` gets one index for each part, when no single index helps.
      for (const list of columns.length > 0 ? [columns] : (source.either ?? [])) {
        const proposal = { table: source.table, columns: list };
        if (!known.has(sqliteIndexName(proposal, names))) proposals.set(JSON.stringify(proposal), proposal);
      }
    }
    reads.add(source.name);
  }
  return { steps, whole: [...whole], proposals: [...proposals.values()] };
}

/**
 * This function gives the plan of a query in plain words, from the rows that SQLite gives for `sqlitePlanText`.
 * `names` is the name map of the compile, and `facts` has the indexes and the counts of the host.
 */
export function explainSqlite(sql: SqliteQuery, plan: readonly SqlitePlanRow[], names: SqliteNames, facts: SqlitePlanFacts = {}): SqliteExplanation {
  return observeExplain(() => readPlan(sql, plan, names, facts));
}
