/**
 * The Cypher form of `query/1` (query-cypher.ts).
 *
 * - (a) The parse of a printed query is the query, for each query in the normal form of the Cypher form. The catalog has each name of it.
 * - (b) Each text gives a query or problems, and no throw. Each problem has a place in the text.
 * - (c) A text gives the query of its clauses, and a query gives its text.
 * - (d) A part of openCypher that the form does not have is refused, with its place.
 * - (e) A name that the catalog does not have gives a problem with its place and the near names.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scaled } from "./corpus.test-support.ts";
import { keysIn, normalFilterArb, TABLES, type Column, type Type } from "./query-documents.test-support.ts";
import { filters } from "./query-filters.test-support.ts";
import { CATALOG, idOf, stepsAfter } from "./query-names.test-support.ts";
import * as query1 from "./query.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 cypher") | 0]);

/** This function gives the columns of a table of the catalog that a query can read, with the short name `alias`. */
function columnsOf(alias: string, table: string): Column[] {
  const own = CATALOG.columns.filter((one) => one.table === table && one.dropped !== true && one.type !== "ref");
  return [...own.map((one) => ({ name: `${alias}.${one.name}`, type: one.type as Type })), { name: `${alias}._id`, type: "text" }];
}

/** The queries in the normal form of the Cypher form: a first table, steps of the kinds inner and left, and the parts of the result. */
const cypherArb: fc.Arbitrary<query1.NamedQuery> = fc.gen().map((pick) => {
  const yes = (): boolean => pick(fc.boolean);
  const table = pick(fc.constantFrom, ...TABLES);
  // Some short names are words of Cypher, or have a hyphen. Thus the printer must put backticks around them.
  const as = pick(fc.constantFrom, undefined, "a", "b-c", "match", "with");
  const alias = as ?? table;
  const choices = pick(() => fc.array(fc.record({ of: fc.nat(), via: fc.nat(), kind: fc.constantFrom(undefined, "left" as const), pairs: fc.boolean() }), { maxLength: 4 }));
  const cases = stepsAfter([[alias, idOf("tbl", table)]], choices);
  const scope = [
    ...columnsOf(alias, idOf("tbl", table)),
    ...cases.flatMap(({ step, link, to }) => {
      const pairs = step.pairs === undefined ? [] : columnsOf(step.pairs, CATALOG.tables.find((one) => one.kind === "join" && one.link === link.id)!.id);
      return [...pairs, ...columnsOf(step.as, link[to].table)];
    }),
  ];
  const where = yes() ? pick(() => normalFilterArb(scope, 2)) : undefined;
  let names = 0;
  const select = yes() ? pick(fc.shuffledSubarray, scope, { minLength: 1, maxLength: Math.min(5, scope.length) }).map(({ name }) => ({ column: name, ...(yes() && { as: `${pick(fc.constantFrom, "name", "limit", "Total_")}${names++}` }) })) : undefined;
  const distinct = pick(fc.nat, { max: 3 }) === 0;
  // With distinct, the order reads only the columns of the result.
  const results = select?.map((one) => one.column) ?? scope.map((one) => one.name).filter((name) => !name.endsWith("._id"));
  const orderable = distinct ? scope.filter((one) => results.includes(one.name)) : scope;
  const order = yes() && orderable.length > 0 ? pick(fc.shuffledSubarray, orderable, { minLength: 1, maxLength: Math.min(3, orderable.length) }).map(({ name }) => ({ column: name, ...(yes() && { direction: pick(fc.constantFrom, "asc" as const, "desc" as const) }) })) : undefined;
  const limit = yes() ? pick(fc.constantFrom, 1, 3, 10_000) : undefined;
  return {
    format: query1.QUERY_FORMAT,
    from: { table, ...(as !== undefined && { as }) },
    ...(cases.length > 0 && { joins: cases.map((one) => one.step) }),
    ...(where !== undefined && { where: where as query1.QueryFilter }),
    ...(select !== undefined && { select }),
    ...(distinct && { distinct: true }),
    ...(order !== undefined && { order }),
    ...(limit !== undefined && { limit }),
  };
});

/** This function gives the query of a text, and fails for a text with a problem. */
function queryOf(parsed: query1.ParsedCypher, text: string): query1.NamedQuery {
  if (!parsed.ok) throw new Error(`${JSON.stringify(parsed.problems)}\n${text}`);
  return parsed.query;
}

/** This function fails when a problem has no place in the text. */
function placed(problems: readonly query1.QueryTextProblem[], text: string): void {
  expect(problems.length).toBeGreaterThan(0);
  for (const { place, problem, kind, part } of problems) {
    expect(problem).not.toBe("");
    expect(part === undefined).toBe(kind !== "unsupported");
    expect(place.start).toBeGreaterThanOrEqual(0);
    expect(place.end).toBeGreaterThanOrEqual(place.start);
    expect(place.end).toBeLessThanOrEqual(text.length);
    const lines = text.slice(0, place.start).split("\n");
    expect([place.line, place.column]).toEqual([lines.length, lines.at(-1)!.length + 1]);
  }
}

describe.each(SEEDS)("the Cypher form of query/1, seed %i", (seed) => {
  const holds = <T extends [unknown, ...unknown[]]>(property: fc.Property<T>, numRuns = scaled(300)): Promise<void> => fc.assert(property, { seed, numRuns, endOnFailure: true });

  it("[QUERY.CYPHER-ROUND] (a) gives the query of a printed query, and the catalog has each of its names", async () => {
    let steps = 0;
    await holds(
      fc.property(cypherArb, (query) => {
        const text = query1.printCypher(query);
        expect(queryOf(query1.parseCypher(text), text)).toEqual(query);
        const checked = query1.checkCypher(text, CATALOG);
        if (!checked.ok) throw new Error(`${JSON.stringify(checked.problems)}\n${text}`);
        // A filter takes 64 clauses, and the normal form can have more clauses than the first filter. Thus only the smaller filters go to the checks of the types.
        const good = keysIn(query.where) <= 32 ? query1.checkQuery(checked.expanded, query1.tablesOfCatalog(CATALOG, "names"), filters) : { ok: true as const };
        if (!good.ok) throw new Error(`${JSON.stringify(good.problems)}\n${text}`);
        steps += query.joins?.length ?? 0;
      }),
    );
    // Queries with no step show little.
    expect(steps).toBeGreaterThan(300);
  });

  it("[QUERY.CYPHER-PLACE] (b) gives a query or problems with places for each text", async () => {
    const pieces = ["MATCH", "OPTIONAL", "WHERE", "RETURN", "WITH", "*", "(", ")", "[", "]", "-", ">", "<", ":", ",", "'", '"', "`", "\\", "NOT", "IS", "NULL", "IN", "1", "a", ".", "AS", "DISTINCT", "\n", "é"];
    const changed = fc.tuple(cypherArb, fc.array(fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), remove: fc.nat(6), add: fc.constantFrom("", ...pieces) }), { maxLength: 3 })).map(([query, changes]) =>
      changes.reduce((text, { at, remove, add }) => {
        const start = Math.floor(at * text.length);
        return text.slice(0, start) + add + text.slice(start + remove);
      }, query1.printCypher(query)),
    );
    const words = fc.array(fc.constantFrom(...pieces), { maxLength: 12 }).map((list) => list.join(" "));
    await holds(
      fc.property(fc.oneof({ weight: 6, arbitrary: changed }, words, fc.string()), (text) => {
        const parsed = query1.parseCypher(text);
        if (parsed.ok) expect(query1.parseNamedQuery(parsed.query).ok).toBe(true);
        else placed(parsed.problems, text);
        const checked = query1.checkCypher(text, CATALOG);
        if (!checked.ok) placed(checked.problems, text);
      }),
      500,
    );
  });
});

describe("the clauses of the Cypher form", () => {
  const TEXT = [
    "MATCH (o:orders)-[g:groups]->(s)-[:children]->(c), (o)-[:parts]->(p)",
    "OPTIONAL MATCH (s)-[:`main order`]->(m)",
    "WITH * WHERE o.Size > 3 AND coalesce(g.role <> 'lead', true) AND NOT p.word IN ['a', 'b'] AND m.done IS NULL",
    "RETURN DISTINCT o.word AS word, g.role, c.`order`",
    "ORDER BY word DESC, c.`order`",
    "LIMIT 10",
  ].join("\n");
  const QUERY: query1.NamedQuery = {
    format: "query/1",
    from: { table: "orders", as: "o" },
    joins: [
      { of: "o", via: "groups", as: "s", pairs: "g" },
      { of: "s", via: "children", as: "c" },
      { of: "o", via: "parts", as: "p" },
      { of: "s", via: "main order", as: "m", kind: "left" },
    ],
    where: { "o.Size": { $gt: 3 }, "g.role": { $ne: "lead" }, "p.word": { $nin: ["a", "b"], $exists: true }, "m.done": { $exists: false } },
    select: [{ column: "o.word", as: "word" }, { column: "g.role" }, { column: "c.order" }],
    distinct: true,
    order: [{ column: "o.word", direction: "desc" }, { column: "c.order" }],
    limit: 10,
  };

  it("[QUERY.CYPHER-CLAUSES] (c) gives the query of the clauses of a text", () => {
    const parsed = query1.parseCypher(TEXT);
    expect(queryOf(parsed, TEXT)).toEqual(QUERY);
    if (!parsed.ok) return;
    expect(parsed.labels).toEqual([]);
    expect(parsed.places.get("/joins/3/via")).toMatchObject({ line: 2, column: 22 });
    expect(parsed.places.get("/where/g.role")).toMatchObject({ line: 3, column: 38 });
  });

  it("[QUERY.CYPHER-CLAUSES] (c) gives the text of a query: one path for the steps in a row, and one OPTIONAL MATCH for each left step", () => {
    expect(query1.printCypher(QUERY)).toBe(
      [
        "MATCH (o:orders)-[g:groups]->(s)-[:children]->(c), (o)-[:parts]->(p)",
        "OPTIONAL MATCH (s)-[:`main order`]->(m)",
        "WITH * WHERE o.Size > 3 AND coalesce(g.role <> 'lead', true) AND NOT p.word IN ['a', 'b'] AND m.done IS NULL",
        "RETURN DISTINCT o.word AS word, g.role, c.order",
        "ORDER BY o.word DESC, c.order",
        "LIMIT 10",
      ].join("\n"),
    );
    expect(query1.printCypher({ format: "query/1", from: { table: "my-parts" }, where: { "my-parts.word": "it's\n\\" } })).toBe("MATCH (`my-parts`:`my-parts`)\nWHERE `my-parts`.word = 'it\\'s\\n\\\\'\nRETURN *");
  });

  it("[QUERY.CYPHER-CLAUSES] (c) reads a label of a step, the words in each case, comments and a WHERE in each MATCH", () => {
    const text = "match (o:orders) where o.Size >= 1 // the big orders\nMATCH (o)-[:parts]->(p:`my-parts`) WHERE p.word = \"x\" /* a text */ return * ;";
    const parsed = query1.parseCypher(text);
    expect(queryOf(parsed, text)).toEqual({ format: "query/1", from: { table: "orders", as: "o" }, joins: [{ of: "o", via: "parts", as: "p" }], where: { "o.Size": { $gte: 1 }, "p.word": "x" } });
    expect(parsed.ok && parsed.labels).toEqual([{ node: "p", table: "my-parts", place: { start: 76, end: 86, line: 2, column: 24 } }]);
  });

  it("[QUERY.CYPHER-CLAUSES] (c) refuses to print a query with a part that the Cypher form does not have", () => {
    const from = { format: "query/1", from: { table: "orders", as: "o" } } as const;
    expect(() => query1.printCypher({ ...from, joins: [{ table: "group", as: "g", on: [{ left: "o.word", right: "g.word" }] }] })).toThrow(/no plain join/);
    expect(() => query1.printCypher({ ...from, joins: [{ of: "o", via: "parts", as: "p", kind: "right" }] })).toThrow(/kind "right"/);
    expect(() => query1.printCypher({ ...from, group: { totals: [{ as: "n", fn: "count" }] } })).toThrow(/no "group"/);
  });
});

describe("the refusals of the Cypher form", () => {
  it.each<[string, string, query1.QueryTextProblemKind, string | undefined, number, number]>([
    ["a write", "CREATE (p:plants)", "unsupported", "CREATE", 1, 1],
    ["SKIP", "MATCH (o:orders)\nRETURN *\nSKIP 2", "unsupported", "SKIP", 3, 1],
    ["UNION", "MATCH (o:orders) RETURN *\nUNION MATCH (o:orders) RETURN *", "unsupported", "UNION", 2, 1],
    ["a link from right to left", "MATCH (o:orders)<-[:parts]-(p) RETURN *", "unsupported", "a link from right to left", 1, 17],
    ["a link with no direction", "MATCH (o:orders)\n  -[:parts]-(p) RETURN *", "unsupported", "a link with no direction", 2, 3],
    ["a link with no name", "MATCH (o:orders)-->(p) RETURN *", "syntax", undefined, 1, 18],
    ["a link with a count of steps", "MATCH (o:orders)-[:parts*1..3]->(p) RETURN *", "unsupported", "a link with a count of steps", 1, 25],
    ["a choice of links", "MATCH (o:orders)-[:parts|main]->(p) RETURN *", "unsupported", "a choice of links", 1, 25],
    ["a map in a node", "MATCH (o:orders {word: 'a'}) RETURN *", "unsupported", "a map of properties in a node", 1, 17],
    ["a map in a link", "MATCH (o:orders)-[:parts {n: 1}]->(p) RETURN *", "unsupported", "a map of properties in a link", 1, 26],
    ["two labels", "MATCH (o:orders:group) RETURN *", "unsupported", "a node with two labels", 1, 16],
    ["a node with no name", "MATCH (:orders) RETURN *", "syntax", undefined, 1, 7],
    ["a first node with no label", "MATCH (o) RETURN *", "syntax", undefined, 1, 7],
    ["a first OPTIONAL MATCH", "OPTIONAL MATCH (o:orders) RETURN *", "syntax", undefined, 1, 1],
    ["a pattern that starts at a new node", "MATCH (o:orders), (g:group) RETURN *", "syntax", undefined, 1, 20],
    ["a label on a node before it", "MATCH (o:orders)\nMATCH (o:orders)-[:parts]->(p) RETURN *", "syntax", undefined, 2, 10],
    ["a name two times", "MATCH (o:orders)-[:parts]->(o) RETURN *", "syntax", undefined, 1, 29],
    ["OPTIONAL MATCH with two steps", "MATCH (o:orders)\nOPTIONAL MATCH (o)-[:parts]->(p)-[:holder]->(q) RETURN *", "unsupported", "OPTIONAL MATCH with more than one step", 2, 1],
    ["WHERE in OPTIONAL MATCH", "MATCH (o:orders)\nOPTIONAL MATCH (o)-[:parts]->(p) WHERE p.Size > 1 RETURN *", "unsupported", "WHERE in OPTIONAL MATCH", 2, 40],
    ["WITH with names", "MATCH (o:orders) WITH o RETURN *", "unsupported", "WITH with names", 1, 23],
    ["a full node in RETURN", "MATCH (o:orders) RETURN o", "unsupported", "a full node or link in RETURN", 1, 25],
    ["a total", "MATCH (o:orders) RETURN count(*)", "unsupported", "the function count", 1, 25],
    ["an operator", "MATCH (o:orders) WHERE o.Size + 1 > 2 RETURN *", "unsupported", "the operator +", 1, 31],
    ["!=", "MATCH (o:orders) WHERE o.Size != 2 RETURN *", "syntax", undefined, 1, 31],
    ["XOR", "MATCH (o:orders) WHERE o.Size = 1 XOR o.Size = 2 RETURN *", "unsupported", "XOR", 1, 35],
    ["STARTS WITH", "MATCH (o:orders) WHERE o.word STARTS WITH 'a' RETURN *", "unsupported", "STARTS WITH", 1, 31],
    ["a parameter", "MATCH (o:orders) WHERE o.Size = $n RETURN *", "unsupported", "a parameter", 1, 33],
    ["a comparison of two properties", "MATCH (o:orders) WHERE o.Size = o.order RETURN *", "unsupported", "a comparison of two properties", 1, 24],
    ["a comparison with null", "MATCH (o:orders) WHERE o.Size = null RETURN *", "syntax", undefined, 1, 24],
    ["a node that does not exist", "MATCH (o:orders) WHERE q.Size = 1 RETURN *", "syntax", undefined, 1, 24],
    ["an order by a name that RETURN does not have", "MATCH (o:orders) RETURN o.word AS w ORDER BY x", "syntax", undefined, 1, 46],
    ["a list in parentheses", "MATCH (o:orders) WHERE o.Size IN (1, 2) RETURN *", "syntax", undefined, 1, 34],
    ["an escape that Cypher does not have", "MATCH (o:orders) WHERE o.word = 'a\\qb' RETURN *", "syntax", undefined, 1, 35],
    ["a text with no end", "MATCH (o:orders) WHERE o.word = 'a RETURN *", "syntax", undefined, 1, 33],
    ["a clause out of its place", "MATCH (o:orders) RETURN * MATCH (p:parts)", "syntax", undefined, 1, 27],
  ])("[QUERY.CYPHER-REFUSE] (d) refuses %s with its place", (_, text, kind, part, line, column) => {
    const parsed = query1.parseCypher(text);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    const [problem, ...more] = parsed.problems;
    expect(more).toEqual([]);
    expect({ kind: problem!.kind, part: problem!.part, line: problem!.place.line, column: problem!.place.column }).toEqual({ kind, part, line, column });
  });

  it("[QUERY.CYPHER-REFUSE] (d) refuses a pattern with more than 8 steps at its ninth step", () => {
    const steps = Array.from({ length: 9 }, (_, i) => `-[:parts]->(p${i})`);
    const text = `MATCH (o:orders)${steps.join("")}\nRETURN *`;
    const parsed = query1.parseCypher(text);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.problems).toEqual([{ kind: "syntax", problem: "the pattern has more than 8 steps. A query has 8 at most.", place: expect.objectContaining({ line: 1, column: 17 + 8 * steps[0]!.length }) }]);
    expect(query1.parseCypher(`MATCH (o:orders)${steps.slice(1).join("")}\nRETURN *`).ok).toBe(true);
  });

  it("[QUERY.CYPHER-REFUSE] (d) refuses a document problem at the place of its part", () => {
    const parsed = query1.parseCypher("MATCH (o:orders)\nRETURN *\nLIMIT 0");
    expect(parsed.ok || parsed.problems.map(({ kind, place }) => [kind, place.line, place.column])).toEqual([["document", 3, 7]]);
  });
});

describe("the names of a Cypher text", () => {
  it("[QUERY.CYPHER-NAMES] (e) gives a link that a table does not have, with its place and the near names", () => {
    const text = "MATCH (o:orders)\n  -[:prats]->(p)\nRETURN p.word";
    const checked = query1.checkCypher(text, CATALOG);
    expect(checked).toEqual({
      ok: false,
      problems: [{ kind: "document", problem: 'the table "orders" has no link "prats". The near names are: parts. Use one of: parts, main, groups.', place: { start: 22, end: 27, line: 2, column: 6 } }],
    });
  });

  it("[QUERY.CYPHER-NAMES] (e) gives a column that a table does not have, with the near names", () => {
    const checked = query1.checkCypher("MATCH (o:orders) WHERE o.Sise > 1 RETURN o.word", CATALOG);
    expect(checked.ok || checked.problems.map(({ problem, place }) => [problem, place.column])).toEqual([['the table "orders" has no column "Sise". The near names are: Size. Use one of: word, Size, order, day, done, $tag, main.', 24]]);
  });

  it("[QUERY.CYPHER-NAMES] (e) gives a label that is not the table of the step", () => {
    const checked = query1.checkCypher("MATCH (o:orders)-[:parts]->(p:orders) RETURN p.word", CATALOG);
    expect(checked.ok || checked.problems).toEqual([{ kind: "document", problem: 'the step to "p" goes to the table "my-parts", and the label is "orders". Write :`my-parts`, or remove the label.', place: { start: 30, end: 36, line: 1, column: 31 } }]);
    expect(query1.checkCypher("MATCH (o:orders)-[:parts]->(p:`my-parts`) RETURN p.word", CATALOG).ok).toBe(true);
  });

  it("[QUERY.CYPHER-NAMES] (e) gives the plain joins of a good text, with the data of the link", () => {
    const checked = query1.checkCypher("MATCH (o:orders)-[g:groups]->(s) WHERE g.role = 'lead' RETURN s.word", CATALOG);
    expect(checked.ok && checked.expanded).toEqual({
      format: "query/1",
      from: { table: "orders", as: "o" },
      joins: [
        { table: "members", as: "g", on: [{ left: "o._id", right: "g.order" }] },
        { table: "group", as: "s", on: [{ left: "g.group", right: "s._id" }] },
      ],
      where: { "g.role": "lead" },
      select: [{ column: "s.word" }],
    });
  });

  it("[QUERY.CYPHER-NAMES] (e) ranks the near names by their edits, with small and capital letters as equal", () => {
    expect(query1.nearNames("bedz", ["rooms", "beds", "bed", "BEDS"])).toEqual(["beds", "bed", "BEDS"]);
    expect(query1.nearNames("plants", ["pants", "plans", "planets", "rooms"])).toEqual(["pants", "plans", "planets"]);
    expect(query1.nearNames("ab", ["abcd", "xy"])).toEqual([]);
    expect(query1.nearNames("beds", ["beds"])).toEqual([]);
  });
});
