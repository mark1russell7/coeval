/**
 * A join through a `ref` column: the query reads the columns of the linked row.
 *
 * - (a) The join of a `ref` column with the `_id` of its table gives the rows of a nested loop over the rows, no more and no less.
 * - (b) A ref to a row that does not exist gives no row, and a left join keeps the row with no values.
 * - (c) The checks refuse a ref join to the wrong table, and a ref with no table.
 * - (d) `linksOfQuery` gives the columns of each linked table for a form.
 * - (e) The SQL form and the pipeline form of a ref join give the same document and the same rows, and SQLite gives the same rows.
 * - (f) `compileSqlite` gives the same rows for a ref join, with the stored names of the caller, and refuses the same joins as the checks.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { openDatabase } from "@mark1russell7/sqlite";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

/** The seeds of the property: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 ref join") | 0]);

const FIELDS = {
  orders: [{ name: "part", type: "ref", table: "parts" }, { name: "count", type: "number" }],
  parts: [{ name: "name", type: "text" }, { name: "maker", type: "ref", table: "makers" }],
  makers: [{ name: "name", type: "text" }],
} as const satisfies Readonly<Record<string, readonly query1.QueryField[]>>;

type Table = keyof typeof FIELDS;
type Row = query1.QueryRow;

/** The data of three tables, and the ids of their rows. */
interface Data {
  readonly orders: readonly Row[];
  readonly parts: readonly Row[];
  readonly makers: readonly Row[];
}

// A ref cell has the id of a row that exists, the id of a row that does not exist, an empty text, a number (not a cell of a ref) or no value.
const PART_IDS = ["p0", "p1", "p2", "p3"];
const MAKER_IDS = ["m0", "m1", "m2"];
const refArb = (ids: readonly string[]): fc.Arbitrary<unknown> => fc.oneof(fc.constantFrom(...ids), fc.constantFrom("p9", "m9", "", "P0"), fc.constant(7));

/** The rows of a table: each id one time at most, in a random order, with random cells. */
function rowsArb(ids: readonly string[], cells: fc.Arbitrary<Readonly<Record<string, unknown>>>): fc.Arbitrary<Row[]> {
  return fc.uniqueArray(fc.constantFrom(...ids), { maxLength: ids.length }).chain((kept) => fc.tuple(...kept.map((id) => cells.map((values): Row => ({ id, values })))));
}

const dataArb: fc.Arbitrary<Data> = fc.record({
  orders: fc
    .array(fc.record({ part: refArb(PART_IDS), count: fc.integer({ min: 0, max: 5 }) }, { requiredKeys: [] }), { maxLength: 12 })
    .map((list) => list.map((values, i): Row => ({ id: `o${String(i).padStart(2, "0")}`, values }))),
  parts: rowsArb(PART_IDS, fc.record({ name: fc.constantFrom("bolt", "nut"), maker: refArb(MAKER_IDS) }, { requiredKeys: [] })),
  makers: rowsArb(MAKER_IDS, fc.record({ name: fc.constantFrom("acme", "zeta") }, { requiredKeys: [] })),
});

const tablesOf = (data: Data): ReadonlyMap<string, query1.QueryTableData> => new Map((Object.keys(FIELDS) as Table[]).map((table) => [table, { fields: FIELDS[table], rows: data[table] }]));

/** This function gives the rows of a document, and fails for a document with a problem. */
function rowsOf(data: Data, document: object): readonly Readonly<Record<string, query1.QueryCell | null>>[] {
  const result = query1.evaluateQuery({ format: query1.QUERY_FORMAT, ...document }, tablesOf(data), filters);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.rows;
}

// ---- The reference: a nested loop over the rows, with no code of the evaluator ------------------

/** One row of a nested loop: the row of each table so far, or null after an outer join with no match. */
type Tuple = readonly (Row | null)[];

/** This function tells if a cell links to a row. A ref cell is a text, and it links to the row with that id. */
const linksTo = (cell: unknown, row: Row | null): boolean => row !== null && typeof cell === "string" && cell === row.id;

/**
 * This function does one join as a nested loop: each tuple, then each row of the table, in their orders.
 * A right or full join then gives each row with no tuple, after `width` tables with no row.
 */
function nestedLoop(tuples: readonly Tuple[], rows: readonly Row[], kind: query1.JoinKind, match: (tuple: Tuple, row: Row) => boolean, width = 1): Tuple[] {
  const pairs = tuples.flatMap((tuple) => {
    const matches = rows.filter((row) => match(tuple, row)).map((row) => [...tuple, row]);
    return matches.length === 0 && (kind === "left" || kind === "full") ? [[...tuple, null]] : matches;
  });
  const alone = kind === "right" || kind === "full" ? rows.filter((row) => !tuples.some((tuple) => match(tuple, row))) : [];
  return [...pairs, ...alone.map((row) => [...Array<null>(width).fill(null), row])];
}

const idsOfTuples = (tuples: readonly Tuple[]): (string | null)[][] => tuples.map((tuple) => tuple.map((row) => row?.id ?? null));

/** The three forms of a join through a ref column that the property examines. */
const SHAPES = ["one link", "two links", "back link"] as const;
type Shape = (typeof SHAPES)[number];

/** This function gives the document of a shape, and the rows that the nested loop gives for it. */
function caseOf(shape: Shape, data: Data, kinds: readonly [query1.JoinKind, query1.JoinKind]): { document: Record<string, unknown>; expected: (string | null)[][] } {
  const [first, second] = kinds;
  const cell = (row: Row | null | undefined, column: string): unknown => row?.values[column];
  switch (shape) {
    case "one link":
      return {
        // An order follows its ref column to its part.
        document: { from: { table: "orders", as: "o" }, joins: [{ table: "parts", as: "p", kind: first, on: [{ left: "o.part", right: "p._id" }] }], select: [{ column: "o._id", as: "o" }, { column: "p._id", as: "p" }] },
        expected: idsOfTuples(nestedLoop(data.orders.map((row) => [row]), data.parts, first, ([order], part) => linksTo(cell(order, "part"), part))),
      };
    case "two links": {
      // An order follows its part, and the part follows its maker.
      const pairs = nestedLoop(data.orders.map((row) => [row]), data.parts, first, ([order], part) => linksTo(cell(order, "part"), part));
      return {
        document: {
          from: { table: "orders", as: "o" },
          joins: [
            { table: "parts", as: "p", kind: first, on: [{ left: "o.part", right: "p._id" }] },
            { table: "makers", as: "m", kind: second, on: [{ left: "p.maker", right: "m._id" }] },
          ],
          select: [{ column: "o._id", as: "o" }, { column: "p._id", as: "p" }, { column: "m._id", as: "m" }],
        },
        expected: idsOfTuples(nestedLoop(pairs, data.makers, second, ([, part], maker) => linksTo(cell(part, "maker"), maker), 2)),
      };
    }
    case "back link":
      return {
        // A part finds the orders that link to it: the join goes against the direction of the ref.
        document: { from: { table: "parts", as: "p" }, joins: [{ table: "orders", as: "o", kind: first, on: [{ left: "p._id", right: "o.part" }] }], select: [{ column: "p._id", as: "p" }, { column: "o._id", as: "o" }] },
        expected: idsOfTuples(nestedLoop(data.parts.map((row) => [row]), data.orders, first, ([part], order) => linksTo(cell(order, "part"), part ?? null))),
      };
  }
}

/** This function gives the value of a cell in SQLite. A cell that is not a cell of its column has no value, as in the evaluator. */
function sqlCell(type: string, value: unknown): string | number | null {
  if (type === "number") return typeof value === "number" ? value : null;
  return typeof value === "string" ? value : null;
}

/** The stored names of the tables. No one is a name of the query, so that a text with a name of the query cannot run. */
const STORED: query1.SqliteNames = new Map([
  ["orders", { table: "t_1", id: "row_id", fields: { part: "f_1", count: "f_2" } }],
  ["parts", { table: "t_2", id: "row_id", fields: { name: "f_1", maker: "f_2" } }],
  ["makers", { table: "t_3", id: "row_id", fields: { name: "f_1" } }],
]);

/** This function runs the text of `compileSqlite` for a document in a new database that has only the stored names. */
function storedRowsOf(data: Data, document: object): readonly Readonly<Record<string, query1.QueryCell | null>>[] {
  const compiled = query1.compileSqlite({ format: query1.QUERY_FORMAT, ...document }, new Map(Object.entries(FIELDS)), STORED, filters);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.problems));
  const { text, parameters, columns } = compiled.sql;
  const db = openDatabase(":memory:");
  try {
    for (const table of Object.keys(FIELDS) as Table[]) {
      const own = STORED.get(table)!;
      db.exec(`CREATE TABLE ${own.table} (${own.id} TEXT, ${FIELDS[table].map((field) => `${own.fields[field.name]!} ${field.type === "number" ? "REAL" : "TEXT"}`).join(", ")})`);
      const insert = db.prepare(`INSERT INTO ${own.table} VALUES (?${", ?".repeat(FIELDS[table].length)})`);
      for (const row of data[table]) insert.run(row.id, ...FIELDS[table].map((field) => query1.sqliteCellOf(field.type, row.values[field.name])));
    }
    const statement = db.prepare(text);
    statement.setReturnArrays(true);
    return query1.readSqliteRows(columns, statement.all(...parameters) as unknown as unknown[][]);
  } finally {
    db.close();
  }
}

describe.each(SEEDS)("a join through a ref column, seed %i", (seed) => {
  it("[QUERY.REF-JOIN] (f) gives the rows of the nested loop in SQLite for the text of compileSqlite", async () => {
    const kind = fc.constantFrom(...query1.JOIN_KINDS);
    /** This function gives one text for rows with no order: the order of a tie can differ by design. */
    const bag = (rows: readonly (readonly unknown[])[]): string[] => rows.map((row) => JSON.stringify(row)).toSorted();
    await fc.assert(
      fc.property(dataArb, fc.constantFrom(...SHAPES), kind, kind, (data, shape, first, second) => {
        const { document, expected } = caseOf(shape, data, [first, second]);
        expect(bag(storedRowsOf(data, document).map((row) => Object.values(row)))).toEqual(bag(expected));
      }),
      { seed, numRuns: scaled(200) },
    );
  });

  it("[QUERY.REF-JOIN] (a) gives the rows of a nested loop over the rows, no more and no less", async () => {
    const kind = fc.constantFrom(...query1.JOIN_KINDS);
    await fc.assert(
      fc.property(dataArb, fc.constantFrom(...SHAPES), kind, kind, (data, shape, first, second) => {
        const { document, expected } = caseOf(shape, data, [first, second]);
        expect(rowsOf(data, document).map((row) => Object.values(row))).toEqual(expected);
      }),
      { seed, numRuns: scaled(300) },
    );
  });

  it("[QUERY.REF-JOIN] (e) gives the same rows in each text form and in SQLite", async () => {
    const kind = fc.constantFrom(...query1.JOIN_KINDS);
    const forms = [
      { print: query1.printSql, parse: query1.parseSql },
      { print: query1.printPipeline, parse: query1.parsePipeline },
    ];
    /** This function gives one text for rows with no order. */
    const bag = (rows: readonly (readonly unknown[])[]): string[] => rows.map((row) => JSON.stringify(row)).toSorted();
    await fc.assert(
      fc.property(dataArb, fc.constantFrom(...SHAPES), kind, kind, (data, shape, first, second) => {
        const document = { format: query1.QUERY_FORMAT, ...caseOf(shape, data, [first, second]).document } as query1.QueryDocument;
        const rows = rowsOf(data, document);
        // The pipeline form has no right and no full join.
        const outer = document.joins!.some((join) => join.kind === "right" || join.kind === "full");
        for (const { print, parse } of outer ? forms.slice(0, 1) : forms) {
          const parsed = parse(print(document));
          if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
          expect(parsed.query).toEqual(document);
        }
        const db = openDatabase(":memory:");
        try {
          for (const table of Object.keys(FIELDS) as Table[]) {
            const names = FIELDS[table].map((field) => field.name);
            db.exec(`CREATE TABLE "${table}" (_id TEXT, ${names.map((name) => `"${name}" ${name === "count" ? "NUMERIC" : "TEXT"}`).join(", ")})`);
            const insert = db.prepare(`INSERT INTO "${table}" VALUES (?${", ?".repeat(names.length)})`);
            for (const row of data[table]) insert.run(row.id, ...FIELDS[table].map((field) => sqlCell(field.type, row.values[field.name])));
          }
          const statement = db.prepare(query1.printSql(document));
          statement.setReturnArrays(true);
          expect(bag(statement.all() as unknown as unknown[][])).toEqual(bag(rows.map((row) => Object.values(row))));
        } finally {
          db.close();
        }
      }),
      { seed, numRuns: scaled(200) },
    );
  });
});

const DATA: Data = {
  orders: [
    { id: "o1", values: { part: "p1", count: 2 } },
    { id: "o2", values: { part: "p9", count: 1 } },
    { id: "o3", values: { count: 4 } },
  ],
  parts: [{ id: "p1", values: { name: "bolt", maker: "m1" } }],
  makers: [{ id: "m1", values: { name: "acme" } }],
};
const PART = (kind: query1.JoinKind) => ({ table: "parts", as: "p", kind, on: [{ left: "o.part", right: "p._id" }] });

describe("(b) a ref to a row that does not exist", () => {
  it("[QUERY.REF-JOIN] gives no row in an inner join", () => {
    expect(rowsOf(DATA, { from: { table: "orders", as: "o" }, joins: [PART("inner")], select: [{ column: "o._id", as: "order" }, { column: "p.name", as: "part" }] })).toEqual([{ order: "o1", part: "bolt" }]);
  });

  it("keeps the row with no values in a left join", () => {
    expect(rowsOf(DATA, { from: { table: "orders", as: "o" }, joins: [PART("left")], select: [{ column: "o._id", as: "order" }, { column: "p.name", as: "part" }] })).toEqual([
      { order: "o1", part: "bolt" },
      { order: "o2", part: null },
      { order: "o3", part: null },
    ]);
  });

  it("reads the columns of the linked rows in each later part of the query", () => {
    const document = {
      from: { table: "orders", as: "o" },
      joins: [PART("inner"), { table: "makers", as: "m", on: [{ left: "p.maker", right: "m._id" }] }],
      where: { "m.name": "acme" },
      group: { by: ["m.name"], totals: [{ as: "count", fn: "sum", column: "o.count" }] },
    };
    expect(rowsOf(DATA, document)).toEqual([{ "m.name": "acme", count: 2 }]);
  });
});

const TABLES: query1.QueryTables = new Map<string, readonly query1.QueryField[]>([
  ...(Object.entries(FIELDS) as [string, readonly query1.QueryField[]][]),
  ["notes", [{ name: "about", type: "ref" }, { name: "text", type: "text" }]],
]);
const problemsOf = (document: Record<string, unknown>): readonly query1.QueryProblem[] => {
  const result = query1.checkQuery({ format: query1.QUERY_FORMAT, ...document }, TABLES, filters);
  return result.ok ? [] : result.problems;
};

describe("(c) the checks of a join through a ref column", () => {
  it("takes a ref column with the _id of its table, in the two directions", () => {
    expect(problemsOf({ from: { table: "orders", as: "o" }, joins: [PART("inner")] })).toEqual([]);
    expect(problemsOf({ from: { table: "parts", as: "p" }, joins: [{ table: "orders", as: "o", on: [{ left: "p._id", right: "o.part" }] }] })).toEqual([]);
  });

  it("refuses a ref column with the _id of another table", () => {
    expect(problemsOf({ from: { table: "orders", as: "o" }, joins: [{ table: "makers", as: "m", on: [{ left: "o.part", right: "m._id" }] }] })).toEqual([
      { path: "/joins/0/on/0", problem: '"o.part" links to the rows of the table "parts", and "m._id" is the id of a row of "makers". Join a ref column with the "_id" of the table that it links to.' },
    ]);
  });

  it("refuses a ref column with no table, and tells the fix", () => {
    expect(problemsOf({ from: { table: "notes", as: "n" }, joins: [{ table: "parts", as: "p", on: [{ left: "n.about", right: "p._id" }] }] })).toEqual([
      { path: "/joins/0/on/0", problem: '"n.about" does not tell the table that it links to. Give its field the id of that table in "table".' },
    ]);
  });

  it("refuses two ref columns that link to different tables, and a ref column with a text column", () => {
    expect(problemsOf({ from: { table: "orders", as: "o" }, joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.maker" }] }] }).map((one) => one.problem)).toEqual([
      '"o.part" links to the rows of the table "parts", and "p.maker" links to the rows of "makers". Join two ref columns of one table.',
    ]);
    expect(problemsOf({ from: { table: "orders", as: "o" }, joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p.name" }] }] }).map((one) => one.problem)).toEqual([
      '"o.part" is of the type ref, and "p.name" is of the type text. Join two columns of one type.',
    ]);
  });
});

describe("(f) a join through a ref column in compileSqlite", () => {
  it("reads the columns of the linked rows in each later part of the query, as the evaluator does", () => {
    const document = {
      from: { table: "orders", as: "o" },
      joins: [PART("left"), { table: "makers", as: "m", kind: "left", on: [{ left: "p.maker", right: "m._id" }] }],
      compute: [{ as: "label", value: { op: "concat", args: [{ column: "m.name" }, { value: " " }, { column: "p.name" }] } }],
      where: { "o.count": { $gte: 2 } },
      group: { by: ["label"], totals: [{ as: "count", fn: "sum", column: "o.count" }] },
      order: [{ column: "count" }],
    };
    expect(storedRowsOf(DATA, document)).toEqual([{ label: "acme bolt", count: 2 }, { label: null, count: 4 }]);
    expect(storedRowsOf(DATA, document)).toEqual(rowsOf(DATA, document));
  });

  it("gives the problem of the checks for a ref join to the wrong table, and no SQL text", () => {
    const document = { format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" }, joins: [{ table: "makers", as: "m", on: [{ left: "o.part", right: "m._id" }] }] };
    expect(query1.compileSqlite(document, TABLES, STORED, filters)).toEqual({ ok: false, problems: [{ path: "/joins/0/on/0", problem: expect.stringContaining('Join a ref column with the "_id" of the table that it links to.') }] });
  });
});

describe("(d) the links of a query, for a form", () => {
  it("gives each ref column of the tables of a query, with the columns of the table that it links to", () => {
    const links = query1.linksOfQuery({ format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" }, joins: [PART("left")] }, TABLES);
    expect(links).toEqual([
      { column: "o.part", table: "parts", columns: [{ name: "name", type: "text" }, { name: "maker", type: "ref" }] },
      { column: "p.maker", table: "makers", columns: [{ name: "name", type: "text" }] },
    ]);
  });

  it("gives no link for a ref with no table or with a table that does not exist", () => {
    const tables = new Map([...TABLES, ["loose", [{ name: "to", type: "ref", table: "gone" }]]]);
    expect(query1.linksOfQuery({ format: query1.QUERY_FORMAT, from: { table: "notes" }, joins: [{ table: "loose", on: [{ left: "notes._id", right: "loose.to" }] }] }, tables)).toEqual([]);
  });

  it("gives the join that follows a link, and the query then reads the columns of the linked row", () => {
    const [link] = query1.linksOfQuery({ format: query1.QUERY_FORMAT, from: { table: "orders", as: "o" } }, TABLES);
    const join = query1.joinOfLink(link!, "p", "left");
    expect(join).toEqual(PART("left"));
    expect(problemsOf({ from: { table: "orders", as: "o" }, joins: [join], select: [{ column: "p.name" }] })).toEqual([]);
  });
});
