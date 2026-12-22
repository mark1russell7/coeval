/**
 * The Cypher form of `query/1`. `parseCypher` gives the query of a text, and `printCypher` gives the text of a query.
 * `checkCypher` checks the names of a text against a catalog.
 *
 * ```cypher
 * MATCH (p:plants)-[g:grows]->(b)
 * OPTIONAL MATCH (b)-[:room]->(r)
 * WITH * WHERE p.height > 3 AND g.role = 'lead'
 * RETURN p.name AS plant, b.name, r.name
 * ORDER BY plant DESC
 * LIMIT 10
 * ```
 *
 * The form is a small part of openCypher. Its query is a `NamedQuery` (query-names.ts), because a pattern follows the links by their names:
 *
 * | Cypher | The query |
 * | --- | --- |
 * | `MATCH (p:plants)` | `"from": { "table": "plants", "as": "p" }`. A node with its table as its name, `(plants:plants)`, has no `as`. |
 * | `(p)-[:beds]->(b)` | The step `{ "of": "p", "via": "beds", "as": "b" }`. The node before the arrow gives the name of the link. |
 * | `(p)-[g:grows]->(b)` | The step with `"pairs": "g"`. The query then reads the data of the link, for example `g.role`. |
 * | `OPTIONAL MATCH (p)-[:beds]->(b)` | The step with `"kind": "left"`. Each `OPTIONAL MATCH` has one step. |
 * | `WHERE`, `WITH * WHERE` | `where`. The conditions have the meaning of SQL, and they become a filter as in the SQL form (query-sql.ts). |
 * | `RETURN DISTINCT p.name AS name` | `select`, and `distinct`. `RETURN *` has no `select`. |
 * | `ORDER BY`, `LIMIT` | `order`, `limit`. `ORDER BY` can read a name of `RETURN`. |
 *
 * The rules of a pattern:
 * - Each node has a name. Only the first node has a label: the name of its table. The link of a step gives the table of each other node.
 *   A label on such a node is good. `parseCypher` gives it in `labels`, and `checkCypher` checks it against the catalog.
 * - A pattern starts at a node before it. Thus the query has one first table, and each other table comes from a step.
 * - A step goes from left to right, `-[:name]->`. A query has 8 steps at most.
 * - A `WHERE` after an `OPTIONAL MATCH` is a part of the optional pattern in openCypher. Thus the form refuses it: write `WITH * WHERE` in its place.
 *
 * A condition with no answer is not true, as in SQL. A filter of `query/1` has the meaning of MongoDB. Thus some conditions have their own text:
 *
 * | Cypher | The filter |
 * | --- | --- |
 * | `x <> 1` | `{ "x": { "$ne": 1, "$exists": true } }` |
 * | `coalesce(x <> 1, true)` | `{ "x": { "$ne": 1 } }` |
 * | `NOT coalesce(x > 1, false)` | `{ "x": { "$not": { "$gt": 1 } } }` |
 * | `NOT x IN [1, 2]` | `{ "x": { "$nin": [1, 2], "$exists": true } }` |
 *
 * The parser knows no table. `checkCypher` checks each name against a catalog: a link that a table does not have gives a problem with its place
 * and the near names. Some queries have no Cypher text, for example a query with a plain join or with `group`. Use the SQL form for them.
 * The text does not keep each spelling of a query. A filter comes back in the normal form of the SQL form, and a step of the kind `inner` has no `kind`.
 */

import { aliasOf, MAX_QUERY_JOINS, QUERY_FORMAT, tablesOfQuery, type QueryDocument } from "./query-document.ts";
import { CYPHER_WORDS, readCypher, type CypherNode, type CypherQuery } from "./query-cypher-syntax.ts";
import { expandQuery, parseNamedQuery, type NamedQuery, type QueryCatalog, type QueryStep } from "./query-names.ts";
import { bodyOfSql, conditionOfFilter, type ConditionWords } from "./query-sql.ts";
import { partsOf, type SqlCore, type SqlName, type SqlNode } from "./query-sql-syntax.ts";
import { observeNames } from "./query-telemetry.ts";
import { parseText, placesIn, problemsInText, TextFault, unsupported, type Marks, type QueryTextPlaces, type QueryTextProblem, type Span, type TextPlace } from "./query-text.ts";

/** The label of a node that a step adds: the name of the node, the table of the label, and its place in the text. */
export interface CypherLabel {
  readonly node: string;
  readonly table: string;
  readonly place: TextPlace;
}

/** The result of the parse of a Cypher text: the query, the places of its parts and the labels of its steps. A bad text gives each problem. */
export type ParsedCypher =
  | { readonly ok: true; readonly query: NamedQuery; readonly places: QueryTextPlaces; readonly labels: readonly CypherLabel[] }
  | { readonly ok: false; readonly problems: readonly QueryTextProblem[] };

/** The result of the check of a Cypher text: the query, its plain joins and the places of its parts. A bad text gives each problem. */
export type CheckedCypher =
  | { readonly ok: true; readonly query: NamedQuery; readonly expanded: QueryDocument; readonly places: QueryTextPlaces }
  | { readonly ok: false; readonly problems: readonly QueryTextProblem[] };

// =============================================================================
// The parser
// =============================================================================

/** This function gives a node and each node below it. */
const nodesOf = (node: SqlNode): SqlNode[] => [node, ...partsOf(node).flatMap(nodesOf)];

/** The label of a step during the parse. */
interface Label {
  readonly node: string;
  readonly table: string;
  readonly span: Span;
}

/** The names of the nodes and the links of a text, in their order. */
type Bound = Map<string, "node" | "link">;

/** This function gives the words of the known names, for a problem. */
const knownText = (bound: Bound): string => `Use one of: ${[...bound.keys()].join(", ")}.`;

/** This function refuses a new name that the text has before it. */
function claim(bound: Bound, name: SqlName, kind: "node" | "link"): void {
  if (bound.has(name.text)) throw new TextFault(name, `the query has the name "${name.text}" before this place. Give each new node and link its own name.`);
  bound.set(name.text, kind);
}

/** This function checks the first node of a pattern after the first one: a node before it, with no label. */
function startOf(node: CypherNode, bound: Bound): void {
  const kind = bound.get(node.name.text);
  if (kind === "link") throw new TextFault(node.name, `"${node.name.text}" is a link. A pattern starts at a node.`);
  if (kind === undefined) throw new TextFault(node.name, `"${node.name.text}" is not a node before this pattern. A pattern starts at a node before it, because a query has one first table. ${knownText(bound)}`);
  if (node.label !== undefined) throw new TextFault(node.label, `"${node.name.text}" has its table already. Remove the label.`);
}

/** This function checks that a property names a node or a link before it. */
function property(node: SqlNode & { readonly kind: "column" }, bound: Bound): void {
  const { table, name } = node;
  if (table === undefined) {
    if (bound.has(name.text)) throw new TextFault(node, `"${name.text}" is a full node or link. Name one of its properties, for example ${name.text}.name.`);
    throw new TextFault(node, `write a node in front of "${name.text}", for example ${[...bound.keys()][0]!}.${name.text}.`);
  }
  if (!bound.has(table.text)) throw new TextFault(table, `"${table.text}" is not a node or a link before this place. ${knownText(bound)}`);
}

/** This function checks the names and the comparisons of a condition. The SQL form gives each other part its meaning. */
function scoped(condition: SqlNode, bound: Bound): SqlNode {
  for (const node of nodesOf(condition)) {
    if (node.kind === "column") property(node, bound);
    if (node.kind === "compare") {
      if (node.left.kind === "null" || node.right.kind === "null") throw new TextFault(node, "a comparison with null has no answer, so no row passes it. Use IS NULL or IS NOT NULL.");
      if (node.left.kind === "column" && node.right.kind === "column") throw unsupported(node, "a comparison of two properties", "Compare a property with a fixed value.");
    }
    if (node.kind === "in") {
      const bad = node.list.find((one) => one.kind !== "value");
      if (bad?.kind === "null") throw new TextFault(bad, "null in a list has no answer. Use IS NULL in its own condition.");
      if (bad !== undefined) throw unsupported(bad, "a value in a list that is not fixed", "Write fixed values in the list.");
    }
  }
  return condition;
}

/** This function checks a part of RETURN or ORDER BY: a property of a node or a link. */
function returned(value: SqlNode, bound: Bound, clause: "RETURN" | "ORDER BY"): void {
  if (value.kind === "column" && value.table !== undefined) return property(value, bound);
  if (value.kind === "column" && !bound.has(value.name.text)) throw new TextFault(value, `"${value.name.text}" is not a node, a link or a name of RETURN. Name a property, for example p.name.`);
  if (value.kind === "column") throw unsupported(value, `a full node or link in ${clause}`, `Name a property, for example ${value.name.text}.name${clause === "RETURN" ? ", or write RETURN *" : ""}.`);
  throw unsupported(value, `a value that is not a property in ${clause}`, "Name a property, for example p.name.");
}

/** This function makes the query of the clauses of a text, and gives the labels of its steps. */
function documentOf(tree: CypherQuery, marks: Marks): { readonly query: NamedQuery; readonly labels: readonly Label[] } {
  const first = tree.matches[0]!;
  if (first.optional) throw new TextFault(first.word, "the first MATCH cannot be OPTIONAL. Start the query with MATCH.");
  const start = first.paths[0]!.start;
  if (start.label === undefined) throw new TextFault(start, `the first node needs a label: the name of its table, for example (${start.name.text}:plants).`);
  const bound: Bound = new Map([[start.name.text, "node"]]);
  const steps: QueryStep[] = [];
  const spans: Record<string, Span> = {};
  const labels: Label[] = [];
  const wheres: SqlNode[] = [];
  for (const match of tree.matches) {
    if (match.optional && (match.paths.length !== 1 || match.paths[0]!.steps.length !== 1)) throw unsupported(match, "OPTIONAL MATCH with more than one step", "Write each step in its own OPTIONAL MATCH.");
    if (match.optional && match.where !== undefined) throw unsupported(match.where, "WHERE in OPTIONAL MATCH", "Write WITH * WHERE after the last OPTIONAL MATCH. It filters the rows of the query.");
    for (const path of match.paths) {
      if (path.start !== start) startOf(path.start, bound);
      let of = path.start.name;
      for (const step of path.steps) {
        if (steps.length >= MAX_QUERY_JOINS) throw new TextFault(step, `the pattern has more than ${MAX_QUERY_JOINS} steps. A query has ${MAX_QUERY_JOINS} at most.`);
        if (step.pairs !== undefined) claim(bound, step.pairs, "link");
        claim(bound, step.node.name, "node");
        const one: QueryStep = { of: of.text, via: step.via.text, as: step.node.name.text, ...(step.pairs !== undefined && { pairs: step.pairs.text }), ...(match.optional && { kind: "left" as const }) };
        spans[String(steps.length)] = step;
        steps.push(marks.set(one, { of, via: step.via, as: step.node.name, pairs: step.pairs, kind: match.optional ? match.word : undefined }));
        if (step.node.label !== undefined) labels.push({ node: step.node.name.text, table: step.node.label.text, span: step.node.label });
        of = step.node.name;
      }
    }
    if (match.where !== undefined) wheres.push(scoped(match.where, bound));
  }
  if (tree.filter !== undefined) wheres.push(scoped(tree.filter, bound));
  for (const { value } of tree.items) returned(value, bound, "RETURN");
  const names = new Set(tree.items.flatMap((item) => item.as?.text ?? []));
  for (const { value } of tree.orderBy) if (value.kind !== "column" || value.table !== undefined || !names.has(value.name.text)) returned(value, bound, "ORDER BY");

  const where: SqlNode | undefined = wheres.length <= 1 ? wheres[0] : { kind: "and", args: wheres, start: wheres[0]!.start, end: wheres.at(-1)!.end };
  const label = start.label;
  const core: SqlCore = {
    items: tree.items,
    star: tree.star,
    from: { table: label, as: start.name.text === label.text ? undefined : start.name },
    joins: [],
    where,
    groupBy: [],
    ...(tree.distinct && { distinct: true }),
    start: first.start,
    end: first.end,
  };
  const { body, order } = bodyOfSql(core, marks, tree.orderBy, [...bound.keys()].slice(1));
  const last = tree.matches.at(-1)!;
  const query: NamedQuery = {
    format: QUERY_FORMAT,
    ...body,
    ...(steps.length > 0 && { joins: marks.set(steps, spans) }),
    ...(order.length > 0 && { order }),
    ...(tree.limit !== undefined && { limit: tree.limit.value }),
  };
  return { query: marks.set(query, { limit: tree.limit, joins: { start: first.start, end: last.end } }), labels };
}

/**
 * This function reads a Cypher text and gives its query, or the problems with their places. It knows no table and starts no query.
 * `checkCypher` also checks the names against a catalog.
 */
export function parseCypher(text: string): ParsedCypher {
  let labels: readonly Label[] = [];
  const parsed = parseText<NamedQuery>(
    text,
    (marks) => {
      const made = documentOf(readCypher(text), marks);
      labels = made.labels;
      return made.query;
    },
    parseNamedQuery,
  );
  if (!parsed.ok) return parsed;
  const placeOf = placesIn(text);
  return { ...parsed, labels: labels.map(({ node, table, span }) => ({ node, table, place: placeOf(span) })) };
}

/**
 * This function reads a Cypher text and checks its names against a catalog: each table, link, column and label.
 * A problem has its place in the text. A name that does not exist gets the near names in its problem.
 * The result has the plain joins of the query. `checkQuery` with the tables of `tablesOfCatalog` then checks the types.
 *
 * Each call makes one span `coeval.query.check_cypher` and one point of a histogram, with counts only (query-telemetry.ts).
 *
 * @param text - The Cypher text.
 * @param catalog - The catalog of the store, with the current names.
 */
export function checkCypher(text: string, catalog: QueryCatalog): CheckedCypher {
  return observeNames(
    "check_cypher",
    (): CheckedCypher => {
      const parsed = parseCypher(text);
      if (!parsed.ok) return parsed;
      const expanded = expandQuery(parsed.query, catalog);
      if (!expanded.ok) return { ok: false, problems: problemsInText(parsed.places, expanded.problems) };
      const tables = new Map((expanded.query.joins ?? []).map((join) => [aliasOf(join), join.table]));
      const problems = parsed.labels.flatMap(({ node, table, place }): QueryTextProblem[] => {
        const real = tables.get(node);
        if (real === undefined || real === table) return [];
        return [{ kind: "document", problem: `the step to "${node}" goes to the table "${real}", and the label is "${table}". Write :${cypherName(real)}, or remove the label.`, place }];
      });
      return problems.length > 0 ? { ok: false, problems } : { ok: true, query: parsed.query, expanded: expanded.query, places: parsed.places };
    },
    (result) => (result.ok ? { outcome: "done", tables: tablesOfQuery(result.expanded).length, steps: (result.query.joins ?? []).length } : { outcome: "problems", tables: 0, steps: 0 }),
  );
}

// =============================================================================
// The printer
// =============================================================================

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const quoted = (name: string): string => `\`${name.replaceAll("`", "``")}\``;

/** This function gives the text of a name of a node, a link or a table. A word of Cypher and a name with other characters get backticks. */
function cypherName(name: string): string {
  return IDENTIFIER.test(name) && !CYPHER_WORDS.has(name.toUpperCase()) ? name : quoted(name);
}

/** This function gives the text of a column: the name of its node, a dot and the name of the property. After a dot, a word of Cypher is a name. */
function columnText(column: string): string {
  const dot = column.indexOf(".");
  if (dot === -1) throw new TypeError(`the Cypher form reads only a column of a table, and "${column}" has no table. Use the SQL form for this query.`);
  const name = column.slice(dot + 1);
  return `${cypherName(column.slice(0, dot))}.${IDENTIFIER.test(name) ? name : quoted(name)}`;
}

/** The escapes of the characters of a text that a printed text cannot have as they are. */
const ESCAPED: Readonly<Record<string, string>> = { "\\": "\\\\", "'": "\\'", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function cellText(value: unknown): string {
  // A control character and a line separator get an escape, so that the text stays on one line.
  if (typeof value === "string") return `'${value.replaceAll(/[\\'\u0000-\u001f\u007f\u2028\u2029]/g, (one) => ESCAPED[one] ?? `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`)}'`;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new TypeError("a value of the query is not a text, a number, true or false. Check the query with parseNamedQuery first.");
}

/** The words of the conditions of Cypher. openCypher has no `IS DISTINCT FROM` and no `IS NOT TRUE`, so `coalesce` gives their meaning. */
const WORDS: ConditionWords = {
  cell: cellText,
  yes: "true",
  no: "false",
  list: (cells) => `[${cells.join(", ")}]`,
  distinct: (column, cell) => `coalesce(${column} <> ${cell}, true)`,
  notTrue: (condition) => `NOT coalesce(${condition}, false)`,
  notIn: (column, list) => `NOT ${column} IN ${list}`,
  query: () => {
    throw new TypeError("the Cypher form has no query in a filter. Use the SQL form for this query.");
  },
};

/** One `MATCH` or `OPTIONAL MATCH` of the printed text, with the text of its paths. */
interface MatchText {
  readonly optional: boolean;
  readonly paths: string[];
}

/**
 * This function gives the Cypher text of a query. The query must be good: `parseNamedQuery`, `parseCypher` or `nameQuery` gives such a query.
 *
 * @throws TypeError when the query has a part that the Cypher form does not have. These parts are a plain join, and a step of the kind `right` or `full`.
 * They are also `with`, a query in a query, `unwind`, `compute`, `group`, `windows` and `sets`. The SQL form has each part.
 */
export function printCypher(query: NamedQuery): string {
  for (const [part, value] of [["with", query.with], ["query", query.from.query], ["unwind", query.unwind], ["compute", query.compute], ["group", query.group], ["windows", query.windows], ["sets", query.sets]] as const) {
    if (value !== undefined) throw new TypeError(`the Cypher form has no "${part}". Use the SQL form for this query.`);
  }
  const clauses: MatchText[] = [{ optional: false, paths: [`(${cypherName(aliasOf(query.from))}:${cypherName(query.from.table)})`] }];
  let last = aliasOf(query.from);
  for (const join of query.joins ?? []) {
    if (!("via" in join)) throw new TypeError(`the Cypher form has no plain join. Write a step along a link in the place of the join of "${aliasOf(join)}".`);
    if (join.kind === "right" || join.kind === "full") throw new TypeError(`the Cypher form has no step of the kind "${join.kind}". Use "inner" or "left".`);
    const optional = join.kind === "left";
    const step = `-[${join.pairs === undefined ? "" : cypherName(join.pairs)}:${cypherName(join.via)}]->(${cypherName(join.as)})`;
    const clause = clauses.at(-1)!;
    // A path goes on from the node before it. Each optional step has its own OPTIONAL MATCH, so a row with no match keeps the steps before it.
    if (optional || clause.optional) clauses.push({ optional, paths: [`(${cypherName(join.of)})${step}`] });
    else if (join.of === last) clause.paths[clause.paths.length - 1] += step;
    else clause.paths.push(`(${cypherName(join.of)})${step}`);
    last = join.as;
  }
  const lines = clauses.map(({ optional, paths }) => `${optional ? "OPTIONAL MATCH" : "MATCH"} ${paths.join(", ")}`);
  if (query.where !== undefined && Object.keys(query.where).length > 0) lines.push(`${clauses.at(-1)!.optional ? "WITH * WHERE" : "WHERE"} ${conditionOfFilter(query.where, columnText, WORDS)}`);
  const items = query.select?.map(({ column, as }) => `${columnText(column)}${as === undefined ? "" : ` AS ${cypherName(as)}`}`) ?? ["*"];
  lines.push(`RETURN ${query.distinct === true ? "DISTINCT " : ""}${items.join(", ")}`);
  if (query.order !== undefined) lines.push(`ORDER BY ${query.order.map(({ column, direction }) => `${columnText(column)}${direction === undefined ? "" : ` ${direction.toUpperCase()}`}`).join(", ")}`);
  if (query.limit !== undefined) lines.push(`LIMIT ${query.limit}`);
  return lines.join("\n");
}
