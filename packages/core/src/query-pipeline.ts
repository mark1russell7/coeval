/**
 * The pipeline form of `query/1`, as an aggregation of MongoDB.
 * `parsePipeline` gives the document of a text, and `printPipeline` gives the text of a document.
 *
 * ```js
 * db.orders.aggregate([
 *   { $project: { _id: 0, o: "$$ROOT" } },
 *   { $lookup: { from: "parts", localField: "o.part", foreignField: "name", as: "p" } },
 *   { $unwind: "$p" },
 *   { $addFields: { cost: { $multiply: ["$o.count", "$p.price"] } } },
 *   { $match: { "o.day": { $gte: "2026-12-01" } } },
 *   { $group: { _id: { part: "$o.part" }, spent: { $sum: "$cost" } } },
 *   { $match: { spent: { $gte: 100 } } },
 *   { $sort: { spent: -1 } },
 *   { $limit: 10 },
 *   { $project: { _id: 0, part: "$_id.part", spent: 1 } }
 * ])
 * ```
 *
 * The stages:
 * - The first `$project` puts each row of the first table below its short name. With no such stage, `count` is a column of the first table.
 * - `$lookup` and the `$unwind` after it are one join. `preserveNullAndEmptyArrays: true` makes it a left join.
 * - `$lookup`, `$addFields` (or `$set`) and `$match` come before `$group` in each order. After `$group`, `$addFields` and `$match` read the groups.
 * - `{ $addFields: { tag: "$o.tags" } }` and the `$unwind` of `$tag` after it are one item of `unwind`. `{ $unwind: "$o.tags" }` is one too:
 *   it replaces the list with its element, so each later `$o.tags` is the element.
 * - `$setWindowFields` gives the items of `windows`: `$rank`, `$shift` with `by: -1` for `lag`, and `$sum`. It comes after the last `$match` and before `$sort`.
 *   `$sum` with `window: { range: ["unbounded", "current"] }` is a running total, and with no `window` it is the total of the partition.
 * - `$sort`, `$limit` and the last `$project` come at the end, in this order.
 * - `$unionWith` is a `union-all` of `sets`. It comes after the `$project` of the first query, and its pipeline has a `$project` with the same
 *   fields. `$sort` and `$limit` then come after it.
 * - `$median` and `$percentile` of `$group` are the totals `median` and `percentile`.
 * - The operation `bucket` with the width 10 is `{ $multiply: [{ $floor: { $divide: ["$x", 10] } }, 10] }`. The parser refuses `$floor` in another form.
 *
 * The form has no `distinct`, no `right` or `full` join, and no `union`, `intersect` or `except`.
 * `$rank` and a running total have one sort field in MongoDB, so the form has no such window with more columns in `order`. `printPipeline` refuses a document with one.
 *
 * The evaluator of `query/1` decides the result of a document. MongoDB gives another result for these cells:
 * - A `$lookup` of a cell with no value finds the rows of the other table with no value. A join of `query/1` finds nothing.
 * - `$sum` of no values is 0, and here it is no value. A division by 0 is an error, and here it gives no value.
 * - `$group` with `_id: null` gives no row for a table with no rows, and here it gives one row.
 * - `$shift` gives `null` for the first row, and here it gives no value. MongoDB does not tell the order of the ties of `$shift`.
 * - `$median` and `$percentile` of MongoDB give an approximate quantile of the data, and `$percentile` gives a list of one value.
 *
 * The text does not keep each spelling of a document. These parts come back in one normal form, with the same result:
 * - A short name that is equal to the id of its table goes, and the direction `asc` goes. A column that comes a second time in `order` also goes.
 * - `(a - b) - c` becomes `a - b - c`, because `$subtract` and `$divide` take two values.
 */

import { isRecord } from "@mark1russell7/optional/read";
import {
  aliasOf,
  FILTER_OPERATORS,
  QUERY_FORMAT,
  ROW_ID_COLUMN,
  type ComputeOperation,
  queriesIn,
  type QueryBody,
  type QueryCompute,
  type QueryDocument,
  type QueryExpression,
  type QueryFilter,
  type QueryGroup,
  type QueryJoin,
  type QueryOrder,
  type QuerySelect,
  type QuerySet,
  type QueryTable,
  type QueryTotal,
  type QueryUnwind,
  type QueryWindow,
  type TotalFunction,
} from "./query-document.ts";
import { readPipeline, type PipelineField, type PipelineNode, type PipelineObject, type PipelineText } from "./query-pipeline-syntax.ts";
import { columnsOf, FreshNames, MAX_TEXT_PARTS, parseText, sameExpression, TextFault, unsupported, type Marks, type ParsedQueryText, type Span } from "./query-text.ts";

const OPERATIONS: Readonly<Record<Exclude<ComputeOperation, "bucket">, string>> = { add: "$add", subtract: "$subtract", multiply: "$multiply", divide: "$divide", concat: "$concat" };
const TOTALS: Readonly<Record<Exclude<TotalFunction, "count" | "median" | "percentile">, string>> = { sum: "$sum", min: "$min", max: "$max", mean: "$avg" };

// =============================================================================
// The parser
// =============================================================================

const OPERATION_OF: ReadonlyMap<string, keyof typeof OPERATIONS> = /* @__PURE__ */ (() => new Map(Object.entries(OPERATIONS).map(([op, name]) => [name, op as keyof typeof OPERATIONS])))();
const TOTAL_OF: ReadonlyMap<string, TotalFunction> = /* @__PURE__ */ (() => new Map(Object.entries(TOTALS).map(([fn, name]) => [name, fn as TotalFunction])))();

/**
 * The steps of a pipeline: 0 is before `$group`, 2 is after it, 2.5 is after `$setWindowFields`, and the last stages come after them. `$group` goes from step 0 to step 2.
 * This map gives the steps where each stage is good, with the step after it.
 */
const STEPS: ReadonlyMap<string, readonly [from: readonly number[], to?: number]> = /* @__PURE__ */ new Map([
  ["$lookup", [[0]]],
  ["$unwind", [[0]]],
  ["$addFields", [[0, 2]]],
  ["$set", [[0, 2]]],
  ["$match", [[0, 2]]],
  ["$group", [[0], 2]],
  ["$setWindowFields", [[0, 2, 2.5], 2.5]],
  ["$sort", [[0, 2, 2.5], 3]],
  ["$limit", [[0, 2, 2.5, 3], 4]],
  ["$project", [[0, 2, 2.5, 3, 4], 5]],
  ["$unionWith", [[5], 5]],
]);

/** The stages that are good after `$unionWith`: they read the rows of the full result. */
const UNION_STEPS: typeof STEPS = /* @__PURE__ */ new Map([
  ["$sort", [[5], 6]],
  ["$limit", [[5, 6], 7]],
]);

/** What to write in the place of a stage that a query does not have. */
const OTHER_STAGES: ReadonlyMap<string, string> = /* @__PURE__ */ new Map([
  ["$count", "Use $group with _id: null and { $sum: 1 }."],
  ["$sortByCount", "Use $group with { $sum: 1 }, and then $sort."],
  ["$skip", "Use $limit only."],
  ["$unset", "Name the fields that you want in $project."],
]);

/** This function gives the words of a JSON value for a problem. */
const kindOf = (node: PipelineNode): string => (node.kind === "object" ? "an object" : node.kind === "list" ? "a list" : JSON.stringify(node.value));

/** This function gives an object that a stage needs. */
function objectOf(node: PipelineNode, what: string): PipelineObject {
  if (node.kind !== "object") throw new TextFault(node, `${what} needs an object, not ${kindOf(node)}.`);
  return node;
}

function stringOf(node: PipelineNode, what: string): string {
  if (node.kind !== "value" || typeof node.value !== "string") throw new TextFault(node, `${what} needs a text, not ${kindOf(node)}.`);
  return node.value;
}

/** This function gives the one field of an object, for example the operator of `{ $sum: 1 }`. */
function oneField(node: PipelineNode, what: string): PipelineField {
  const { fields } = objectOf(node, what);
  if (fields.length !== 1) throw new TextFault(fields[1]?.at ?? node, `${what} needs one field, not ${fields.length}.`);
  return fields[0]!;
}

/** This function gives the one value of an object with one field `key`. Another node gives undefined. */
const valueAt = (node: PipelineNode | undefined, key: string): PipelineNode | undefined => (node?.kind === "object" && node.fields.length === 1 && node.fields[0]!.key === key ? node.fields[0]!.value : undefined);

/** This function gives the number and the width of a bucket: the values `[{ $floor: { $divide: [x, 10] } }, 10]` of `$multiply`. Other values give undefined. */
function bucketOf(items: readonly PipelineNode[]): readonly [number: PipelineNode, width: PipelineNode] | undefined {
  const [first, width] = items;
  if (items.length !== 2 || width?.kind !== "value" || typeof width.value !== "number" || width.value <= 0) return undefined;
  const floor = valueAt(first, "$floor");
  // MongoDB takes the one value of $floor with a list around it too.
  const quotient = valueAt(floor?.kind === "list" && floor.items.length === 1 ? floor.items[0] : floor, "$divide");
  if (quotient?.kind !== "list" || quotient.items.length !== 2) return undefined;
  const [number, divisor] = quotient.items;
  return divisor!.kind === "value" && divisor!.value === width.value ? [number!, width] : undefined;
}

/** This function gives the path of a field text, for example `o.part` of `"$o.part"`. Each other value gives undefined. */
const pathOf = (node: PipelineNode): string | undefined => (node.kind === "value" && typeof node.value === "string" && /^\$[^$]/.test(node.value) ? node.value.slice(1) : undefined);

/**
 * This function gives the field of the other table in a condition of a `$lookup`: `name` of `"$name"`.
 * MongoDB reads `"$$name"` as a variable. Thus `{ $getField: { $literal: "$name" } }` is the form for a field whose name starts with `$`.
 */
function foreignOf(node: PipelineNode): string | undefined {
  const field = node.kind === "object" && node.fields.length === 1 ? node.fields[0]! : undefined;
  if (field?.key !== "$getField") return pathOf(node);
  const { value } = field;
  const literal = value.kind === "object" && value.fields.length === 1 && value.fields[0]!.key === "$literal" ? value.fields[0]!.value : value;
  return literal.kind === "value" && typeof literal.value === "string" && literal.value !== "" ? literal.value : undefined;
}

/** The meaning of one text: it makes the document of its stages. */
class PipelineMeaning {
  private readonly marks: Marks;
  private readonly fresh = new FreshNames();
  private readonly stages: readonly PipelineNode[];
  private readonly from: QueryTable;
  /** The name of the first table, when the rows are not below it. */
  private readonly root: string | undefined;
  /** The short names of the tables that a path can start with. */
  private readonly aliases = new Set<string>();
  /** The names of the computed columns and the totals that a stage can read. */
  private names = new Set<string>();
  /** Each name of the query in small letters. */
  private readonly used = new Set<string>();
  private readonly joins: QueryJoin[] = [];
  private readonly unwind: QueryUnwind[] = [];
  /** The columns with the elements of the lists that `$unwind` replaced, by the paths of the lists. */
  private readonly elements = new Map<string, string>();
  private readonly windows: QueryWindow[] = [];
  private readonly compute: QueryCompute[] = [];
  private readonly filters: { readonly filter: QueryFilter; readonly at: Span }[] = [];
  private readonly having: { readonly filter: QueryFilter; readonly at: Span }[] = [];
  private readonly totals: QueryTotal[] = [];
  private readonly groupCompute: QueryCompute[] = [];
  /** The columns of the groups by their path, for example `_id.part`. With no `$group` it is undefined. */
  private keys: Map<string, string> | undefined;
  private by: string[] = [];
  private order: QueryOrder[] | undefined;
  private limit: unknown;
  private select: QuerySelect[] | undefined;
  /** The field of MongoDB of each column of `select`. `$unionWith` matches the two sides by these fields. */
  private selectKeys: string[] = [];
  private readonly sets: QuerySet[] = [];

  constructor({ table, tableAt, stages }: PipelineText, marks: Marks) {
    this.marks = marks;
    const names = new Set<string>();
    for (const stage of stages) namesIn(stage, names);
    this.fresh.keep([table, ...names]);
    const first = stages[0] === undefined ? undefined : rootOf(stages[0]);
    this.stages = first === undefined ? stages : stages.slice(1);
    if (first === undefined) {
      // A pipeline does not show the name of its table. Thus a field can have the same name, and the table then gets another one.
      const as = names.has(table.toLowerCase()) ? ["t", ...[...names].map((_, i) => `t${i + 2}`)].find((one) => !names.has(one)) : undefined;
      this.from = marks.set({ table, ...(as !== undefined && { as }) }, { table: tableAt, as: tableAt });
      this.root = as ?? table;
    } else {
      this.from = marks.set({ table, ...(first.key !== table && { as: first.key }) }, { table: tableAt, as: first.at });
      this.aliases.add(first.key);
    }
    this.used.add(aliasOf(this.from).toLowerCase());
  }

  /** This function makes the document. */
  document(): QueryDocument {
    let step = 0;
    let before = "";
    for (let i = 0; i < this.stages.length; i++) {
      const node = this.stages[i]!;
      const { key, at, value } = oneField(node, "a stage");
      const steps = (this.sets.length > 0 ? UNION_STEPS.get(key) : undefined) ?? STEPS.get(key);
      if (steps === undefined) throw key.startsWith("$") ? unsupported(at, key, OTHER_STAGES.get(key)) : new TextFault(at, `"${key}" is not a stage. The name of a stage starts with $, for example $match.`);
      const [from, to = step] = steps;
      if (key === "$unionWith" && step !== 5) throw unsupported(at, "$unionWith with no $project before it", "Name the columns of the first query in $project, and put $sort and $limit after $unionWith.");
      if (!from.includes(step)) throw unsupported(at, `${key} after ${before}`, "Use this order: $lookup, $addFields and $match, then $group, then $addFields and $match, then $setWindowFields, $sort, $limit, $project.");
      try {
        if (key === "$lookup") this.lookup(value, at, this.stages[++i]);
        else if (this.list(key, value, this.stages[i + 1])) i++;
        else this.stage(key, value, at);
      } catch (error) {
        // Each problem names its stage.
        throw error instanceof TextFault && !error.message.startsWith(key) ? new TextFault(error.span, `${key}: ${error.message}`, error.part) : error;
      }
      step = to;
      before = key;
    }
    const { marks, from, joins, unwind, compute, windows, totals, groupCompute, order, limit, select } = this;
    const where = this.together(this.filters);
    const having = this.together(this.having);
    const group: QueryGroup = {
      ...(this.by.length > 0 && { by: this.by }),
      ...(totals.length > 0 && { totals }),
      ...(groupCompute.length > 0 && { compute: groupCompute }),
      ...(having !== undefined && { having }),
    };
    const query: QueryDocument = {
      format: QUERY_FORMAT,
      from,
      ...(joins.length > 0 && { joins }),
      ...(unwind.length > 0 && { unwind }),
      ...(compute.length > 0 && { compute }),
      ...(where !== undefined && { where }),
      ...(this.keys !== undefined && { group }),
      ...(windows.length > 0 && { windows }),
      ...(order !== undefined && { order }),
      ...(limit !== undefined && { limit: limit as number }),
      ...(select !== undefined && { select }),
      ...(this.sets.length > 0 && { sets: this.sets }),
    };
    return marks.set(query, this.spans);
  }

  /** The places of the parts of the document that one stage gives. */
  private readonly spans: Record<string, Span> = {};

  private stage(stage: string, node: PipelineNode, at: Span): void {
    switch (stage) {
      case "$addFields":
      case "$set":
        return this.addFields(stage, objectOf(node, stage));
      case "$match": {
        const filter = this.filter(objectOf(node, stage));
        (this.keys === undefined ? this.filters : this.having).push({ filter, at: node });
        this.spans[this.keys === undefined ? "where" : "group"] ??= node;
        return undefined;
      }
      case "$group":
        this.spans["group"] = node;
        return this.group(objectOf(node, stage));
      case "$sort":
        this.spans["order"] = node;
        return this.sort(objectOf(node, stage));
      case "$limit":
        if (node.kind !== "value" || typeof node.value !== "number") throw new TextFault(node, `$limit needs a number, not ${kindOf(node)}.`);
        this.spans["limit"] = node;
        this.limit = node.value;
        return undefined;
      case "$project":
        this.spans["select"] = node;
        return this.project(objectOf(node, stage));
      case "$unionWith":
        if (this.order !== undefined || this.limit !== undefined) throw unsupported(at, "$sort or $limit before $unionWith", "Put them after $unionWith.");
        return this.unionWith(objectOf(node, stage));
      case "$setWindowFields":
        return this.window(objectOf(node, stage));
      default: {
        const { path, pathAt, keep } = unwindOf(node);
        if (path === undefined || this.aliases.has(path) || this.names.has(path)) throw unsupported(at, "$unwind with no $lookup before it", "Put $unwind after the $lookup of its table, or after a $addFields with only the list. $unwind also takes the path of a list, for example $o.tags.");
        const column = this.column(path, pathAt);
        const as = this.fresh.make(path.slice(path.indexOf(".") + 1));
        this.addUnwind({ column, as, ...(keep !== undefined && { keep }) }, { column: pathAt, as: pathAt, keep: node });
        this.elements.set(path, as);
        return undefined;
      }
    }
  }

  // The names

  /** This function keeps a new name of the query. */
  private claim(name: string, at: Span): void {
    const key = name.toLowerCase();
    if (this.used.has(key)) throw unsupported(at, `a second value for the name "${name}"`, "Give the new field another name.");
    this.used.add(key);
  }

  /** This function gives the column of a path, for example `o.part`, `cost` or `_id.part`. */
  private column(path: string, at: Span): string {
    if (this.names.has(path)) return path;
    const element = this.keys === undefined ? this.elements.get(path) : undefined;
    if (element !== undefined) return element;
    if (this.keys !== undefined) {
      const column = this.keys.get(path);
      if (column !== undefined) return column;
      if (path === "_id" && this.by.length > 0) throw unsupported(at, "the full _id of a group as one value", "Name one of its fields.");
      throw new TextFault(at, `the groups have no field "${path}". Use one of: ${[...this.keys.keys(), ...this.names].join(", ")}.`);
    }
    const dot = path.indexOf(".");
    const first = dot === -1 ? path : path.slice(0, dot);
    if (this.aliases.has(first)) {
      if (dot === -1) throw new TextFault(at, `"${path}" is a table. Name one of its columns, for example ${path}.${ROW_ID_COLUMN}.`);
      if (path.includes(".", dot + 1)) throw unsupported(at, "a field in a cell", "A cell is one value. Name only the table and the column.");
      return path;
    }
    if (this.root === undefined) throw new TextFault(at, `the pipeline has no field "${path}" here. Start with one of: ${[...this.aliases].map((one) => `${one}.<column>`).concat([...this.names]).join(", ")}.`);
    if (dot !== -1) throw unsupported(at, "a field in a cell", `A cell is one value, and "${first}" is not a table of a $lookup before this stage.`);
    return `${this.root}.${path}`;
  }

  // The stages

  private lookup(node: PipelineNode, at: Span, next: PipelineNode | undefined): void {
    const fields = new Map(objectOf(node, "$lookup").fields.map((one) => [one.key, one]));
    for (const { key, at: keyAt } of fields.values()) if (!["from", "localField", "foreignField", "let", "pipeline", "as"].includes(key)) throw new TextFault(keyAt, `$lookup has no field "${key}".`);
    const need = (key: string): PipelineNode => {
      const field = fields.get(key);
      if (field === undefined) throw new TextFault(node, `$lookup needs the field "${key}".`);
      return field.value;
    };
    const from = need("from");
    const as = need("as");
    const table = stringOf(from, "from");
    const alias = stringOf(as, "as");
    const short = fields.has("pipeline") || fields.has("let");
    if (short && (fields.has("localField") || fields.has("foreignField"))) throw unsupported(at, "$lookup with localField and a pipeline", "Use localField and foreignField, or let and pipeline.");
    const pairs = short ? this.pairs(need("pipeline"), fields.get("let")?.value) : [{ left: need("localField"), leftPath: stringOf(need("localField"), "localField"), right: need("foreignField"), rightPath: stringOf(need("foreignField"), "foreignField") }];
    const on = pairs.map(({ left, leftPath, right, rightPath }) => this.marks.set({ left: this.column(leftPath, left), right: `${alias}.${rightPath}` }, { left, right }));
    this.claim(alias, as);
    this.aliases.add(alias);
    const kind = unwindKind(alias, next, at);
    const spans = { table: from, as, on: fields.get("localField")?.value ?? fields.get("pipeline")?.value, kind: next };
    this.joins.push(this.marks.set({ table, ...(alias !== table && { as: alias }), ...(kind !== undefined && { kind }), on: this.marks.set(on, Object.fromEntries(pairs.map((pair, i) => [String(i), pair.left]))) }, spans));
    this.marks.set(this.joins, { [String(this.joins.length - 1)]: node });
  }

  /** This function reads the pairs of columns of a `$lookup` with `let` and `pipeline`. */
  private pairs(pipeline: PipelineNode, variables: PipelineNode | undefined): { readonly left: PipelineNode; readonly leftPath: string; readonly right: PipelineNode; readonly rightPath: string }[] {
    const other = (node: Span): TextFault => unsupported(node, "a $lookup with another pipeline than equal fields", 'Use one $match with $expr, for example { $match: { $expr: { $eq: ["$name", "$$part"] } } }.');
    const lets = new Map((variables === undefined ? [] : objectOf(variables, "let").fields).map(({ key, value }) => [key, value]));
    const only = (node: PipelineNode | undefined, key: string, around: Span): PipelineNode => {
      const field = node?.kind === "object" && node.fields.length === 1 ? node.fields[0]! : undefined;
      if (field?.key !== key) throw other(node ?? around);
      return field.value;
    };
    if (pipeline.kind !== "list" || pipeline.items.length !== 1) throw other(pipeline);
    const condition = only(only(pipeline.items[0], "$match", pipeline), "$expr", pipeline);
    const first = condition.kind === "object" ? condition.fields[0] : undefined;
    const all = first?.key === "$and" && first.value.kind === "list" ? first.value.items : [condition];
    return all.map((one) => {
      const sides = only(one, "$eq", condition);
      if (sides.kind !== "list" || sides.items.length !== 2) throw other(sides);
      const right = sides.items.find((side) => foreignOf(side) !== undefined);
      const variable = sides.items.find((side) => side !== right);
      const name = variable?.kind === "value" && typeof variable.value === "string" && variable.value.startsWith("$$") ? variable.value.slice(2) : undefined;
      if (right === undefined || variable === undefined || name === undefined) throw other(sides);
      const left = lets.get(name);
      if (left === undefined) throw new TextFault(variable, `let has no field "${name}".`);
      const leftPath = pathOf(left);
      if (leftPath === undefined) throw new TextFault(left, `"${name}" of let needs a field, for example "$o.part".`);
      return { left, leftPath, right, rightPath: foreignOf(right)! };
    });
  }

  /** This function reads a `$addFields` of one path with the `$unwind` of its field after it. Each other stage gives false. */
  private list(stage: string, node: PipelineNode, next: PipelineNode | undefined): boolean {
    const [field, ...more] = (stage === "$addFields" || stage === "$set") && node.kind === "object" ? node.fields : [];
    const [after, ...others] = next?.kind === "object" ? next.fields : [];
    const path = field && pathOf(field.value);
    if (field === undefined || path === undefined || after?.key !== "$unwind" || more.length + others.length > 0) return false;
    const { path: list, keep } = unwindOf(after.value);
    if (list !== field.key) return false;
    // The element is a new column of each row, so a stage after $group cannot make it.
    if (this.keys !== undefined) throw unsupported(after.at, "$unwind after $group", "Put it before $group.");
    this.addUnwind({ column: this.column(path, field.value), as: field.key, ...(keep !== undefined && { keep }) }, { column: field.value, as: field.at, keep: after.value });
    return true;
  }

  private addUnwind(one: QueryUnwind, spans: Readonly<Record<string, Span>>): void {
    this.claim(one.as, spans["as"]!);
    this.unwind.push(this.marks.set(one, spans));
    this.marks.set(this.unwind, { [String(this.unwind.length - 1)]: spans["keep"]! });
    this.names.add(one.as);
  }

  /** This function reads `$setWindowFields`: one window for each field of its output. */
  private window(node: PipelineObject): void {
    const { marks } = this;
    const fields = new Map(node.fields.map((one) => [one.key, one]));
    for (const { key, at } of node.fields) if (key !== "partitionBy" && key !== "sortBy" && key !== "output") throw new TextFault(at, `$setWindowFields has no field "${key}".`);
    const output = fields.get("output")?.value;
    if (output === undefined) throw new TextFault(node, "$setWindowFields needs the field output.");
    const part = fields.get("partitionBy")?.value;
    const isObject = part?.kind === "object" && !part.fields.some(({ key }) => key.startsWith("$"));
    const keys = part === undefined || (part.kind === "value" && part.value === null) ? [] : isObject ? part.fields.map((one) => one.value) : [part];
    const by = marks.set(keys.map((key) => this.target(key)), Object.fromEntries(keys.map((key, i) => [String(i), key])));
    const sort = fields.get("sortBy")?.value;
    const order = sort === undefined ? [] : this.orderOf("sortBy", objectOf(sort, "sortBy"));
    const windows = objectOf(output, "output").fields.map(({ key, at, value }) => {
      if (key.includes(".")) throw unsupported(at, "a window in a table", "Give the new field a name with no dot.");
      const { fn, column, columnAt } = this.windowOf(key, value, order.length);
      const ordered = order.length > 0 && !(fn === "sum" && objectOf(value, key).fields.length === 1);
      return { at, value, one: marks.set({ as: key, fn, ...(column !== undefined && { column }), ...(by.length > 0 && { by }), ...(ordered && { order }) }, { as: at, fn: value, column: columnAt, by: part, order: sort }) };
    });
    // The fields of one stage do not see one another. Thus the new names come after the last value.
    for (const { at, value, one } of windows) {
      this.claim(one.as, at);
      this.windows.push(one);
      marks.set(this.windows, { [String(this.windows.length - 1)]: value });
      this.names.add(one.as);
    }
  }

  /** This function reads the function of one window, with its column. `sorts` is the count of the sort fields. */
  private windowOf(name: string, node: PipelineNode, sorts: number): { readonly fn: QueryWindow["fn"]; readonly column?: string; readonly columnAt?: Span } {
    const { fields } = objectOf(node, `the window "${name}"`);
    const [field, ...more] = fields.filter(({ key }) => key !== "window");
    const frame = fields.find(({ key }) => key === "window");
    if (field === undefined || more.length > 0) throw new TextFault(more[0]?.at ?? node, `the window "${name}" needs one function, not ${more.length + (field === undefined ? 0 : 1)}.`);
    const { key, at, value } = field;
    if (key === "$sum") {
      if (frame !== undefined && !isRunning(frame.value)) throw unsupported(frame.value, "a window of $sum with other bounds", 'Use window: { range: ["unbounded", "current"] } for a running total, or no window for the total of the partition.');
      if (frame !== undefined && sorts !== 1) throw new TextFault(frame.at, `a window with range needs one field in sortBy, not ${sorts}.`);
      return { fn: "sum", column: this.target(value), columnAt: value };
    }
    if (key !== "$rank" && key !== "$shift") throw unsupported(at, `${key} in $setWindowFields`, "Use one of: $rank, $sum, $shift.");
    if (frame !== undefined) throw new TextFault(frame.at, `${key} has no window. Remove it.`);
    if (key === "$rank") {
      if (objectOf(value, "$rank").fields.length > 0) throw new TextFault(value, "$rank needs an empty object: { $rank: {} }.");
      if (sorts !== 1) throw new TextFault(at, `$rank needs one field in sortBy, not ${sorts}.`);
      return { fn: "rank" };
    }
    const shift = new Map(objectOf(value, "$shift").fields.map((one) => [one.key, one]));
    for (const other of shift.values()) if (other.key !== "output" && other.key !== "by") throw unsupported(other.at, `${other.key} of $shift`, "Remove it. The first row has no value.");
    const [output, by] = [shift.get("output")?.value, shift.get("by")?.value];
    if (output === undefined || by?.kind !== "value" || by.value !== -1) throw unsupported(by ?? value, "$shift of another row than the row before", "Give it output, and by: -1.");
    return { fn: "lag", column: this.target(output), columnAt: output };
  }

  private addFields(stage: string, { fields }: PipelineObject): void {
    // The fields of one stage do not see one another. Thus the new names come after the last value.
    const values = fields.map((field) => ({ ...field, expression: this.expression(field.value) }));
    for (const { key, at, value, expression } of values) {
      if (key.includes(".")) throw unsupported(at, `${stage} of a field in a table`, "Give the new field a name with no dot.");
      this.claim(key, at);
      this.add(key, at, expression, value);
    }
  }

  private add(as: string, at: Span, value: QueryExpression, node: Span): string {
    const list = this.keys === undefined ? this.compute : this.groupCompute;
    if (list.length >= MAX_TEXT_PARTS) throw new TextFault(at, `the query has more than ${MAX_TEXT_PARTS} computed columns. Make it smaller.`);
    list.push(this.marks.set({ as, value }, { as: at, value: node }));
    this.marks.set(list, { [String(list.length - 1)]: node });
    this.names.add(as);
    return as;
  }

  private expression(node: PipelineNode): QueryExpression {
    const { marks } = this;
    if (node.kind === "list") throw unsupported(node, "a list as a value", "A cell is one value.");
    if (node.kind === "value") {
      const path = pathOf(node);
      if (path !== undefined) return marks.set({ column: this.column(path, node) }, { column: node });
      if (node.value === null) throw unsupported(node, "null as a value", "Remove the field.");
      if (typeof node.value === "string" && node.value.startsWith("$")) throw unsupported(node, node.value, node.value === "$$ROOT" ? 'Use it only in a first stage { $project: { _id: 0, o: "$$ROOT" } }.' : "Use { $literal: … } for a text that starts with $.");
      return marks.set({ value: node.value }, { value: node });
    }
    const other = node.fields.find(({ key }) => !key.startsWith("$"));
    if (other !== undefined || node.fields.length === 0) throw unsupported(other?.at ?? node, "an object as a value", "Give each field its own name.");
    const { key, at, value } = oneField(node, "an operation");
    if (key === "$literal") {
      if (value.kind !== "value" || value.value === null) throw unsupported(value, `$literal with ${kindOf(value)}`, "Give a text, a number, true or false.");
      return marks.set({ value: value.value }, { value });
    }
    if (key === "$floor") throw unsupported(at, "$floor in another form than a bucket", 'Write { $multiply: [{ $floor: { $divide: ["$x", 10] } }, 10] }, with one number above 0 at the two places.');
    const op = OPERATION_OF.get(key);
    if (op === undefined) throw unsupported(at, TOTAL_OF.has(key) ? `${key} out of $group` : key, `Use one of: ${[...OPERATION_OF.keys()].join(", ")}.`);
    if (value.kind !== "list") throw new TextFault(value, `${key} needs a list of values, not ${kindOf(value)}.`);
    const bucketed = op === "multiply" ? bucketOf(value.items) : undefined;
    if (bucketed !== undefined) {
      const [number, width] = bucketed;
      return marks.set({ op: "bucket", args: marks.set([this.expression(number), this.expression(width)], { 0: number, 1: width }) }, { op: at, args: value });
    }
    const two = op === "subtract" || op === "divide";
    if (two && value.items.length !== 2) throw new TextFault(value, `${key} needs two values, not ${value.items.length}.`);
    const args = marks.set(value.items.map((item) => this.expression(item)), Object.fromEntries(value.items.map((item, i) => [String(i), item])));
    const first = args[0];
    // a - b - c is two stages of $subtract, and one operation of the document. An operation takes 10 values.
    if (two && first !== undefined && "op" in first && first.op === op && first.args.length < 10) {
      const inner = first.args.map((_, i) => [String(i), marks.get(first.args, String(i))] as const);
      return marks.set({ op, args: marks.set([...first.args, args[1]!], Object.fromEntries([...inner, [String(first.args.length), value.items[1]!]])) }, { op: at, args: value });
    }
    return marks.set({ op, args }, { op: at, args: value });
  }

  /** This function gives the column of a value: a field, or a computed column with a new name. A value that the query has keeps its name. */
  private target(node: PipelineNode): string {
    const value = this.expression(node);
    if ("column" in value) return value.column;
    const known = (this.keys === undefined ? this.compute : this.groupCompute).find((one) => sameExpression(one.value, value));
    if (known !== undefined) return known.as;
    const name = this.fresh.make("value");
    this.claim(name, node);
    return this.add(name, node, value, node);
  }

  private group({ fields, start, end }: PipelineObject): void {
    const id = fields.find(({ key }) => key === "_id");
    if (id === undefined) throw new TextFault({ start, end }, "$group needs the field _id. Use _id: null for one group with all the rows.");
    const keys = new Map<string, string>();
    const by: string[] = [];
    const spans: Record<string, Span> = {};
    const add = (path: string, node: PipelineNode): void => {
      const column = this.target(node);
      keys.set(path, column);
      if (by.includes(column)) return;
      spans[String(by.length)] = node;
      by.push(column);
    };
    const { value } = id;
    if (value.kind === "object" && !value.fields.some(({ key }) => key.startsWith("$"))) for (const one of value.fields) add(`_id.${one.key}`, one.value);
    else if (value.kind !== "value" || value.value !== null) add("_id", value);
    const totals = fields.filter((one) => one !== id).map(({ key, at, value: total }) => {
      if (key.includes(".")) throw new TextFault(at, `the name of the total "${key}" has a dot. Remove it.`);
      this.claim(key, at);
      return { key, at, total, ...this.total(key, total) };
    });
    for (const { key, at, total, fn, column, columnAt, percent } of totals) this.totals.push(this.marks.set({ as: key, fn, ...(column !== undefined && { column }), ...(percent !== undefined && { percent }) }, { as: at, fn: total, column: columnAt, percent: total }));
    this.marks.set(this.totals, Object.fromEntries(totals.map(({ at }, i) => [String(i), at])));
    this.by = this.marks.set(by, spans);
    this.keys = keys;
    // A scalar _id is the column, and the full _id of a group by one column is that column.
    this.names = new Set(totals.map(({ key }) => key));
    this.spans["group"] = value;
  }

  private total(name: string, node: PipelineNode): { readonly fn: TotalFunction; readonly column?: string; readonly columnAt?: Span; readonly percent?: number } {
    const { key, at, value } = oneField(node, `the total "${name}"`);
    if (key === "$median" || key === "$percentile") return this.quantile(key, value);
    if (key === "$count") {
      if (objectOf(value, "$count").fields.length > 0) throw new TextFault(value, "$count needs an empty object: { $count: {} }.");
      return { fn: "count" };
    }
    const fn = TOTAL_OF.get(key);
    if (fn === undefined) throw unsupported(at, key, `Use one of these totals: ${[...TOTAL_OF.keys()].join(", ")}, $median, $percentile, $count.`);
    if (fn === "sum") {
      if (value.kind === "value" && value.value === 1) return { fn: "count" };
      const counted = countedOf(value);
      if (counted !== undefined) return { fn: "count", column: this.target(counted), columnAt: counted };
    }
    return { fn, column: this.target(value), columnAt: value };
  }

  /** This function reads `$median` or `$percentile`: the value, the place of a percentile and the method. */
  private quantile(operator: "$median" | "$percentile", node: PipelineNode): { readonly fn: "median" | "percentile"; readonly column: string; readonly columnAt: Span; readonly percent?: number } {
    const fields = new Map(objectOf(node, operator).fields.map((one) => [one.key, one]));
    const median = operator === "$median";
    for (const { key, at } of fields.values()) if (key !== "input" && key !== "method" && (median || key !== "p")) throw new TextFault(at, `${operator} has no field "${key}".`);
    const input = fields.get("input")?.value;
    const method = fields.get("method")?.value;
    if (input === undefined || method?.kind !== "value" || method.value !== "approximate") throw new TextFault(node, `${operator} needs the field input, and the field method with "approximate".`);
    const column = this.target(input);
    if (median) return { fn: "median", column, columnAt: input };
    const p = fields.get("p")?.value;
    const one = p?.kind === "list" && p.items.length === 1 ? p.items[0]! : undefined;
    if (one?.kind !== "value" || typeof one.value !== "number") throw new TextFault(p ?? node, "$percentile needs the field p with a list of one number from 0 to 1.");
    // 100 times a fraction of a whole percent can differ in its last bit, for example 0.07.
    return { fn: "percentile", column, columnAt: input, percent: Number((one.value * 100).toPrecision(15)) };
  }

  /** This function reads the pipeline of `$unionWith` as one query of `sets`. Its fields are those of the first `$project`, in each order. */
  private unionWith(node: PipelineObject): void {
    const fields = new Map(node.fields.map((one) => [one.key, one]));
    for (const { key, at } of node.fields) if (key !== "coll" && key !== "pipeline") throw new TextFault(at, `$unionWith has no field "${key}".`);
    const coll = fields.get("coll")?.value;
    const pipeline = fields.get("pipeline")?.value;
    if (coll === undefined || pipeline?.kind !== "list") throw new TextFault(node, "$unionWith needs the field coll and a list in the field pipeline.");
    const member = new PipelineMeaning({ table: stringOf(coll, "coll"), tableAt: coll, stages: pipeline.items }, this.marks);
    const { format: _format, order, limit, sets, select, ...body } = member.document();
    if (order !== undefined || limit !== undefined || sets !== undefined) throw unsupported(pipeline, "$sort, $limit or $unionWith in the pipeline of $unionWith", "Put them in the first pipeline.");
    const keys = this.selectKeys;
    const places = keys.map((key) => member.selectKeys.indexOf(key));
    if (select === undefined || member.selectKeys.length !== keys.length || places.includes(-1)) throw new TextFault(pipeline, `the pipeline of $unionWith needs a $project with the fields of the first one: ${keys.join(", ")}.`);
    // The names of the result are those of the first query, so the names of this side go.
    const items = places.map((i) => this.marks.set({ column: select[i]!.column }, { column: this.marks.get(select[i]!, "column") }));
    const query: QueryBody = { ...body, select: this.marks.set(items, Object.fromEntries(places.map((i, n) => [String(n), this.marks.get(select, String(i))]))) };
    this.sets.push(this.marks.set({ op: "union-all", query: this.marks.set(query, member.spans) }, { op: node, query: pipeline }));
    this.marks.set(this.sets, { [String(this.sets.length - 1)]: node });
  }

  /** This function gives the column of one field of `$sort`. After `$unionWith`, a field is a field of the result. */
  private sortColumn(key: string, at: Span): string {
    if (this.sets.length === 0) return this.column(key, at);
    const found = this.select?.[this.selectKeys.indexOf(key)];
    if (found === undefined) throw new TextFault(at, `the result has no field "${key}". Use one of: ${this.selectKeys.join(", ")}.`);
    return found.column;
  }

  private sort(node: PipelineObject): void {
    const order = this.orderOf("$sort", node);
    if (order.length > 0) this.order = order;
  }

  /** This function reads the columns of an order: a `$sort`, or the `sortBy` of a window. */
  private orderOf(stage: string, { fields, start, end }: PipelineObject): QueryOrder[] {
    if (fields.length === 0) throw new TextFault({ start, end }, `${stage} needs one field or more.`);
    const order: QueryOrder[] = [];
    const spans: Record<string, Span> = {};
    for (const { key, at, value } of fields) {
      if (value.kind === "object") throw unsupported(value, `${stage} of "${key}" with an object`, "Use 1 or -1.");
      if (value.kind !== "value" || (value.value !== 1 && value.value !== -1)) throw new TextFault(value, `"${key}" of ${stage} needs 1 or -1, not ${kindOf(value)}.`);
      // The order of a full _id is the order of its fields.
      for (const column of key === "_id" && this.keys !== undefined && !this.keys.has(key) && this.sets.length === 0 ? this.by : [this.sortColumn(key, at)]) {
        if (order.some((one) => one.column === column)) continue;
        spans[String(order.length)] = at;
        order.push(this.marks.set({ column, ...(value.value === -1 && { direction: "desc" as const }) }, { column: at, direction: value }));
      }
    }
    return this.marks.set(order, spans);
  }

  private project({ fields, start, end }: PipelineObject): void {
    const select: QuerySelect[] = [];
    const spans: Record<string, Span> = {};
    const add = (at: Span, key: string, column: string, as?: string, columnAt = at): void => {
      spans[String(select.length)] = at;
      this.selectKeys.push(key);
      select.push(this.marks.set({ column, ...(as !== undefined && { as }) }, { column: columnAt, as: at }));
    };
    /** This function adds the id that MongoDB gives: the id of the row, or each column of the group. */
    const addId = (at: Span): void => {
      if (this.keys !== undefined) for (const column of this.by) add(at, [...this.keys].find(([, one]) => one === column)![0], column);
      else if (this.root !== undefined) add(at, "_id", `${this.root}.${ROW_ID_COLUMN}`);
    };
    const id = fields.find(({ key }) => key === "_id" || key.startsWith("_id."));
    if (id === undefined) addId({ start, end });
    for (const { key, at, value } of fields) {
      const flag = value.kind === "value" && (typeof value.value === "number" || typeof value.value === "boolean") ? Boolean(value.value) : undefined;
      if (flag === false) {
        if (key !== "_id") throw unsupported(at, "$project that removes a field", `Name the fields that you want, and not "${key}".`);
      } else if (flag === true) {
        if (key === "_id") {
          addId(at);
          continue;
        }
        const column = this.column(key, at);
        // The name of the result is the name in the text. A column with its table in front keeps the name of the query.
        add(at, key, column, column === key || key.startsWith("_id.") ? undefined : key);
      } else {
        const path = pathOf(value);
        if (path !== undefined) add(at, key, this.column(path, value), key, value);
        else {
          const expression = this.expression(value);
          const name = this.used.has(key.toLowerCase()) ? this.fresh.make(key) : key;
          this.claim(name, at);
          this.add(name, at, expression, value);
          // The other fields of the stage do not see the new one.
          this.names.delete(name);
          add(at, key, name, name === key ? undefined : key);
        }
      }
    }
    if (select.length === 0) throw new TextFault({ start, end }, "$project needs one field or more.");
    this.select = this.marks.set(select, spans);
  }

  // The filters

  /** This function joins the filters of two `$match` stages or more. */
  private together(filters: readonly { readonly filter: QueryFilter; readonly at: Span }[]): QueryFilter | undefined {
    if (filters.length < 2) return filters[0]?.filter;
    const list = this.marks.set(filters.map((one) => one.filter), Object.fromEntries(filters.map((one, i) => [String(i), one.at])));
    return this.marks.set({ $and: list }, { $and: filters[0]!.at });
  }

  private filter({ fields }: PipelineObject): QueryFilter {
    const spans: [string, Span][] = [];
    const entries = fields.map(({ key, at, value }) => {
      if (!key.startsWith("$")) {
        const column = this.column(key, at);
        spans.push([column, at]);
        return [column, this.condition(value, key)] as const;
      }
      if (!["$and", "$or", "$nor"].includes(key)) throw this.operator(key, at, "$and, $or, $nor");
      if (value.kind !== "list") throw new TextFault(value, `${key} needs a list of filters, not ${kindOf(value)}.`);
      spans.push([key, at]);
      const list = value.items.map((item) => this.filter(objectOf(item, key)));
      return [key, this.marks.set(list, Object.fromEntries(value.items.map((item, i) => [String(i), item])))] as const;
    });
    return this.marks.set(Object.fromEntries(entries), Object.fromEntries(spans)) as QueryFilter;
  }

  private operator(key: string, at: Span, good: string): TextFault {
    return unsupported(at, key, `Use one of: ${good}.`);
  }

  /** This function gives the condition of one column. `checkQuery` examines its values, because it knows the type of the column. */
  private condition(node: PipelineNode, name: string): unknown {
    if (node.kind === "list") throw unsupported(node, "a comparison with a list", `A cell of "${name}" is one value. Use $in with the list.`);
    if (node.kind === "value") return node.value;
    const operators = FILTER_OPERATORS.filter((one) => !["$and", "$or", "$nor"].includes(one));
    if (node.fields.length === 0) throw new TextFault(node, `"${name}" needs a value or an operator.`);
    const entries = node.fields.map(({ key, at, value }) => {
      if (!key.startsWith("$")) throw unsupported(at, "a comparison with an object", `A cell of "${name}" is one value.`);
      if (!operators.some((one) => one === key)) throw this.operator(key, at, operators.join(", "));
      if (key === "$not") return [key, this.condition(objectOf(value, "$not"), name)] as const;
      if (key !== "$in" && key !== "$nin") {
        if (value.kind !== "value") throw new TextFault(value, `${key} of "${name}" needs one value, not ${kindOf(value)}.`);
        return [key, value.value] as const;
      }
      if (value.kind !== "list") throw new TextFault(value, `${key} of "${name}" needs a list of values, not ${kindOf(value)}.`);
      const items = value.items.map((item) => {
        if (item.kind !== "value") throw new TextFault(item, `the list of "${name}" needs single values, not ${kindOf(item)}.`);
        return item.value;
      });
      return [key, this.marks.set(items, Object.fromEntries(value.items.map((item, i) => [String(i), item])))] as const;
    });
    return this.marks.set(Object.fromEntries(entries), Object.fromEntries(node.fields.map(({ key, value }) => [key, value])));
  }
}

/** This function adds each name of a node to a set, in small letters: each key, and the short name of each `$lookup`. */
function namesIn(node: PipelineNode, names: Set<string>): void {
  if (node.kind === "list") for (const item of node.items) namesIn(item, names);
  if (node.kind !== "object") return;
  for (const { key, value } of node.fields) {
    names.add(key.toLowerCase());
    if (key === "as" && value.kind === "value" && typeof value.value === "string") names.add(value.value.toLowerCase());
    namesIn(value, names);
  }
}

/** This function gives the short name of the first table in a stage `{ $project: { _id: 0, o: "$$ROOT" } }`, or undefined for each other stage. */
function rootOf(stage: PipelineNode): PipelineField | undefined {
  const field = stage.kind === "object" && stage.fields.length === 1 ? stage.fields[0]! : undefined;
  if (field?.key !== "$project" || field.value.kind !== "object" || field.value.fields.length !== 2) return undefined;
  const isFlag = ({ key, value }: PipelineField): boolean => key === "_id" && value.kind === "value" && (value.value === 0 || value.value === false);
  const root = field.value.fields.find(({ value }) => value.kind === "value" && value.value === "$$ROOT");
  return field.value.fields.some(isFlag) ? root : undefined;
}

/** This function reads the `$unwind` after a `$lookup`, and gives the kind of the join. */
function unwindKind(alias: string, next: PipelineNode | undefined, lookup: Span): QueryJoin["kind"] {
  const absent = (at: Span): TextFault => unsupported(at, "$lookup with no $unwind after it", `A cell is not a list. Put { $unwind: "$${alias}" } after the $lookup.`);
  const stage = next?.kind === "object" && next.fields.length === 1 ? next.fields[0]! : undefined;
  if (stage?.key !== "$unwind") throw absent(lookup);
  const { path, pathAt, keep } = unwindOf(stage.value);
  if (path !== alias) throw absent(pathAt);
  return keep === undefined ? undefined : keep ? "left" : "inner";
}

/** This function reads a `$unwind`: its path, and the value of `preserveNullAndEmptyArrays` when the stage has it. */
function unwindOf(node: PipelineNode): { readonly path: string | undefined; readonly pathAt: Span; readonly keep: boolean | undefined } {
  const fields = node.kind === "object" ? node.fields : [];
  for (const { key, at } of fields) if (key !== "path" && key !== "preserveNullAndEmptyArrays") throw unsupported(at, `${key} of $unwind`);
  const path = node.kind === "object" ? fields.find((one) => one.key === "path")?.value : node;
  const keep = fields.find((one) => one.key === "preserveNullAndEmptyArrays")?.value;
  if (keep !== undefined && (keep.kind !== "value" || typeof keep.value !== "boolean")) throw new TextFault(keep, `preserveNullAndEmptyArrays needs true or false, not ${kindOf(keep)}.`);
  return { path: path && pathOf(path), pathAt: path ?? node, keep: keep?.kind === "value" ? (keep.value as boolean) : undefined };
}

/** This function tells if the bounds of a window are `{ range: ["unbounded", "current"] }`. */
function isRunning(node: PipelineNode): boolean {
  const range = node.kind === "object" && node.fields.length === 1 && node.fields[0]!.key === "range" ? node.fields[0]!.value : undefined;
  return range?.kind === "list" && range.items.length === 2 && ["unbounded", "current"].every((word, i) => range.items[i]!.kind === "value" && (range.items[i] as { readonly value: unknown }).value === word);
}

/** This function gives the value that a total counts: `x` of `{ $cond: [{ $gt: [x, null] }, 1, 0] }`. `$ne` is good too. */
function countedOf(node: PipelineNode): PipelineNode | undefined {
  const field = (one: PipelineNode | undefined, ...keys: readonly string[]): readonly PipelineNode[] => {
    const only = one?.kind === "object" && one.fields.length === 1 ? one.fields[0]! : undefined;
    return only !== undefined && keys.includes(only.key) && only.value.kind === "list" ? only.value.items : [];
  };
  const is = (one: PipelineNode | undefined, value: unknown): boolean => one?.kind === "value" && one.value === value;
  const [test, yes, no, ...more] = field(node, "$cond");
  const [value, none, ...others] = field(test, "$gt", "$ne");
  return is(yes, 1) && is(no, 0) && is(none, null) && more.length + others.length === 0 ? value : undefined;
}

/** This function reads a pipeline text and gives its `query/1` document, or the problems with their places. It starts no query. */
export function parsePipeline(text: string): ParsedQueryText {
  return parseText(text, (marks) => new PipelineMeaning(readPipeline(text), marks).document());
}

// =============================================================================
// The printer
// =============================================================================

/** This function gives the text of a value of a pipeline. A key has quotes only when JavaScript needs them. */
function valueText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(valueText).join(", ")}]`;
  if (!isRecord(value)) return JSON.stringify(value);
  const fields = Object.entries(value).map(([key, one]) => `${/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key)}: ${valueText(one)}`);
  return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
}

/** The path of each column at one part of the pipeline. After `$group`, the columns of the groups are below `_id`. */
type Paths = ReadonlyMap<string, string>;

function expressionOf(value: QueryExpression, paths: Paths): unknown {
  if ("column" in value) return `$${paths.get(value.column) ?? value.column}`;
  if ("value" in value) return typeof value.value === "string" && value.value.startsWith("$") ? { $literal: value.value } : value.value;
  const args = value.args.map((arg) => expressionOf(arg, paths));
  if (value.op === "bucket") return { $multiply: [{ $floor: { $divide: args } }, args[1]] };
  const name = OPERATIONS[value.op];
  return value.op === "subtract" || value.op === "divide" ? args.reduce((a, b) => ({ [name]: [a, b] })) : { [name]: args };
}

/** This function gives the `$addFields` stages of computed columns. The fields of one stage do not see one another, so a column that reads a new one starts a stage. */
function addFieldsOf(columns: readonly QueryCompute[], paths: Paths): unknown[] {
  const stages: Record<string, unknown>[] = [];
  for (const { as, value } of columns) {
    const last = stages.at(-1);
    const stage = last === undefined || columnsOf(value).some((column) => Object.hasOwn(last, column)) ? {} : last;
    if (stage !== last) stages.push(stage);
    stage[as] = expressionOf(value, paths);
  }
  return stages.map(($addFields) => ({ $addFields }));
}

/** This function gives a filter with the path of each column. */
function matchOf(filter: QueryFilter, paths: Paths): unknown {
  const entries = Object.entries(filter).map(([key, value]) => (key.startsWith("$") ? [key, (value as readonly QueryFilter[]).map((one) => matchOf(one, paths))] : [paths.get(key) ?? key, value]));
  return Object.fromEntries(entries);
}

function joinOf(join: QueryJoin): unknown[] {
  const as = aliasOf(join);
  const foreign = (right: string): string => {
    if (!right.startsWith(`${as}.`)) throw new TypeError(`"${right}" is not a column of the table "${as}". Check the document with checkQuery first.`);
    return right.slice(as.length + 1);
  };
  if (join.kind === "right" || join.kind === "full") throw absentPart(`a ${join.kind} join`);
  const [pair] = join.on;
  // MongoDB reads "$$name" as a variable, so a name that starts with "$" needs $getField.
  const columnExpr = (name: string): unknown => (name.startsWith("$") ? { $getField: { $literal: name } } : `$${name}`);
  const equal = join.on.map(({ right }, i) => ({ $eq: [columnExpr(foreign(right)), `$$v${i + 1}`] }));
  const lookup =
    join.on.length === 1
      ? { from: join.table, localField: pair!.left, foreignField: foreign(pair!.right), as }
      : { from: join.table, let: Object.fromEntries(join.on.map(({ left }, i) => [`v${i + 1}`, `$${left}`])), pipeline: [{ $match: { $expr: { $and: equal } } }], as };
  return [{ $lookup: lookup }, { $unwind: join.kind === undefined ? `$${as}` : { path: `$${as}`, preserveNullAndEmptyArrays: join.kind === "left" } }];
}

/**
 * This function gives the paths of the columns of `by` after `$group`: `o.part` is `_id.part`. A second column `part` has its table in front.
 * A name loses each `_` and `$` at its start, because a key that starts with `$` is an operator.
 */
function groupPaths(by: readonly string[]): Map<string, string> {
  const names = new FreshNames();
  return new Map(
    by.map((column) => {
      const name = column.split(".").at(-1)!.replace(/^[_$]+/, "") || "value";
      const free = names.make(name);
      return [column, `_id.${free === name || !column.includes(".") ? free : names.make(column.replaceAll(/[^A-Za-z0-9]+/g, "_"))}`];
    }),
  );
}

function totalOf({ fn, column, percent }: QueryTotal): unknown {
  if (column === undefined) return { $sum: 1 };
  if (fn === "count") return { $sum: { $cond: [{ $gt: [`$${column}`, null] }, 1, 0] } };
  if (fn === "median") return { $median: { input: `$${column}`, method: "approximate" } };
  if (fn === "percentile") return { $percentile: { input: `$${column}`, p: [percent! / 100], method: "approximate" } };
  return { [TOTALS[fn]]: `$${column}` };
}

/** This function gives the error of a part of `query/1` that the pipeline form does not have. */
function absentPart(part: string, more = "Use the SQL form of the document."): RangeError {
  return new RangeError(`the pipeline form of MongoDB does not have ${part}. ${more}`);
}

/** This function gives the two stages of one item of `unwind`. */
const unwindStages = ({ column, as, keep }: QueryUnwind): unknown[] => [{ $addFields: { [as]: `$${column}` } }, { $unwind: keep === undefined ? `$${as}` : { path: `$${as}`, preserveNullAndEmptyArrays: keep } }];

/** This function gives the `$setWindowFields` of one window. A window can read the window before it, so each one has its own stage. */
function windowStage({ as, fn, column, by = [], order = [] }: QueryWindow, paths: Paths): unknown {
  const place = (name: string): string => paths.get(name) ?? name;
  const sort = new Map<string, number>();
  for (const one of order) if (!sort.has(place(one.column))) sort.set(place(one.column), one.direction === "desc" ? -1 : 1);
  if (fn !== "lag" && sort.size > 1) throw absentPart(`a window "${fn}" with more than one column in "order"`, "Join the columns of the order to one column in \"compute\".");
  const parts = [...groupPaths(by)].map(([name, path]) => [path.slice("_id.".length), `$${place(name)}`]);
  const value = `$${place(column ?? "")}`;
  const output = fn === "rank" ? { $rank: {} } : fn === "lag" ? { $shift: { output: value, by: -1 } } : { $sum: value, ...(sort.size > 0 && { window: { range: ["unbounded", "current"] } }) };
  return {
    $setWindowFields: {
      ...(parts.length > 0 && { partitionBy: parts.length === 1 ? parts[0]![1] : Object.fromEntries(parts) }),
      ...(sort.size > 0 && { sortBy: Object.fromEntries(sort) }),
      output: { [as]: output },
    },
  };
}

/** The stages of one query up to its order, and the path of each column after them. */
function bodyStages(query: QueryBody): { readonly stages: unknown[]; readonly paths: Paths; readonly by: Paths } {
  const { from, joins = [], unwind = [], compute = [], where, group, windows = [] } = query;
  if (query.distinct === true) throw absentPart("distinct");
  if (queriesIn(query).length > 0) throw absentPart("a query in a query");
  const none: Paths = new Map();
  const by = groupPaths(group?.by ?? []);
  const paths: Paths = group === undefined ? none : by;
  const match = (filter: QueryFilter | undefined, at: Paths): unknown[] => (filter === undefined ? [] : [{ $match: matchOf(filter, at) }]);
  const stages: unknown[] = [{ $project: { _id: 0, [aliasOf(from)]: "$$ROOT" } }, ...joins.flatMap(joinOf), ...unwind.flatMap(unwindStages), ...addFieldsOf(compute, none), ...match(where, none)];
  if (group !== undefined) {
    const id = group.by === undefined ? null : Object.fromEntries([...by].map(([column, path]) => [path.slice("_id.".length), `$${column}`]));
    stages.push({ $group: { _id: id, ...Object.fromEntries((group.totals ?? []).map((total) => [total.as, totalOf(total)])) } }, ...addFieldsOf(group.compute ?? [], paths), ...match(group.having, paths));
  }
  stages.push(...windows.map((one) => windowStage(one, paths)));
  return { stages, paths, by };
}

/** This function gives the last `$project` of a query, with these fields. A group has the field `_id`, and the result has it only when the query names a part of it. */
function projectOf(query: QueryBody, items: readonly (readonly [string, unknown])[]): unknown {
  const id = query.group !== undefined && !items.some(([key]) => key.startsWith("_id.")) ? { _id: 0 } : {};
  return { $project: { ...id, ...Object.fromEntries(items) } };
}

/** This function gives the columns of the result of a query of a union, which a pipeline must name. */
function namedColumns(query: QueryBody): readonly QuerySelect[] {
  if (query.select !== undefined) return query.select;
  const { group } = query;
  if (group === undefined) throw absentPart('a "union-all" of a query with no "select" and no "group"');
  return [...(group.by ?? []), ...[...(group.totals ?? []), ...(group.compute ?? []), ...(query.windows ?? [])].map((one) => one.as)].map((column) => ({ column }));
}

/** This function gives the `$sort` and the `$limit` of the order of a document. `pathOfColumn` gives the field of a column. */
function lastStages({ order = [], limit }: QueryDocument, pathOfColumn: (column: string) => string): unknown[] {
  const sort = new Map<string, number>();
  for (const { column, direction } of order) {
    const path = pathOfColumn(column);
    // The first of two equal columns decides the order.
    if (!sort.has(path)) sort.set(path, direction === "desc" ? -1 : 1);
  }
  return [...(sort.size > 0 ? [{ $sort: Object.fromEntries(sort) }] : []), ...(limit === undefined ? [] : [{ $limit: limit }])];
}

/** This function gives the stages of a document with `sets`. They are the first query, one `$unionWith` for each set, the order and the limit. */
function unionStages(query: QueryDocument, sets: readonly QuerySet[]): unknown[] {
  const first = bodyStages(query);
  const select = namedColumns(query);
  const keys = select.map(({ column, as }) => as ?? first.paths.get(column) ?? column);
  const items = (own: readonly QuerySelect[], paths: Paths): (readonly [string, unknown])[] =>
    own.map(({ column }, i) => {
      const path = paths.get(column) ?? column;
      return [keys[i]!, keys[i] === path ? 1 : `$${path}`];
    });
  const unions = sets.map(({ op, query: body }) => {
    if (op !== "union-all") throw absentPart(`"${op}"`);
    const own = bodyStages(body);
    return { $unionWith: { coll: body.from.table, pipeline: [...own.stages, projectOf(body, items(namedColumns(body), own.paths))] } };
  });
  return [...first.stages, projectOf(query, items(select, first.paths)), ...unions, ...lastStages(query, (column) => keys[select.findIndex((one) => one.column === column)]!)];
}

/** This function gives the stages of a document with no `sets`. */
function queryStages(query: QueryDocument): unknown[] {
  const { stages, paths } = bodyStages(query);
  const { select } = query;
  stages.push(...lastStages(query, (column) => paths.get(column) ?? column));
  if (select === undefined) return stages;
  const items = select.map(({ column, as }): [string, unknown] => {
    const path = paths.get(column) ?? column;
    return as === undefined ? [path, 1] : [as, `$${path}`];
  });
  return [...stages, projectOf(query, items)];
}

/**
 * This function gives the pipeline text of a document. The document must be good: `checkQuery` gives such a document.
 *
 * @throws RangeError for a part that the form does not have, for example `distinct`, a `right` join, or `rank` with two columns in its order.
 */
export function printPipeline(query: QueryDocument): string {
  const { from } = query;
  if (query.with !== undefined) throw absentPart('the named parts of "with"');
  const stages = query.sets === undefined ? queryStages(query) : unionStages(query, query.sets);
  const table = /^[a-z][a-z0-9]*$/.test(from.table) ? `db.${from.table}` : `db.getCollection(${JSON.stringify(from.table)})`;
  // Each stage has its own line.
  const lines = stages.map(valueText).join(",\n  ");
  return `${table}.aggregate([\n  ${lines}\n])`;
}
