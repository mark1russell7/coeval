/**
 * The shared part of the text forms of `query/1`: the problems with their place in the text, and the names that a form makes.
 *
 * The two forms are SQL (query-sql.ts) and the aggregation pipeline of MongoDB (query-pipeline.ts). Each form has a parser and a printer:
 *
 * - The parser gives a `query/1` document, or problems. Each problem has its place in the text. No text goes to a database.
 * - The parser knows no table. `checkQuery` finds an unknown table, an unknown column and a wrong type.
 *   `problemsInText` then gives the place in the text of each problem of the document.
 * - The printer gives a text whose parse has the same result as the document.
 */

import { isRecord } from "@mark1russell7/optional/read";
import { pointerText } from "@mark1russell7/optional/schema";
import { parseQuery, type Parsed, type QueryDocument, type QueryExpression, type QueryProblem } from "./query-document.ts";

/** The longest text that a parser reads, in UTF-16 code units. */
export const MAX_QUERY_TEXT: number = 1_000_000;

/** The deepest nesting of a text. The parsers stop there, so a deep text does not overflow the stack. */
export const MAX_TEXT_DEPTH: number = 256;

/**
 * The most parts of one kind that a parser reads, for example the columns of SELECT or the fields of one object.
 * The limits of a document are smaller, and this limit keeps the work of a parser small.
 */
export const MAX_TEXT_PARTS: number = 500;

/** A place in a text: the code units from `start` to `end`, and the line and the column of `start`. The first line and the first column are 1. */
export interface TextPlace {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly column: number;
}

/**
 * The kind of a problem of a text.
 * - `syntax`: the text does not follow the grammar of its form.
 * - `unsupported`: the text is good, and `query/1` does not have the part `part`.
 * - `document`: the document of the text has a problem, for example an unknown column.
 */
export type QueryTextProblemKind = "syntax" | "unsupported" | "document";

/** One problem of a text: its kind, its words with the fix, and its place. */
export interface QueryTextProblem {
  readonly kind: QueryTextProblemKind;
  readonly problem: string;
  readonly place: TextPlace;
  /** The name of the part that `query/1` does not have, for example `DISTINCT` or `$facet`. Only the kind `unsupported` has it. */
  readonly part?: string;
}

/** The places of the parts of a document in its text, by the JSON Pointer of the part. The empty pointer has the full text. */
export type QueryTextPlaces = ReadonlyMap<string, TextPlace>;

/** The result of the parse of a text: the document with the places of its parts, or each problem. */
export type ParsedQueryText = ParsedText<QueryDocument>;

/** The result of the parse of a text of one form of the document. `T` is the form, for example a query with steps along links. */
export type ParsedText<T> = { readonly ok: true; readonly query: T; readonly places: QueryTextPlaces } | { readonly ok: false; readonly problems: readonly QueryTextProblem[] };

/** A part of a text, as its first and last offset. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** The stop of a parser at its first fault. `parseText` makes a problem of it. */
export class TextFault extends Error {
  readonly span: Span;
  readonly part: string | undefined;

  constructor(span: Span, problem: string, part?: string) {
    super(problem);
    this.span = span;
    this.part = part;
  }
}

/** This function gives the fault of a part that `query/1` does not have. `fix` tells what to write in its place. */
export function unsupported(span: Span, part: string, fix = "Remove it."): TextFault {
  return new TextFault(span, `a query does not have ${part} yet. ${fix}`, part);
}

/** This function gives the function that finds the line and the column of a span of one text. */
export function placesIn(text: string): (span: Span) => TextPlace {
  const lines = [0, ...[...text.matchAll(/\n/g)].map((one) => one.index + 1)];
  return ({ start, end }) => {
    let low = 0;
    let high = lines.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lines[middle]! <= start) low = middle;
      else high = middle - 1;
    }
    return { start, end, line: low + 1, column: start - lines[low]! + 1 };
  };
}

/** The spans of the values of a document during its parse. Each value has its parent object and its key. */
export class Marks {
  private readonly spans = new Map<object, Map<string, Span>>();

  /** This function keeps the span of the value at a key of an object or a list, and gives the object. */
  set<T extends object>(parent: T, spans: Readonly<Record<string, Span | undefined>>): T {
    const known = this.spans.get(parent) ?? new Map<string, Span>();
    for (const [key, span] of Object.entries(spans)) if (span !== undefined) known.set(key, span);
    this.spans.set(parent, known);
    return parent;
  }

  /** This function gives the span of the value at a key of an object. */
  get(parent: object, key: string): Span | undefined {
    return this.spans.get(parent)?.get(key);
  }

  /** This function adds the place of each value below `value` to the map. */
  collect(placeOf: (span: Span) => TextPlace, value: unknown, path: readonly string[], places: Map<string, TextPlace>): void {
    if (!isRecord(value) && !Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value)) {
      const at = [...path, key];
      const span = this.get(value, key);
      if (span !== undefined) places.set(pointerText(at), placeOf(span));
      this.collect(placeOf, child, at, places);
    }
  }
}

/** This function gives the problems of a document as problems of its text. A problem of a part with no place gets the place of the part around it. */
export function problemsInText(places: QueryTextPlaces, problems: readonly QueryProblem[]): QueryTextProblem[] {
  return problems.map(({ path, problem }) => {
    let at = path;
    while (at !== "" && !places.has(at)) at = at.slice(0, at.lastIndexOf("/"));
    return { kind: "document", problem, place: places.get(at)! };
  });
}

/**
 * This function does the parse of one form: it starts `read`, and then `check` checks the form of the document.
 * A fault gives one problem with its place. Each other error is a defect of the parser, and it goes to the caller.
 * The default check is the one of `query/1` with plain joins.
 */
export function parseText(text: string, read: (marks: Marks) => QueryDocument): ParsedQueryText;
export function parseText<T extends object>(text: string, read: (marks: Marks) => T, check: (value: unknown) => Parsed<T>): ParsedText<T>;
export function parseText(text: string, read: (marks: Marks) => object, check: (value: unknown) => Parsed<object> = parseQuery): ParsedText<object> {
  const full: Span = { start: 0, end: text.length };
  const placeOf = placesIn(text);
  const fail = (fault: TextFault): ParsedText<never> => {
    const place = placeOf(fault.span);
    return { ok: false, problems: [fault.part === undefined ? { kind: "syntax", problem: fault.message, place } : { kind: "unsupported", problem: fault.message, place, part: fault.part }] };
  };
  if (text.length > MAX_QUERY_TEXT) return fail(new TextFault(full, `the text has more than ${MAX_QUERY_TEXT} characters. Make it shorter.`));
  const marks = new Marks();
  let query: object;
  try {
    query = read(marks);
  } catch (error) {
    if (error instanceof TextFault) return fail(error);
    throw error;
  }
  const places = new Map<string, TextPlace>([["", placeOf(full)]]);
  marks.collect(placeOf, query, [], places);
  const parsed = check(query);
  return parsed.ok ? { ok: true, query: parsed.query, places } : { ok: false, problems: problemsInText(places, parsed.problems) };
}

/** The names that a parser makes for a total or a computed column with no name in the text. */
export class FreshNames {
  private readonly taken = new Set<string>();

  /** This function keeps the names of the text, so that no new name is equal to one of them. SQL does not tell "Cost" from "cost". */
  keep(names: Iterable<string>): void {
    for (const name of names) this.taken.add(name.toLowerCase());
  }

  /** This function gives a new name that starts with `base`. A second use of the base adds a number. */
  make(base: string): string {
    const stem = base.slice(0, 36);
    let name = stem;
    for (let i = 2; this.taken.has(name.toLowerCase()); i++) name = `${stem}_${i}`;
    this.keep([name]);
    return name;
  }

  /** This function gives a new name for a total, for example `sum_cost` or `count`. Each other character than a letter, a digit or `_` becomes `_`. */
  total(fn: string, column: string | undefined): string {
    return this.make(column === undefined ? fn : `${fn}_${column.split(".").at(-1)!.replaceAll(/[^A-Za-z0-9_]+/g, "_").replace(/^_+/, "")}`);
  }
}

/** This function tells if two parts of a document are equal. The parser makes the two, so their keys have the same order. */
export function sameExpression(a: QueryExpression, b: QueryExpression): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** This function gives the names of the columns that an expression reads. */
export function columnsOf(value: QueryExpression): string[] {
  if ("column" in value) return [value.column];
  return "op" in value ? value.args.flatMap(columnsOf) : [];
}
