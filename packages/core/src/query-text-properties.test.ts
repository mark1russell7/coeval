/**
 * The properties of the text forms of `query/1`: SQL and the aggregation pipeline.
 *
 * - (a) The parse of a printed document is the document, for each document in the normal form of the text form.
 *   Each other document comes to such a form after two parses.
 * - (b) Each good document, its SQL text and its pipeline text give one result through the reference evaluator.
 * - (c) Each text gives a document or problems, and no throw. Each problem has a place in the text.
 * - (d) Each problem of a document has the place of its part in the text.
 * - (e) SQLite gives the result of the reference evaluator for the printed SQL. Thus the text has the meaning that SQL gives it, also for a computed column and for a cell with no value.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { openDatabase } from "@mark1russell7/sqlite";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RUN_SCALE, scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { documentArb, FIELDS, filtersOf, hasBucket, keysIn, TABLES, tablesArb, VALUES } from "./query-documents.test-support.ts";
import { filters } from "./query-filters.test-support.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1") | 0]);

const FORMS = {
  SQL: { print: query1.printSql, parse: query1.parseSql },
  pipeline: { print: query1.printPipeline, parse: query1.parsePipeline },
} as const;

/** This function tells if each filter of a document has `most` keys or fewer. */
const small = (query: query1.QueryDocument, most: number): boolean => filtersOf(query).every((filter) => keysIn(filter) <= most);

/** This function gives all good documents with the parts that a form has. */
const anyIn = (form: keyof typeof FORMS): fc.Arbitrary<query1.QueryDocument> => documentArb(undefined, VALUES, form);

/** This function gives the document of a text, and fails for a text with a problem. */
function queryOf(parsed: query1.ParsedQueryText, text: string): query1.QueryDocument {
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

describe.each(SEEDS)("the text forms of query/1, seed %i", (seed) => {
  // A search for a smaller document takes minutes, so a failure gives the first one.
  const holds = <T extends [unknown, ...unknown[]]>(property: fc.Property<T>, numRuns = scaled(500)): Promise<void> => fc.assert(property, { seed, numRuns, endOnFailure: true });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-ROUND] (a) gives the document of a printed document in %s", async (form) => {
    const { print, parse } = FORMS[form];
    await holds(
      fc.property(documentArb(form), (query) => {
        const text = print(query);
        expect(queryOf(parse(text), text)).toEqual(query);
      }),
    );
  });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-ROUND] (a) gives any document a text form that stays in %s", async (form) => {
    const { print, parse } = FORMS[form];
    await holds(
      fc.property(anyIn(form), (query) => {
        fc.pre(small(query, 32));
        const text = print(query);
        // The first parse can move a clause of a filter, and a computed column outside the result has its place from the first clause that uses it. Thus the second document is the one that stays.
        const second = print(queryOf(parse(text), text));
        const settled = queryOf(parse(second), second);
        expect(queryOf(parse(print(settled)), print(settled)), text).toEqual(settled);
      }),
    );
  });

  /** This function holds that a document and its text in one form give one result. The pipeline form does not have each part, so each form has its own documents. */
  const sameResult = async (form: "SQL" | "pipeline"): Promise<void> => {
    const { print, parse } = FORMS[form];
    let rows = 0;
    await holds(
      fc.property(anyIn(form), tablesArb(), (query, tables) => {
        // A filter takes 64 clauses, and the normal form of SQL can have more clauses than the first filter. Thus the filters here are half of the limit.
        fc.pre(small(query, 32));
        const result = query1.evaluateQuery(query, tables, filters);
        if (!result.ok) throw new Error(JSON.stringify(result.problems));
        rows += result.rows.length;
        const text = print(query);
        const back = queryOf(parse(text), text);
        expect(query1.evaluateQuery(back, tables, filters), text).toEqual(result);
      }),
    );
    // Results with no row show nothing.
    expect(rows, form).toBeGreaterThan(300);
  };

  // Each form has its own test, because the two in one test use too much of its timeout.
  it("[QUERY.TEXT-RESULT] (b) gives one result for a document and its SQL", () => sameResult("SQL"));
  it("[QUERY.TEXT-RESULT] (b) gives one result for a document and its pipeline", () => sameResult("pipeline"));

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-PLACE] (c) gives a document or problems with places for each text of %s", async (form) => {
    const { print, parse } = FORMS[form];
    const pieces = { SQL: ["SELECT", "FROM", "WITH", "(", ")", ",", "'", '"', "NOT", "IS", "NULL", "IN", "*", "-", "1", "a", ".", "AS", "DISTINCT", "OVER", "\n", "é"], pipeline: ["{", "}", "[", "]", ",", ":", "'", '"', "$", "$facet", "null", "1", "a", ".", "//", "/*", "\n", "é"] }[form];
    const changed = fc.tuple(anyIn(form), fc.array(fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), remove: fc.nat(6), add: fc.constantFrom("", ...pieces) }), { maxLength: 3 })).map(([query, changes]) =>
      changes.reduce((text, { at, remove, add }) => {
        const start = Math.floor(at * text.length);
        return text.slice(0, start) + add + text.slice(start + remove);
      }, print(query)),
    );
    const words = fc.array(fc.constantFrom(...pieces), { maxLength: 12 }).map((list) => list.join(" "));
    await holds(
      fc.property(fc.oneof({ weight: 6, arbitrary: changed }, words, fc.string()), (text) => {
        const parsed = parse(text);
        if (parsed.ok) expect(query1.parseQuery(parsed.query).ok).toBe(true);
        else placed(parsed.problems, text);
      }),
    );
  });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-PLACE] (d) gives each problem of a document its place in the text of %s", async (form) => {
    const { print, parse } = FORMS[form];
    // The tables have no column "day" and no column "Size". Thus each use of them is a problem.
    const tables = new Map(TABLES.map((id) => [id, FIELDS.filter((field) => field.name !== "day" && field.name !== "Size")]));
    let found = 0;
    await holds(
      fc.property(anyIn(form), (query) => {
        const text = print(query);
        const parsed = parse(text);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
        const checked = query1.checkQuery(parsed.query, tables, filters);
        if (checked.ok) return;
        const problems = query1.problemsInText(parsed.places, checked.problems);
        placed(problems, text);
        for (const [i, { place }] of problems.entries()) {
          const { path, problem } = checked.problems[i]!;
          const name = /^"[^"]*\.(day|Size)" is not a column/.exec(problem)?.[1];
          if (name === undefined) continue;
          found++;
          // The place is the column itself and not the part around it. ORDER BY can have the name that SELECT gives to the column.
          const words = text.slice(place.start, place.end);
          // After $unionWith, $sort has the name that $project gives too.
          const isNamed = path.startsWith("/order/") && new RegExp(`\\.${name} AS ${words}\\b|\\b${words}: "\\$[^"]*\\.${name}"`).test(text);
          expect(isNamed ? name : words, `${path} of ${text}`).toContain(name);
          expect(words.length, `${path} of ${text}`).toBeLessThan(40);
        }
      }),
    );
    expect(found).toBeGreaterThan(100);
  });

  it("[QUERY.SQL] (e) gives the result of SQLite for the printed SQL", async () => {
    const cell = (value: unknown): string | number | null => (typeof value === "boolean" ? Number(value) : ((value ?? null) as string | number | null));
    /** This function gives one text for rows with no order. A sum of numbers with a fraction depends on the order of its rows. */
    const bag = (rows: readonly (readonly unknown[])[]): string[] => rows.map((row) => JSON.stringify(row.map((one) => (typeof one === "number" ? Number(one.toPrecision(9)) : one)))).toSorted();
    /** This function tells if the result has one group and only fixed values. SQLite refuses HAVING when SELECT has no total, and standard SQL does not. */
    const isFixedGroup = ({ group, select }: query1.QueryBody): boolean => {
      const totals = new Set(group?.totals?.map((one) => one.as));
      for (const { as, value } of group?.compute ?? []) if ([...totals].some((name) => JSON.stringify(value).includes(`"column":"${name}"`))) totals.add(as);
      return group !== undefined && group.by === undefined && select?.some((one) => totals.has(one.column)) === false;
    };
    let compared = 0;
    let found = 0;
    /** This function tells if the SQL of a document compares the ids of `*`, which query/1 does not. */
    const comparesIds = (query: query1.QueryDocument): boolean => {
      const bodies: query1.QueryBody[] = [query, ...(query.sets ?? []).map((set) => set.query)];
      return (query.sets !== undefined || query.distinct === true) && bodies.some((body) => body.select === undefined && body.group === undefined);
    };
    /** This function tells if a query adds numbers. */
    const adds = (query: query1.QueryDocument): boolean => [query, ...(query.sets ?? []).map((set) => set.query)].some((body) => body.group?.totals?.some((one) => one.fn === "sum" || one.fn === "mean") === true);
    /** This function tells if a table has a number above 2^53. A sum of such numbers loses the small ones, and the order of the terms decides which. */
    const huge = (tables: ReturnType<typeof tablesArb> extends fc.Arbitrary<infer T> ? T : never): boolean => [...tables.values()].some(({ rows }) => JSON.stringify(rows, (_, value: unknown) => (typeof value === "number" && Math.abs(value) > Number.MAX_SAFE_INTEGER ? "huge number" : value)).includes("huge number"));
    /** The comparisons that have a row, for each kind of computed column and each part of more than one row set. */
    const covered = { rows: 0, groups: 0, divisions: 0, distinct: 0, union: 0, "union-all": 0, intersect: 0, except: 0, right: 0, full: 0, median: 0, percentile: 0, buckets: 0 };
    await holds(
      fc.property(anyIn("SQL"), tablesArb(), (query, tables) => {
        const { limit: _, ...full } = query;
        const { from, joins = [] } = full;
        const text = query1.printSql(full);
        fc.pre(!comparesIds(full) && ![full, ...(full.sets ?? []).map((set) => set.query)].some(isFixedGroup) && small(query, 32) && !(adds(full) && huge(tables)));
        const result = query1.evaluateQuery(full, tables, filters);
        if (!result.ok) throw new Error(JSON.stringify(result.problems));
        const db = openDatabase(":memory:");
        try {
          for (const [id, { fields, rows }] of tables) {
            // A NUMERIC column keeps 2 as a whole number. Thus SQLite drops the fraction of a division when the text does not keep it.
            const types = fields.map(({ name, type }) => `"${name}" ${type === "number" || type === "yes-no" ? "NUMERIC" : "TEXT"}`);
            db.exec(`CREATE TABLE "${id}" (_id TEXT, ${types.join(", ")})`);
            const insert = db.prepare(`INSERT INTO "${id}" VALUES (?${", ?".repeat(fields.length)})`);
            for (const row of rows) insert.run(row.id, ...fields.map((field) => cell(row.values[field.name])));
          }
          const statement = db.prepare(text);
          statement.setReturnArrays(true);
          // The * of SQL also gives the id of each row, which is the first column of each table here.
          const ids = full.select === undefined && full.group === undefined ? [from, ...joins].map((_table, i) => i * (FIELDS.length + 1)) : [];
          const rows = (statement.all() as unknown as (readonly unknown[])[]).map((row) => row.filter((_cell, i) => !ids.includes(i)));
          expect(bag(rows), text).toEqual(bag(result.rows.map((row) => result.columns.map((column) => cell(row[column.name])))));
          compared++;
          found += rows.length;
          if (rows.length === 0) return;
          if (full.compute !== undefined) covered.rows++;
          if (full.group?.compute !== undefined) covered.groups++;
          if (text.includes(" / ")) covered.divisions++;
          if (hasBucket(full)) covered.buckets++;
          if (full.distinct === true) covered.distinct++;
          for (const { op } of full.sets ?? []) covered[op]++;
          for (const { kind } of joins) if (kind === "right" || kind === "full") covered[kind]++;
          for (const { fn } of full.group?.totals ?? []) if (fn === "median" || fn === "percentile") covered[fn]++;
        } finally {
          db.close();
        }
      }),
      900,
    );
    expect(compared).toBe(900);
    expect(found).toBeGreaterThan(300);
    for (const [kind, count] of Object.entries(covered)) expect(count, kind).toBeGreaterThan(3);
    // Each comparison makes a database, and a run with coverage is slower.
  }, 30_000 * RUN_SCALE);
});
