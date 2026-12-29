/**
 * The reads of a stored query and of a stored formula (query-reads.ts).
 *
 * - The reads of a query are the references that `bindQuery` writes. The test finds them with no knowledge of the parts of a query.
 * - The reads of a formula are the places that `nameProgram` changes.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scaled } from "./corpus.test-support.ts";
import { documentArb } from "./query-documents.test-support.ts";
import { CATALOG, choicesArb, idOf, withSteps } from "./query-names.test-support.ts";
import * as query1 from "./query.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 reads") | 0]);

const pathText = (path: readonly (string | number)[]): string => JSON.stringify(path);

const KINDS = { tbl: "tables", col: "columns", lnk: "links" } as const;

/**
 * This function gives each id of a stored document with its place: a text or a key that is an id, or that ends with a dot and an id.
 * The field `of` of a step has a short name. A table with no `as` has its id as its short name, and that is not one more read.
 */
function idsIn(value: unknown, path: readonly (string | number)[] = []): string[] {
  const idIn = (text: string, at: readonly (string | number)[]): string[] => {
    const id = /(?:^|\.)((tbl|col|lnk)-[a-z0-9]{10})$/.exec(text);
    return id === null ? [] : [`${KINDS[id[2] as keyof typeof KINDS]} ${id[1]} ${pathText(at)}`];
  };
  if (typeof value === "string") return idIn(value, path);
  if (Array.isArray(value)) return value.flatMap((one: unknown, i) => idsIn(one, [...path, i]));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, one]) => [...idIn(key, [...path, key]), ...(key === "of" ? [] : idsIn(one, [...path, key]))]);
}

const readTexts = (reads: readonly query1.QueryRead[]): string[] => reads.map(({ kind, id, path }) => `${kind} ${id} ${pathText(path)}`);

/** This function gives the place of each value that two documents of one form do not share. */
function changedPlaces(before: unknown, after: unknown, path: readonly (string | number)[] = []): string[] {
  if (typeof before !== "object" || before === null) return Object.is(before, after) ? [] : [pathText(path)];
  const at = (key: string): string | number => (Array.isArray(before) ? Number(key) : key);
  return Object.entries(before).flatMap(([key, one]) => changedPlaces(one, (after as Readonly<Record<string, unknown>>)[key], [...path, at(key)]));
}

const TABLE = CATALOG.tables[0]!.id;
const COLUMNS = CATALOG.columns.filter((column) => column.table === TABLE && column.dropped !== true).map((column) => column.id);

/** The programs of the tests, with literals that have the form of a read. */
const programArb: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  ref: fc.record({ tag: fc.constant("ref"), path: fc.tuple(fc.constantFrom(...COLUMNS), fc.constantFrom("x", ...COLUMNS)) }),
  lit: fc.record({ tag: fc.constant("lit"), value: fc.oneof(fc.integer(), tie("ref")) }),
  app: fc.record({ tag: fc.constant("app"), op: fc.constant("add"), args: fc.array(tie("node"), { maxLength: 3 }) }),
  let: fc.record({ tag: fc.constant("let"), bind: fc.dictionary(fc.constantFrom("a", "b"), tie("node"), { noNullPrototype: true }), body: tie("node") }),
  node: fc.oneof({ depthSize: "small" }, tie("ref"), tie("lit"), tie("app"), tie("let")),
})).node;

describe.each(SEEDS)("the reads of a stored document, seed %i", (seed) => {
  it("[QUERY.IDS-READS] gives each id of a stored query one time with its place, also in the queries of sets", async () => {
    let inSets = 0;
    await fc.assert(
      fc.property(documentArb(), choicesArb(0), (document, choices) => {
        const stored = query1.bindQuery(withSteps(document, choices), CATALOG);
        if (!stored.ok) throw new Error(JSON.stringify(stored.problems));
        const reads = query1.readsOfQuery(stored.query);
        if (reads.some(({ path }) => path[0] === "sets")) inSets++;
        expect(readTexts(reads).toSorted()).toEqual(idsIn(stored.query).toSorted());
      }),
      { seed, numRuns: scaled(400) },
    );
    expect(inSets).toBeGreaterThan(20);
  });

  it("[QUERY.IDS-READS] gives exactly the places of a formula that nameProgram changes", async () => {
    let found = 0;
    await fc.assert(
      fc.property(programArb, (program) => {
        const named = query1.nameProgram(program, TABLE, CATALOG);
        if (!named.ok) throw new Error(JSON.stringify(named.problems));
        const reads = query1.readsOfProgram(program);
        found += reads.length;
        expect(reads.map(({ path }) => pathText(path))).toEqual(changedPlaces(program, named.program));
        for (const { kind, id } of reads) expect([kind, COLUMNS.includes(id)]).toEqual(["columns", true]);
      }),
      { seed, numRuns: scaled(300) },
    );
    expect(found).toBeGreaterThan(100);
  });

  it("[QUERY.IDS-READS] gives a list for each JSON value", async () => {
    const parts = ["from", "joins", "on", "compute", "value", "args", "where", "$or", "group", "by", "totals", "having", "order", "select", "sets", "query", "column", "table", "via", "tag", "path"];
    const { tree } = fc.letrec((tie) => ({
      tree: fc.oneof({ depthSize: "medium" }, fc.jsonValue(), fc.array(tie("tree"), { maxLength: 3 }), fc.dictionary(fc.constantFrom(...parts), tie("tree"), { maxKeys: 6 })),
    }));
    await fc.assert(
      fc.property(tree, (value) => {
        expect(Array.isArray(query1.readsOfQuery(value))).toBe(true);
        expect(Array.isArray(query1.readsOfProgram(value))).toBe(true);
      }),
      { seed, numRuns: scaled(300) },
    );
  });
});

describe("the reads of one document", () => {
  const [O, P, C, D, L] = [idOf("tbl", "o"), idOf("tbl", "p"), idOf("col", "c"), idOf("col", "d"), idOf("lnk", "l")];

  it("gives the reads in the order of the parts of a query, and no computed column, total or row id", () => {
    const query = {
      format: "query/1",
      bound: true,
      sets: [{ op: "union", query: { from: { table: P }, select: [{ column: `p.${D}` }] } }],
      select: [{ column: `o.${C}` }, { column: "o._id" }, { column: "sum" }],
      order: [{ column: "sum" }, { column: `o.${D}` }],
      group: { by: [`o.${C}`, "sum"], totals: [{ as: "n", fn: "count" }, { as: "t", fn: "sum", column: `o.${D}` }], compute: [{ as: "x", value: { column: `o.${C}` } }], having: { n: 1, [`o.${D}`]: 2 } },
      where: { [`o.${C}`]: { $gt: 1 }, $or: [{ $and: [{ [`o.${D}`]: 1 }] }], sum: 3 },
      compute: [{ as: "sum", value: { op: "add", args: [{ column: `o.${C}` }, { value: `o.${D}` }] } }],
      joins: [{ of: "o", via: L, to: "right", as: "l" }, { table: P, as: "p", on: [{ left: `o.${C}`, right: "p._id" }] }],
      from: { table: O, as: "o" },
    };
    expect(query1.readsOfQuery(query).map(({ kind, id, path }) => `${kind} ${id} ${path.join("/")}`)).toEqual([
      `tables ${O} from/table`,
      `links ${L} joins/0/via`,
      `tables ${P} joins/1/table`,
      `columns ${C} joins/1/on/0/left`,
      `columns ${C} compute/0/value/args/0/column`,
      `columns ${C} where/o.${C}`,
      `columns ${D} where/$or/0/$and/0/o.${D}`,
      `columns ${C} group/by/0`,
      `columns ${D} group/totals/1/column`,
      `columns ${C} group/compute/0/value/column`,
      `columns ${D} group/having/o.${D}`,
      `columns ${D} order/1/column`,
      `columns ${C} select/0/column`,
      `tables ${P} sets/0/query/from/table`,
      `columns ${D} sets/0/query/select/0/column`,
    ]);
  });

  it("gives no read for a part of a wrong form", () => {
    const bad = [undefined, null, 1, "a.C1", [], {}, [null], [1], [{}]];
    for (const one of bad) {
      expect(query1.readsOfQuery(one)).toEqual([]);
      const filter = typeof one === "string" ? one : [one];
      expect(query1.readsOfQuery({ from: one, joins: one, compute: one, where: filter, group: one, order: one, select: one, sets: one })).toEqual([]);
    }
    expect(query1.readsOfQuery({ joins: [{ on: [1, {}] }], compute: [{ value: 1 }], group: { by: [1], having: 1 }, sets: [{ query: 1 }] })).toEqual([]);
    for (const one of [...bad, { tag: "ref" }, { tag: "ref", path: "C1" }, { tag: "ref", path: [] }, { tag: "ref", path: [1] }]) expect(query1.readsOfProgram(one)).toEqual([]);
  });

  it("reads a program of each depth", () => {
    let program: unknown = { tag: "ref", path: [C] };
    for (let i = 0; i < 2000; i++) program = { tag: "app", op: "not", args: [program] };
    expect(query1.readsOfProgram(program)).toMatchObject([{ id: C }]);
  });
});
