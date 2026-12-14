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
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

/** The seeds of the properties: `SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["SEED"], [seedOf("query/1") | 0]);

type Type = "text" | "number" | "date" | "yes-no";
/** A column that a part of a query can read. */
interface Column {
  readonly name: string;
  readonly type: Type;
}
type Expression = query1.QueryExpression;

// Some names are words of SQL, and some have capitals or a hyphen. Thus the printers must put quotes around them.
const FIELDS: readonly query1.QueryField[] = [{ name: "word", type: "text" }, { name: "Size", type: "number" }, { name: "order", type: "number" }, { name: "day", type: "date" }, { name: "done", type: "yes-no" }];
const TABLES = ["orders", "my-parts", "group"] as const;

const FORMS = {
  SQL: { print: query1.printSql, parse: query1.parseSql },
  pipeline: { print: query1.printPipeline, parse: query1.parsePipeline },
} as const;

// The sets of values are small, so that equal cells, groups and matches are frequent.
const VALUES: Readonly<Record<Type, fc.Arbitrary<string | number | boolean>>> = {
  text: fc.constantFrom("", "a", "b", "it's", "$x", "$$v", 'a"b\\', "--", "/*", "line\nbreak", "é😀"),
  number: fc.constantFrom(-3, -0.5, 0, 1, 2, 10, 1e21, 1e-7),
  date: fc.constantFrom("2026-01-31", "2026-02-01", "2026-12-14"),
  "yes-no": fc.boolean(),
};
const cellsArb = fc.record(Object.fromEntries(FIELDS.map((field) => [field.name, VALUES[field.type as Type]])), { requiredKeys: [] });
const tablesArb: fc.Arbitrary<ReadonlyMap<string, query1.QueryTableData>> = fc
  .tuple(...TABLES.map(() => fc.array(cellsArb, { maxLength: 8 })))
  .map((lists) => new Map(lists.map((rows, i) => [TABLES[i]!, { fields: FIELDS, rows: rows.map((values, n) => ({ id: `r${n}`, values })) }])));

/**
 * The choices of one document. `canonical` gives only documents in the normal form, so the text must give back the same document.
 * Each other document can have more spellings of one filter, and parts with no effect.
 */
class Make {
  private readonly pick: fc.GeneratorValue;
  private readonly form: keyof typeof FORMS | undefined;
  private names = 0;

  constructor(pick: fc.GeneratorValue, form: keyof typeof FORMS | undefined) {
    this.pick = pick;
    this.form = form;
  }

  private int(max: number): number {
    return this.pick(fc.nat, { max });
  }
  private one<T>(list: readonly T[]): T {
    return list[this.int(list.length - 1)]!;
  }
  private yes(): boolean {
    return this.int(1) === 1;
  }
  private list<T>(min: number, max: number, make: (index: number) => T): T[] {
    return Array.from({ length: min + this.int(max - min) }, (_, i) => make(i));
  }
  private some<T>(list: readonly T[], max: number): T[] {
    return this.pick(fc.shuffledSubarray, [...list], { minLength: 1, maxLength: Math.min(max, list.length) });
  }
  private cell(type: Type): string | number | boolean {
    return this.pick(() => VALUES[type]);
  }
  private name(): string {
    return `${this.one(["cost", "Sum", "limit", "total_", "x"])}${this.names++}`;
  }

  /** This function gives an expression of a type over the columns of a scope. */
  private expression(scope: readonly Column[], type: Type, depth: number): Expression {
    const columns = scope.filter((one) => one.type === type);
    const form = this.int(depth === 0 || type === "date" || type === "yes-no" ? 1 : 4);
    if (form === 0 && columns.length > 0) return { column: this.one(columns).name };
    if (form <= 1) return { value: this.cell(type) };
    const op = type === "text" ? "concat" : this.one(["add", "subtract", "multiply", "divide"] as const);
    const args = this.list(2, 4, () => this.expression(scope, type, depth - 1));
    const first = args[0]!;
    // "(a - b) - c" of $subtract is one operation in the normal form of a pipeline.
    if (this.form === "pipeline" && (op === "subtract" || op === "divide") && "op" in first && first.op === op) args[0] = { value: 1 };
    return { op, args };
  }

  /**
   * This function gives computed columns, and adds them to the scope. `before` has the computed columns that an expression can also read.
   * In the normal form of SQL each one is an operation with its own value, and an operation that a column before it has is that column.
   */
  private compute(scope: Column[], max: number, before: readonly query1.QueryCompute[] = []): query1.QueryCompute[] {
    const { form } = this;
    const known = new Map(before.map((one) => [JSON.stringify(one.value), one.as]));
    const short = (value: Expression): Expression => {
      const column = known.get(JSON.stringify(value));
      return column === undefined ? value : { column };
    };
    const normal = (value: Expression): Expression => ("op" in value ? { op: value.op, args: value.args.map((arg) => short(normal(arg))) } : value);
    const columns: query1.QueryCompute[] = [];
    this.list(0, max, () => {
      const type = this.one(form === "SQL" ? (["number", "number", "text"] as const) : (["number", "number", "text", "yes-no"] as const));
      let value = this.expression(scope, type, 2);
      if (form === "SQL") value = normal("op" in value ? value : type === "text" ? { op: "concat", args: [value, { value: "a" }] } : { op: "add", args: [value, { value: 1 }] });
      const key = JSON.stringify(value);
      if (form === "SQL" && known.has(key)) return;
      const as = this.name();
      known.set(key, as);
      scope.push({ name: as, type });
      columns.push({ as, value });
    });
    return columns;
  }

  /** This function puts the second list in the first one. Each list keeps its order. */
  private mixed<T>(first: readonly T[], second: readonly T[]): T[] {
    const list = [...first];
    let at = 0;
    for (const one of second) {
      at += this.int(list.length - at);
      list.splice(at++, 0, one);
    }
    return list;
  }

  /** This function gives a condition of one column in the normal form of SQL: no `$eq`, and no two operators with one meaning. */
  private normalCondition(type: Type): unknown {
    const cell = (): string | number | boolean => this.cell(type);
    switch (this.int(8)) {
      case 0:
        return cell();
      case 1:
        return { $ne: cell(), $exists: true };
      case 2:
        return { $ne: cell() };
      case 3:
        return { $exists: this.yes() };
      case 4:
        return { $in: this.list(1, 3, cell) };
      case 5:
        return { $nin: this.list(1, 3, cell), $exists: true };
      case 6:
        return { $nin: this.list(1, 3, cell) };
      case 7:
        return { $not: { [this.one(["$gt", "$lte"])]: cell() } };
      default:
        return { $gte: cell(), $lt: cell() };
    }
  }

  private condition(type: Type, depth: number): unknown {
    const value = (): unknown => (this.int(5) === 0 ? null : this.cell(type));
    if (this.int(4) === 0) return value();
    const operators = this.some(["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin", "$exists", "$not"], 3);
    return Object.fromEntries(
      operators.map((operator) => {
        if (operator === "$in" || operator === "$nin") return [operator, this.list(0, 3, value)];
        if (operator === "$exists") return [operator, this.yes()];
        if (operator === "$not") return [operator, depth === 0 ? { $gt: this.cell(type) } : this.object(this.condition(type, depth - 1))];
        return [operator, operator === "$eq" || operator === "$ne" ? value() : this.cell(type)];
      }),
    );
  }
  private object(condition: unknown): unknown {
    return typeof condition === "object" && condition !== null ? condition : { $eq: condition };
  }

  /** This function gives a filter of the normal form: the columns, and then at most one `$or` and one `$nor` with two filters or more. */
  private normalFilter(scope: readonly Column[], depth: number): Record<string, unknown> {
    const filter = Object.fromEntries(this.some(scope, 2).map((one) => [one.name, this.normalCondition(one.type)]));
    if (depth === 0) return filter;
    // An $or in an $or is one list, so each filter here starts with a column.
    const list = (): unknown[] => this.list(2, 3, () => this.normalFilter(scope, depth - 1));
    return { ...filter, ...(this.yes() && { $or: list() }), ...(this.yes() && { $nor: list() }) };
  }

  private filter(scope: readonly Column[], depth: number): Record<string, unknown> {
    if (this.form === "SQL") return this.normalFilter(scope, depth);
    const columns = this.int(5) === 0 ? [] : this.some(scope, 2);
    const filter = Object.fromEntries(columns.map((one) => [one.name, this.condition(one.type, 1)]));
    if (depth === 0) return filter;
    const keys = this.some(["$and", "$or", "$nor", ""], 2).filter((key) => key !== "");
    return { ...filter, ...Object.fromEntries(keys.map((key) => [key, this.list(1, depth + 1, () => this.filter(scope, depth - 1))])) };
  }

  private total(scope: readonly Column[]): query1.QueryTotal & { readonly type: Type } {
    const as = this.name();
    const column = this.one(scope);
    const fn = this.one(column.type === "number" ? query1.TOTAL_FUNCTIONS : column.type === "yes-no" ? (["count"] as const) : (["count", "min", "max"] as const));
    if (fn === "count" && this.yes()) return { as, fn, type: "number" };
    return { as, fn, column: column.name, type: fn === "count" ? "number" : column.type };
  }

  document(): query1.QueryDocument {
    const { form } = this;
    const aliases: string[] = [];
    const columnsOf = (alias: string): Column[] => [...FIELDS.map((field) => ({ name: `${alias}.${field.name}`, type: field.type as Type })), { name: `${alias}._id`, type: "text" }];
    const table = (): query1.QueryTable => {
      const id = this.one(TABLES);
      // Two tables of one query have two names.
      const as = aliases.includes(id) || this.yes() ? ["a", "b-c", "select"][aliases.length]! : undefined;
      aliases.push(as ?? id);
      return { table: id, ...(as !== undefined && { as }) };
    };
    const from = table();
    let scope = columnsOf(aliases[0]!);
    const joins = this.list(0, 2, (): query1.QueryJoin => {
      const ref = table();
      const own = columnsOf(aliases.at(-1)!);
      const on = this.list(1, 2, () => {
        const right = this.one(own);
        return { left: this.one(scope.filter((one) => one.type === right.type)).name, right: right.name };
      });
      scope = [...scope, ...own];
      const kind = this.one([undefined, "inner", "left"] as const);
      return { ...ref, ...(kind !== undefined && { kind }), on };
    });
    const tableColumns = scope;
    const compute = this.compute((scope = [...scope]), 3);
    const where = this.yes() ? this.filter(scope, 2) : undefined;
    const computed = scope.slice(tableColumns.length);
    // In SQL, only SELECT gives a name to a value. Thus the result has each computed column and each total of the normal form, and GROUP BY has each computed column of the rows.
    let inResult: readonly Column[] = computed;
    let group: query1.QueryGroup | undefined;
    if (this.yes()) {
      const isSql = form === "SQL";
      const by = isSql ? this.mixed(this.yes() ? this.some(tableColumns, 3) : [], computed) : this.yes() ? this.some(scope, 3) : [];
      const isNew = new Set<string>();
      const totals = this.list(by.length === 0 ? 1 : 0, 3, () => this.total(scope)).filter(({ fn, column }) => !isSql || (!isNew.has(`${fn} ${column}`) && isNew.add(`${fn} ${column}`)));
      const totalColumns = totals.map(({ as, type }) => ({ name: as, type }));
      scope = [...by, ...totalColumns];
      const columns = this.compute(scope, 2, compute);
      inResult = this.mixed(computed, this.mixed(totalColumns, scope.slice(by.length + totals.length)));
      const having = this.yes() ? this.filter(scope, 1) : undefined;
      group = {
        ...(by.length > 0 && { by: by.map((one) => one.name) }),
        ...(totals.length > 0 && { totals: totals.map(({ type: _, ...total }) => total) }),
        ...(columns.length > 0 && { compute: columns }),
        ...(having !== undefined && { having: having as never }),
      };
    }
    const directions = form === "pipeline" ? [undefined, "desc" as const] : [undefined, "asc" as const, "desc" as const];
    const order = this.yes() ? this.some(scope, 3).map(({ name }) => ({ name, direction: this.one(directions) })) : [];
    const limit = this.yes() ? this.one([1, 3, 10_000]) : undefined;
    const selected = (list: readonly Column[]): query1.QuerySelect[] => (list.length === 0 ? [] : this.some(list, 5)).map(({ name }) => ({ column: name, ...(this.int(2) === 0 && { as: this.name() }) }));
    let select = this.yes() ? selected(scope) : undefined;
    if (form === "SQL" && select !== undefined) {
      const hasValue = new Set(inResult.map((one) => one.name));
      select = this.mixed(selected(scope.filter((one) => !hasValue.has(one.name))), inResult.map((one) => ({ column: one.name })));
    }
    // SQL has no text for "each column of the groups, in order", because a query with no select gives them too.
    const all = scope.map((one) => one.name);
    const isDefault = group !== undefined && select !== undefined && select.length === all.length && select.every((one, i) => one.column === all[i] && !("as" in one));
    return {
      format: query1.QUERY_FORMAT,
      from,
      ...(joins.length > 0 && { joins }),
      ...(compute.length > 0 && { compute }),
      ...(where !== undefined && { where: where as never }),
      ...(group !== undefined && { group }),
      ...(order.length > 0 && { order: order.map(({ name, direction }) => ({ column: name, ...(direction !== undefined && { direction }) })) }),
      ...(limit !== undefined && { limit }),
      ...(select !== undefined && !(form === "SQL" && isDefault) && { select }),
    };
  }
}

/** The documents in the normal form of one text form, or all good documents with no form. */
const documentArb = (form?: keyof typeof FORMS): fc.Arbitrary<query1.QueryDocument> => fc.gen().map((pick) => new Make(pick, form).document());

/** This function counts the keys of a filter at each level. */
const keysIn = (filter: unknown): number => (typeof filter === "object" && filter !== null ? Object.values(filter).reduce<number>((sum, one) => sum + (Array.isArray(filter) ? 0 : 1) + keysIn(one), 0) : 0);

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
  const holds = <T extends [unknown, ...unknown[]]>(property: fc.IProperty<T>, numRuns = 500): void => fc.assert(property, { seed, numRuns, endOnFailure: true });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-ROUND] (a) gives the document of a printed document in %s", (form) => {
    const { print, parse } = FORMS[form];
    holds(
      fc.property(documentArb(form), (query) => {
        const text = print(query);
        expect(queryOf(parse(text), text)).toEqual(query);
      }),
    );
  });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-ROUND] (a) gives any document a text form that stays in %s", (form) => {
    const { print, parse } = FORMS[form];
    holds(
      fc.property(documentArb(), (query) => {
        fc.pre(keysIn(query.where) <= 32 && keysIn(query.group?.having) <= 32);
        const text = print(query);
        // The first parse can move a clause of a filter, and a computed column outside the result has its place from the first clause that uses it. Thus the second document is the one that stays.
        const second = print(queryOf(parse(text), text));
        const settled = queryOf(parse(second), second);
        expect(queryOf(parse(print(settled)), print(settled)), text).toEqual(settled);
      }),
    );
  });

  it("[QUERY.TEXT-RESULT] (b) gives one result for a document, its SQL and its pipeline", () => {
    let rows = 0;
    holds(
      fc.property(documentArb(), tablesArb, (query, tables) => {
        // A filter takes 64 clauses, and the normal form of SQL can have more clauses than the first filter. Thus the filters here are half of the limit.
        fc.pre(keysIn(query.where) <= 32 && keysIn(query.group?.having) <= 32);
        const result = query1.evaluateQuery(query, tables, filters);
        if (!result.ok) throw new Error(JSON.stringify(result.problems));
        rows += result.rows.length;
        for (const { print, parse } of Object.values(FORMS)) {
          const text = print(query);
          const back = queryOf(parse(text), text);
          expect(query1.evaluateQuery(back, tables, filters), text).toEqual(result);
        }
      }),
    );
    // Results with no row show nothing.
    expect(rows).toBeGreaterThan(300);
  });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-PLACE] (c) gives a document or problems with places for each text of %s", (form) => {
    const { print, parse } = FORMS[form];
    const pieces = { SQL: ["SELECT", "FROM", "WITH", "(", ")", ",", "'", '"', "NOT", "IS", "NULL", "IN", "*", "-", "1", "a", ".", "AS", "DISTINCT", "OVER", "\n", "é"], pipeline: ["{", "}", "[", "]", ",", ":", "'", '"', "$", "$facet", "null", "1", "a", ".", "//", "/*", "\n", "é"] }[form];
    const changed = fc.tuple(documentArb(), fc.array(fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), remove: fc.nat(6), add: fc.constantFrom("", ...pieces) }), { maxLength: 3 })).map(([query, changes]) =>
      changes.reduce((text, { at, remove, add }) => {
        const start = Math.floor(at * text.length);
        return text.slice(0, start) + add + text.slice(start + remove);
      }, print(query)),
    );
    const words = fc.array(fc.constantFrom(...pieces), { maxLength: 12 }).map((list) => list.join(" "));
    holds(
      fc.property(fc.oneof({ weight: 6, arbitrary: changed }, words, fc.string()), (text) => {
        const parsed = parse(text);
        if (parsed.ok) expect(query1.parseQuery(parsed.query).ok).toBe(true);
        else placed(parsed.problems, text);
      }),
    );
  });

  it.each(["SQL", "pipeline"] as const)("[QUERY.TEXT-PLACE] (d) gives each problem of a document its place in the text of %s", (form) => {
    const { print, parse } = FORMS[form];
    // The tables have no column "day" and no column "Size". Thus each use of them is a problem.
    const tables = new Map(TABLES.map((id) => [id, FIELDS.filter((field) => field.name !== "day" && field.name !== "Size")]));
    let found = 0;
    holds(
      fc.property(documentArb(), (query) => {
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
          const isNamed = path.startsWith("/order/") && new RegExp(`\\.${name} AS ${words}\\b`).test(text);
          expect(isNamed ? name : words, `${path} of ${text}`).toContain(name);
          expect(words.length, `${path} of ${text}`).toBeLessThan(40);
        }
      }),
    );
    expect(found).toBeGreaterThan(100);
  });

  it("[QUERY.SQL] (e) gives the result of SQLite for the printed SQL", () => {
    const cell = (value: unknown): string | number | null => (typeof value === "boolean" ? Number(value) : ((value ?? null) as string | number | null));
    /** This function gives one text for rows with no order. A sum of numbers with a fraction depends on the order of its rows. */
    const bag = (rows: readonly (readonly unknown[])[]): string[] => rows.map((row) => JSON.stringify(row.map((one) => (typeof one === "number" ? Number(one.toPrecision(9)) : one)))).toSorted();
    /** This function tells if the result has one group and only fixed values. SQLite refuses HAVING when SELECT has no total, and standard SQL does not. */
    const isFixedGroup = ({ group, select }: query1.QueryDocument): boolean => {
      const totals = new Set(group?.totals?.map((one) => one.as));
      for (const { as, value } of group?.compute ?? []) if ([...totals].some((name) => JSON.stringify(value).includes(`"column":"${name}"`))) totals.add(as);
      return group !== undefined && group.by === undefined && select?.some((one) => totals.has(one.column)) === false;
    };
    let compared = 0;
    let found = 0;
    /** The comparisons that have a row, for each kind of computed column. */
    const covered = { rows: 0, groups: 0, divisions: 0 };
    holds(
      fc.property(documentArb(), tablesArb, (query, tables) => {
        const { limit: _, ...full } = query;
        const { from, joins = [] } = full;
        const text = query1.printSql(full);
        fc.pre(!isFixedGroup(full) && keysIn(query.where) <= 32 && keysIn(query.group?.having) <= 32);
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
        } finally {
          db.close();
        }
      }),
      300,
    );
    expect(compared).toBe(300);
    expect(found).toBeGreaterThan(150);
    for (const [kind, count] of Object.entries(covered)) expect(count, kind).toBeGreaterThan(3);
  });
});
