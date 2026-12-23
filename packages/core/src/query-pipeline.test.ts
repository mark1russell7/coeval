// The pipeline form of query/1: the document of a text, the text of a document, and the place of each problem.
// The property tests of the round trip are in query-text-properties.test.ts.
import { describe, expect, it } from "vitest";
import { checkQuery, evaluateQuery, MAX_QUERY_TEXT, parsePipeline, parseSql, printPipeline, problemsInText, QUERY_FORMAT, type QueryDocument, type QueryTableData, type QueryTextProblem } from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

/** This function gives the parts of the document of a text, with no format. */
function partsOf(text: string): Omit<QueryDocument, "format"> {
  const parsed = parsePipeline(text);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  const { format, ...parts } = parsed.query;
  expect(format).toBe(QUERY_FORMAT);
  return parts;
}

/** This function gives the parts of the document of a list of stages over the table orders. */
const stages = (text: string): Omit<QueryDocument, "format"> => partsOf(`db.orders.aggregate([${text}])`);

/** This function gives the one problem of a text, and the words at its place. */
function problemOf(text: string): QueryTextProblem & { readonly words: string } {
  const parsed = parsePipeline(text);
  if (parsed.ok) throw new Error(`no problem: ${JSON.stringify(parsed.query)}`);
  expect(parsed.problems).toHaveLength(1);
  const [problem] = parsed.problems;
  return { ...problem!, words: text.slice(problem!.place.start, problem!.place.end) };
}

const from = { table: "orders" };

const FULL = `db.orders.aggregate([
  { $project: { _id: 0, o: "$$ROOT" } },
  { $lookup: { from: "parts", localField: "o.part", foreignField: "name", as: "p" } },
  { $unwind: { path: "$p", preserveNullAndEmptyArrays: true } },
  { $addFields: { cost: { $multiply: ["$o.count", "$p.price"] } } },
  { $match: { "o.day": { $gte: "2026-12-01" }, cost: { $gt: 10 } } },
  { $group: { _id: { part: "$o.part" }, spent: { $sum: "$cost" }, orders: { $sum: 1 }, days: { $sum: { $cond: [{ $gt: ["$o.day", null] }, 1, 0] } } } },
  { $addFields: { each: { $divide: ["$spent", "$orders"] } } },
  { $match: { spent: { $gte: 100 } } },
  { $sort: { spent: -1, "_id.part": 1 } },
  { $limit: 10 },
  { $project: { _id: 0, part: "$_id.part", spent: 1 } }
])`;

const FULL_PARTS: Omit<QueryDocument, "format"> = {
  from: { table: "orders", as: "o" },
  joins: [{ table: "parts", as: "p", kind: "left", on: [{ left: "o.part", right: "p.name" }] }],
  compute: [{ as: "cost", value: { op: "multiply", args: [{ column: "o.count" }, { column: "p.price" }] } }],
  where: { "o.day": { $gte: "2026-12-01" }, cost: { $gt: 10 } },
  group: {
    by: ["o.part"],
    totals: [{ as: "spent", fn: "sum", column: "cost" }, { as: "orders", fn: "count" }, { as: "days", fn: "count", column: "o.day" }],
    compute: [{ as: "each", value: { op: "divide", args: [{ column: "spent" }, { column: "orders" }] } }],
    having: { spent: { $gte: 100 } },
  },
  order: [{ column: "spent", direction: "desc" }, { column: "o.part" }],
  limit: 10,
  select: [{ column: "o.part", as: "part" }, { column: "spent" }],
};

describe("a full pipeline", () => {
  it("becomes a document, and the document becomes the same text", () => {
    expect(partsOf(FULL)).toEqual(FULL_PARTS);
    expect(printPipeline({ format: QUERY_FORMAT, ...FULL_PARTS })).toBe(FULL);
  });

  it("gives the result of the same query in SQL", () => {
    const sql = `SELECT o.part AS part, SUM(o.count * p.price) AS spent FROM orders AS o LEFT JOIN parts AS p ON o.part = p.name
      WHERE o.day >= '2026-12-01' AND o.count * p.price > 10 GROUP BY o.part HAVING spent >= 100 ORDER BY spent DESC, o.part LIMIT 10`;
    const row = (id: string, values: Record<string, unknown>) => ({ id, values });
    const tables = new Map<string, QueryTableData>([
      [
        "orders",
        {
          fields: [{ name: "part", type: "text" }, { name: "count", type: "number" }, { name: "day", type: "date" }],
          rows: [
            row("a", { part: "bolt", count: 40, day: "2026-12-01" }),
            row("b", { part: "nut", count: 900, day: "2026-12-02" }),
            row("c", { part: "bolt", count: 60, day: "2026-12-03" }),
            row("d", { part: "bolt", count: 600, day: "2026-11-30" }),
            row("e", { part: "gear", count: 5, day: "2026-12-01" }),
            row("f", { part: "lost", count: 700, day: "2026-12-01" }),
          ],
        },
      ],
      ["parts", { fields: [{ name: "name", type: "text" }, { name: "price", type: "number" }], rows: [row("p1", { name: "bolt", price: 2 }), row("p2", { name: "nut", price: 0.5 }), row("p3", { name: "gear", price: 4 })] }],
    ]);
    const results = [parseSql(sql), parsePipeline(FULL)].map((parsed) => {
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
      const result = evaluateQuery(parsed.query, tables, filters);
      return result.ok ? result.rows : result.problems;
    });
    expect(results[0]).toEqual([{ part: "nut", spent: 450 }, { part: "bolt", spent: 200 }]);
    expect(results[1]).toEqual(results[0]);
  });

  it("has the forms of JavaScript: quotes, comments, a comma at the end and the other names of a table", () => {
    const parts = { from, limit: 5 };
    expect(partsOf(`db.orders.aggregate([ // first\n { '$limit': 5, }, /* end */ ]);`)).toEqual(parts);
    expect(partsOf('db["orders"].aggregate([{ $limit: 5 }])')).toEqual(parts);
    expect(partsOf('db.getCollection("my-orders").aggregate([])')).toEqual({ from: { table: "my-orders" } });
    expect(printPipeline({ format: QUERY_FORMAT, from: { table: "my-orders" } })).toBe('db.getCollection("my-orders").aggregate([\n  { $project: { _id: 0, "my-orders": "$$ROOT" } }\n])');
    expect(stages(String.raw`{ $match: { part: "a\"é\n" } }`)).toEqual({ from, where: { "orders.part": 'a"é\n' } });
  });
});

describe("the stages", () => {
  it("reads a field with no table as a column of the first table", () => {
    expect(stages('{ $match: { part: "bolt" } }, { $sort: { count: -1 } }, { $project: { _id: 0, part: 1, n: "$count" } }')).toEqual({
      from,
      where: { "orders.part": "bolt" },
      order: [{ column: "orders.count", direction: "desc" }],
      select: [{ column: "orders.part", as: "part" }, { column: "orders.count", as: "n" }],
    });
  });

  it("gives the first table another name when a field has its name", () => {
    expect(stages('{ $group: { _id: "$part", orders: { $sum: 1 } } }')).toEqual({ from: { table: "orders", as: "t" }, group: { by: ["t.part"], totals: [{ as: "orders", fn: "count" }] } });
  });

  it("keeps the _id that $project does not remove, as MongoDB does", () => {
    expect(stages("{ $project: { part: 1 } }").select).toEqual([{ column: "orders._id" }, { column: "orders.part", as: "part" }]);
    expect(stages('{ $group: { _id: { part: "$part", day: "$day" }, n: { $sum: 1 } } }, { $project: { n: 1 } }').select).toEqual([{ column: "orders.part" }, { column: "orders.day" }, { column: "n" }]);
  });

  it("joins the filters of two $match stages, also one before a $lookup", () => {
    expect(stages('{ $match: { count: 1 } }, { $lookup: { from: "parts", localField: "part", foreignField: "name", as: "p" } }, { $unwind: "$p" }, { $match: { "p.price": 2 } }')).toEqual({
      from,
      joins: [{ table: "parts", as: "p", on: [{ left: "orders.part", right: "p.name" }] }],
      where: { $and: [{ "orders.count": 1 }, { "p.price": 2 }] },
    });
  });

  it("joins on two pairs of columns with let and $expr", () => {
    const text = `db.orders.aggregate([
  { $project: { _id: 0, orders: "$$ROOT" } },
  { $lookup: { from: "parts", let: { v1: "$orders.part", v2: "$orders.day" }, pipeline: [{ $match: { $expr: { $and: [{ $eq: ["$name", "$$v1"] }, { $eq: ["$day", "$$v2"] }] } } }], as: "p" } },
  { $unwind: "$p" }
])`;
    const parts = { from, joins: [{ table: "parts", as: "p", on: [{ left: "orders.part", right: "p.name" }, { left: "orders.day", right: "p.day" }] }] };
    expect(partsOf(text)).toEqual(parts);
    expect(printPipeline({ format: QUERY_FORMAT, ...parts })).toBe(text);
  });

  it("gives a name to a value in $group", () => {
    expect(stages('{ $group: { _id: { $concat: ["$part", "-"] }, spent: { $sum: { $multiply: ["$count", 2] } }, n: { $count: {} } } }, { $sort: { _id: 1 } }')).toEqual({
      from,
      compute: [{ as: "value", value: { op: "concat", args: [{ column: "orders.part" }, { value: "-" }] } }, { as: "value_2", value: { op: "multiply", args: [{ column: "orders.count" }, { value: 2 }] } }],
      group: { by: ["value"], totals: [{ as: "spent", fn: "sum", column: "value_2" }, { as: "n", fn: "count" }] },
      order: [{ column: "value" }],
    });
  });

  it("starts a new $addFields for a column that reads a new one, and writes a - b - c with two values in each $subtract", () => {
    const compute: QueryDocument["compute"] = [
      { as: "a", value: { op: "subtract", args: [{ column: "orders.count" }, { value: 1 }, { value: 2 }] } },
      { as: "b", value: { value: "$x" } },
      { as: "c", value: { op: "add", args: [{ column: "a" }, { value: 1 }] } },
    ];
    const text = printPipeline({ format: QUERY_FORMAT, from, compute });
    expect(text.split("\n").slice(2, -1)).toEqual(['  { $addFields: { a: { $subtract: [{ $subtract: ["$orders.count", 1] }, 2] }, b: { $literal: "$x" } } },', '  { $addFields: { c: { $add: ["$a", 1] } } }']);
    expect(partsOf(text)).toEqual({ from, compute });
  });

  it("[QUERY.BUCKET] writes a bucket with $floor, and reads it back", () => {
    const parts: Partial<QueryDocument> = {
      from,
      compute: [{ as: "day", value: { op: "bucket", args: [{ column: "orders.at" }, { value: 86_400_000 }] } }, { as: "part", value: { op: "bucket", args: [{ op: "divide", args: [{ column: "orders.at" }, { value: 3 }] }, { value: 0.5 }] } }],
      group: { by: ["day"], totals: [{ as: "n", fn: "count" }] },
    };
    const text = printPipeline({ format: QUERY_FORMAT, from, ...parts });
    expect(text).toContain('day: { $multiply: [{ $floor: { $divide: ["$orders.at", 86400000] } }, 86400000] }');
    expect(partsOf(text)).toEqual(parts);
    expect(partsOf(text.replaceAll(/\$floor: (\{ \$divide: \["\$orders.at", 86400000\] \})/g, "$floor: [$1]"))).toEqual(parts);
  });

  it.each(['{ $floor: "$count" }', '{ $multiply: [{ $floor: { $divide: ["$count", 10] } }, 20] }', '{ $multiply: [{ $floor: { $divide: ["$count", 10] } }, 10, 2] }', '{ $multiply: [{ $floor: "$count" }, 10] }'])("[QUERY.BUCKET] refuses another use of $floor: %s", (value) => {
    const found = problemOf(`db.orders.aggregate([{ $addFields: { a: ${value} } }])`);
    expect(found).toMatchObject({ kind: "unsupported", part: "$floor in another form than a bucket", words: "$floor" });
    expect(found.problem).toContain('{ $multiply: [{ $floor: { $divide: ["$x", 10] } }, 10] }');
  });

  it("gives two columns of the groups with one name two names in _id", () => {
    const group = { by: ["orders.part", "p.part", "orders._id"] };
    const query: QueryDocument = { format: QUERY_FORMAT, from, joins: [{ table: "parts", as: "p", on: [{ left: "orders.part", right: "p.part" }] }], group, order: [{ column: "p.part" }] };
    const text = printPipeline(query);
    expect(text).toContain('{ $group: { _id: { part: "$orders.part", p_part: "$p.part", id: "$orders._id" } } }');
    expect(parsePipeline(text)).toMatchObject({ ok: true, query });
  });

  it("keeps a column whose name starts with $ in a join on two pairs and in _id", () => {
    const joins = [{ table: "parts", as: "p", on: [{ left: "orders.part", right: "p.name" }, { left: "orders.$tag", right: "p.$tag" }] }];
    const query: QueryDocument = { format: QUERY_FORMAT, from, joins, group: { by: ["orders.$tag", "p.$tag"] }, select: [{ column: "p.$tag" }] };
    const text = printPipeline(query);
    expect(text).toContain('{ $eq: [{ $getField: { $literal: "$tag" } }, "$$v2"] }');
    expect(text).toContain('{ $group: { _id: { tag: "$orders.$tag", p_tag: "$p.$tag" } } }');
    expect(parsePipeline(text)).toMatchObject({ ok: true, query });
    expect(parsePipeline(text.replace('{ $literal: "$tag" }', '"$tag"'))).toMatchObject({ ok: true, query });
  });
});

describe("a fault of the text", () => {
  it.each([
    ["SELECT * FROM orders", "SELECT", "start the text with the table"],
    ["db.orders.aggregate([{ $limit: 5 }", "", "not the end of the text"],
    ["db.orders.aggregate([{ $limit 5 }])", "5", 'the value of "$limit"'],
    ['db.orders.aggregate([{ $match: { part: "bolt } }])', '"bolt } }])', "the text has no end of this"],
    ["db.orders.aggregate([{ $match: { part: bolt } }])", "bolt", "Write a text in quotes"],
    ["db.orders.aggregate([{ $match: { a: 1, a: 2 } }])", "a", "two times"],
    ['db.orders.aggregate([{ $limit: "5" }])', '"5"', "$limit needs a number"],
    ["db.orders.aggregate([{ limit: 5 }])", "limit", "The name of a stage starts with $"],
    ["db.orders.aggregate([{ $sort: { count: 2 } }])", "2", '$sort: "count" of $sort needs 1 or -1'],
    ["db.orders.aggregate([{ $group: { n: { $sum: 1 } } }])", "{ n: { $sum: 1 } }", "$group needs the field _id"],
    ['db.orders.aggregate([{ $group: { _id: "$part" } }, { $match: { count: 3 } }])', "count", '$match: the groups have no field "count"'],
    ['db.orders.aggregate([{ $addFields: { a: { $subtract: ["$count"] } } }])', '["$count"]', "$addFields: $subtract needs two values"],
  ])("has its place: %s", (text, words, problem) => {
    const found = problemOf(text);
    expect(found).toMatchObject({ kind: "syntax", words });
    expect(found.problem).toContain(problem);
  });

  it("has the line and the column of its place", () => {
    expect(problemOf("db.orders.aggregate([\n  { $sort: { count: 2 } }\n])").place).toEqual({ start: 42, end: 43, line: 2, column: 21 });
  });

  it("is one problem for a text that is too long or too deep, and not a full stack", () => {
    expect(problemOf(`db.orders.aggregate([])${" ".repeat(MAX_QUERY_TEXT)}`).problem).toContain("Make it shorter");
    expect(problemOf(`db.orders.aggregate(${"[".repeat(100_000)}`).problem).toContain("too many levels");
  });
});

describe("a part that query/1 does not have", () => {
  const JOIN = '{ $lookup: { from: "parts", localField: "part", foreignField: "name", as: "p" } }';
  it.each([
    ["{ $facet: {} }", "$facet", "$facet"],
    ["{ $skip: 5 }", "$skip", "$skip"],
    ["{ $limit: 5 }, { $match: { part: 1 } }", "$match after $limit", "$match"],
    ['{ $group: { _id: "$part" } }, { $group: { _id: null } }', "$group after $group", "$group"],
    ['{ $unwind: { path: "$part", includeArrayIndex: "i" } }', "includeArrayIndex of $unwind", "includeArrayIndex"],
    [JOIN, "$lookup with no $unwind after it", "$lookup"],
    ["{ $match: { part: /b/ } }", "a regular expression", "/"],
    ['{ $match: { part: { $regex: "b" } } }', "$regex", "$regex"],
    ['{ $match: { $expr: { $eq: ["$a", "$b"] } } }', "$expr", "$expr"],
    ['{ $match: { day: ISODate("2026-12-01") } }', "the function ISODate", "ISODate"],
    ['{ $match: { day: new Date("2026-12-01") } }', "the function Date", "new Date"],
    ['{ $addFields: { a: { $round: ["$count", 0] } } }', "$round", "$round"],
    ['{ $group: { _id: null, all: { $push: "$part" } } }', "$push", "$push"],
    ["{ $project: { part: 0 } }", "$project that removes a field", "part"],
    ["{ $addFields: { a: 1 } }, { $addFields: { a: 2 } }", 'a second value for the name "a"', "a"],
  ])("gives a typed problem with the name of the part: %s", (text, part, words) => {
    const found = problemOf(`db.orders.aggregate([${text}])`);
    expect(found).toMatchObject({ kind: "unsupported", part, words });
    expect(found.problem).toContain(part);
  });

  it("does not have another method than aggregate", () => {
    expect(problemOf("db.orders.find({})")).toMatchObject({ kind: "unsupported", part: "the method find", words: "find" });
  });
});

describe("a problem of the document", () => {
  const tables = new Map([["orders", [{ name: "part", type: "text" as const }, { name: "count", type: "number" as const }]]]);

  it.each([
    ["db.nuts.aggregate([])", ["nuts"]],
    ["db.orders.aggregate([{ $match: { color: 1 } }])", ["color"]],
    ['db.orders.aggregate([{ $match: { count: { $gt: "many" } } }])', ['"many"']],
    ['db.orders.aggregate([{ $match: { count: { $in: [1, "two"] } } }])', ['"two"']],
    ['db.orders.aggregate([{ $group: { _id: "$color", n: { $sum: "$size" } } }, { $sort: { n: 1 } }])', ['"$color"', '"$size"']],
    ['db.orders.aggregate([{ $project: { _id: 0, a: "$color" } }])', ['"$color"']],
  ])("has the place of its part: %s", (text, words) => {
    const parsed = parsePipeline(text);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const checked = checkQuery(parsed.query, tables, filters);
    expect(checked.ok ? [] : problemsInText(parsed.places, checked.problems).map(({ place }) => text.slice(place.start, place.end))).toEqual(words);
  });

  it("has a place when the form of the document is bad", () => {
    expect(problemOf("db.orders.aggregate([{ $limit: 0 }])")).toMatchObject({ kind: "document", words: "0" });
  });
});
