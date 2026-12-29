import * as fc from "fast-check";
import { FIELDS, TABLES, VALUES, type Type } from "./query-documents.test-support.ts";
import * as query1 from "./query.ts";

/**
 * The catalog, the rows and the renames of the tests of query-names.ts.
 *
 * The catalog has the three tables of `documentArb`, and a link of each cardinality. Two links go from a table to the same table.
 * A row has its cells under the ids of the columns, as a store that does not know the names.
 * This module is only an input of the tests. Do not import it in the source.
 */

/** This function gives an id in the form of a catalog: a prefix and ten characters. */
export const idOf = (prefix: "tbl" | "col" | "lnk", text: string): string => `${prefix}-${text.toLowerCase().replaceAll(/[^a-z0-9]/g, "0").padStart(10, "0").slice(-10)}`;

type Column = query1.QueryCatalogColumn;
type Link = query1.QueryCatalogLink;

const [ORDERS, PARTS, GROUP] = TABLES.map((name) => idOf("tbl", name)) as [string, string, string];
const LINKS: readonly Link[] = [
  { id: idOf("lnk", "holds"), cardinality: "one-to-many", left: { table: ORDERS, name: "parts" }, right: { table: PARTS } },
  { id: idOf("lnk", "tree"), cardinality: "one-to-many", left: { table: GROUP, name: "children" }, right: { table: GROUP } },
  { id: idOf("lnk", "main"), cardinality: "one-to-one", left: { table: GROUP, name: "main order" }, right: { table: ORDERS } },
  { id: idOf("lnk", "member"), cardinality: "many-to-many", left: { table: ORDERS, name: "groups" }, right: { table: GROUP, name: "orders" } },
  { id: idOf("lnk", "uses"), cardinality: "many-to-many", left: { table: PARTS, name: "uses" }, right: { table: PARTS, name: "used by" } },
];
const [HOLDS, TREE, MAIN, MEMBER, USES] = LINKS.map((link) => link.id) as [string, string, string, string, string];
const MEMBERS = idOf("tbl", "members");
const USE_PAIRS = idOf("tbl", "use-pairs");

const refColumn = (name: string, table: string, link: string, side: query1.LinkSide): Column => ({ id: idOf("col", `${name}x${table.slice(-5)}`), table, name, type: "ref", order: 10, link, side });

/** The catalog of the tests. The records are not in the order of the columns, and one column is dropped. */
export const CATALOG: query1.QueryCatalog = {
  tables: [
    ...TABLES.map((name) => ({ id: idOf("tbl", name), name, kind: "table" })),
    { id: MEMBERS, name: "members", kind: "join", link: MEMBER },
    { id: USE_PAIRS, name: "use-pairs", kind: "join", link: USES },
  ],
  columns: [
    refColumn("holder", PARTS, HOLDS, "left"),
    refColumn("parent", GROUP, TREE, "left"),
    refColumn("main", ORDERS, MAIN, "left"),
    refColumn("order", MEMBERS, MEMBER, "left"),
    refColumn("group", MEMBERS, MEMBER, "right"),
    refColumn("user", USE_PAIRS, USES, "left"),
    refColumn("used", USE_PAIRS, USES, "right"),
    { id: idOf("col", "role"), table: MEMBERS, name: "role", type: "text", order: 12 },
    ...TABLES.flatMap((name, t) => FIELDS.map((field, i): Column => ({ id: idOf("col", `${field.name}x${t}`), table: idOf("tbl", name), name: field.name, type: field.type, order: i }))),
    { id: idOf("col", "gone"), table: ORDERS, name: "gone", type: "text", order: 3, dropped: true },
  ],
  links: LINKS,
};

/** The rows of each table, by the id of the table. The cells have the ids of the columns. */
export type Rows = ReadonlyMap<string, readonly query1.QueryRow[]>;

/** The rows of the tests. A ref cell has the id of a row, the id of a row that does not exist, or no value. */
export const rowsArb: fc.Arbitrary<Rows> = fc
  .tuple(
    ...CATALOG.tables.map(({ id }) => {
      const cells = CATALOG.columns.filter((column) => column.table === id).map((column) => [column.id, column.type === "ref" ? fc.constantFrom("r0", "r1", "r2", "r9") : VALUES[column.type as Type]] as const);
      return fc.array(fc.record(Object.fromEntries(cells) as Record<string, fc.Arbitrary<unknown>>, { requiredKeys: [] }), { maxLength: 4 });
    }),
  )
  .map((lists) => new Map(lists.map((rows, i) => [CATALOG.tables[i]!.id, rows.map((values, n) => ({ id: `r${n}`, values }))])));

/** This function gives the tables of the evaluator, with the names of a catalog or with its ids. */
export function tablesFor(catalog: query1.QueryCatalog, rows: Rows, spelling: query1.QuerySpelling): ReadonlyMap<string, query1.QueryTableData> {
  const spell = (record: { readonly id: string; readonly name: string }): string => (spelling === "ids" ? record.id : record.name);
  const fields = query1.tablesOfCatalog(catalog, spelling);
  const columns = new Map(catalog.columns.map((column) => [column.id, spell(column)]));
  return new Map(
    catalog.tables.map((table) => [
      spell(table),
      { fields: fields.get(spell(table))!, rows: (rows.get(table.id) ?? []).map((row) => ({ id: row.id, values: Object.fromEntries(Object.entries(row.values).map(([id, cell]) => [columns.get(id)!, cell])) })) },
    ]),
  );
}

// The pools have the current names, so a rename can give two records the names of each other. They also have short names and computed columns of the queries.
const TABLE_POOL = [...CATALOG.tables.map((table) => table.name), "a", "b-c", "select", "s0", "s1", "g0", "cost0", "x1", "new-name", "parts"];
const COLUMN_POOL = [...FIELDS.map((field) => field.name), "holder", "parent", "main", "role", "user", "used", "group", "new_name", "due date", "Total", "x$", "é"];

/** The catalog after a random rename of each table, column and side of a link. Two names of one table are different. */
export const renamedArb: fc.Arbitrary<query1.QueryCatalog> = fc
  .tuple(fc.shuffledSubarray(TABLE_POOL, { minLength: CATALOG.tables.length }), fc.tuple(...CATALOG.tables.map(() => fc.shuffledSubarray(COLUMN_POOL, { minLength: 12 }))))
  .map(([tables, names]): query1.QueryCatalog => {
    const pools = new Map(CATALOG.tables.map((table, i) => [table.id, [...names[i]!]]));
    const side = (one: query1.QueryCatalogSide): query1.QueryCatalogSide => (one.name === undefined ? one : { ...one, name: pools.get(one.table)!.pop()! });
    return {
      tables: CATALOG.tables.map((table, i) => ({ ...table, name: tables[i]! })),
      columns: CATALOG.columns.map((column) => (column.dropped ? column : { ...column, name: pools.get(column.table)!.pop()! })),
      links: CATALOG.links.map((link) => ({ ...link, left: side(link.left), right: side(link.right) })),
    };
  });

/** One step of a test: its document, its link and the side that it goes to. */
export interface StepCase {
  readonly step: query1.QueryStep;
  readonly link: query1.QueryCatalogLink;
  readonly to: query1.LinkSide;
}

/** The name of each link from each table, as a person writes it in `CATALOG`. */
const VIAS = new Map<string, readonly (readonly [via: string, link: string, to: query1.LinkSide])[]>([
  [ORDERS, [["parts", HOLDS, "right"], ["main", MAIN, "left"], ["groups", MEMBER, "right"]]],
  [PARTS, [["holder", HOLDS, "left"], ["uses", USES, "right"], ["used by", USES, "left"]]],
  [GROUP, [["children", TREE, "right"], ["parent", TREE, "left"], ["main order", MAIN, "right"], ["orders", MEMBER, "left"]]],
]);

/** One choice of a step: the table before the step, the link, the kind, and a name for the pairs. */
interface Choice {
  readonly of: number;
  readonly via: number;
  readonly kind: query1.JoinKind | undefined;
  readonly pairs: boolean;
}
/** This function gives the choices of the steps of one query. */
export const choicesArb = (minLength: number, kinds: readonly query1.JoinKind[] = query1.JOIN_KINDS): fc.Arbitrary<readonly Choice[]> => fc.array(fc.record({ of: fc.nat(), via: fc.nat(), kind: fc.constantFrom(undefined, ...kinds), pairs: fc.boolean() }), { minLength, maxLength: 2 });

/** This function gives steps after some tables. `tables` has the short name and the id of each table before the steps. */
export function stepsAfter(tables: readonly (readonly [alias: string, table: string])[], choices: readonly Choice[]): StepCase[] {
  const known = [...tables];
  return choices.map(({ of, via, kind, pairs }, i) => {
    const [alias, table] = known[of % known.length]!;
    const links = VIAS.get(table)!;
    const [name, id, to] = links[via % links.length]!;
    const link = LINKS.find((one) => one.id === id)!;
    known.push([`s${i}`, link[to].table]);
    return { link, to, step: { of: alias, via: name, as: `s${i}`, ...(pairs && link.cardinality === "many-to-many" && { pairs: `g${i}` }), ...(kind !== undefined && { kind }) } };
  });
}

/**
 * This function adds steps to a document, and parts that read the columns of the steps.
 * With `sets`, each query gets steps of its own tables, and no new column of the result, so the sides keep the same columns.
 */
export function withSteps(document: query1.QueryDocument, choices: readonly Choice[]): query1.NamedQuery {
  if (choices.length === 0) return document;
  if (document.sets === undefined) return bodyWithSteps(document, choices, true);
  // A step adds columns to a result with no select and no group.
  if ([document, ...document.sets.map((set) => set.query)].some((body) => body.select === undefined && body.group === undefined)) return document;
  return { ...bodyWithSteps(document, choices, false), sets: document.sets.map((set) => ({ op: set.op, query: bodyWithSteps(set.query, choices, false) })) };
}

/** This function adds steps to one query. With `shown`, its `select` gets the columns of the steps. */
function bodyWithSteps<T extends query1.QueryBody>(document: T, choices: readonly Choice[], shown: boolean): T & query1.NamedQueryBody {
  const tables = [document.from, ...(document.joins ?? [])].map((ref) => [ref.as ?? ref.table, idOf("tbl", ref.table)] as const);
  const cases = stepsAfter(tables, choices);
  const steps = cases.map((one) => one.step);
  const reads = cases.flatMap(({ step: { as, pairs }, link }) => [`${as}.word`, ...(pairs === undefined ? [] : [`${pairs}.${link.id === MEMBER ? "role" : "user"}`])]);
  // A filter has at most 64 clauses, so a document with its own filter gets no second one.
  const filter = { $or: reads.flatMap((name) => [{ [name]: { $exists: true } }, { [name]: null }]) };
  return {
    ...document,
    joins: [...(document.joins ?? []), ...steps],
    where: document.where ?? filter,
    ...(shown && document.select !== undefined && document.group === undefined && { select: [...document.select, ...reads.map((column) => ({ column }))] }),
  };
}
