/**
 * The documents and the tables of the property tests of the entry `/query`.
 *
 * `documentArb` gives good documents. With a text form, it gives only documents in the normal form of that text form.
 * The pipeline form does not have each part of a document. `within` limits the documents to the parts of one form, with each spelling.
 * `tablesArb` gives the rows of the tables `TABLES`. The sets of values are small, so that equal cells, groups and matches are frequent.
 * This module is only an input of the tests. Do not import it in the source.
 */

import * as fc from "fast-check";
import * as query1 from "./query.ts";

/** The text forms of a document. */
export type Form = "SQL" | "pipeline";
/** The values of the cells and of the filters, for each type of column. */
export type Values = Readonly<Record<Type, fc.Arbitrary<string | number | boolean>>>;

export type Type = "text" | "number" | "date" | "yes-no";
/** A column that a part of a query can read. */
export interface Column {
  readonly name: string;
  readonly type: Type;
}
type Expression = query1.QueryExpression;

// Some names are words of SQL, and some have capitals, a hyphen or a "$" at the start. Thus the printers must put quotes around them.
export const FIELDS: readonly query1.QueryField[] = [{ name: "word", type: "text" }, { name: "Size", type: "number" }, { name: "order", type: "number" }, { name: "day", type: "date" }, { name: "done", type: "yes-no" }, { name: "$tag", type: "text" }];
export const TABLES = ["orders", "my-parts", "group"] as const;


// The sets of values are small, so that equal cells, groups and matches are frequent.
export const VALUES: Values = {
  text: fc.constantFrom("", "a", "b", "it's", "$x", "$$v", 'a"b\\', "--", "/*", "line\nbreak", "é😀"),
  number: fc.constantFrom(-3, -0.5, 0, 1, 2, 10, 1e21, 1e-7),
  date: fc.constantFrom("2026-01-31", "2026-02-01", "2026-12-14"),
  "yes-no": fc.boolean(),
};
/** This function gives the tables of the tests, with the cells from `values`. */
export function tablesArb(values: Values = VALUES): fc.Arbitrary<ReadonlyMap<string, query1.QueryTableData>> {
  const cellsArb = fc.record(Object.fromEntries(FIELDS.map((field) => [field.name, values[field.type as Type]])), { requiredKeys: [] });
  return fc
    .tuple(...TABLES.map(() => fc.array(cellsArb, { maxLength: 8 })))
    .map((lists) => new Map(lists.map((rows, i) => [TABLES[i]!, { fields: FIELDS, rows: rows.map((cells, n) => ({ id: `r${n}`, values: cells })) }])));
}

/**
 * The choices of one document. `canonical` gives only documents in the normal form, so the text must give back the same document.
 * Each other document can have more spellings of one filter, and parts with no effect.
 */
class Make {
  private readonly pick: fc.GeneratorValue;
  private readonly form: Form | undefined;
  private readonly values: Values;
  /** True when the document has only the parts that the pipeline form has. */
  private readonly forPipeline: boolean;
  private names = 0;
  /** True for the computed columns of the groups. A total can differ in its last bits, and `bucket` makes a full step of such a difference. Thus it reads no total here. */
  private inGroups = false;

  constructor(pick: fc.GeneratorValue, form: Form | undefined, values: Values, within: Form | undefined = form) {
    this.pick = pick;
    this.form = form;
    this.values = values;
    this.forPipeline = within === "pipeline";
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
    return this.pick(() => this.values[type]);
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
    const op = type === "text" ? "concat" : this.one(this.inGroups ? (["add", "subtract", "multiply", "divide"] as const) : (["add", "subtract", "multiply", "divide", "bucket"] as const));
    if (op === "bucket") return { op, args: [this.expression(scope, type, depth - 1), { value: this.one([0.25, 1, 3, 10, 3_600_000]) }] };
    const args = this.list(2, 4, () => this.expression(scope, type, depth - 1));
    const first = args[0]!;
    // "(a - b) - c" of $subtract is one operation in the normal form of a pipeline.
    if (this.form === "pipeline" && (op === "subtract" || op === "divide") && "op" in first && first.op === op) args[0] = { value: 1 };
    return { op, args };
  }

  /**
   * This function gives computed columns, and adds them to the scope. `before` has the computed columns that an expression can also read.
   * In the normal form of SQL, each one is an operation with its own value. An operation that a column before it has is that column.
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
  normalFilter(scope: readonly Column[], depth: number): Record<string, unknown> {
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
    // The pipeline form keeps the digits of 100 times a fraction, so 7 is in the list: 0.07 * 100 is not 7.
    const percent = fn === "percentile" ? this.one([0, 7, 25, 50, 90, 100]) : undefined;
    return { as, fn, column: column.name, ...(percent !== undefined && { percent }), type: fn === "count" ? "number" : column.type };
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
      const kind = this.one(this.forPipeline ? ([undefined, "inner", "left"] as const) : ([undefined, "inner", "left", "right", "full"] as const));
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
      this.inGroups = true;
      const columns = this.compute(scope, 2, compute);
      this.inGroups = false;
      inResult = this.mixed(computed, this.mixed(totalColumns, scope.slice(by.length + totals.length)));
      const having = this.yes() ? this.filter(scope, 1) : undefined;
      group = {
        ...(by.length > 0 && { by: by.map((one) => one.name) }),
        ...(totals.length > 0 && { totals: totals.map(({ type: _, ...total }) => total) }),
        ...(columns.length > 0 && { compute: columns }),
        ...(having !== undefined && { having: having as never }),
      };
    }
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
    const body: query1.QueryBody = {
      from,
      ...(joins.length > 0 && { joins }),
      ...(compute.length > 0 && { compute }),
      ...(where !== undefined && { where: where as never }),
      ...(group !== undefined && { group }),
      ...(select !== undefined && !(form === "SQL" && isDefault) && { select }),
      ...(!this.forPipeline && this.int(3) === 0 && { distinct: true }),
    };
    // The pipeline form names the columns of each side of a union.
    const sets = (!this.forPipeline || body.select !== undefined) && this.int(2) === 0 ? this.list(1, 2, () => this.set(body, [...tableColumns, ...computed])) : [];
    // With distinct or sets, the order reads only the columns of the result.
    const results = body.select?.map((one) => one.column) ?? scope.filter((one) => group !== undefined || !one.name.endsWith("._id")).map((one) => one.name);
    const orderable = body.distinct === true || sets.length > 0 ? scope.filter((one) => results.includes(one.name)) : scope;
    const directions = form === "pipeline" ? [undefined, "desc" as const] : [undefined, "asc" as const, "desc" as const];
    const order = this.yes() ? this.some(orderable, 3).map(({ name }) => ({ name, direction: this.one(directions) })) : [];
    return {
      format: query1.QUERY_FORMAT,
      ...body,
      ...(sets.length > 0 && { sets }),
      ...(order.length > 0 && { order: order.map(({ name, direction }) => ({ column: name, ...(direction !== undefined && { direction }) })) }),
      ...(limit !== undefined && { limit }),
    };
  }

  /**
   * This function gives one query of `sets` whose columns are those of the first query. It reads other tables, which have the same fields,
   * with the same short names, and other rows of them.
   */
  private set(first: query1.QueryBody, columns: readonly Column[]): query1.QuerySet {
    const retable = <T extends query1.QueryTable>({ table, as, ...rest }: T): T => {
      const alias = as ?? table;
      // The same table half of the time, so that the two sides often have equal rows.
      const id = this.yes() ? (table as (typeof TABLES)[number]) : this.one(TABLES);
      return { ...rest, table: id, ...(alias !== id && { as: alias }) } as unknown as T;
    };
    const { where: same, distinct: _, select, ...body } = first;
    const where = this.int(3) === 0 ? same : this.yes() ? (this.filter(columns, 1) as never) : undefined;
    // The pipeline form names the columns of the result only in the first query.
    const own = this.form === "pipeline" ? select?.map(({ column }) => ({ column })) : select;
    return {
      op: this.forPipeline ? "union-all" : this.one(query1.SET_OPERATIONS),
      query: {
        ...body,
        from: retable(body.from),
        ...(body.joins !== undefined && { joins: body.joins.map(retable) }),
        ...(where !== undefined && { where }),
        ...(own !== undefined && { select: own }),
        ...(!this.forPipeline && this.int(3) === 0 && { distinct: true }),
      },
    };
  }
}

/** The documents in the normal form of one text form, or all good documents with no form. `within` limits them to the parts of a form. */
export const documentArb = (form?: Form, values: Values = VALUES, within?: Form): fc.Arbitrary<query1.QueryDocument> => fc.gen().map((pick) => new Make(pick, form, values, within).document());

/** This function gives filters over some columns in the normal form of SQL. The Cypher form has the same normal form. */
export const normalFilterArb = (columns: readonly Column[], depth: number, values: Values = VALUES): fc.Arbitrary<Record<string, unknown>> => fc.gen().map((pick) => new Make(pick, "SQL", values).normalFilter(columns, depth));

/** This function gives the filters of each query of a document. */
export const filtersOf = (query: query1.QueryDocument): unknown[] => [query, ...(query.sets ?? []).map((set) => set.query)].flatMap((body) => [body.where, body.group?.having]);

/** This function tells if a query of a document has the operation `bucket`. */
export const hasBucket = (query: query1.QueryDocument): boolean => [query, ...(query.sets ?? []).map((set) => set.query)].some((body) => JSON.stringify(body.compute ?? []).includes('"op":"bucket"'));

/** This function counts the keys of a filter at each level. */
export const keysIn = (filter: unknown): number => (typeof filter === "object" && filter !== null ? Object.values(filter).reduce<number>((sum, one) => sum + (Array.isArray(filter) ? 0 : 1) + keysIn(one), 0) : 0);

