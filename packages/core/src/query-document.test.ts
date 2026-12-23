// The checks of a query document: its form, its columns, its types and the place of each problem.
import { describe, expect, it } from "vitest";
import { checkQuery, isCellOf, parseQuery, QUERY_FORMAT, tablesOfQuery, type QueryColumnType, type QueryProblem, type QueryField } from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

const TABLES = new Map<string, readonly QueryField[]>([
  ["orders", [{ name: "part", type: "text" }, { name: "count", type: "number" }, { name: "day", type: "date" }, { name: "paid", type: "yes-no" }, { name: "page", type: "link" }]],
  ["parts", [{ name: "name", type: "text" }, { name: "price", type: "number" }]],
]);

/** This function checks a document with the table `orders` and more parts. */
const check = (parts: Record<string, unknown>) => checkQuery({ format: QUERY_FORMAT, from: { table: "orders", as: "o" }, ...parts }, TABLES, filters);

/** This function gives the problems of a document. */
function problemsOf(parts: Record<string, unknown>): readonly QueryProblem[] {
  const result = check(parts);
  return result.ok ? [] : result.problems;
}
const pathsOf = (parts: Record<string, unknown>): string[] => problemsOf(parts).map((one) => one.path);

const PARTS_JOIN = { table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] };
const COST = { as: "cost", value: { op: "multiply", args: [{ column: "o.count" }, { column: "p.price" }] } };

describe("the form of a query document", () => {
  it("takes the smallest document, and gives each column of the table but the row id", () => {
    expect(check({})).toMatchObject({
      ok: true,
      columns: [{ name: "o.part", type: "text" }, { name: "o.count", type: "number" }, { name: "o.day", type: "date" }, { name: "o.paid", type: "yes-no" }, { name: "o.page", type: "link" }],
    });
  });

  it("takes a document with each part, and gives the types of its columns", () => {
    const result = check({
      joins: [PARTS_JOIN],
      compute: [COST],
      where: { "o.day": { $gte: "2026-12-01", $not: { $in: ["2026-12-24", null] } }, $or: [{ "o.paid": true }, { cost: { $gt: 10 } }, { "o.page": { $exists: false } }] },
      group: {
        by: ["o.part"],
        totals: [{ as: "spent", fn: "sum", column: "cost" }, { as: "orders", fn: "count" }, { as: "last", fn: "max", column: "o.day" }],
        compute: [{ as: "each", value: { op: "divide", args: [{ column: "spent" }, { column: "orders" }] } }],
        having: { spent: { $gte: 100 } },
      },
      order: [{ column: "each", direction: "desc" }, { column: "o.part" }],
      limit: 10,
      select: [{ column: "o.part", as: "part" }, { column: "last" }, { column: "each" }],
    });
    expect(result).toMatchObject({ ok: true, columns: [{ name: "part", type: "text" }, { name: "last", type: "date" }, { name: "each", type: "number" }] });
  });

  it("[QUERY.CHECK] names the place of each problem of the form", () => {
    const result = parseQuery({ format: "query/2", from: {}, limit: 0, extra: 1, order: [{ column: "o.part", direction: "up" }], group: { totals: [{ as: "x", fn: "mode" }] } });
    expect(result.ok ? [] : result.problems.map((one) => one.path).toSorted()).toEqual(["/extra", "/format", "/from/table", "/group/totals/0/fn", "/limit", "/order/0/direction"]);
  });

  it.each([undefined, null, 3, "query/1", []])("refuses %j, which is not a document", (value) => {
    expect(parseQuery(value)).toMatchObject({ ok: false, problems: [{ path: "" }] });
  });

  it("refuses a document with too many levels, and does not overflow the stack", () => {
    let value: unknown = { column: "o.count" };
    for (let i = 0; i < 100_000; i++) value = { op: "add", args: [value, { value: 1 }] };
    expect(problemsOf({ compute: [{ as: "deep", value }] })).toEqual([{ path: "", problem: expect.stringContaining("levels") }]);
  });

  it("gives the tables of a document, each one time", () => {
    const parsed = parseQuery({ format: QUERY_FORMAT, from: { table: "orders" }, joins: [PARTS_JOIN, { ...PARTS_JOIN, as: "q" }] });
    expect(parsed.ok && tablesOfQuery(parsed.query)).toEqual(["orders", "parts"]);
  });
});

describe("the tables and columns of a query document", () => {
  it("names an unknown table, and gives no second problem for its columns", () => {
    const joins = [{ table: "ghosts", as: "g", on: [{ left: "o.part", right: "g.name" }] }];
    expect(problemsOf({ joins, where: { "g.name": "x" }, order: [{ column: "g.age" }] })).toEqual([{ path: "/joins/0/table", problem: 'there is no table "ghosts".' }]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["a filter", { where: { "o.color": "red" } }, "/where/o.color"],
    ["a filter in a list", { where: { $or: [{ "o.part": "a" }, { "o.color": "red" }] } }, "/where/$or/1/o.color"],
    ["a computed column", { compute: [{ as: "x", value: { op: "add", args: [{ column: "o.count" }, { column: "o.color" }] } }] }, "/compute/0/value/args/1/column"],
    ["a computed column that comes later", { compute: [{ as: "x", value: { column: "y" } }, { as: "y", value: { value: 1 } }] }, "/compute/0/value/column"],
    ["a group", { group: { by: ["o.color"] } }, "/group/by/0"],
    ["a total", { group: { totals: [{ as: "n", fn: "sum", column: "o.color" }] } }, "/group/totals/0/column"],
    ["having, for a column that is not in the group", { group: { by: ["o.part"], having: { "o.count": 1 } } }, "/group/having/o.count"],
    ["order, for a column that is not in the group", { group: { by: ["o.part"] }, order: [{ column: "o.count" }] }, "/order/0/column"],
    ["select", { select: [{ column: "count" }] }, "/select/0/column"],
    ["the left side of a join", { joins: [{ ...PARTS_JOIN, on: [{ left: "p.name", right: "p.name" }] }] }, "/joins/0/on/0/left"],
    ["the right side of a join", { joins: [{ ...PARTS_JOIN, on: [{ left: "o.part", right: "o.part" }] }] }, "/joins/0/on/0/right"],
  ])("names an unknown column of %s", (_part, parts, path) => {
    expect(pathsOf(parts)).toEqual([path]);
  });

  it("does not take a field of a type that it does not know", () => {
    const tables = new Map<string, readonly QueryField[]>([["orders", [{ name: "part", type: "text" }, { name: "total", type: "formula" }]]]);
    const doc = { format: QUERY_FORMAT, from: { table: "orders", as: "o" } };
    expect(checkQuery(doc, tables, filters)).toMatchObject({ ok: true, columns: [{ name: "o.part", type: "text" }] });
    const result = checkQuery({ ...doc, where: { "o.total": 1 } }, tables, filters);
    expect(result.ok ? [] : result.problems.map((one) => one.path)).toEqual(["/where/o.total"]);
  });

  it("refuses a name that the query has, with no regard to its case", () => {
    expect(pathsOf({ joins: [{ ...PARTS_JOIN, as: "o", on: [{ left: "o.part", right: "o.name" }] }] })).toEqual(["/joins/0/as"]);
    expect(pathsOf({ compute: [{ as: "x", value: { value: 1 } }, { as: "X", value: { value: 2 } }] })).toEqual(["/compute/1/as"]);
    expect(pathsOf({ compute: [{ as: "n", value: { value: 1 } }], group: { totals: [{ as: "n", fn: "count" }] } })).toEqual(["/group/totals/0/as"]);
    expect(pathsOf({ select: [{ column: "o.part", as: "x" }, { column: "o.day", as: "X" }] })).toEqual(["/select/1"]);
  });
});

describe("the types of a query document", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["a text for a number", { "o.count": "3" }, "/where/o.count"],
    ["a day that does not exist", { "o.day": { $gte: "2026-02-30" } }, "/where/o.day/$gte"],
    ["a time for a date", { "o.day": "2026-12-01T10:00:00Z" }, "/where/o.day"],
    ["a number for yes-no", { "o.paid": { $ne: 1 } }, "/where/o.paid/$ne"],
    ["null in a comparison", { "o.count": { $gt: null } }, "/where/o.count/$gt"],
    ["one wrong value of a list", { "o.count": { $in: [1, "2"] } }, "/where/o.count/$in/1"],
    ["a value that is not a list", { "o.count": { $nin: 1 } }, "/where/o.count/$nin"],
    ["a wrong value in $not", { "o.count": { $not: { $lt: "x" } } }, "/where/o.count/$not/$lt"],
    ["$exists with a text", { "o.count": { $exists: "yes" } }, "/where/o.count/$exists"],
    ["an operator that a query does not have", { "o.part": { $regex: "a" } }, "/where/o.part/$regex"],
    ["a condition with no operator", { "o.part": {} }, "/where/o.part"],
    ["an empty list of filters", { $and: [] }, "/where/$and"],
  ])("refuses a filter with %s", (_fault, where, path) => {
    expect(pathsOf({ where })).toEqual([path]);
    // The filter of the groups has the same checks.
    const having = pathsOf({ group: { by: ["o.part", "o.count", "o.day", "o.paid"], having: where } });
    expect(having).toEqual([path.replace("/where", "/group/having")]);
  });

  it.each<[QueryColumnType, unknown, boolean]>([
    ["text", "a", true], ["text", 1, false], ["link", "x", true], ["ref", "x", true], ["ref", null, false],
    ["number", 3, true], ["number", "3", false], ["number", Number.NaN, false], ["number", Number.POSITIVE_INFINITY, false],
    ["yes-no", false, true], ["yes-no", 0, false], ["yes-no", "true", false],
    ["date", "2026-12-01", true], ["date", "2026-02-30", false], ["date", "2026-12-01T10:00:00Z", false], ["date", 20261201, false],
  ])("tells if %s accepts %j with isCellOf: %s", (type, value, accepted) => {
    expect(isCellOf(type, value)).toBe(accepted);
  });

  it("keeps the limits of the filter language", () => {
    expect(problemsOf({ where: { $or: Array.from({ length: 100 }, (_, i) => ({ "o.count": i })) } })).toMatchObject([{ path: "/where" }]);
  });

  it.each<[string, string | undefined, boolean]>([
    ["sum", "o.count", true], ["sum", "o.part", false], ["sum", "o.day", false], ["sum", undefined, false],
    ["mean", "o.count", true], ["mean", "o.paid", false],
    ["min", "o.day", true], ["min", "o.part", true], ["min", "o.paid", false], ["min", "o.page", false],
    ["max", "o.count", true], ["max", undefined, false],
    ["count", undefined, true], ["count", "o.paid", true],
  ])("the total %s of %s is good: %s", (fn, column, good) => {
    expect(pathsOf({ group: { totals: [{ as: "total", fn, ...(column === undefined ? {} : { column }) }] } })).toEqual(good ? [] : ["/group/totals/0/column"]);
  });

  it("refuses a join of two types", () => {
    expect(pathsOf({ joins: [{ ...PARTS_JOIN, on: [{ left: "o.count", right: "p.name" }] }] })).toEqual(["/joins/0/on/0"]);
  });

  it.each<[string, unknown, string]>([
    ["a text in a sum", { op: "add", args: [{ column: "o.part" }, { value: 1 }] }, "/args/0"],
    ["a number in concat", { op: "concat", args: [{ column: "o.part" }, { value: 1 }] }, "/args/1"],
    ["no form", {}, ""],
    ["two forms", { column: "o.part", value: 1 }, ""],
    ["args with no operation", { column: "o.part", args: [{ value: 1 }, { value: 2 }] }, ""],
    ["an operation with no args", { op: "add" }, "/args"],
    ["a bucket of a text", { op: "bucket", args: [{ column: "o.part" }, { value: 10 }] }, "/args/0"],
    ["a bucket of a date", { op: "bucket", args: [{ column: "o.day" }, { value: 10 }] }, "/args/0"],
    ["a bucket with a width of 0", { op: "bucket", args: [{ column: "o.count" }, { value: 0 }] }, "/args/1"],
    ["a bucket with a width below 0", { op: "bucket", args: [{ column: "o.count" }, { value: -10 }] }, "/args/1"],
    ["a bucket with a text as its width", { op: "bucket", args: [{ column: "o.count" }, { value: "10" }] }, "/args/1"],
    ["a bucket with a column as its width", { op: "bucket", args: [{ column: "o.count" }, { column: "o.count" }] }, "/args/1"],
    ["a bucket with three values", { op: "bucket", args: [{ column: "o.count" }, { value: 10 }, { value: 10 }] }, "/args"],
  ])("refuses an expression with %s", (_fault, value, path) => {
    expect(pathsOf({ compute: [{ as: "x", value }] })).toEqual([`/compute/0/value${path}`]);
  });

  it("[QUERY.BUCKET] accepts a bucket of a number with a width above 0, and its column is a number", () => {
    const compute = [{ as: "start", value: { op: "bucket", args: [{ column: "o.count" }, { value: 0.5 }] } }, { as: "next", value: { op: "add", args: [{ column: "start" }, { value: 0.5 }] } }];
    expect(pathsOf({ compute })).toEqual([]);
  });

  it("needs by or totals in a group", () => {
    expect(pathsOf({ group: {} })).toEqual(["/group"]);
  });
});
