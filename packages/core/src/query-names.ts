/**
 * The names and the ids of a query: `query/1` with steps along links, and its stored form.
 *
 * A saved query with names breaks when a person renames a table, a column or a link. Thus a store keeps the query with ids.
 *
 * | Form | What it has | Who uses it |
 * | --- | --- | --- |
 * | `NamedQuery` | The current names, and steps along links | A person or a program writes it. |
 * | `StoredQuery` | `bound: true`, and the id of each table, column and link | A store keeps it. A rename does not change it. |
 * | `QueryDocument` | Plain joins only | The checks, the evaluator, the text forms and the SQL compiler read it. |
 *
 * - `bindQuery` changes names to ids, and `nameQuery` changes ids to the current names. The two give the first query back.
 * - `expandQuery` changes each step to one or two plain joins. It takes the two forms, and it keeps their names or ids.
 *   Thus the evaluator does not know a step, and a query can also run on ids.
 * - `bindProgram` and `nameProgram` do the same for a formula: a program as data, where `{ "tag": "ref", "path": ["price"] }` reads a column.
 *
 * A step follows a link by its name:
 *
 * ```json
 * { "of": "p", "via": "beds", "as": "b", "pairs": "g" }
 * ```
 *
 * - `of` is the short name of a table before the step. `via` is the name that this table gives to the other side of the link.
 *   For a link with a `ref` column, the table with the column gives the name of the column.
 * - `as` is the short name of the table that the step adds. It is necessary.
 * - A link from many rows to many rows keeps its pairs in a join table. `pairs` gives that table a short name, and the query then reads the data of the link, for example `g.role`.
 * - In the stored form, `via` is the id of the link, and `to` is the side that the step goes to. A link of a table to itself needs `to`.
 * - A step along a link with pairs gives one row for each pair. With the kind `left`, a pair to a row that does not exist also gives a row.
 *
 * Each query of `sets` has its own tables and short names. Each function changes it as it changes the first query, and it can have steps.
 *
 * A query in a query (a named part, the query of a table or of a filter) has its own tables and short names too, and plain joins only.
 * A step cannot start at the rows of such a query, because they have no link.
 *
 * The rules of the names:
 *
 * - The catalog is an input (`QueryCatalog`). Only its live records have names. The functions change nothing and have no store.
 * - A table with no `as` has its name as its short name, and in the stored form its id. After a rename, the short name is the new name.
 *   When another part of the query has that name, `nameQuery` gives the table a new short name in `as`.
 * - A column of the result with no `as` has the name of the column. Thus a rename changes that name, and the values stay.
 * - The short names, the named parts and their columns are names of the query. So are the computed columns, the elements of lists, the totals and the windows. No function changes them to ids.
 * - A problem has its place in the document that the caller gave.
 *
 * Each call makes one span and one point of a histogram (query-telemetry.ts). They have no name, no id and no value.
 */

import { fieldOf, isRecord } from "@mark1russell7/optional/read";
import { pointerText } from "@mark1russell7/optional/schema";
import {
  aliasOf,
  COLUMN,
  columnsOfTable,
  deeperThan,
  isQueryOperand,
  documentReader,
  documentSchema,
  JOIN_KINDS,
  LOGICAL,
  MAX_QUERY_JOINS,
  MAX_QUERY_SELECT,
  objectSchema,
  QUERY_FORMAT,
  ROW_ID_COLUMN,
  TABLE,
  type JoinKind,
  type QueryBody,
  type QueryCompute,
  type QueryDocument,
  type QueryExpression,
  type QueryField,
  type QueryFilter,
  type QueryGroup,
  type QueryJoin,
  type QueryPart,
  type QueryProblem,
  type QuerySelect,
  type QuerySet,
  type QueryTable,
  type QueryTables,
  type QueryWindow,
} from "./query-document.ts";
import { observeNames, type QueryNameOperation } from "./query-telemetry.ts";

/** The sides of a link. In a link from one row to many rows, the left side has the one row, and the right table has the `ref` column. */
export const LINK_SIDES = ["left", "right"] as const;

/** One side of a link. */
export type LinkSide = (typeof LINK_SIDES)[number];

/** The fields of each record of a catalog. A dropped record stays in the catalog, and no query can read it. */
export interface QueryCatalogRecord {
  /** The identity of the record. It does not change. */
  readonly id: string;
  readonly dropped?: boolean | undefined;
}

/** One table of a catalog. */
export interface QueryCatalogTable extends QueryCatalogRecord {
  /** The current name. A person can change it. */
  readonly name: string;
  /** The kind `join` is the join table of a link. */
  readonly kind?: string | undefined;
  /** For a join table: the id of the link that owns it. */
  readonly link?: string | undefined;
}

/** One column of a catalog. */
export interface QueryCatalogColumn extends QueryCatalogRecord {
  /** The id of the table of the column. */
  readonly table: string;
  /** The current name. A person can change it. */
  readonly name: string;
  /** One of `QUERY_COLUMN_TYPES`, `QUERY_LIST_TYPE`, or the type of a column that a query cannot read. */
  readonly type: string;
  /** The type of the elements of a list, one of `QUERY_COLUMN_TYPES`. */
  readonly items?: string | undefined;
  /** The place of the column in its table. */
  readonly order?: number | undefined;
  /** For a `ref` column: the id of its link. */
  readonly link?: string | undefined;
  /** For a `ref` column: the side that the column points to. */
  readonly side?: LinkSide | undefined;
}

/** One side of a link in a catalog. */
export interface QueryCatalogSide {
  /** The id of the table of this side. */
  readonly table: string;
  /** The name that a row of this table gives to the other side. The table with the `ref` column of a link has no name here, because the column has it. */
  readonly name?: string | undefined;
}

/** One link of a catalog. */
export interface QueryCatalogLink extends QueryCatalogRecord {
  /** `many-to-many` has a join table with a `ref` column for each side. Each other cardinality has one `ref` column in the right table. */
  readonly cardinality: "one-to-one" | "one-to-many" | "many-to-many";
  readonly left: QueryCatalogSide;
  readonly right: QueryCatalogSide;
}

/**
 * The catalog of a store, as an input: its tables, columns and links, each with an id that does not change.
 * The type is structural. Thus a caller gives its catalog as it is, also with more fields.
 */
export interface QueryCatalog {
  readonly tables: readonly QueryCatalogTable[];
  readonly columns: readonly QueryCatalogColumn[];
  readonly links: readonly QueryCatalogLink[];
}

/** One step along a link, with the name of the link. */
export interface QueryStep {
  /** The short name of a table before this step. */
  readonly of: string;
  /** The name that the table of `of` gives to the other side of the link. In the stored form, the id of the link. */
  readonly via: string;
  /** The short name of the table that the step adds. */
  readonly as: string;
  /** The short name of the join table of a link from many rows to many rows. With it, the query reads the data of the link. */
  readonly pairs?: string | undefined;
  /** The default is `inner`. */
  readonly kind?: JoinKind | undefined;
}

/** One step along a link in the stored form. */
export interface StoredQueryStep extends QueryStep {
  /** The side of the link that the step goes to. */
  readonly to: LinkSide;
}

/** One query of `sets` with the current names. */
export interface NamedQueryBody extends Omit<QueryBody, "joins"> {
  readonly joins?: readonly (QueryJoin | QueryStep)[] | undefined;
}

/** One query of `sets` in the stored form. */
export interface StoredQueryBody extends Omit<QueryBody, "joins"> {
  readonly joins?: readonly (QueryJoin | StoredQueryStep)[] | undefined;
}

/** A query with the current names. An item of `joins` is a plain join or a step along a link. Each `QueryDocument` is a good `NamedQuery`. */
export interface NamedQuery extends Omit<QueryDocument, "joins" | "sets">, NamedQueryBody {
  readonly sets?: readonly { readonly op: QuerySet["op"]; readonly query: NamedQueryBody }[] | undefined;
  readonly bound?: undefined;
}

/** The stored form of a query: the id of each table, column and link is in the place of its name. */
export interface StoredQuery extends Omit<QueryDocument, "joins" | "sets">, StoredQueryBody {
  readonly sets?: readonly { readonly op: QuerySet["op"]; readonly query: StoredQueryBody }[] | undefined;
  readonly bound: true;
}

/** The result of an operation on a query: the query in its new form, or each problem with its place. */
export type RespelledQuery<T> = { readonly ok: true; readonly query: T } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** The result of an operation on a program: the program in its new form, or each problem with its place. */
export type RespelledProgram = { readonly ok: true; readonly program: unknown } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** What a document has in the place of each record: its name or its id. */
export type QuerySpelling = "names" | "ids";

/** The deepest nesting of a program. */
const MAX_PROGRAM_DEPTH = 256;

// The read of a property in the argument of a pure call stays in a bundle. Thus the call is in a function.
const TABLE_NAME = /* @__PURE__ */ (() => new RegExp(TABLE.pattern))();
const VIA = { type: "string", minLength: 1, maxLength: 100 };

/** This function gives the schema of an item of `joins`: an item with `via` is a step, and each other item is a join. */
const stepOr =
  (required: readonly string[], more: Readonly<Record<string, unknown>>) =>
  (join: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
    type: "object",
    if: { required: ["via"] },
    then: objectSchema(["of", "via", ...required, "as"], { of: TABLE, via: VIA, ...more, as: TABLE, pairs: TABLE, kind: { enum: JOIN_KINDS } }),
    else: join,
  });

/** The JSON Schema (draft 2020-12) of a `NamedQuery`. */
export const NAMED_QUERY_SCHEMA: Readonly<Record<string, unknown>> = /* @__PURE__ */ documentSchema({ title: "A query over tables, with steps along links", join: /* @__PURE__ */ stepOr([], {}), fields: {} });

/** The JSON Schema (draft 2020-12) of a `StoredQuery`. */
export const STORED_QUERY_SCHEMA: Readonly<Record<string, unknown>> = /* @__PURE__ */ documentSchema({
  title: "A stored query over tables, with ids",
  join: /* @__PURE__ */ stepOr(["to"], { to: { enum: LINK_SIDES } }),
  fields: { bound: { const: true } },
});

const readNamed = /* @__PURE__ */ documentReader<NamedQuery>(NAMED_QUERY_SCHEMA);

/** This function reads a `NamedQuery` and checks its form only. A text form with steps along links uses it. */
export function parseNamedQuery(value: unknown): RespelledQuery<NamedQuery> {
  return readNamed(value);
}
const readStored = /* @__PURE__ */ documentReader<StoredQuery>(STORED_QUERY_SCHEMA);

type Path = readonly (string | number)[];
type AnyStep = QueryStep & { readonly to?: LinkSide | undefined };
type AnyQuery = NamedQuery | StoredQuery;

const isStep = (join: QueryJoin | QueryStep): join is QueryStep => "via" in join;
const otherSide = (side: LinkSide): LinkSide => (side === "left" ? "right" : "left");
const quotedList = (names: readonly string[]): string => (names.length === 0 ? "It has none." : `Use one of: ${names.join(", ")}.`);

/** This function gives the count of the edits that change one text into another: the Levenshtein distance of their code points. */
function editsBetween(a: string, b: string): number {
  const [left, right] = [[...a], [...b]];
  let row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (const [i, one] of left.entries()) {
    const next = [i + 1];
    for (const [j, other] of right.entries()) next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (one === other ? 0 : 1)));
    row = next;
  }
  return row[right.length]!;
}

/**
 * This function gives the names of `known` that are near `name`, the nearest first. A name is near when one edit changes it into `name`.
 * A name of more than four characters can also have two edits. Small and capital letters are equal here.
 */
export function nearNames(name: string, known: readonly string[]): string[] {
  const most = [...name].length > 4 ? 2 : 1;
  const ranked = known.map((one) => ({ one, edits: editsBetween(one.toLowerCase(), name.toLowerCase()) })).filter(({ edits }) => edits > 0 && edits <= most);
  return ranked.toSorted((a, b) => a.edits - b.edits).map(({ one }) => one).slice(0, 3);
}

/** This function gives the words of a name that does not exist: the near names first, and then each name. */
const unknownName = (name: string, known: readonly string[]): string => {
  const near = nearNames(name, known);
  return `${near.length === 0 ? "" : `The near names are: ${near.join(", ")}. `}${quotedList(known)}`;
};

/** The end of a step: its link, its side, its table, and the columns that hold the link. */
interface Followed {
  readonly link: QueryCatalogLink;
  readonly to: LinkSide;
  readonly table: QueryCatalogTable;
  /** The join table of a link from many rows to many rows. */
  readonly pairs: QueryCatalogTable | undefined;
  /** The `ref` columns of the link, by the side that each one points to. */
  readonly refs: ReadonlyMap<LinkSide | undefined, QueryCatalogColumn>;
}

/** The live records of a catalog. A document finds them by their names or by their ids. */
class LiveCatalog {
  private readonly tables: Readonly<Record<QuerySpelling, ReadonlyMap<string, QueryCatalogTable>>>;
  private readonly columns: ReadonlyMap<string, readonly QueryCatalogColumn[]>;
  private readonly links: readonly QueryCatalogLink[];

  constructor(catalog: QueryCatalog) {
    const live = <T extends QueryCatalogRecord>(records: readonly T[]): T[] => records.filter((one) => one.dropped !== true);
    const tables = live(catalog.tables);
    this.tables = { ids: new Map(tables.map((one) => [one.id, one])), names: new Map(tables.map((one) => [one.name, one])) };
    this.columns = Map.groupBy(live(catalog.columns).toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0)), (one) => one.table);
    this.links = live(catalog.links);
  }

  all(): QueryCatalogTable[] {
    return [...this.tables.ids.values()];
  }
  table(by: QuerySpelling, ref: string): QueryCatalogTable | undefined {
    return this.tables[by].get(ref);
  }
  columnsOf(table: QueryCatalogTable): readonly QueryCatalogColumn[] {
    return this.columns.get(table.id) ?? [];
  }
  column(by: QuerySpelling, table: QueryCatalogTable, ref: string): QueryCatalogColumn | undefined {
    return this.columnsOf(table).find((one) => spell(by, one) === ref);
  }

  /** This function gives the `ref` columns that hold a link: those of its join table, or the one of its right table. */
  private refsOf(link: QueryCatalogLink, pairs: QueryCatalogTable | undefined): readonly QueryCatalogColumn[] {
    const holder = pairs ?? this.table("ids", link.right.table);
    return holder === undefined ? [] : this.columnsOf(holder).filter((one) => one.link === link.id);
  }

  /** This function gives the name that the table of a side gives to the other side of a link. */
  nameOf(link: QueryCatalogLink, side: LinkSide): string | undefined {
    return link.cardinality !== "many-to-many" && side === "right" ? this.refsOf(link, undefined)[0]?.name : link[side].name;
  }

  /** This function gives the links that start at a table, each with the side that it goes to and its name. */
  linksFrom(table: QueryCatalogTable): { readonly link: QueryCatalogLink; readonly to: LinkSide; readonly name: string | undefined }[] {
    return this.links.flatMap((link) => LINK_SIDES.filter((side) => link[side].table === table.id).map((side) => ({ link, to: otherSide(side), name: this.nameOf(link, side) })));
  }

  /** This function gives the end of a link, or undefined when the catalog does not have each record of the link. */
  follow(link: QueryCatalogLink, to: LinkSide): Followed | undefined {
    const table = this.table("ids", link[to].table);
    const isMany = link.cardinality === "many-to-many";
    const pairs = isMany ? this.all().find((one) => one.kind === "join" && one.link === link.id) : undefined;
    const refs = new Map((isMany && pairs === undefined ? [] : this.refsOf(link, pairs)).map((one) => [one.side, one]));
    return table === undefined || !refs.has("left") || (isMany && !refs.has("right")) ? undefined : { link, to, table, pairs, refs };
  }
}

/** This function gives the name or the id of a record. */
function spell(spelling: QuerySpelling, record: { readonly id: string; readonly name: string }): string {
  return spelling === "ids" ? record.id : record.name;
}

/** This function gives a name that the query does not have: the start, or the start with a number. A short name has 40 characters at most. */
function freshName(start: string, taken: Set<string>): string {
  let name = start.slice(0, 40);
  for (let n = 2; taken.has(name); n++) name = `${start.slice(0, 40 - `-${n}`.length)}-${n}`;
  taken.add(name);
  return name;
}

/** One table of the query: its record, and its short name in the new form. */
interface Bound {
  readonly table: QueryCatalogTable;
  alias: string;
}

/** The change of one document from one spelling to another. With one spelling two times, it only checks the names and finds the steps. */
class Respelling {
  readonly problems: QueryProblem[] = [];
  /** The ends of the steps, by their places in `joins`. */
  readonly steps = new Map<number, Followed>();
  /** The names of the new form in small letters: the short names, and the names of the new columns. */
  readonly taken = new Set<string>();
  /** The tables of the query, by their short names in the document of the caller. An unknown table has undefined, and its columns give no more problems. */
  readonly bound = new Map<string, Bound | undefined>();
  private readonly catalog: LiveCatalog;
  private readonly from: QuerySpelling;
  private readonly to: QuerySpelling;
  /** The place of this query in the document. */
  private readonly base: Path;
  /** The changes of the queries of `sets`, in their order. Each one has its own short names. */
  readonly members: Respelling[] = [];
  /** The changes of the queries in this query. They have no steps. */
  readonly inner: Respelling[] = [];
  /** The names of the named parts of the document. */
  private parts: ReadonlySet<string>;
  /** The short names of the parts and of the queries in the place of a table. The catalog does not know their columns. */
  readonly rows = new Set<string>();

  constructor(catalog: LiveCatalog, from: QuerySpelling, to: QuerySpelling, base: Path = [], parts: ReadonlySet<string> = new Set()) {
    this.parts = parts;
    this.catalog = catalog;
    this.from = from;
    this.to = to;
    this.base = base;
  }

  private report(path: Path, problem: string): void {
    this.problems.push({ path: pointerText([...this.base, ...path]), problem });
  }

  /** This function keeps the short name of a table, or reports a short name that the query has. */
  private claim(alias: string, table: QueryCatalogTable | undefined, path: Path): void {
    if (this.bound.has(alias)) this.report(path, `the query has the name "${alias}" two times. Give each table, computed column and total its own name with "as".`);
    this.bound.set(alias, table && { table, alias });
  }

  /** This function tells if a table of the query is a named part or a query, and not a table of the catalog. */
  private isOwn(ref: QueryTable): boolean {
    return ref.query !== undefined || this.parts.has(ref.table);
  }

  private table(ref: QueryTable, path: Path): void {
    if (this.isOwn(ref)) {
      this.rows.add(aliasOf(ref));
      return this.claim(aliasOf(ref), undefined, [...path, ref.as === undefined ? "table" : "as"]);
    }
    const table = this.catalog.table(this.from, ref.table);
    if (table === undefined) this.report([...path, "table"], `there is no table "${ref.table}".`);
    else if (!TABLE_NAME.test(spell(this.to, table))) this.report([...path, "table"], `the table "${ref.table}" is now "${spell(this.to, table)}", and a query cannot write that. A name of a table has small letters, digits and hyphens, 40 at most.`);
    else if (this.parts.has(spell(this.to, table))) this.report([...path, "table"], `the table "${ref.table}" is now "${spell(this.to, table)}", and the query has a part with that name. Give the part another name.`);
    this.claim(aliasOf(ref), table, [...path, ref.as === undefined ? "table" : "as"]);
  }

  private step(step: AnyStep, at: number, path: Path): void {
    const source = this.bound.get(step.of);
    if (!this.bound.has(step.of)) this.report([...path, "of"], `"${step.of}" is not a table before this step. ${quotedList([...this.bound.keys()])}`);
    if (this.rows.has(step.of)) this.report([...path, "of"], `"${step.of}" has the rows of a query, and these rows have no link. Use a plain join with "on".`);
    const found = source && this.follow(source.table, step, path);
    if (found !== undefined) this.steps.set(at, found);
    this.claim(step.as, found?.table, [...path, "as"]);
    if (step.pairs === undefined) return;
    if (found !== undefined && found.pairs === undefined) this.report([...path, "pairs"], `the link "${step.via}" keeps no data of its own, because it has no join table. Remove "pairs".`);
    this.claim(step.pairs, found?.pairs, [...path, "pairs"]);
  }

  /** This function finds the link of a step from its table, or reports the problem. */
  private follow(table: QueryCatalogTable, step: AnyStep, path: Path): Followed | undefined {
    const links = this.catalog.linksFrom(table);
    const one = links.find(({ link, to, name }) => (this.from === "ids" ? link.id === step.via && to === step.to : name === step.via));
    if (one === undefined) {
      const known = this.from === "ids" ? links.map(({ link, to }) => `${link.id} to ${to}`) : links.flatMap(({ name }) => name ?? []);
      this.report([...path, "via"], `the table "${spell(this.from, table)}" has no link "${step.via}"${step.to === undefined ? "" : ` to the side ${step.to}`}. ${unknownName(step.via, known)}`);
      return undefined;
    }
    const followed = this.catalog.follow(one.link, one.to);
    if (followed === undefined || one.name === undefined) this.report([...path, "via"], `the catalog does not have each table, column and name of the link "${step.via}".`);
    return followed;
  }

  /** This function gives a reference to a column in the new form. A name with no dot is a computed column or a total, and it stays. */
  private column(ref: string, path: Path): string {
    const dot = ref.indexOf(".");
    if (dot === -1) return ref;
    const [alias, name] = [ref.slice(0, dot), ref.slice(dot + 1)];
    const source = this.bound.get(alias);
    if (!this.bound.has(alias)) this.report(path, `"${alias}" is not a table of the query. ${quotedList([...this.bound.keys()])}`);
    if (source === undefined) return ref;
    if (name === ROW_ID_COLUMN) return `${source.alias}.${name}`;
    const column = this.catalog.column(this.from, source.table, name);
    if (column === undefined) {
      this.report(path, `the table "${spell(this.from, source.table)}" has no column "${name}". ${unknownName(name, this.catalog.columnsOf(source.table).map((one) => spell(this.from, one)))}`);
      return ref;
    }
    const spelled = spell(this.to, column);
    const result = `${source.alias}.${spelled}`;
    // The dot divides a reference, and "_id" is the id of the row. Thus a query cannot read a column with such a name.
    if (spelled === "" || spelled === ROW_ID_COLUMN || spelled.includes(".") || result.length > COLUMN.maxLength) this.report(path, `the column "${name}" is now "${spelled}", and a query cannot write that. Give the column a short name with no dot.`);
    return result;
  }

  private expression(value: QueryExpression, path: Path): QueryExpression {
    if ("column" in value) return { ...value, column: this.column(value.column, [...path, "column"]) };
    return "args" in value ? { ...value, args: value.args.map((arg, i) => this.expression(arg, [...path, "args", i])) } : value;
  }

  private compute(columns: readonly QueryCompute[], path: Path): QueryCompute[] {
    return columns.map((one, i) => ({ ...one, value: this.expression(one.value, [...path, i, "value"]) }));
  }

  /** This function gives a filter in the new form. A part that is not a filter stays, and the checks of the query report it. */
  private filter(filter: QueryFilter, path: Path): QueryFilter {
    return Object.fromEntries(
      Object.entries(filter).map(([key, value]): [string, unknown] => {
        const at = [...path, key];
        if (!LOGICAL.has(key)) return [this.column(key, at), this.condition(value, at)];
        return [key, Array.isArray(value) ? value.map((one: unknown, i) => (isRecord(one) ? this.filter(one, [...at, i]) : one)) : value];
      }),
    );
  }

  /** This function gives the condition of one column in the new form. Only a query in it has names. */
  private condition(condition: unknown, path: Path): unknown {
    if (!isRecord(condition)) return condition;
    return Object.fromEntries(
      Object.entries(condition).map(([operator, operand]): [string, unknown] => {
        if ((operator === "$in" || operator === "$nin") && isQueryOperand(operand)) return [operator, { query: this.query(operand.query, [...path, operator, "query"]) }];
        return [operator, operator === "$not" ? this.condition(operand, [...path, operator]) : operand];
      }),
    );
  }

  /** This function gives a query in this query in the new form. */
  private query(body: QueryBody, path: Path): QueryBody {
    const work = new Respelling(this.catalog, this.from, this.to, [...this.base, ...path], this.parts);
    this.inner.push(work);
    return this.bodyOf(work, body);
  }

  /** This function gives another query of the document in the new form, and keeps its problems. */
  private bodyOf<T>(work: Respelling, query: T): T {
    const { format: _format, bound: _bound, ...body } = work.run<AnyQuery>({ ...query, format: QUERY_FORMAT } as unknown as AnyQuery);
    this.problems.push(...work.problems);
    return body as unknown as T;
  }

  private named<T extends { readonly column?: string | undefined }>(list: readonly T[], path: Path): T[] {
    return list.map((one, i) => (one.column === undefined ? one : { ...one, column: this.column(one.column, [...path, i, "column"]) }));
  }

  private window(window: QueryWindow, path: Path): QueryWindow {
    return {
      ...window,
      ...(window.column !== undefined && { column: this.column(window.column, [...path, "column"]) }),
      ...(window.by && { by: window.by.map((one, i) => this.column(one, [...path, "by", i])) }),
      ...(window.order && { order: this.named(window.order, [...path, "order"]) }),
    };
  }

  private group(group: QueryGroup): QueryGroup {
    return {
      ...group,
      ...(group.by && { by: group.by.map((one, i) => this.column(one, ["group", "by", i])) }),
      ...(group.totals && { totals: this.named(group.totals, ["group", "totals"]) }),
      ...(group.compute && { compute: this.compute(group.compute, ["group", "compute"]) }),
      ...(group.having && { having: this.filter(group.having, ["group", "having"]) }),
    };
  }

  /**
   * This function gives each table with no `as` its short name in the new form. That name is the new name or id of the table.
   * The result has the tables whose new short name is a name of another part of the query. They need an `as`.
   */
  private renameAliases(query: AnyQuery): ReadonlyMap<QueryTable, string> {
    const refs = [query.from, ...(query.joins ?? []).flatMap((join): QueryTable[] => (isStep(join) ? [] : [join]))].filter((ref) => !this.isOwn(ref));
    const defaults = new Set(refs.filter((ref) => ref.as === undefined).map((ref) => ref.table));
    for (const alias of this.bound.keys()) if (!defaults.has(alias)) this.taken.add(alias);
    for (const [path, list] of [[["unwind"], query.unwind], [["compute"], query.compute], [["windows"], query.windows], [["group", "totals"], query.group?.totals], [["group", "compute"], query.group?.compute]] as const) {
      for (const [i, { as }] of (list ?? []).entries()) {
        if (this.bound.has(as.toLowerCase())) this.report([...path, i, "as"], `the query has the name "${as}" two times. Give each table, computed column and total its own name with "as".`);
        this.taken.add(as.toLowerCase());
      }
    }
    const own = refs.flatMap((ref) => {
      const bound = ref.as === undefined ? this.bound.get(ref.table) : undefined;
      return bound === undefined ? [] : [{ ref, bound, name: spell(this.to, bound.table) }];
    });
    const clashes = own.filter(({ name }) => this.taken.has(name));
    for (const { bound, name } of own) this.taken.add((bound.alias = name));
    return new Map(clashes.map(({ ref, bound, name }) => [ref, (bound.alias = freshName(name, this.taken))]));
  }

  /** This function gives the document in the new form. The result has no meaning when `problems` is not empty. */
  run<T extends AnyQuery>(query: AnyQuery): T {
    if (query.with !== undefined) this.parts = new Set(query.with.map((one) => one.as));
    const parts = query.with?.map((part, i): QueryPart => {
      const { recursive } = part;
      const step = recursive && { ...recursive, query: this.query(recursive.query, ["with", i, "recursive", "query"]) };
      return { ...part, query: this.query(part.query, ["with", i, "query"]), ...(step && { recursive: step }) };
    });
    this.table(query.from, ["from"]);
    for (const [i, join] of (query.joins ?? []).entries()) {
      if (isStep(join)) this.step(join, i, ["joins", i]);
      else this.table(join, ["joins", i]);
    }
    const aliases = this.renameAliases(query);
    const tableOf = <R extends QueryTable>(ref: R, path: Path): R => {
      if (this.isOwn(ref)) return ref.query === undefined ? ref : { ...ref, query: this.query(ref.query, [...path, "query"]) };
      const table = this.catalog.table(this.from, ref.table);
      const as = aliases.get(ref);
      return { ...ref, ...(table && { table: spell(this.to, table) }), ...(as !== undefined && { as }) };
    };
    const sets = query.sets?.map((set, i) => {
      const member = new Respelling(this.catalog, this.from, this.to, ["sets", i, "query"], this.parts);
      this.members.push(member);
      return { ...set, query: this.bodyOf<QueryBody | NamedQueryBody>(member, set.query) };
    });
    const { format, bound: _, ...rest } = query;
    return {
      format,
      ...(this.to === "ids" && { bound: true }),
      ...rest,
      ...(parts && { with: parts }),
      from: tableOf(query.from, ["from"]),
      ...(query.joins && {
        joins: query.joins.map((join, i) => {
          if (isStep(join)) return this.stepOf(join, i);
          return { ...tableOf(join, ["joins", i]), on: join.on.map((pair, n) => ({ left: this.column(pair.left, ["joins", i, "on", n, "left"]), right: this.column(pair.right, ["joins", i, "on", n, "right"]) })) };
        }),
      }),
      ...(query.unwind && { unwind: this.named(query.unwind, ["unwind"]) }),
      ...(query.compute && { compute: this.compute(query.compute, ["compute"]) }),
      ...(query.where && { where: this.filter(query.where, ["where"]) }),
      ...(query.group && { group: this.group(query.group) }),
      ...(query.windows && { windows: query.windows.map((one, i) => this.window(one, ["windows", i])) }),
      ...(query.order && { order: this.named(query.order, ["order"]) }),
      ...(query.select && { select: this.named(query.select, ["select"]) }),
      ...(sets && { sets }),
    } as unknown as T;
  }

  private stepOf(step: AnyStep, at: number): AnyStep {
    const found = this.steps.get(at);
    if (found === undefined) return step;
    const { to: _, ...rest } = step;
    const of = this.bound.get(step.of)!.alias;
    if (this.to === "ids") return { ...rest, of, via: found.link.id, to: found.to };
    const via = this.catalog.nameOf(found.link, otherSide(found.to)) ?? "";
    if (via.length < VIA.minLength || via.length > VIA.maxLength) this.report(["joins", at, "via"], `the link "${step.via}" is now "${via}", and a query cannot write that. Give the link a name of ${VIA.maxLength} characters or fewer.`);
    return { ...rest, of, via };
  }
}

const isReadable = (column: QueryCatalogColumn): boolean => columnsOfTable([column]).length === 1;

/**
 * This function gives the plain joins of a document whose names are good. A step along a link with a join table gives two joins.
 * With no `pairs`, the join table gets a new short name, and the result does not have its columns.
 */
function plainJoins(query: AnyQuery, spelling: QuerySpelling, catalog: LiveCatalog, work: Respelling): RespelledQuery<QueryDocument> {
  const hidden = new Set<string>();
  /** The tables of the plain query in their order, by their short names. */
  const tables: (readonly [alias: string, table: QueryCatalogTable | undefined])[] = [[aliasOf(query.from), work.bound.get(aliasOf(query.from))?.table]];
  const joins = (query.joins ?? []).flatMap((join, i): QueryJoin[] => {
    if (!isStep(join)) {
      tables.push([aliasOf(join), work.bound.get(aliasOf(join))?.table]);
      return [join];
    }
    const { to, table, pairs, refs } = work.steps.get(i)!;
    const kind = join.kind === undefined ? {} : { kind: join.kind };
    const start = `${join.of}.${ROW_ID_COLUMN}`;
    const end = `${join.as}.${ROW_ID_COLUMN}`;
    const ref = (alias: string, side: LinkSide): string => `${alias}.${spell(spelling, refs.get(side)!)}`;
    const last = { table: spell(spelling, table), as: join.as, ...kind };
    if (pairs === undefined) {
      tables.push([join.as, table]);
      return [{ ...last, on: [to === "left" ? { left: ref(join.of, "left"), right: end } : { left: start, right: ref(join.as, "left") }] }];
    }
    const alias = join.pairs ?? freshName(`${join.of}-${join.as}`, work.taken);
    if (join.pairs === undefined) hidden.add(alias);
    tables.push([alias, pairs], [join.as, table]);
    return [
      { table: spell(spelling, pairs), as: alias, ...kind, on: [{ left: start, right: ref(alias, otherSide(to)) }] },
      { ...last, on: [{ left: ref(alias, to), right: end }] },
    ];
  });
  if (joins.length > MAX_QUERY_JOINS) return { ok: false, problems: [{ path: "/joins", problem: `the steps of the query make ${joins.length} joins, and a query has ${MAX_QUERY_JOINS} at most. A step along a link with a join table makes two.` }] };
  const { bound: _, joins: _joins, sets: _sets, ...parts } = query;
  const plain: QueryDocument = { ...parts, ...(joins.length > 0 && { joins }) };
  if (hidden.size === 0 || query.select !== undefined || query.group !== undefined) return { ok: true, query: plain };
  if (work.rows.size > 0) return { ok: false, problems: [{ path: "", problem: 'the query has a hidden join table and the rows of a query in it. Name the columns in "select".' }] };
  // With no select, the result has each column of each table. Thus the select here keeps the hidden join tables out of it.
  const select: QuerySelect[] = [
    ...tables.filter(([alias]) => !hidden.has(alias)).flatMap(([alias, table]) => catalog.columnsOf(table!).filter(isReadable).map((one) => ({ column: `${alias}.${spell(spelling, one)}` }))),
    ...[...(query.unwind ?? []), ...(query.compute ?? []), ...(query.windows ?? [])].map((one) => ({ column: one.as })),
  ];
  if (select.length > MAX_QUERY_SELECT) return { ok: false, problems: [{ path: "", problem: `the result has ${select.length} columns, and a query with a hidden join table has ${MAX_QUERY_SELECT} at most. Name the columns in "select".` }] };
  return { ok: true, query: { ...plain, select } };
}

/** This function gives a query with its steps and those of its `sets` as plain joins. */
function plainQuery(query: AnyQuery, spelling: QuerySpelling, catalog: LiveCatalog, work: Respelling): RespelledQuery<QueryDocument> {
  const first = plainJoins(query, spelling, catalog, work);
  if (!first.ok || query.sets === undefined) return first;
  const sets: QuerySet[] = [];
  for (const [i, set] of query.sets.entries()) {
    const plain = plainJoins({ ...set.query, format: query.format } as AnyQuery, spelling, catalog, work.members[i]!);
    if (!plain.ok) return { ok: false, problems: plain.problems.map(({ path, problem }) => ({ path: `/sets/${i}/query${path}`, problem })) };
    const { format: _, ...body } = plain.query;
    sets.push({ op: set.op, query: body });
  }
  return { ok: true, query: { ...first.query, sets } };
}

/** This function observes one operation on a query, and counts its tables and steps. */
function observeQuery<T extends AnyQuery | QueryDocument>(operation: QueryNameOperation, run: (count: (work: Respelling) => void) => RespelledQuery<T>): RespelledQuery<T> {
  let counts = { tables: 0, steps: 0 };
  const count = (work: Respelling): void => {
    const inOne = (one: Respelling): Respelling[] => [one, ...[...one.members, ...one.inner].flatMap(inOne)];
    const all = inOne(work);
    counts = { tables: new Set(all.flatMap(({ bound }) => [...bound.values()].flatMap((one) => one?.table.id ?? []))).size, steps: all.reduce((sum, { steps }) => sum + steps.size, 0) };
  };
  return observeNames(operation, () => run(count), (result) => (result.ok ? { outcome: "done", ...counts } : { outcome: "problems", tables: 0, steps: 0 }));
}

/**
 * This function gives the stored form of a query: each name of a table, a column and a link becomes the id of its record.
 * It also checks the form of the document. Keep the result in a store, because a rename does not change it.
 *
 * @param value - A `NamedQuery`. A `QueryDocument` is one also.
 * @param catalog - The catalog of the store, with the current names.
 */
export function bindQuery(value: unknown, catalog: QueryCatalog): RespelledQuery<StoredQuery> {
  return observeQuery("bind", (count) => {
    const read = readNamed(value);
    if (!read.ok) return read;
    const work = new Respelling(new LiveCatalog(catalog), "names", "ids");
    const query = work.run<StoredQuery>(read.query);
    count(work);
    return work.problems.length === 0 ? { ok: true, query } : { ok: false, problems: work.problems };
  });
}

/**
 * This function gives a stored query with the current names. It is the inverse of `bindQuery`.
 * A record that the catalog does not have is a problem, and so is a name that a query cannot write.
 *
 * @param value - A `StoredQuery`.
 * @param catalog - The catalog of the store, with the current names.
 */
export function nameQuery(value: unknown, catalog: QueryCatalog): RespelledQuery<NamedQuery> {
  return observeQuery("name", (count) => {
    const read = readStored(value);
    if (!read.ok) return read;
    const work = new Respelling(new LiveCatalog(catalog), "ids", "names");
    const query = work.run<NamedQuery>(read.query);
    count(work);
    return work.problems.length === 0 ? { ok: true, query } : { ok: false, problems: work.problems };
  });
}

/**
 * This function gives a query with plain joins only, for the checks, the evaluator, the text forms and the SQL compiler.
 * A `NamedQuery` gives a document with names. A `StoredQuery` gives a document with ids, and `tablesOfCatalog` gives the tables of the two.
 *
 * @param value - A `NamedQuery` or a `StoredQuery`.
 * @param catalog - The catalog of the store.
 */
export function expandQuery(value: unknown, catalog: QueryCatalog): RespelledQuery<QueryDocument> {
  return observeQuery("expand", (count) => {
    const spelling: QuerySpelling = fieldOf(value, "bound") === undefined ? "names" : "ids";
    const read: RespelledQuery<AnyQuery> = spelling === "ids" ? readStored(value) : readNamed(value);
    if (!read.ok) return read;
    const live = new LiveCatalog(catalog);
    const work = new Respelling(live, spelling, spelling);
    work.run(read.query);
    count(work);
    return work.problems.length === 0 ? plainQuery(read.query, spelling, live, work) : { ok: false, problems: work.problems };
  });
}

/**
 * This function gives the fields of each live table of a catalog, for the checks of an expanded query. The fields have the order of the catalog.
 * A `ref` field names the table that it points to.
 *
 * @param catalog - The catalog of the store.
 * @param spelling - `names` for a query with names, and `ids` for a stored query.
 */
export function tablesOfCatalog(catalog: QueryCatalog, spelling: QuerySpelling): QueryTables {
  const live = new LiveCatalog(catalog);
  const links = new Map(catalog.links.map((link) => [link.id, link]));
  return new Map(
    live.all().map((table) => [
      spell(spelling, table),
      live.columnsOf(table).map((column): QueryField => {
        const side = column.side && links.get(column.link ?? "")?.[column.side];
        const target = side && live.table("ids", side.table);
        return { name: spell(spelling, column), type: column.type, ...(column.items !== undefined && { items: column.items }), ...(target && { table: spell(spelling, target) }) };
      }),
    ]),
  );
}

/** This function changes each column that a program reads. A literal is data, and it stays, also when it has the form of a node. */
function respellProgram(program: unknown, table: string, catalog: QueryCatalog, from: QuerySpelling, to: QuerySpelling): RespelledProgram {
  if (deeperThan(program, MAX_PROGRAM_DEPTH)) return { ok: false, problems: [{ path: "", problem: `the program has more than ${MAX_PROGRAM_DEPTH} levels. Make it simpler.` }] };
  const live = new LiveCatalog(catalog);
  const own = live.table("ids", table);
  if (own === undefined) return { ok: false, problems: [{ path: "", problem: `there is no table with the id "${table}".` }] };
  const problems: QueryProblem[] = [];
  const read = (ref: string, path: Path): string => {
    const column = live.column(from, own, ref);
    if (column === undefined) problems.push({ path: pointerText(path), problem: `the table "${spell(from, own)}" has no column "${ref}". ${quotedList(live.columnsOf(own).map((one) => spell(from, one)))}` });
    return column === undefined ? ref : spell(to, column);
  };
  const change = (value: unknown, path: Path): unknown => {
    if (Array.isArray(value)) return value.map((one: unknown, i) => change(one, [...path, i]));
    if (!isRecord(value) || value["tag"] === "lit") return value;
    const isRef = value["tag"] === "ref";
    return Object.fromEntries(
      Object.entries(value).map(([key, part]): [string, unknown] => {
        if (isRef && key === "path" && Array.isArray(part)) return [key, part.map((one: unknown, i) => (i === 0 && typeof one === "string" ? read(one, [...path, key, i]) : one))];
        return [key, change(part, [...path, key])];
      }),
    );
  };
  const result = change(program, []);
  return problems.length === 0 ? { ok: true, program: result } : { ok: false, problems };
}

const programFacts = (result: RespelledProgram): { outcome: "done" | "problems"; tables: number; steps: number } => (result.ok ? { outcome: "done", tables: 1, steps: 0 } : { outcome: "problems", tables: 0, steps: 0 });

/**
 * This function gives a formula in its stored form: each name of a column becomes the id of the column.
 * The program is data. A node `{ "tag": "ref", "path": [name] }` reads a column of the table of the formula.
 *
 * @param program - The program with the current names.
 * @param table - The id of the table of the formula.
 * @param catalog - The catalog of the store.
 */
export function bindProgram(program: unknown, table: string, catalog: QueryCatalog): RespelledProgram {
  return observeNames("bind_program", () => respellProgram(program, table, catalog, "names", "ids"), programFacts);
}

/**
 * This function gives a stored formula with the current names. It is the inverse of `bindProgram`.
 *
 * @param program - The program with ids.
 * @param table - The id of the table of the formula.
 * @param catalog - The catalog of the store.
 */
export function nameProgram(program: unknown, table: string, catalog: QueryCatalog): RespelledProgram {
  return observeNames("name_program", () => respellProgram(program, table, catalog, "ids", "names"), programFacts);
}
