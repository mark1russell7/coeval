/**
 * The names and the ids of a query (query-names.ts).
 *
 * - (a) A query goes to ids and back, and it is the same query.
 * - (b) After a rename, the stored query gives the same rows. Each text form has the new names.
 * - (c) A stored query also runs on ids, and its SQL text does not change after a rename.
 * - (d) A step along a link gives the rows of a nested loop over the link.
 * - (e) Each problem has its place in the document of the caller.
 * - (f) A formula goes to ids and back.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { isDeepStrictEqual } from "node:util";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scaled } from "./corpus.test-support.ts";
import { documentArb, keysIn, type Form } from "./query-documents.test-support.ts";
import { filters } from "./query-filters.test-support.ts";
import { CATALOG, choicesArb, idOf, renamedArb, rowsArb, stepsAfter, tablesFor, withSteps, type Rows } from "./query-names.test-support.ts";
import * as query1 from "./query.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 names and ids") | 0]);

type Answer<T> = { readonly ok: true; readonly query: T } | { readonly ok: false; readonly problems: readonly unknown[] };

/** This function gives the good result of an operation, and fails for a problem. */
function good<T>(answer: Answer<T>): T {
  if (!answer.ok) throw new Error(JSON.stringify(answer.problems));
  return answer.query;
}
const problemsOf = (answer: { readonly ok: true } | { readonly ok: false; readonly problems: readonly query1.QueryProblem[] }): readonly query1.QueryProblem[] => (answer.ok ? [] : answer.problems);

/** This function gives the types and the cells of a result with no names, because a rename changes the names of the columns. */
function cellsOf(result: query1.QueryResult): unknown {
  if (!result.ok && result.stopped === undefined) throw new Error(JSON.stringify(result.problems));
  return result.ok ? { types: result.columns.map((column) => column.type), rows: result.rows.map((row) => result.columns.map((column) => row[column.name])) } : result.stopped;
}

const runNamed = (query: query1.NamedQuery, catalog: query1.QueryCatalog, rows: Rows): unknown => cellsOf(query1.evaluateQuery(good(query1.expandQuery(query, catalog)), tablesFor(catalog, rows, "names"), filters));

/** The queries of the tests. The generator also gives a filter with more clauses than the evaluator reads, and such a query has no filter here. SQL text can have more clauses than its document, so the limit here is half of 64. */
const queries = (form?: Form): fc.Arbitrary<query1.NamedQuery> =>
  fc.tuple(documentArb(form), choicesArb(0, form === "pipeline" ? ["inner", "left"] : undefined)).map(([document, choices]) => {
    /** This function gives a query with no filter of more clauses than the limit here. */
    const short = <T extends query1.QueryBody>(body: T): T => {
      const { where, ...rest } = body;
      return keysIn(where) > 32 ? (rest as T) : body;
    };
    const sets = document.sets?.map((set) => ({ op: set.op, query: short(set.query) }));
    return withSteps({ ...short(document), ...(sets && { sets }) }, choices);
  });
const queryArb = queries();

/** Each reference of a stored query to a record: the tables, the links, and the part of each column after the dot. */
function refsOf(query: query1.StoredQuery): string[] {
  const refs: string[] = [];
  const read = (value: unknown, key: string): void => {
    if (typeof value === "string") {
      if (["table", "via"].includes(key)) refs.push(value);
      if (["column", "left", "right", "by"].includes(key) && value.includes(".")) refs.push(value.slice(value.indexOf(".") + 1));
    } else if (Array.isArray(value)) for (const one of value) read(one, key);
    else if (typeof value === "object" && value !== null) {
      for (const [name, one] of Object.entries(value)) {
        if (name.includes(".")) refs.push(name.slice(name.indexOf(".") + 1));
        else read(one, name);
      }
    }
  };
  read(query, "");
  return refs;
}

/** The stored names of SQLite, by the ids of the records. */
const STORED: query1.SqliteNames = new Map(CATALOG.tables.map((table) => [table.id, { table: `t_${table.id}`, id: "row_id", fields: Object.fromEntries(CATALOG.columns.filter((column) => column.table === table.id).map((column) => [column.id, `f_${column.id}`])) }]));

describe.each(SEEDS)("the names and the ids of a query, seed %i", (seed) => {
  it("[QUERY.IDS-ROUND] (a) gives the same query after the change to ids and back, and each reference of the stored query is an id", async () => {
    await fc.assert(
      fc.property(queryArb, (query) => {
        const stored = good(query1.bindQuery(query, CATALOG));
        expect(stored.bound).toBe(true);
        for (const ref of refsOf(stored)) expect(ref).toMatch(/^(_id|(tbl|col|lnk)-[a-z0-9]{10})$/);
        expect(good(query1.nameQuery(stored, CATALOG))).toEqual(query);
      }),
      { seed, numRuns: scaled(400) },
    );
  });

  it("[QUERY.IDS-RENAME] (b) gives the same rows for a stored query after a rename of each table, column and link", async () => {
    let found = 0;
    let same = 0;
    await fc.assert(
      fc.property(queryArb, rowsArb, renamedArb, (query, rows, renamed) => {
        const stored = good(query1.bindQuery(query, CATALOG));
        const before = runNamed(query, CATALOG, rows);
        if (typeof before === "object" && (before as { rows: unknown[] }).rows.length > 0) found++;
        const named = good(query1.nameQuery(stored, renamed));
        expect(runNamed(named, renamed, rows)).toEqual(before);
        // The stored query runs on its ids with no names.
        expect(cellsOf(query1.evaluateQuery(good(query1.expandQuery(stored, renamed)), tablesFor(renamed, rows, "ids"), filters))).toEqual(before);
        // The current names give the same stored query, but for a short name that the rename needs.
        const again = good(query1.bindQuery(named, renamed));
        const aliases = (document: query1.NamedQuery): unknown => [document, ...(document.sets ?? []).map((set) => set.query)].map((body) => [body.from, ...(body.joins ?? [])].map((ref) => ref.as));
        if (isDeepStrictEqual(aliases(named), aliases(query))) {
          same++;
          expect(again).toEqual(stored);
        }
      }),
      { seed, numRuns: scaled(300), endOnFailure: true },
    );
    // Results with no row show nothing, and a rename with only new short names does not show the second property.
    expect(found).toBeGreaterThan(60);
    expect(same).toBeGreaterThan(60);
  });

  it.each([
    { form: "SQL" as const, print: query1.printSql, parse: query1.parseSql },
    { form: "pipeline" as const, print: query1.printPipeline, parse: query1.parsePipeline },
  ])("[QUERY.IDS-TEXT] (b) gives the same rows for the $form text of a stored query after a rename", async ({ form, print, parse }) => {
    await fc.assert(
      fc.property(queries(form), rowsArb, renamedArb, (query, rows, renamed) => {
        const plain = good(query1.expandQuery(good(query1.nameQuery(good(query1.bindQuery(query, CATALOG)), renamed)), renamed));
        expect(cellsOf(query1.evaluateQuery(good(parse(print(plain))), tablesFor(renamed, rows, "names"), filters))).toEqual(runNamed(query, CATALOG, rows));
      }),
      { seed, numRuns: scaled(150) },
    );
  });

  it("[QUERY.IDS-RENAME] (c) gives the same SQL text for SQLite after a rename", async () => {
    const sqlOf = (stored: query1.StoredQuery, catalog: query1.QueryCatalog): unknown => query1.compileSqlite(good(query1.expandQuery(stored, catalog)), query1.tablesOfCatalog(catalog, "ids"), STORED, filters);
    await fc.assert(
      fc.property(queryArb, renamedArb, (query, renamed) => {
        const stored = good(query1.bindQuery(query, CATALOG));
        const sql = sqlOf(stored, CATALOG);
        expect(sql).toMatchObject({ ok: true });
        expect(sqlOf(stored, renamed)).toEqual(sql);
      }),
      { seed, numRuns: scaled(150), endOnFailure: true },
    );
  });

  it("[QUERY.STEP] (d) gives the rows of a nested loop over the rows of the links", async () => {
    type Row = query1.QueryRow | null;
    type Tuple = Readonly<Record<string, Row>>;
    let found = 0;
    const refCell = (row: Row | undefined, link: string, side: string): unknown => row?.values[CATALOG.columns.find((column) => column.link === link && column.side === side)!.id];
    await fc.assert(
      fc.property(fc.constantFrom(...CATALOG.tables.slice(0, 3)), choicesArb(1), rowsArb, (from, choices, rows) => {
        const steps = stepsAfter([["f", from.id]], choices);
        let tuples: Tuple[] = rows.get(from.id)!.map((row) => ({ f: row }));
        /** This function does one join as a nested loop. A right or full join then gives each row with no tuple. */
        const join = (all: readonly Tuple[], added: readonly query1.QueryRow[], alias: string, kind: query1.JoinKind, match: (tuple: Tuple, row: query1.QueryRow) => boolean): Tuple[] => {
          const pairs = all.flatMap((tuple): Tuple[] => {
            const found = added.filter((row) => match(tuple, row)).map((row) => ({ ...tuple, [alias]: row }));
            return found.length === 0 && (kind === "left" || kind === "full") ? [{ ...tuple, [alias]: null }] : found;
          });
          const alone = kind === "right" || kind === "full" ? added.filter((row) => !all.some((tuple) => match(tuple, row))) : [];
          return [...pairs, ...alone.map((row) => ({ [alias]: row }))];
        };
        for (const { step, link, to } of steps) {
          const kind = step.kind ?? "inner";
          const ends = rows.get(link[to].table)!;
          const isMany = link.cardinality === "many-to-many";
          const pairRows = isMany ? rows.get(CATALOG.tables.find((table) => table.link === link.id)!.id)! : [];
          if (!isMany) {
            tuples = join(tuples, ends, step.as, kind, (tuple, end) => {
              const start = tuple[step.of] ?? undefined;
              return start !== undefined && (to === "left" ? refCell(start, link.id, "left") === end.id : refCell(end, link.id, "left") === start.id);
            });
            continue;
          }
          // A link with a join table is two joins: to the pairs, and from the pairs to the rows of the other side.
          const pairs = step.pairs ?? "hidden";
          tuples = join(tuples, pairRows, pairs, kind, (tuple, pair) => tuple[step.of] != null && refCell(pair, link.id, to === "left" ? "right" : "left") === tuple[step.of]!.id);
          tuples = join(tuples, ends, step.as, kind, (tuple, end) => tuple[pairs] != null && refCell(tuple[pairs]!, link.id, to) === end.id);
        }
        if (tuples.length > 0) found++;
        const aliases = ["f", ...steps.flatMap(({ step }) => [...(step.pairs === undefined ? [] : [step.pairs]), step.as])];
        const query: query1.NamedQuery = { format: "query/1", from: { table: from.name, as: "f" }, joins: steps.map((one) => one.step), select: aliases.map((alias, i) => ({ column: `${alias}._id`, as: `c${i}` })) };
        expect(runNamed(query, CATALOG, rows)).toEqual({ types: aliases.map(() => "text"), rows: tuples.map((tuple) => aliases.map((alias) => tuple[alias]?.id ?? null)) });
      }),
      { seed, numRuns: scaled(400) },
    );
    expect(found).toBeGreaterThan(100);
  });

  it("[QUERY.IDS-ANSWER] (e) gives a query or a problem for each JSON value, and no throw", async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.jsonValue(), fc.record({ format: fc.constant("query/1"), bound: fc.constantFrom(true, false), from: fc.constant({ table: "orders" }), joins: fc.jsonValue(), where: fc.jsonValue() }, { requiredKeys: ["format", "from"] })), (value) => {
        for (const run of [query1.bindQuery, query1.nameQuery, query1.expandQuery]) {
          const answer = run(value, CATALOG);
          expect(answer.ok || answer.problems.length > 0).toBe(true);
        }
      }),
      { seed, numRuns: scaled(300) },
    );
  });
});

// ---- The examples: people, beds and the link between them ---------------------------------------

const [PEOPLE, BEDS, STAYS, ROOMS] = ["people", "beds", "stays", "rooms"].map((name) => idOf("tbl", name)) as [string, string, string, string];
const col = (table: string, name: string, type: string, more: Partial<query1.QueryCatalogColumn> = {}): query1.QueryCatalogColumn => ({ id: idOf("col", `${name}x${table.slice(-4)}`), table, name, type, ...more });
const SLEEPS = idOf("lnk", "sleeps");
const INSIDE = idOf("lnk", "inside");
const HOUSE: query1.QueryCatalog = {
  tables: [
    { id: PEOPLE, name: "people" },
    { id: BEDS, name: "beds" },
    { id: ROOMS, name: "rooms" },
    { id: STAYS, name: "stays", kind: "join", link: SLEEPS },
  ],
  columns: [
    col(PEOPLE, "name", "text"),
    col(BEDS, "label", "text"),
    col(BEDS, "room", "ref", { link: INSIDE, side: "left" }),
    col(ROOMS, "title", "text"),
    col(ROOMS, "area", "formula"),
    col(STAYS, "person", "ref", { link: SLEEPS, side: "left" }),
    col(STAYS, "bed", "ref", { link: SLEEPS, side: "right" }),
    col(STAYS, "role", "text"),
  ],
  links: [
    { id: SLEEPS, cardinality: "many-to-many", left: { table: PEOPLE, name: "beds" }, right: { table: BEDS, name: "guests" } },
    { id: INSIDE, cardinality: "one-to-many", left: { table: ROOMS, name: "beds" }, right: { table: BEDS } },
  ],
};
const [NAME, LABEL, ROOM] = HOUSE.columns.map((column) => column.id) as [string, string, string];
const rename = (names: Readonly<Record<string, string>>): query1.QueryCatalog => ({
  tables: HOUSE.tables.map((one) => ({ ...one, name: names[one.id] ?? one.name })),
  columns: HOUSE.columns.map((one) => ({ ...one, name: names[one.id] ?? one.name })),
  links: HOUSE.links.map((one) => ({ ...one, left: { ...one.left, name: names[one.id] ?? one.left.name } })),
});
const QUERY: query1.NamedQuery = {
  format: "query/1",
  from: { table: "people", as: "p" },
  joins: [{ of: "p", via: "beds", as: "b", pairs: "g" }, { of: "b", via: "room", as: "r", kind: "left" }],
  where: { "g.role": "guest" },
  select: [{ column: "p.name" }, { column: "b.label", as: "bed" }, { column: "r.title", as: "room" }],
};

describe("the stored form of a query", () => {
  it("has the id of each table, link and column, and the side of each step", () => {
    expect(good(query1.bindQuery(QUERY, HOUSE))).toEqual({
      format: "query/1",
      bound: true,
      from: { table: PEOPLE, as: "p" },
      joins: [{ of: "p", via: SLEEPS, to: "right", as: "b", pairs: "g" }, { of: "b", via: INSIDE, to: "left", as: "r", kind: "left" }],
      where: { [`g.${HOUSE.columns[7]!.id}`]: "guest" },
      select: [{ column: `p.${NAME}` }, { column: `b.${LABEL}`, as: "bed" }, { column: `r.${HOUSE.columns[3]!.id}`, as: "room" }],
    });
  });

  it("[QUERY.IDS-TEXT] gives each text form with the new names after a rename, and no old name", () => {
    const stored = good(query1.bindQuery(QUERY, HOUSE));
    const renamed = rename({ [PEOPLE]: "guests", [NAME]: "full_name", [ROOM]: "place", [SLEEPS]: "nights", [STAYS]: "nights-of" });
    const named = good(query1.nameQuery(stored, renamed));
    expect(named.joins).toEqual([{ of: "p", via: "nights", as: "b", pairs: "g" }, { of: "b", via: "place", as: "r", kind: "left" }]);
    const plain = good(query1.expandQuery(named, renamed));
    for (const text of [query1.printSql(plain), query1.printPipeline(plain)]) {
      for (const name of ["guests", "full_name", "place", "nights-of"]) expect(text).toContain(name);
      for (const name of ["people", "p.name", "b.room", "stays"]) expect(text).not.toContain(name);
    }
  });

  it("gives a table with no short name the new name, also when two tables change their names", () => {
    const query: query1.NamedQuery = { format: "query/1", from: { table: "people" }, joins: [{ table: "rooms", on: [{ left: "people.name", right: "rooms.title" }] }], order: [{ column: "rooms.title" }] };
    const stored = good(query1.bindQuery(query, HOUSE));
    expect(stored.order).toEqual([{ column: `${ROOMS}.${HOUSE.columns[3]!.id}` }]);
    expect(good(query1.nameQuery(stored, rename({ [PEOPLE]: "rooms", [ROOMS]: "people" })))).toEqual({
      format: "query/1",
      from: { table: "rooms" },
      joins: [{ table: "people", on: [{ left: "rooms.name", right: "people.title" }] }],
      order: [{ column: "people.title" }],
    });
  });

  it("gives a table a new short name when its new name is a name of another part of the query", () => {
    const query: query1.NamedQuery = { format: "query/1", from: { table: "people" }, joins: [{ of: "people", via: "beds", as: "b" }], compute: [{ as: "Cost", value: { column: "people.name" } }], select: [{ column: "people.name" }, { column: "Cost" }] };
    const stored = good(query1.bindQuery(query, HOUSE));
    for (const name of ["b", "cost"]) {
      const named = good(query1.nameQuery(stored, rename({ [PEOPLE]: name })));
      expect(named).toMatchObject({ from: { table: name, as: `${name}-2` }, joins: [{ of: `${name}-2` }], select: [{ column: `${name}-2.name` }, { column: "Cost" }] });
    }
  });

  it("does not change its input", () => {
    const text = JSON.stringify([QUERY, HOUSE]);
    good(query1.expandQuery(good(query1.bindQuery(QUERY, HOUSE)), HOUSE));
    expect(JSON.stringify([QUERY, HOUSE])).toBe(text);
  });
});

describe("a step along a link", () => {
  it("[QUERY.STEP] gives two joins for a link with a join table, and one join for a ref column", () => {
    expect(good(query1.expandQuery(QUERY, HOUSE)).joins).toEqual([
      { table: "stays", as: "g", on: [{ left: "p._id", right: "g.person" }] },
      { table: "beds", as: "b", on: [{ left: "g.bed", right: "b._id" }] },
      { table: "rooms", as: "r", kind: "left", on: [{ left: "b.room", right: "r._id" }] },
    ]);
    expect(good(query1.expandQuery({ format: "query/1", from: { table: "rooms", as: "r" }, joins: [{ of: "r", via: "beds", as: "b" }] }, HOUSE)).joins).toEqual([{ table: "beds", as: "b", on: [{ left: "r._id", right: "b.room" }] }]);
  });

  it("[QUERY.STEP-HIDDEN] keeps the columns of a join table with no short name out of the result", () => {
    const plain = good(query1.expandQuery({ format: "query/1", from: { table: "people", as: "p" }, joins: [{ of: "p", via: "beds", as: "b" }], compute: [{ as: "p-b", value: { column: "p.name" } }].map((one) => ({ ...one, as: "x" })) }, HOUSE));
    expect(plain.joins![0]).toMatchObject({ table: "stays", as: "p-b" });
    expect(plain.select).toEqual([{ column: "p.name" }, { column: "b.label" }, { column: "b.room" }, { column: "x" }]);
    const result = query1.checkQuery(plain, query1.tablesOfCatalog(HOUSE, "names"), filters);
    expect(result).toMatchObject({ ok: true, columns: [{ name: "p.name" }, { name: "b.label" }, { name: "b.room" }, { name: "x" }] });
  });

  it("gives a hidden join table a short name that the query does not have", () => {
    const plain = good(query1.expandQuery({ format: "query/1", from: { table: "people", as: "p" }, joins: [{ table: "rooms", as: "p-b", on: [{ left: "p.name", right: "p-b.title" }] }, { of: "p", via: "beds", as: "b" }] }, HOUSE));
    expect(plain.joins!.map((join) => join.as)).toEqual(["p-b", "p-b-2", "b"]);
  });

  it("keeps a query with plain joins as it is", () => {
    const query: query1.QueryDocument = { format: "query/1", from: { table: "beds", as: "b" }, joins: [{ table: "rooms", as: "r", on: [{ left: "b.room", right: "r._id" }] }] };
    expect(good(query1.expandQuery(query, HOUSE))).toEqual(query);
  });

  it("gives the fields of each table with the table of each ref column, and no link for a column with no link", () => {
    expect(query1.tablesOfCatalog(HOUSE, "names").get("beds")).toEqual([{ name: "label", type: "text" }, { name: "room", type: "ref", table: "rooms" }]);
    expect(query1.tablesOfCatalog(HOUSE, "ids").get(BEDS)).toEqual([{ name: LABEL, type: "text" }, { name: ROOM, type: "ref", table: ROOMS }]);
  });
});

describe("(e) the problems of the names", () => {
  const bind = (parts: Record<string, unknown>): readonly query1.QueryProblem[] => problemsOf(query1.bindQuery({ format: "query/1", from: { table: "people", as: "p" }, ...parts }, HOUSE));
  const P = expect.any(String) as string;

  it.each<[string, Record<string, unknown>, readonly query1.QueryProblem[]]>([
    ["a table that does not exist, with no more problems for its columns", { from: { table: "pets", as: "p" }, where: { "p.name": "x" } }, [{ path: "/from/table", problem: 'there is no table "pets".' }]],
    ["a column that does not exist", { where: { $or: [{ "p.name": "x" }, { "p.age": 1 }] } }, [{ path: "/where/$or/1/p.age", problem: 'the table "people" has no column "age". Use one of: name.' }]],
    ["a link that does not exist", { joins: [{ of: "p", via: "rooms", as: "r" }], order: [{ column: "r.title" }] }, [{ path: "/joins/0/via", problem: 'the table "people" has no link "rooms". Use one of: beds.' }]],
    ["a step from a table after it", { joins: [{ of: "b", via: "room", as: "r" }, { of: "p", via: "beds", as: "b" }] }, [{ path: "/joins/0/of", problem: '"b" is not a table before this step. Use one of: p.' }]],
    ["a name for the pairs of a link with no join table", { from: { table: "beds", as: "b" }, joins: [{ of: "b", via: "room", as: "r", pairs: "g" }] }, [{ path: "/joins/0/pairs", problem: 'the link "room" keeps no data of its own, because it has no join table. Remove "pairs".' }]],
    ["a short name two times", { joins: [{ of: "p", via: "beds", as: "p" }] }, [{ path: "/joins/0/as", problem: P }]],
    ["a computed column with the short name of a table", { compute: [{ as: "P", value: { value: 1 } }] }, [{ path: "/compute/0/as", problem: P }]],
    ["a column of a table that the query does not have", { select: [{ column: "q.name" }] }, [{ path: "/select/0/column", problem: '"q" is not a table of the query. Use one of: p.' }]],
    ["each part that has a column", { compute: [{ as: "x", value: { op: "concat", args: [{ column: "p.a" }, { value: "b" }] } }], group: { by: ["p.b"], totals: [{ as: "n", fn: "min", column: "p.c" }], compute: [{ as: "y", value: { column: "p.d" } }], having: { "p.e": 1 } }, order: [{ column: "p.f" }] }, ["/compute/0/value/args/0/column", "/group/by/0", "/group/totals/0/column", "/group/compute/0/value/column", "/group/having/p.e", "/order/0/column"].map((path) => ({ path, problem: P }))],
    ["the two sides of a plain join", { joins: [{ table: "rooms", as: "r", on: [{ left: "p.x", right: "r.y" }] }] }, [{ path: "/joins/0/on/0/left", problem: P }, { path: "/joins/0/on/0/right", problem: P }]],
    ["a side in a query with names", { joins: [{ of: "p", via: "beds", as: "b", to: "right" }] }, [{ path: "/joins/0/to", problem: P }]],
    ["a step with no short name", { joins: [{ of: "p", via: "beds" }] }, [{ path: "/joins/0/as", problem: "give a value here." }]],
  ])("[QUERY.IDS-PROBLEMS] reports %s", (_name, parts, problems) => {
    expect(bind(parts)).toEqual(problems);
  });

  it("[QUERY.IDS-PROBLEMS] refuses a form in the place of the other one", () => {
    expect(problemsOf(query1.bindQuery(good(query1.bindQuery(QUERY, HOUSE)), HOUSE)).map((one) => one.path)).toContain("/bound");
    expect(problemsOf(query1.nameQuery({ format: "query/1", from: { table: "people" } }, HOUSE)).map((one) => one.path)).toEqual(["/bound"]);
  });

  it("[QUERY.IDS-PROBLEMS] reports each record that the catalog does not have after a drop", () => {
    const stored = good(query1.bindQuery(QUERY, HOUSE));
    const drop = (id: string): query1.QueryCatalog => {
      const mark = <T extends { readonly id: string }>(list: readonly T[]): T[] => list.map((one) => (one.id === id ? { ...one, dropped: true } : one));
      return { tables: mark(HOUSE.tables), columns: mark(HOUSE.columns), links: mark(HOUSE.links) };
    };
    for (const run of [query1.nameQuery, query1.expandQuery]) {
      expect(problemsOf(run(stored, drop(NAME)))).toEqual([{ path: "/select/0/column", problem: expect.stringContaining(NAME) }]);
      expect(problemsOf(run(stored, drop(PEOPLE)))).toEqual([{ path: "/from/table", problem: `there is no table "${PEOPLE}".` }]);
      expect(problemsOf(run(stored, drop(SLEEPS)))).toEqual([{ path: "/joins/0/via", problem: expect.stringContaining(SLEEPS) }]);
      // A catalog with a link and without its join table or its ref column is not correct.
      expect(problemsOf(run(stored, drop(STAYS)))[0]).toEqual({ path: "/joins/0/via", problem: expect.stringContaining("does not have each table") });
      expect(problemsOf(run(stored, drop(ROOM)))).toEqual([{ path: "/joins/1/via", problem: expect.stringContaining("does not have each table") }]);
    }
  });

  it("[QUERY.IDS-PROBLEMS] reports a new name that a query cannot write, and the stored query still runs on its ids", () => {
    const stored = good(query1.bindQuery(QUERY, HOUSE));
    for (const [id, name, path] of [[PEOPLE, "My People", "/from/table"], [NAME, "full.name", "/select/0/column"], [NAME, "_id", "/select/0/column"], [NAME, "n".repeat(99), "/select/0/column"], [SLEEPS, "", "/joins/0/via"]] as const) {
      const renamed = rename({ [id]: name });
      expect(problemsOf(query1.nameQuery(stored, renamed))).toEqual([{ path, problem: expect.stringContaining("a query cannot write that") }]);
      expect(good(query1.expandQuery(stored, renamed))).toEqual(good(query1.expandQuery(stored, HOUSE)));
    }
  });

  it("[QUERY.IDS-PROBLEMS] reports more joins and more columns than a query can have", () => {
    const steps = (count: number): query1.QueryStep[] => Array.from({ length: count }, (_, i) => ({ of: i === 0 ? "p" : `s${i - 1}`, via: i % 2 === 0 ? "beds" : "guests", as: `s${i}` }));
    const document = (count: number): query1.NamedQuery => ({ format: "query/1", from: { table: "people", as: "p" }, joins: steps(count) });
    expect(query1.parseQuery(good(query1.expandQuery(document(4), HOUSE)))).toMatchObject({ ok: true });
    expect(problemsOf(query1.expandQuery(document(5), HOUSE))).toEqual([{ path: "/joins", problem: expect.stringContaining("make 10 joins") }]);
    const wide = (count: number): query1.QueryCatalog => ({ ...HOUSE, columns: [...HOUSE.columns, ...Array.from({ length: count }, (_, i) => col(PEOPLE, `c${i}`, "text"))] });
    expect(query1.parseQuery(good(query1.expandQuery(document(1), wide(97))))).toMatchObject({ ok: true });
    expect(problemsOf(query1.expandQuery(document(1), wide(98)))).toEqual([{ path: "", problem: expect.stringContaining("has 101 columns") }]);
  });
});

describe("(f) the names and the ids of a formula", () => {
  const program = { tag: "app", op: "concat", note: "name", args: [{ tag: "ref", path: ["label"], at: [] }, { tag: "lit", value: { tag: "ref", path: ["label"] } }, { tag: "ref", path: ["room", "label"] }] };

  it("[QUERY.PROGRAM] changes each column that the program reads, and no literal", () => {
    const stored = query1.bindProgram(program, BEDS, HOUSE);
    expect(stored).toEqual({ ok: true, program: { ...program, args: [{ tag: "ref", path: [LABEL], at: [] }, program.args[1], { tag: "ref", path: [ROOM, "label"] }] } });
    expect(query1.nameProgram((stored as { program: unknown }).program, BEDS, HOUSE)).toEqual({ ok: true, program });
    expect(query1.nameProgram((stored as { program: unknown }).program, BEDS, rename({ [LABEL]: "title" }))).toEqual({ ok: true, program: { ...program, args: [{ tag: "ref", path: ["title"], at: [] }, program.args[1], { tag: "ref", path: ["room", "label"] }] } });
  });

  it("[QUERY.PROGRAM] reports a column of another table, an unknown table and a deep program", () => {
    expect(query1.bindProgram({ tag: "app", args: [{ tag: "ref", path: ["name"] }] }, BEDS, HOUSE)).toEqual({ ok: false, problems: [{ path: "/args/0/path/0", problem: 'the table "beds" has no column "name". Use one of: label, room.' }] });
    expect(problemsOf(query1.bindProgram(program, "beds", HOUSE))).toEqual([{ path: "", problem: 'there is no table with the id "beds".' }]);
    const deep = Array.from({ length: 300 }).reduce<unknown>((inner) => [inner], 1);
    expect(problemsOf(query1.nameProgram(deep, BEDS, HOUSE))).toEqual([{ path: "", problem: expect.stringContaining("256 levels") }]);
  });
});
