// The reference evaluator of a query over tables: the result of each part, the cells with no value, and the limits.
import { describe, expect, it } from "vitest";
import { evaluateQuery, QUERY_FORMAT, type QueryLimits, type QueryTableData } from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

const row = (id: string, values: Record<string, unknown>) => ({ id, values });
const TABLES = new Map<string, QueryTableData>([
  [
    "orders",
    {
      fields: [{ name: "part", type: "text" }, { name: "count", type: "number" }, { name: "day", type: "date" }],
      rows: [
        row("a", { part: "bolt", count: 4, day: "2026-12-01" }),
        row("b", { part: "nut", count: 10, day: "2026-12-02" }),
        row("c", { part: "bolt", count: 6 }),
        row("d", { count: 1, day: "2026-12-03" }),
        row("e", { part: "gear", count: "many", day: "2026-12-01" }),
      ],
    },
  ],
  ["parts", { fields: [{ name: "name", type: "text" }, { name: "price", type: "number" }], rows: [row("p1", { name: "bolt", price: 2 }), row("p2", { name: "nut", price: 0.5 }), row("p3", { price: 9 })] }],
  ["empty", { fields: [{ name: "count", type: "number" }], rows: [] }],
]);

const evaluate = (parts: Record<string, unknown>, limits?: QueryLimits) => evaluateQuery({ format: QUERY_FORMAT, from: { table: "orders", as: "o" }, ...parts }, TABLES, filters, limits);

/** This function gives the rows of a good query. Each row is the list of its cells. */
function rowsOf(parts: Record<string, unknown>): unknown[][] {
  const result = evaluate(parts);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.rows.map((one) => Object.values(one));
}

const ID = { select: [{ column: "o._id" }] };
const PARTS_JOIN = { table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] };

describe("the rows and cells", () => {
  it("gives each row in the order of the table, with null for a cell with no value or of a wrong type", () => {
    expect(rowsOf({})).toEqual([["bolt", 4, "2026-12-01"], ["nut", 10, "2026-12-02"], ["bolt", 6, null], [null, 1, "2026-12-03"], ["gear", null, "2026-12-01"]]);
  });

  it("gives a bad document its problems, and reads no row", () => {
    expect(evaluate({ where: { "o.color": 1 } }, { rows: 0 })).toMatchObject({ ok: false, problems: [{ path: "/where/o.color" }] });
  });

  it("does not change its input", () => {
    const before = structuredClone([...TABLES]);
    evaluate({ joins: [PARTS_JOIN], order: [{ column: "o.count" }] });
    expect([...TABLES]).toEqual(before);
  });
});

describe("the joins", () => {
  it("drops a row with no match in an inner join, and a cell with no value matches nothing", () => {
    expect(rowsOf({ joins: [PARTS_JOIN], select: [{ column: "o._id" }, { column: "p.price" }] })).toEqual([["a", 2], ["b", 0.5], ["c", 2]]);
  });

  it("keeps each row in a left join", () => {
    expect(rowsOf({ joins: [{ ...PARTS_JOIN, kind: "left" }], select: [{ column: "o._id" }, { column: "p.price" }, { column: "p._id" }] })).toEqual([["a", 2, "p1"], ["b", 0.5, "p2"], ["c", 2, "p1"], ["d", null, null], ["e", null, null]]);
  });

  it("joins a table with itself, and gives each match", () => {
    const joins = [{ table: "orders", as: "other", on: [{ left: "o.part", right: "other.part" }] }];
    expect(rowsOf({ joins, where: { "o.part": "bolt" }, select: [{ column: "o._id" }, { column: "other._id" }] })).toEqual([["a", "a"], ["a", "c"], ["c", "a"], ["c", "c"]]);
  });

  it("needs each pair of columns to agree", () => {
    const joins = [{ table: "orders", as: "other", on: [{ left: "o.part", right: "other.part" }, { left: "o.count", right: "other.count" }] }];
    expect(rowsOf({ joins, ...ID })).toEqual([["a"], ["b"], ["c"]]);
  });
});

describe("the filters and computed columns", () => {
  it.each<[string, unknown, string[]]>([
    ["a value", { "o.part": "bolt" }, ["a", "c"]],
    ["null, for no value", { "o.part": null }, ["d"]],
    ["$ne, which keeps no value", { "o.part": { $ne: "bolt" } }, ["b", "d", "e"]],
    ["a range, which drops no value", { "o.count": { $gte: 4, $lt: 10 } }, ["a", "c"]],
    ["$exists", { "o.day": { $exists: false } }, ["c"]],
    ["$or", { $or: [{ "o.count": 1 }, { "o._id": "b" }] }, ["b", "d"]],
    ["no condition", {}, ["a", "b", "c", "d", "e"]],
  ])("filters with %s", (_kind, where, ids) => {
    expect(rowsOf({ where, ...ID }).flat()).toEqual(ids);
  });

  it("calculates from left to right, and a column reads the columns before it", () => {
    const compute = [{ as: "less", value: { op: "subtract", args: [{ column: "o.count" }, { value: 1 }, { value: 2 }] } }, { as: "half", value: { op: "divide", args: [{ column: "less" }, { value: 2 }] } }];
    expect(rowsOf({ compute, where: { half: { $gt: 0 } }, select: [{ column: "less" }, { column: "half" }] })).toEqual([[1, 0.5], [7, 3.5], [3, 1.5]]);
  });

  it("gives no value for a missing value, a division by 0 and a number that is too large", () => {
    const compute = [
      { as: "zero", value: { op: "divide", args: [{ column: "o.count" }, { value: 0 }] } },
      { as: "large", value: { op: "multiply", args: [{ value: 1e308 }, { column: "o.count" }] } },
      { as: "label", value: { op: "concat", args: [{ column: "o.part" }, { value: "!" }] } },
    ];
    expect(rowsOf({ compute, where: { "o._id": { $in: ["a", "d"] } }, select: [{ column: "zero" }, { column: "large" }, { column: "label" }] })).toEqual([[null, null, "bolt!"], [null, 1e308, null]]);
  });
});

describe("the groups", () => {
  it("gives the totals of each group, in the order of its first row", () => {
    const group = {
      by: ["o.part"],
      totals: [{ as: "rows", fn: "count" }, { as: "days", fn: "count", column: "o.day" }, { as: "sum", fn: "sum", column: "o.count" }, { as: "min", fn: "min", column: "o.count" }, { as: "max", fn: "max", column: "o.day" }, { as: "mean", fn: "mean", column: "o.count" }],
    };
    expect(rowsOf({ group })).toEqual([
      ["bolt", 2, 1, 10, 4, "2026-12-01", 5],
      ["nut", 1, 1, 10, 10, "2026-12-02", 10],
      [null, 1, 1, 1, 1, "2026-12-03", 1],
      ["gear", 1, 1, null, null, "2026-12-01", null],
    ]);
  });

  it("filters the groups with having, and calculates with the totals", () => {
    const group = {
      by: ["o.part"],
      totals: [{ as: "sum", fn: "sum", column: "o.count" }, { as: "rows", fn: "count" }],
      compute: [{ as: "each", value: { op: "divide", args: [{ column: "sum" }, { column: "rows" }] } }],
      having: { each: { $gte: 5 } },
    };
    expect(rowsOf({ group, select: [{ column: "o.part" }, { column: "each" }] })).toEqual([["bolt", 5], ["nut", 10]]);
  });

  it("gives one group with no by, also for a table with no row", () => {
    const group = { totals: [{ as: "rows", fn: "count" }, { as: "sum", fn: "sum", column: "o.count" }] };
    expect(rowsOf({ group })).toEqual([[5, 21]]);
    expect(rowsOf({ from: { table: "empty", as: "o" }, group })).toEqual([[0, null]]);
    expect(rowsOf({ from: { table: "empty", as: "o" }, group: { by: ["o.count"] } })).toEqual([]);
  });
});

describe("the order and the limits", () => {
  it("puts no value first, keeps the order of equal rows, and then takes the limit", () => {
    expect(rowsOf({ order: [{ column: "o.part" }], ...ID }).flat()).toEqual(["d", "a", "c", "e", "b"]);
    expect(rowsOf({ order: [{ column: "o.part", direction: "desc" }, { column: "o.count", direction: "desc" }], limit: 4, ...ID }).flat()).toEqual(["b", "e", "c", "a"]);
  });

  it("stops at the limit on rows, also for the rows that a join makes", () => {
    expect(evaluate({}, { rows: 4 })).toEqual({ ok: false, stopped: "rows", problems: [{ path: "", problem: expect.stringContaining("more than 4 rows") }] });
    const joins = [{ table: "orders", as: "other", on: [{ left: "o.part", right: "other.part" }] }];
    expect(evaluate({ joins }, { rows: 6 })).toMatchObject({ ok: true });
    expect(evaluate({ joins }, { rows: 5 })).toMatchObject({ ok: false, stopped: "rows" });
  });

  it("stops when its time is at its end, at each step", () => {
    const parts = { joins: [PARTS_JOIN], compute: [{ as: "x", value: { value: 1 } }], where: { x: 1 }, group: { by: ["o.part"] }, order: [{ column: "o.part" }] };
    let calls = 0;
    expect(evaluate(parts, { expired: () => { calls += 1; return false; } })).toMatchObject({ ok: true });
    for (let last = 1; last <= calls; last++) {
      let count = 0;
      expect(evaluate(parts, { expired: () => ++count >= last }), `the call ${last}`).toMatchObject({ ok: false, stopped: "time" });
    }
  });
});
