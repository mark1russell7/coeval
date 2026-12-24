/**
 * The columns of a good index for each table of a query.
 * SQLite finds the rows of an equality, of a range and of a join in an index.
 *
 * - An index of SQLite works from left to right. Thus the columns with an equality come first, and one column with a range is the last.
 * - A condition that each row must pass counts: the conditions of the filter and of its `$and`.
 * - For an `$or`, SQLite reads one index for each part. Thus each part must have a column, or no index helps.
 * - A query with a limit can read its first rows from an index in the order of the result.
 */

import { aliasOf, type QueryBody, type QueryFilter, type QueryTable } from "./query-document.ts";
import type { SqliteSource } from "./query-sqlite.ts";

const RANGES: ReadonlySet<string> = new Set(["$gt", "$gte", "$lt", "$lte"]);

/** The columns of a filter that an index can use. */
interface Keys {
  readonly equal: Set<string>;
  readonly range: Set<string>;
}

/** This function adds the columns of the conditions that each row must pass. */
function addKeys(filter: QueryFilter, keys: Keys): Keys {
  for (const [key, condition] of Object.entries(filter)) {
    if (key === "$and") for (const one of condition as readonly QueryFilter[]) addKeys(one, keys);
    if (key.startsWith("$")) continue;
    if (typeof condition !== "object" || condition === null) {
      keys.equal.add(key);
      continue;
    }
    for (const [operator, operand] of Object.entries(condition)) {
      if (operator === "$eq" || (operator === "$in" && (operand as readonly unknown[]).length > 0)) keys.equal.add(key);
      else if (RANGES.has(operator)) keys.range.add(key);
    }
  }
  return keys;
}

/** This function gives the names of the columns of one table, without the short name of the table. A computed column has no table. */
function own(columns: Iterable<string>, alias: string): string[] {
  return [...columns].filter((column) => column.startsWith(`${alias}.`)).map((column) => column.slice(alias.length + 1));
}

/** This function gives the parts of an `$or`. A part that is an `$or` itself gives its own parts, as SQLite reads them. */
function partsOf(list: readonly QueryFilter[]): QueryFilter[] {
  return list.flatMap((one) => (one["$or"] !== undefined && Object.keys(one).length === 1 ? partsOf(one["$or"] as readonly QueryFilter[]) : [one]));
}

/** This function gives each `$or` that each row must pass, as the list of its parts. */
function choicesOf(filter: QueryFilter): QueryFilter[][] {
  return Object.entries(filter).flatMap(([key, list]) => {
    if (key === "$or") return [partsOf(list as readonly QueryFilter[])];
    return key === "$and" ? (list as readonly QueryFilter[]).flatMap(choicesOf) : [];
  });
}

/** This function gives the columns of a good index of one table: each column with an equality, and then one more column. */
function indexOf({ equal, range }: Keys, alias: string, order?: string): string[] {
  const exact = own(equal, alias);
  const after = own(range, alias).filter((column) => !exact.includes(column));
  const last = after.length > 0 ? after : own(order === undefined ? [] : [order], alias).filter((column) => !exact.includes(column));
  return [...exact, ...last.slice(0, 1)];
}

const keysOf = (filter: QueryFilter): Keys => addKeys(filter, { equal: new Set(), range: new Set() });

/** How a text ends the read of the tables of a query. */
export interface ReadEnd {
  /** The first column of the order, when the query stops at a limit. */
  readonly order?: string | undefined;
  /** This value is true when a limit can end the read before the last row. */
  readonly stops: boolean;
}

/** The read of a query with no limit, for example a query in a query. */
export const NO_END: ReadEnd = { stops: false };

/**
 * This function gives the sources of one query, with the columns of a good index for each one.
 * `short` has the short name of each table, and no name for the rows of another query. Such rows have no index, so they are not a source.
 */
export function sourcesOf(query: QueryBody, short: readonly (string | undefined)[], { order, stops }: ReadEnd): SqliteSource[] {
  const refs: readonly QueryTable[] = [query.from, ...(query.joins ?? [])];
  const keys = keysOf(query.where ?? {});
  const choices = choicesOf(query.where ?? {}).map((parts) => parts.map(keysOf));
  return refs.flatMap((ref, i) => {
    const name = short[i];
    if (name === undefined) return [];
    const alias = aliasOf(ref);
    // The first `$or` with a column of this table in each part is the good one. An `$or` with no part passes no row.
    const either = choices.map((parts) => parts.map((part) => indexOf(part, alias))).find((lists) => lists.length > 0 && lists.every((columns) => columns.length > 0));
    const on = i === 0 ? [] : query.joins![i - 1]!.on.flatMap(({ left, right }) => [left, right]);
    return [{ name, table: ref.table, filter: indexOf(keys, alias, order), ...(either === undefined ? {} : { either }), join: [...new Set(own(on, alias))], stops }];
  });
}
