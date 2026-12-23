// The SQL form of query/1: the document of a text, the text of a document, and the place of each problem.
// The property tests of the round trip are in query-text-properties.test.ts.
import { describe, expect, it } from "vitest";
import { checkQuery, MAX_QUERY_TEXT, parseSql, printSql, problemsInText, QUERY_FORMAT, type QueryDocument, type QueryTextProblem } from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

/** This function gives the parts of the document of a text, with no format. */
function partsOf(text: string): Omit<QueryDocument, "format"> {
  const parsed = parseSql(text);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  const { format, ...parts } = parsed.query;
  expect(format).toBe(QUERY_FORMAT);
  return parts;
}

/** This function gives the one problem of a text, and the words at its place. */
function problemOf(text: string): QueryTextProblem & { readonly words: string } {
  const parsed = parseSql(text);
  if (parsed.ok) throw new Error(`no problem: ${JSON.stringify(parsed.query)}`);
  expect(parsed.problems).toHaveLength(1);
  const [problem] = parsed.problems;
  return { ...problem!, words: text.slice(problem!.place.start, problem!.place.end) };
}

const from = { table: "orders" };
/** This function gives the filter of a condition on the table orders. */
const where = (condition: string): unknown => partsOf(`SELECT * FROM orders WHERE ${condition}`).where;

const FULL = `SELECT o.part, SUM(o.count * p.price) AS spent, COUNT(*) AS orders
FROM orders AS o
LEFT JOIN parts AS p ON o.part = p.name AND o.day = p.day
WHERE o.day >= '2026-12-01' AND o.count * p.price > 10
GROUP BY o.part
HAVING SUM(o.count * p.price) >= 100
ORDER BY spent DESC, o.part
LIMIT 10`;

/** This function gives the document of the full query. `cost` is the name of its computed column, which is not in the result. */
const fullParts = (cost: string): Omit<QueryDocument, "format"> => ({
  from: { table: "orders", as: "o" },
  joins: [{ table: "parts", as: "p", kind: "left", on: [{ left: "o.part", right: "p.name" }, { left: "o.day", right: "p.day" }] }],
  compute: [{ as: cost, value: { op: "multiply", args: [{ column: "o.count" }, { column: "p.price" }] } }],
  where: { "o.day": { $gte: "2026-12-01" }, [cost]: { $gt: 10 } },
  group: { by: ["o.part"], totals: [{ as: "spent", fn: "sum", column: cost }, { as: "orders", fn: "count" }], having: { spent: { $gte: 100 } } },
  order: [{ column: "spent", direction: "desc" }, { column: "o.part" }],
  limit: 10,
});

describe("a full query", () => {
  it("[QUERY.TEXT-ROUND] becomes a document, and the document becomes the same text", () => {
    expect(partsOf(FULL)).toEqual(fullParts("value"));
    expect(printSql({ format: QUERY_FORMAT, ...fullParts("value") })).toBe(FULL);
  });

  it("repeats the value of a computed column that is not in the result, because standard SQL has no name for it", () => {
    expect(printSql({ format: QUERY_FORMAT, ...fullParts("cost") })).toBe(FULL);
  });

  it("has small or large letters, comments and a semicolon", () => {
    expect(partsOf("select * -- all\nfrom Orders /* the table */ limit 5 ;")).toEqual({ from, limit: 5 });
  });

  it("has a part in the document only when the text has it", () => {
    expect(partsOf("SELECT * FROM orders")).toEqual({ from });
    expect(printSql({ format: QUERY_FORMAT, from })).toBe("SELECT *\nFROM orders");
  });
});

describe("the names", () => {
  it("finds the table of a column in a query with one table, and keeps the short name of the result", () => {
    expect(partsOf("SELECT part, orders.day, count AS n, _id FROM orders")).toEqual({ from, select: [{ column: "orders.part", as: "part" }, { column: "orders.day" }, { column: "orders.count", as: "n" }, { column: "orders._id" }] });
  });

  it("gives a name to a value in HAVING, ORDER BY and WHERE, and uses a total that the query has", () => {
    expect(partsOf("SELECT part, SUM(cost) AS spent FROM orders WHERE cost * 2 > 10 GROUP BY part HAVING SUM(cost) > 5 AND COUNT(*) > 1 ORDER BY AVG(cost + 1)")).toEqual({
      from,
      compute: [{ as: "value", value: { op: "multiply", args: [{ column: "orders.cost" }, { value: 2 }] } }, { as: "value_2", value: { op: "add", args: [{ column: "orders.cost" }, { value: 1 }] } }],
      where: { value: { $gt: 10 } },
      group: { by: ["orders.part"], totals: [{ as: "spent", fn: "sum", column: "orders.cost" }, { as: "count", fn: "count" }, { as: "mean_value_2", fn: "mean", column: "value_2" }], having: { spent: { $gt: 5 }, count: { $gt: 1 } } },
      order: [{ column: "mean_value_2" }],
      select: [{ column: "orders.part", as: "part" }, { column: "spent" }],
    });
  });

  it("groups by a value or a new name of SELECT", () => {
    const compute = [{ as: "label", value: { op: "concat", args: [{ column: "orders.part" }, { value: "-" }, { column: "orders.day" }] } }];
    const document = { from, compute, group: { by: ["label"], totals: [{ as: "n", fn: "count" }] } };
    expect(partsOf("SELECT part || '-' || day AS label, COUNT(*) AS n FROM orders GROUP BY label")).toEqual(document);
    expect(partsOf("SELECT part || '-' || day AS label, COUNT(*) AS n FROM orders GROUP BY part || '-' || day")).toEqual(document);
    expect(partsOf("SELECT part AS p, COUNT(*) AS n FROM orders GROUP BY p ORDER BY p")).toMatchObject({ group: { by: ["orders.part"] }, order: [{ column: "orders.part" }], select: [{ column: "orders.part", as: "p" }, { column: "n" }] });
  });

  it("reads the column of the table in a value with the name of that column", () => {
    expect(partsOf("SELECT count + 1 AS count FROM orders")).toEqual({ from, compute: [{ as: "count", value: { op: "add", args: [{ column: "orders.count" }, { value: 1 }] } }], select: [{ column: "count" }] });
  });

  it("gives a total of a column with other characters a good name", () => {
    expect(partsOf('SELECT part FROM orders GROUP BY part HAVING SUM("$tag") > 1 AND MAX("net-cost") > 1')).toMatchObject({
      group: { totals: [{ as: "sum_tag", fn: "sum", column: "orders.$tag" }, { as: "max_net_cost", fn: "max", column: "orders.net-cost" }] },
    });
  });

  it("does not read a name of SELECT in WHERE, as in standard SQL", () => {
    expect(partsOf("SELECT count * 2 AS part FROM orders WHERE part = 'bolt'").where).toEqual({ "orders.part": "bolt" });
  });

  it("puts the column of the new table at the right side of a join", () => {
    expect(partsOf("SELECT * FROM orders o JOIN parts p ON p.name = o.part").joins).toEqual([{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }]);
  });

  it("puts quotes around a name that is a word of SQL or has another sign", () => {
    const query: QueryDocument = { format: QUERY_FORMAT, from: { table: "my-orders" }, order: [{ column: "my-orders.order" }], select: [{ column: "my-orders.order", as: "select" }] };
    const text = 'SELECT "my-orders"."order" AS "select"\nFROM "my-orders"\nORDER BY "my-orders"."order"';
    expect(printSql(query)).toBe(text);
    expect(parseSql(text)).toMatchObject({ ok: true, query });
  });
});

describe("a computed column in standard SQL", () => {
  const print = (parts: Omit<QueryDocument, "format">): string => printSql({ format: QUERY_FORMAT, ...parts });
  const column = (name: string) => ({ column: name });
  const double = { as: "double", value: { op: "multiply", args: [column("orders.count"), { value: 2 }] } } as const;
  const more = { as: "more", value: { op: "add", args: [column("double"), { value: 1 }] } } as const;

  it("is in SELECT with its name, and each other part repeats its value", () => {
    const parts = { from, compute: [double, more], where: { double: { $gt: 4 }, more: { $lt: 9 } }, order: [column("more")] };
    const text = `SELECT *, orders.count * 2 AS double, orders.count * 2 + 1 AS more
FROM orders
WHERE orders.count * 2 > 4 AND orders.count * 2 + 1 < 9
ORDER BY orders.count * 2 + 1`;
    expect(print(parts)).toBe(text);
    // The parser finds the repeated values, so the document is the same one.
    expect(partsOf(text)).toEqual(parts);
  });

  it("is a value of the groups when it reads a total", () => {
    const parts: Omit<QueryDocument, "format"> = {
      from,
      compute: [double],
      group: {
        by: ["double"],
        totals: [{ as: "spent", fn: "sum", column: "orders.cost" }, { as: "n", fn: "count" }],
        compute: [{ as: "each", value: { op: "divide", args: [column("spent"), column("n")] } }, { as: "label", value: { op: "add", args: [column("each"), column("double")] } }],
        having: { each: { $gt: 2 }, double: { $gt: 1 } },
      },
      order: [{ column: "label", direction: "desc" }],
    };
    const text = `SELECT orders.count * 2 AS double, SUM(orders.cost) AS spent, COUNT(*) AS n, SUM(orders.cost) * 1.0 / COUNT(*) AS each, SUM(orders.cost) * 1.0 / COUNT(*) + orders.count * 2 AS label
FROM orders
GROUP BY orders.count * 2
HAVING SUM(orders.cost) * 1.0 / COUNT(*) > 2 AND orders.count * 2 > 1
ORDER BY label DESC`;
    expect(print(parts)).toBe(text);
    expect(partsOf(text)).toEqual(parts);
  });

  it("can have its value two times in SELECT, also when GROUP BY has the value", () => {
    const parts = { from, compute: [double], group: { by: ["double"], compute: [{ as: "again", value: column("double") }] }, order: [column("again")] };
    const text = "SELECT orders.count * 2 AS double, orders.count * 2 AS again\nFROM orders\nGROUP BY orders.count * 2\nORDER BY again";
    expect(print(parts)).toBe(text);
    expect(partsOf(text)).toEqual(parts);
    expect(partsOf("SELECT x * 2 AS a, x * 2 AS b FROM orders GROUP BY b").group).toEqual({ by: ["b"], compute: [{ as: "a", value: column("b") }] });
  });

  it("goes when no part reads it and the result does not have it", () => {
    expect(print({ from, compute: [double], select: [column("orders.part")] })).toBe("SELECT orders.part\nFROM orders");
  });

  it("keeps the fraction of a division, as query/1 does", () => {
    const compute = [
      { as: "a", value: { op: "divide", args: [{ value: 1 }, { value: 2 }] } },
      { as: "b", value: { op: "divide", args: [column("orders.x"), column("orders.y"), { value: 3 }] } },
      { as: "c", value: { op: "divide", args: [{ op: "multiply", args: [column("orders.x"), { value: 1 }] }, column("orders.y")] } },
      { as: "d", value: { op: "divide", args: [{ value: 0.5 }, column("orders.y")] } },
    ] as const;
    const text = "SELECT *, 1.0 / 2 AS a, orders.x * 1.0 / orders.y / 3 AS b, orders.x * 1 * 1.0 / orders.y AS c, 0.5 / orders.y AS d\nFROM orders";
    expect(print({ from, compute })).toBe(text);
    expect(partsOf(text)).toEqual({ from, compute });
    expect(partsOf("SELECT *, x / y / 3 AS b FROM orders").compute).toEqual([compute[1]]);
  });

  it("[QUERY.BUCKET] writes a bucket with FLOOR, and reads it back in each place", () => {
    const start = { op: "bucket", args: [column("orders.x"), { value: 10 }] } as const;
    const compute = [
      { as: "a", value: start },
      { as: "b", value: { op: "multiply", args: [column("a"), { value: 10 }] } },
      { as: "c", value: { op: "divide", args: [{ value: 5 }, column("a")] } },
      { as: "d", value: { op: "bucket", args: [{ op: "divide", args: [column("orders.y"), { value: 3 }] }, { value: 0.5 }] } },
    ] as const;
    const text = "SELECT *, FLOOR(orders.x * 1.0 / 10) * 10 AS a, FLOOR(orders.x * 1.0 / 10) * 10 * 10 AS b, 5.0 / (FLOOR(orders.x * 1.0 / 10) * 10) AS c, FLOOR((orders.y * 1.0 / 3) / 0.5) * 0.5 AS d\nFROM orders";
    expect(print({ from, compute })).toBe(text);
    expect(partsOf(text)).toEqual({ from, compute });
    expect(partsOf("SELECT *, floor(x / 10) * 10 AS a FROM orders").compute).toEqual([compute[0]]);
    expect(partsOf("SELECT *, FLOOR(y / 3 / 0.5) * 0.5 AS d FROM orders").compute).toEqual([compute[3]]);
  });

  it("[QUERY.BUCKET] counts by day with GROUP BY", () => {
    const parts = { from, compute: [{ as: "day", value: { op: "bucket", args: [column("orders.at"), { value: 86_400_000 }] } }], group: { by: ["day"], totals: [{ as: "n", fn: "count" }] } } as const;
    const text = "SELECT FLOOR(orders.at * 1.0 / 86400000) * 86400000 AS day, COUNT(*) AS n\nFROM orders\nGROUP BY FLOOR(orders.at * 1.0 / 86400000) * 86400000";
    expect(print(parts)).toBe(text);
    expect(partsOf(text)).toEqual(parts);
    expect(partsOf("SELECT FLOOR(at / 86400000) * 86400000 AS day, COUNT(*) AS n FROM orders GROUP BY day")).toEqual(parts);
  });

  it.each(["FLOOR(x)", "FLOOR(x / 10)", "FLOOR(x / 10) * 20", "FLOOR(x) * 10", "FLOOR(x / y) * y", "FLOOR(x / 10) + 10", "2 * FLOOR(x / 10) * 10", "5 / FLOOR(x / 10) * 10"])("[QUERY.BUCKET] refuses another use of FLOOR: %s", (value) => {
    const parsed = parseSql(`SELECT ${value} AS a FROM orders`);
    expect(parsed).toMatchObject({ ok: false, problems: [{ kind: "unsupported", part: "FLOOR in another form than a bucket" }] });
    // The place is the call of FLOOR, and the problem tells the good form.
    if (!parsed.ok) expect([value.slice(parsed.problems[0]!.place.start - "SELECT ".length).startsWith("FLOOR("), parsed.problems[0]!.problem]).toEqual([true, expect.stringContaining("FLOOR(x / 10) * 10")]);
  });

  it("orders by the value when its name is also the name of another column of the result", () => {
    const parts = { from, compute: [{ ...double, as: "part" }], order: [column("part")], select: [column("orders.part"), column("part")] };
    const text = "SELECT orders.part, orders.count * 2 AS part\nFROM orders\nORDER BY orders.count * 2";
    expect(print(parts)).toBe(text);
    expect(partsOf(text)).toEqual(parts);
  });

  it("is not in GROUP BY or ORDER BY when it is a fixed value, because a number there is the place of a column", () => {
    const compute = [{ as: "one", value: { value: 1 } }];
    const group = { by: ["orders.part", "one"], totals: [{ as: "n", fn: "count" as const }] };
    expect(print({ from, compute, group, order: [column("one"), column("n")] })).toBe("SELECT orders.part, 1 AS one, COUNT(*) AS n\nFROM orders\nGROUP BY orders.part\nORDER BY n");
    expect(print({ from, compute, group: { ...group, by: ["one"] } })).toBe("SELECT 1 AS one, COUNT(*) AS n\nFROM orders\nGROUP BY 1 + 0");
  });

  it("has a total in its text when the one group has no total in the result", () => {
    const group = { totals: [{ as: "n", fn: "count" as const }], compute: [{ as: "one", value: { value: 1 } }] };
    expect(print({ from, group, select: [column("one")] })).toBe("SELECT 1 AS one\nFROM orders\nHAVING COUNT(*) >= 0");
    // The text of an empty list has no total.
    expect(print({ from, group: { ...group, having: { n: { $nin: [] } } }, select: [column("one")] })).toBe("SELECT 1 AS one\nFROM orders\nHAVING TRUE AND COUNT(*) >= 0");
    expect(partsOf("SELECT 1 AS one FROM orders HAVING 2 > 1").group?.totals).toEqual([{ as: "count", fn: "count" }]);
  });

  it("is one column when its value is also a part of a longer value, in each order of SELECT", () => {
    const text = `SELECT (orders.count * 2 + 1) / 3 AS long, orders.count * 2 + 1 AS short, (orders.count * 2 + 1) / 3 - COUNT(*) AS rest
FROM orders
GROUP BY (orders.count * 2 + 1) / 3, orders.count * 2 + 1`;
    expect(partsOf(text).group?.compute).toEqual([{ as: "rest", value: { op: "subtract", args: [column("long"), column("count")] } }]);
  });

  it("is an error when the text is too long for a parser", () => {
    // Each column reads the one before it two times, so each text is two times longer than the one before it.
    const compute = Array.from({ length: 40 }, (_, i) => ({ as: `c${i}`, value: { op: "add" as const, args: [column(i === 0 ? "orders.x" : `c${i - 1}`), column(i === 0 ? "orders.y" : `c${i - 1}`)] } }));
    expect(() => print({ from, compute })).toThrow(new RegExp(`more than ${MAX_QUERY_TEXT} characters`));
    expect(partsOf(print({ from, compute: compute.slice(0, 8) }))).toEqual({ from, compute: compute.slice(0, 8) });
  });
});

describe("the conditions", () => {
  it.each([
    ["part = 'it''s'", { "orders.part": "it's" }],
    ["3 < count", { "orders.count": { $gt: 3 } }],
    ["count BETWEEN 1 AND 5", { "orders.count": { $gte: 1, $lte: 5 } }],
    ["part IN ('a', 'b')", { "orders.part": { $in: ["a", "b"] } }],
    ["done", { "orders.done": true }],
    ["NOT done", { "orders.done": false }],
    ["count = -5", { "orders.count": -5 }],
    ["day = DATE '2026-12-01'", { "orders.day": "2026-12-01" }],
    ["count = 1 OR (count = 2 OR part = 'a')", { $or: [{ "orders.count": 1 }, { "orders.count": 2 }, { "orders.part": "a" }] }],
    ["1 = 1 AND part = 'a'", { value: 1, "orders.part": "a" }],
    ["count > 1 AND count > 2", { $and: [{ "orders.count": { $gt: 1 } }, { "orders.count": { $gt: 2 } }] }],
  ])("reads %s", (text, filter) => {
    expect(where(text)).toEqual(filter);
  });

  // In SQL, a comparison with no value is not true, and NOT does not make it true.
  it.each([
    ["part <> 'a'", { "orders.part": { $ne: "a", $exists: true } }],
    ["NOT part = 'a'", { "orders.part": { $ne: "a", $exists: true } }],
    ["part IS DISTINCT FROM 'a'", { "orders.part": { $ne: "a" } }],
    ["part IS NOT DISTINCT FROM 'a'", { "orders.part": "a" }],
    ["part NOT IN ('a')", { "orders.part": { $nin: ["a"], $exists: true } }],
    ["(part IN ('a')) IS NOT TRUE", { "orders.part": { $nin: ["a"] } }],
    ["NOT (count > 1 AND part = 'a')", { $or: [{ "orders.count": { $lte: 1 } }, { "orders.part": { $ne: "a", $exists: true } }] }],
    ["(count > 1) IS NOT TRUE", { "orders.count": { $not: { $gt: 1 } } }],
    ["(count > 1 OR part = 'a') IS NOT TRUE", { $nor: [{ "orders.count": { $gt: 1 } }, { "orders.part": "a" }] }],
    ["part IS NULL", { "orders.part": { $exists: false } }],
    ["part IS NOT NULL", { "orders.part": { $exists: true } }],
  ])("keeps the meaning of SQL for a cell with no value in %s", (text, filter) => {
    expect(where(text)).toEqual(filter);
  });
});

describe("the values", () => {
  it("calculates * before +, and keeps a row of one operation as one operation", () => {
    const text = "SELECT *, a - b - c * 2 AS x, a - (b - c) AS y, (a + b) * c AS z\nFROM orders";
    const column = (name: string) => ({ column: `orders.${name}` });
    const compute = [
      { as: "x", value: { op: "subtract", args: [column("a"), column("b"), { op: "multiply", args: [column("c"), { value: 2 }] }] } },
      { as: "y", value: { op: "subtract", args: [column("a"), { op: "subtract", args: [column("b"), column("c")] }] } },
      { as: "z", value: { op: "multiply", args: [{ op: "add", args: [column("a"), column("b")] }, column("c")] } },
    ];
    expect(partsOf(text)).toEqual({ from, compute });
    expect(printSql({ format: QUERY_FORMAT, from, compute } as QueryDocument)).toBe("SELECT *, orders.a - orders.b - orders.c * 2 AS x, orders.a - (orders.b - orders.c) AS y, (orders.a + orders.b) * orders.c AS z\nFROM orders");
  });
});

describe("a fault of the text", () => {
  it.each([
    ["SELECT * FROM orders WHERE", "", "the text needs a column or a value here, not the end of the text."],
    ["SELECT part day, FROM orders", "FROM", "FROM is a word of SQL"],
    ["SELECT * FROM orders WHERE part = 'bolt", "'bolt", "the text has no end of this '"],
    ["SELECT * FROM orders LIMIT many", "many", "a whole number"],
    ["SELECT * FROM orders LIMIT 5 WHERE a = 1", "WHERE", "WHERE is not at its place"],
    ["SELECT * FROM orders WHERE part = NULL", "NULL", "Use IS NULL"],
    ["SELECT * FROM orders WHERE count + 1", "count + 1", "this is not a condition"],
    ["SELECT * FROM orders WHERE SUM(count) > 3", "SUM(count)", "Put the condition in HAVING"],
    ["SELECT * FROM orders o JOIN parts p ON o.part = p.name WHERE price > 3", "price", "for example o.price"],
    ["SELECT * FROM orders WHERE x.part = 'a'", "x", 'the query has no table "x"'],
    ["SELECT *, COUNT(*) AS n FROM orders", "*", "names its columns"],
    ["SELECT * FROM orders WHERE part = #", "#", "SQL has no use for"],
    ["SELECT * FROM orders /* all of it", "/* all of it", "the comment has no end"],
    ["SELECT 4 /* all */ / /* of it", "/* of it", "the comment has no end"],
    ['SELECT "" FROM orders', '""', "a name in quotes cannot be empty"],
    ["SELECT `` FROM orders", "``", "a name in quotes cannot be empty"],
    ['SELECT """ FROM orders', '""" FROM orders', 'the text has no end of this "'],
    ['SELECT "count"(part) AS n FROM orders', '"count"', "is a name and not a function"],
  ])("has its place: %s", (text, words, problem) => {
    const found = problemOf(text);
    expect(found).toMatchObject({ kind: "syntax", words });
    expect(found.problem).toContain(problem);
  });

  it("[QUERY.TEXT-PLACE] has the line and the column of its place", () => {
    expect(problemOf("SELECT *\nFROM orders\nWHERE count >> 3").place).toEqual({ start: 34, end: 35, line: 3, column: 14 });
  });

  it("is one problem for a text that is too long or too deep, and not a full stack", () => {
    expect(problemOf(`SELECT * FROM orders --${" ".repeat(MAX_QUERY_TEXT)}`).problem).toContain("Make it shorter");
    expect(problemOf(`SELECT * FROM orders WHERE ${"(".repeat(100_000)}`).problem).toContain("too many levels");
    expect(problemOf(`SELECT * FROM orders WHERE ${"NOT ".repeat(100_000)} a`).problem).toContain("too many levels");
    // A long row of one operator has no parentheses, but its tree is as deep as the row is long.
    for (const operator of ["+", "-", "||"]) {
      expect(problemOf(`SELECT *, ${Array(100_000).fill("a").join(operator)} AS x FROM orders`).problem).toContain("more than 500 items");
    }
    expect(problemOf(`SELECT * FROM orders WHERE a${" IS NULL".repeat(100_000)}`).problem).toContain("too many levels");
    expect(problemOf(`SELECT * FROM orders WHERE ${Array(100_000).fill("a=1").join(" OR ")}`).problem).toContain("more than 500 conditions");
  });

  // Each row of operators is short, and the parentheses are not deep. But each level of parentheses has the levels of its row below it.
  it.each([
    ["operators", `SELECT *, ${"(".repeat(250)}a${`${" - a".repeat(490)})`.repeat(250)} AS x FROM orders`],
    ["tests", `SELECT * FROM orders WHERE ${"(".repeat(250)}a${`${" IS NULL".repeat(250)})`.repeat(250)}`],
  ])("is one problem for parentheses that each have a long row of %s", (_, text) => {
    expect(text.length).toBeLessThan(MAX_QUERY_TEXT);
    const found = problemOf(text);
    expect(found).toMatchObject({ kind: "syntax" });
    expect(found.problem).toContain("too many levels");
  });

  it("is no problem for a row of operators that is long and has no parentheses", () => {
    const found = problemOf(`SELECT *, ${Array(490).fill("a").join(" - ")} AS x FROM orders`);
    expect(found).toMatchObject({ kind: "document" });
    expect(found.problem).toContain("more than 32 levels");
    expect(parseSql(`SELECT *, ${Array(90).fill("a").join(" - ")} AS x FROM orders`)).toMatchObject({ ok: true });
  });
});

describe("a part that query/1 does not have", () => {
  it.each([
    ["SELECT * FROM orders INTERSECT ALL SELECT * FROM parts", "INTERSECT ALL", "INTERSECT ALL"],
    ["SELECT * FROM orders UNION SELECT * FROM parts EXCEPT ALL SELECT * FROM parts", "EXCEPT ALL", "EXCEPT ALL"],
    ["SELECT * FROM orders LIMIT 5 OFFSET 5", "OFFSET", "OFFSET"],
    ["SELECT * FROM (SELECT * FROM orders)", "a subquery", "("],
    ["SELECT * FROM orders WHERE part IN (SELECT name FROM parts)", "a subquery", "SELECT"],
    ["WITH big AS (SELECT * FROM orders) SELECT * FROM big", "WITH", "WITH"],
    ["SELECT * FROM orders CROSS JOIN parts", "CROSS", "CROSS"],
    ["SELECT PERCENTILE_CONT(a) WITHIN GROUP (ORDER BY a) AS p FROM orders", "the function PERCENTILE_CONT", "PERCENTILE_CONT"],
    ["SELECT * FROM orders, parts", "a comma between tables", ","],
    ["SELECT * FROM orders WHERE part LIKE 'b%'", "LIKE", "LIKE"],
    ["SELECT *, UPPER(part) AS big FROM orders", "the function UPPER", "UPPER"],
    ["SELECT *, CASE WHEN a THEN 1 END AS b FROM orders", "CASE", "CASE"],
    ["SELECT SUM(a) OVER () AS b FROM orders", "OVER", "OVER"],
    ["SELECT COUNT(DISTINCT part) AS n FROM orders", "DISTINCT", "DISTINCT"],
    ["SELECT * FROM orders WHERE a = b", "a comparison of two columns", "a = b"],
    ["SELECT * FROM orders ORDER BY 1", "ORDER BY with the number of a column", "1"],
    ["SELECT * FROM orders o JOIN parts p ON o.a > p.a", "ON with another condition than equal columns", "o.a > p.a"],
    ["DELETE FROM orders", "DELETE", "DELETE"],
  ])("gives a typed problem with the name of the part: %s", (text, part, words) => {
    const found = problemOf(text);
    expect(found).toMatchObject({ kind: "unsupported", part, words });
    expect(found.problem).toContain(part);
  });

  it("tells that a text has single quotes when a name has double quotes", () => {
    expect(problemOf('SELECT * FROM orders WHERE part = "bolt"').problem).toContain("Write a text in single quotes");
  });
});

describe("a problem of the document", () => {
  const tables = new Map([["orders", [{ name: "part", type: "text" as const }, { name: "count", type: "number" as const }]]]);
  /** This function gives the words of the text at the place of each problem that the tables show. */
  const wordsOf = (text: string): string[] => {
    const parsed = parseSql(text);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const checked = checkQuery(parsed.query, tables, filters);
    return checked.ok ? [] : problemsInText(parsed.places, checked.problems).map(({ kind, place }) => `${kind}: ${text.slice(place.start, place.end)}`);
  };

  it.each([
    ["SELECT * FROM nuts", ["document: nuts"]],
    ["SELECT color FROM orders", ["document: color"]],
    ["SELECT * FROM orders WHERE count > 'many'", ["document: 'many'"]],
    ["SELECT * FROM orders WHERE count IN (1, 'two')", ["document: 'two'"]],
    ["SELECT part, SUM(size) AS n FROM orders GROUP BY part, color", ["document: color", "document: size"]],
    ["SELECT part FROM orders GROUP BY part HAVING count > 1", ["document: count"]],
    ["SELECT *, count || 'x' AS label FROM orders ORDER BY day", ["document: count", "document: day"]],
  ])("has the place of its part: %s", (text, words) => {
    expect(wordsOf(text)).toEqual(words);
  });

  it("has a place when the form of the document is bad", () => {
    expect(problemOf("SELECT * FROM orders LIMIT 0")).toMatchObject({ kind: "document", words: "0" });
    expect(problemOf("SELECT part AS _part FROM orders")).toMatchObject({ kind: "document", words: "_part" });
  });
});
