/**
 * The records that a stored query and a stored formula read, each with its place in the document.
 *
 * A store uses them to check that each id of a document names a live record. It also uses them to find the documents that read a record.
 * The reads are the places that `bindQuery` and `bindProgram` write. They are the tables, the links of the steps, and the columns.
 *
 * - The input is data, also of a wrong form. A part that is not in the form of its place gives no read. `STORED_QUERY_SCHEMA` checks the form.
 * - The functions look for no record. Thus they need no catalog, and an id with no record is a read too.
 * - A reference with no dot is a computed column or a total of the query, and `_id` is the id of the row. The two are no records.
 */

import { isRecord } from "@mark1russell7/optional/read";
import { LOGICAL, ROW_ID_COLUMN } from "./query-document.ts";

/** One read of a record. */
export interface QueryRead {
  /** The list of the catalog that has the record. */
  readonly kind: "tables" | "columns" | "links";
  /** The id of the record. A document with names has the name here. */
  readonly id: string;
  /** The place of the read, from the root of the document. For a filter, the last part is the key of the column. */
  readonly path: readonly (string | number)[];
}

type Path = QueryRead["path"];

/** The reads of one query. Each function takes the value of one place of the document. */
class Reads {
  readonly found: QueryRead[] = [];

  private id(kind: QueryRead["kind"], value: unknown, path: Path): void {
    if (typeof value === "string") this.found.push({ kind, id: value, path });
  }

  /** This function reads `<short name>.<column>`. The first dot divides the two. */
  private column(value: unknown, path: Path): void {
    if (typeof value !== "string" || !value.includes(".")) return;
    const id = value.slice(value.indexOf(".") + 1);
    if (id !== ROW_ID_COLUMN) this.id("columns", id, path);
  }

  /** This function calls `read` for each record of a list. */
  private records(list: unknown, path: Path, read: (item: Readonly<Record<string, unknown>>, path: Path) => void): void {
    if (Array.isArray(list)) for (const [i, item] of list.entries()) if (isRecord(item)) read(item, [...path, i]);
  }

  private columns(list: unknown, path: Path): void {
    this.records(list, path, (item, at) => this.column(item["column"], [...at, "column"]));
  }

  private expression(value: Readonly<Record<string, unknown>>, path: Path): void {
    this.column(value["column"], [...path, "column"]);
    this.records(value["args"], [...path, "args"], (arg, at) => this.expression(arg, at));
  }

  private compute(list: unknown, path: Path): void {
    this.records(list, path, (item, at) => {
      if (isRecord(item["value"])) this.expression(item["value"], [...at, "value"]);
    });
  }

  private filter(filter: unknown, path: Path): void {
    if (!isRecord(filter)) return;
    for (const [key, value] of Object.entries(filter)) {
      if (LOGICAL.has(key)) this.records(value, [...path, key], (one, at) => this.filter(one, at));
      else this.column(key, [...path, key]);
    }
  }

  private group(group: Readonly<Record<string, unknown>>, path: Path): void {
    const by = group["by"];
    if (Array.isArray(by)) for (const [i, one] of by.entries()) this.column(one, [...path, "by", i]);
    this.columns(group["totals"], [...path, "totals"]);
    this.compute(group["compute"], [...path, "compute"]);
    this.filter(group["having"], [...path, "having"]);
  }

  query(query: Readonly<Record<string, unknown>>, path: Path): void {
    if (isRecord(query["from"])) this.id("tables", query["from"]["table"], [...path, "from", "table"]);
    this.records(query["joins"], [...path, "joins"], (join, at) => {
      this.id("tables", join["table"], [...at, "table"]);
      this.id("links", join["via"], [...at, "via"]);
      this.records(join["on"], [...at, "on"], (pair, pairAt) => {
        this.column(pair["left"], [...pairAt, "left"]);
        this.column(pair["right"], [...pairAt, "right"]);
      });
    });
    this.compute(query["compute"], [...path, "compute"]);
    this.filter(query["where"], [...path, "where"]);
    if (isRecord(query["group"])) this.group(query["group"], [...path, "group"]);
    this.columns(query["order"], [...path, "order"]);
    this.columns(query["select"], [...path, "select"]);
    this.records(query["sets"], [...path, "sets"], (set, at) => {
      if (isRecord(set["query"])) this.query(set["query"], [...at, "query"]);
    });
  }
}

/**
 * This function gives each table, link and column that a stored query reads, in the order of the parts of a query. The queries of `sets` come last.
 *
 * @param query - A `StoredQuery` as data. `bindQuery` gives it.
 */
export function readsOfQuery(query: unknown): readonly QueryRead[] {
  const reads = new Reads();
  if (isRecord(query)) reads.query(query, []);
  return reads.found;
}

/**
 * This function gives each column that a stored formula reads, in the order of the document. A literal is data, and it has no read, also when it has the form of a node.
 * The function uses a stack, not recursion. Thus a program of each depth has an answer.
 *
 * @param program - The program with ids. `bindProgram` gives it.
 */
export function readsOfProgram(program: unknown): readonly QueryRead[] {
  const found: QueryRead[] = [];
  const todo: { readonly value: unknown; readonly path: Path }[] = [{ value: program, path: [] }];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const { value, path } = next;
    const isList = Array.isArray(value);
    if (!isList && (!isRecord(value) || value["tag"] === "lit")) continue;
    if (!isList && value["tag"] === "ref" && Array.isArray(value["path"]) && typeof value["path"][0] === "string") found.push({ kind: "columns", id: value["path"][0], path: [...path, "path", 0] });
    // The last entry goes on the stack first, so the reads keep the order of the document.
    const inner: [string | number, unknown][] = isList ? [...value.entries()] : Object.entries(value);
    for (const [key, one] of inner.toReversed()) todo.push({ value: one, path: [...path, key] });
  }
  return found;
}
