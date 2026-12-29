/**
 * The properties of the reference evaluator of `query/1`.
 *
 * - (a) A filter keeps the rows that pass it, each other row goes, and the order stays.
 * - (b) The totals of the groups add to the totals of the full table.
 * - (c) An order is a sorted list of the same rows, and an order with a limit gives the first rows of it.
 * - (d) A join gives the pairs of two nested loops.
 * - (e) Each JSON value gives a result or problems, and no throw.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1") | 0]);

const FIELDS: readonly query1.QueryField[] = [{ name: "word", type: "text" }, { name: "size", type: "number" }, { name: "day", type: "date" }];
const COLUMNS = ["t.word", "t.size", "t.day", "t._id"];

type Cells = { readonly word?: string; readonly size?: number; readonly day?: string };
interface Row extends query1.QueryRow {
  readonly values: Cells;
}

// The sets of values are small, so that equal cells, groups and matches are frequent. A cell can be absent.
const word = fc.constantFrom("", "a", "b", "B", "null", "é", "10", "9");
const size = fc.integer({ min: -3, max: 12 });
const day = fc.constantFrom("2026-01-31", "2026-02-01", "2026-12-14");
const rowsArb: fc.Arbitrary<Row[]> = fc.array(fc.record({ word, size, day }, { requiredKeys: [] }), { maxLength: 30 }).map((list) => list.map((values, i) => ({ id: `r${String(i).padStart(2, "0")}`, values })));

/** This function gives the result of a document over the table `t`, and fails for a document with a problem. */
function resultOf(rows: readonly Row[], parts: Record<string, unknown>, other: readonly Row[] = []): readonly Readonly<Record<string, query1.QueryCell | null>>[] {
  const tables = new Map([["t", { fields: FIELDS, rows }], ["u", { fields: FIELDS, rows: other }]]);
  const result = query1.evaluateQuery({ format: query1.QUERY_FORMAT, from: { table: "t" }, ...parts }, tables, filters);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.rows;
}

const IDS = [{ column: "t._id", as: "id" }];
const idsOf = (rows: readonly Row[], parts: Record<string, unknown>): unknown[] => resultOf(rows, { ...parts, select: IDS }).map((row) => row["id"]);

/** The tests of one condition, with no code of the evaluator. A cell with no value passes only `$ne` and `$nin`. */
const TESTS: Readonly<Record<string, (cell: string | number | undefined, value: string | number) => boolean>> = {
  $eq: (cell, value) => cell === value,
  $ne: (cell, value) => cell !== value,
  $gt: (cell, value) => cell !== undefined && cell > value,
  $gte: (cell, value) => cell !== undefined && cell >= value,
  $lt: (cell, value) => cell !== undefined && cell < value,
  $lte: (cell, value) => cell !== undefined && cell <= value,
};

/** The arbitrary of one condition: its column, its operator and its value. */
const conditionArb = fc
  .constantFrom("word" as const, "size" as const, "day" as const)
  .chain((column) => fc.record({ column: fc.constant(column), operator: fc.constantFrom(...Object.keys(TESTS)), value: { word, size, day }[column] as fc.Arbitrary<string | number> }));

const orderArb = fc.array(fc.record({ column: fc.constantFrom(...COLUMNS), direction: fc.constantFrom("asc" as const, "desc" as const) }), { minLength: 1, maxLength: 3 });

/** This function compares two cells: no value first, then the usual order of numbers or texts. */
function compare(a: query1.QueryCell | null, b: query1.QueryCell | null): number {
  if (a === b) return 0;
  if (a === null || b === null) return a === null ? -1 : 1;
  return a < b ? -1 : 1;
}

describe.each(SEEDS)("the evaluator of query/1, seed %i", (seed) => {
  const holds = <T extends [unknown, ...unknown[]]>(property: fc.Property<T>): Promise<void> => fc.assert(property, { seed, numRuns: scaled(300) });

  it("[QUERY.FILTER] (a) keeps the rows that pass a filter, and only them", async () => {
    await holds(
      fc.property(rowsArb, fc.array(conditionArb, { minLength: 1, maxLength: 3 }), fc.constantFrom("$and", "$or", "$nor"), (rows, conditions, join) => {
        const where = { [join]: conditions.map((one) => ({ [`t.${one.column}`]: { [one.operator]: one.value } })) };
        const passes = (row: Row): boolean => {
          const results = conditions.map((one) => TESTS[one.operator]!(row.values[one.column], one.value));
          return join === "$and" ? results.every(Boolean) : results.some(Boolean) === (join === "$or");
        };
        expect(idsOf(rows, { where })).toEqual(rows.filter(passes).map((row) => row.id));
      }),
    );
  });

  it("[QUERY.GROUP] (b) gives group totals that add to the totals of the table", async () => {
    await holds(
      fc.property(rowsArb, fc.uniqueArray(fc.constantFrom("t.word", "t.size", "t.day"), { minLength: 1 }), (rows, by) => {
        const totals = [{ as: "n", fn: "count" }, { as: "cells", fn: "count", column: "t.size" }, { as: "sum", fn: "sum", column: "t.size" }, { as: "least", fn: "min", column: "t.size" }, { as: "most", fn: "max", column: "t.size" }, { as: "mean", fn: "mean", column: "t.size" }];
        const groups = resultOf(rows, { group: { by, totals } });
        const [whole] = resultOf(rows, { group: { totals } });
        const add = (name: string): number => groups.reduce((sum, group) => sum + ((group[name] as number | null) ?? 0), 0);
        expect([add("n"), add("cells"), add("sum")]).toEqual([rows.length, whole!["cells"], whole!["sum"] ?? 0]);
        expect(whole!["n"]).toBe(rows.length);
        const sizes = rows.flatMap((row) => row.values.size ?? []);
        expect([whole!["least"], whole!["most"]]).toEqual(sizes.length === 0 ? [null, null] : [Math.min(...sizes), Math.max(...sizes)]);
        for (const group of groups) if (group["cells"] !== 0) expect((group["mean"] as number) * (group["cells"] as number)).toBeCloseTo(group["sum"] as number, 9);
        // Each group has its own values of the columns of by.
        expect(new Set(groups.map((group) => JSON.stringify(by.map((name) => group[name])))).size).toBe(groups.length);
      }),
    );
  });

  it("[QUERY.ORDER] (c) sorts all the rows, and a limit gives the first rows of that order", async () => {
    await holds(
      fc.property(rowsArb, orderArb, fc.integer({ min: 1, max: 35 }), (rows, order, limit) => {
        const select = COLUMNS.map((column) => ({ column, as: column.slice("t.".length).replace("_id", "id") }));
        const full = resultOf(rows, { order, select });
        expect(full.map((row) => row["id"]).toSorted()).toEqual(rows.map((row) => row.id));
        for (const [i, row] of full.entries()) {
          if (i === 0) continue;
          const before = full[i - 1]!;
          const name = (column: string): string => column.slice("t.".length).replace("_id", "id");
          const first = order.map(({ column, direction }) => (direction === "desc" ? -1 : 1) * compare(before[name(column)]!, row[name(column)]!)).find((one) => one !== 0);
          // Rows with equal values keep the order of the table, and the ids are in that order.
          expect(first ?? compare(before["id"]!, row["id"]!)).toBeLessThan(0);
        }
        expect(resultOf(rows, { order, limit, select })).toEqual(full.slice(0, limit));
      }),
    );
  });

  it("[QUERY.JOIN] (d) joins as two nested loops", async () => {
    await holds(
      fc.property(rowsArb, rowsArb, fc.constantFrom("inner", "left"), fc.constantFrom("word" as const, "size" as const), (left, right, kind, column) => {
        const pairs = left.flatMap((a) => {
          const matches = right.filter((b) => a.values[column] !== undefined && a.values[column] === b.values[column]).map((b) => [a.id, b.id] as (string | null)[]);
          return matches.length === 0 && kind === "left" ? [[a.id, null]] : matches;
        });
        const joins = [{ table: "u", kind, on: [{ left: `t.${column}`, right: `u.${column}` }] }];
        expect(resultOf(left, { joins, select: [{ column: "t._id", as: "a" }, { column: "u._id", as: "b" }] }, right).map((row) => [row["a"], row["b"]])).toEqual(pairs);
      }),
    );
  });

  it("[QUERY.ANSWER] (e) gives a result or problems for each JSON value, and no throw", async () => {
    const any = fc.jsonValue();
    const name = fc.constantFrom(...COLUMNS, "x", "n", "u.word", "constructor", "__proto__", "");
    const expression = fc.oneof(any, fc.record({ column: name }), fc.record({ op: fc.constantFrom(...query1.COMPUTE_OPERATIONS), args: fc.array(fc.oneof(fc.record({ column: name }), fc.record({ value: any })), { maxLength: 3 }) }));
    const filter = fc.oneof(any, fc.dictionary(fc.oneof(name, fc.constantFrom("$and", "$or", "$not")), fc.oneof(any, fc.dictionary(fc.constantFrom(...query1.FILTER_OPERATORS), any))));
    const compute = fc.array(fc.record({ as: name, value: expression }), { maxLength: 3 });
    const parts = fc.record(
      {
        joins: fc.array(fc.record({ table: fc.constantFrom("t", "u", "v"), as: fc.constantFrom("u", "x", "constructor"), on: fc.array(fc.record({ left: name, right: name }), { maxLength: 2 }) }), { maxLength: 2 }),
        compute,
        where: filter,
        group: fc.record({ by: fc.array(name, { maxLength: 2 }), totals: fc.array(fc.record({ as: name, fn: fc.constantFrom(...query1.TOTAL_FUNCTIONS), column: name }, { requiredKeys: ["as", "fn"] }), { maxLength: 2 }), compute, having: filter }, { requiredKeys: [] }),
        order: fc.array(fc.record({ column: name }), { maxLength: 2 }),
        limit: any,
        select: fc.array(fc.record({ column: name, as: name }, { requiredKeys: ["column"] }), { maxLength: 2 }),
      },
      { requiredKeys: [] },
    );
    await holds(
      fc.property(rowsArb, fc.oneof(any, parts), (rows, value) => {
        const document = typeof value === "object" && value !== null && !Array.isArray(value) ? { format: query1.QUERY_FORMAT, from: { table: "t" }, ...value } : value;
        const tables = new Map([["t", { fields: FIELDS, rows }], ["u", { fields: FIELDS, rows }]]);
        const result = query1.evaluateQuery(document, tables, filters);
        if (result.ok) for (const row of result.rows) expect(Object.keys(row)).toEqual(result.columns.map((column) => column.name));
        else expect(result.problems.length).toBeGreaterThan(0);
      }),
    );
  });
});
