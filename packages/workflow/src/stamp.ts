import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { canonicalHash, canonicalJson } from "@mark1russell7/rigor-generators";
import { type Catalog, proceduresOfCatalog } from "./catalog.ts";
import { getIn, setIn } from "./edit.ts";
import type { Starts } from "./starts.ts";

/** The names of the catalogs that a workflow document stamps. */
export const CATALOG_NAMES = ["procedures", "starts"] as const;

/** The hashes of the catalogs that a workflow was saved with (the field `catalogs` of a workflow). */
export type CatalogHashes = Partial<Record<(typeof CATALOG_NAMES)[number], string>>;

/**
 * This function gives the hash of the facts of a catalog of procedures: the facts that the check and the runner read.
 * The reader computes the hash, thus a claimed hash of a manifest has no effect. A change of a description keeps the hash.
 */
export function catalogHash(catalog: Catalog): string {
  const procedures = Object.entries(proceduresOfCatalog(catalog)).map(([key, info]) => [key, info.input === undefined ? info : { ...info, input: schemaFacts(info.input) }] as const);
  return canonicalHash({ format: "workflow.catalog-facts/1", procedures: Object.fromEntries(procedures) });
}

/** The keywords of a schema that only tell a person about the schema, when their value is a text. */
const SCHEMA_NOTES: ReadonlySet<string> = new Set(["description", "title", "$comment"]);

/** The keywords of a schema whose value is a JSON value, not a schema. Their value stays as it is. */
const SCHEMA_VALUES: ReadonlySet<string> = new Set(["const", "enum", "default"]);

/**
 * This function gives the facts of a schema that a check reads. It removes a text of `description`, `title` or `$comment`,
 * and a list of `examples`. A property with one of these names keeps its schema, because a schema is a record.
 */
function schemaFacts(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(schemaFacts);
  if (!isRecord(schema)) return schema;
  const kept: [string, unknown][] = [];
  for (const [key, child] of Object.entries(schema)) {
    if ((SCHEMA_NOTES.has(key) && typeof child === "string") || (key === "examples" && Array.isArray(child))) continue;
    kept.push([key, SCHEMA_VALUES.has(key) ? child : schemaFacts(child)]);
  }
  return Object.fromEntries(kept);
}

/** This function gives the hash of the facts of a catalog of starts: the key, the types and the fields of each start. */
export function startsHash(starts: Starts): string {
  const facts = starts.entries.map((entry) => ({
    key: entry.key,
    types: [...entry.types].sort(),
    fields: entry.fields.map((field) => ({ name: field.name, kind: field.kind, required: field.required, ...(field.choices === undefined ? {} : { choices: field.choices }) })),
  }));
  return canonicalHash({ format: "workflow.starts-facts/1", starts: [...facts].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) });
}

/** This function gives the hashes of the catalogs of a workflow document, or undefined when it has none. */
export function catalogsOf(doc: unknown): CatalogHashes | undefined {
  const stamped = getIn(doc, ["value", "catalogs"]);
  if (!isRecord(stamped)) return undefined;
  const out: Record<string, string> = {};
  for (const name of CATALOG_NAMES) if (typeof stamped[name] === "string") out[name] = stamped[name];
  return out;
}

/** This function gives the document with the hashes of its catalogs. A save of a builder or a host stamps the document. */
export function withCatalogs(doc: unknown, hashes: CatalogHashes): unknown {
  return setIn(doc, ["value", "catalogs"], { ...hashes });
}

/** This function gives the keys of the procedures that the steps of a workflow call, in the order of the document. */
export function procedureKeysOf(doc: unknown): readonly string[] {
  const keys = new Set<string>();
  const jobs = getIn(doc, ["value", "jobs"]);
  for (const job of isRecord(jobs) ? Object.values(jobs) : []) {
    const steps = getIn(job, ["value", "steps"]);
    for (const step of Array.isArray(steps) ? steps : []) {
      const call = getIn(step, ["value", "do"]);
      if (isEnvelope(call) && Array.isArray(call.type) && call.type[0] === "procedure" && call.type.length > 1) keys.add(call.type.slice(1).join("."));
    }
  }
  return [...keys];
}

/** One change of a procedure between two catalogs. */
export interface CatalogChange {
  readonly key: string;
  readonly kind: "added" | "removed" | "changed";
  /** The changes of the facts, as sentences for a person. */
  readonly what: readonly string[];
}

const same = (a: unknown, b: unknown): boolean => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const names = (list: readonly string[]): string => list.map((name) => `“${name}”`).join(", ");

/**
 * This function gives the changes of the facts of procedures from one catalog to another. With `keys`, it gives only the
 * changes of those procedures, for example the procedures of an open workflow.
 */
export function catalogDiff(before: Catalog, after: Catalog, keys?: Iterable<string>): readonly CatalogChange[] {
  const was = proceduresOfCatalog(before);
  const now = proceduresOfCatalog(after);
  const wanted = keys === undefined ? [...new Set([...Object.keys(was), ...Object.keys(now)])].sort() : [...new Set(keys)];
  const changes: CatalogChange[] = [];
  for (const key of wanted) {
    const a = Object.hasOwn(was, key) ? was[key] : undefined;
    const b = Object.hasOwn(now, key) ? now[key] : undefined;
    if (a === undefined && b === undefined) continue;
    if (a === undefined) {
      changes.push({ key, kind: "added", what: ["The new catalog has this procedure."] });
      continue;
    }
    if (b === undefined) {
      changes.push({ key, kind: "removed", what: ["The new catalog does not have this procedure. A step that calls it cannot run."] });
      continue;
    }
    const what: string[] = [];
    const needed = new Set(b.required ?? []);
    const neededBefore = new Set(a.required ?? []);
    const newNeeds = [...needed].filter((name) => !neededBefore.has(name));
    const oldNeeds = [...neededBefore].filter((name) => !needed.has(name));
    if (newNeeds.length > 0) what.push(`The procedure needs the inputs ${names(newNeeds)}.`);
    if (oldNeeds.length > 0) what.push(`The inputs ${names(oldNeeds)} are optional.`);
    const kindsBefore = a.inputKinds ?? {};
    const kinds = b.inputKinds ?? {};
    const gone = Object.keys(kindsBefore).filter((name) => !Object.hasOwn(kinds, name));
    const added = Object.keys(kinds).filter((name) => !Object.hasOwn(kindsBefore, name));
    const retyped = Object.keys(kinds).filter((name) => Object.hasOwn(kindsBefore, name) && kindsBefore[name] !== kinds[name]);
    if (gone.length > 0) what.push(`The procedure does not have the inputs ${names(gone)}.`);
    if (added.length > 0) what.push(`The procedure has the new inputs ${names(added)}.`);
    for (const name of retyped) what.push(`The input “${name}” changed from ${kindsBefore[name] ?? "any"} to ${kinds[name] ?? "any"}.`);
    if (!same(a.workspaces, b.workspaces)) what.push("The workspace inputs changed, thus the grants of the call changed.");
    // The generic line comes only when no line above names the change of the inputs.
    if (what.length === 0 && !same(schemaFacts(a.input), schemaFacts(b.input))) what.push("The input schema changed. Look at the values of each step that calls the procedure.");
    if (!same(a.output, b.output)) what.push("The type of the output changed. Look at each read of the output.");
    if (a.host !== b.host) what.push(`The host changed from ${a.host ?? "none"} to ${b.host ?? "none"}.`);
    if ((a.idempotent === true) !== (b.idempotent === true)) what.push(b.idempotent === true ? "The procedure is idempotent." : "The procedure is not idempotent. A retry can repeat its effect.");
    if (what.length > 0) changes.push({ key, kind: "changed", what });
  }
  return changes;
}
