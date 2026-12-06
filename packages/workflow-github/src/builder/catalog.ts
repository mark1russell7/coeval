import { isRecord } from "@mark1russell7/coeval";
import { MANIFEST_FORMAT, STARTS_FORMAT, type Catalog, type CatalogEntry, type Starts, catalogOfManifest, startsOf } from "@mark1russell7/workflow";

const object = (properties: Readonly<Record<string, unknown>>, required: readonly string[] = []) => ({ type: "object", properties, required });

/** The shape of the sample manifest: its format, its hash and its procedures. */
export interface SampleManifest {
  readonly format: string;
  readonly hash: string;
  readonly procedures: readonly Readonly<Record<string, unknown>>[];
}

/**
 * A sample manifest for the public site. Its paths and descriptions follow procedures of the client packages. Its
 * input schemas are a short form. A host gives the live manifest with the procedure `procedure.manifest`.
 */
export const SAMPLE_MANIFEST: SampleManifest = {
  format: MANIFEST_FORMAT,
  hash: "sample",
  procedures: [
    {
      path: ["git", "clone"],
      key: "git.clone",
      description: "Clone a repository",
      tags: ["git"],
      effects: { writes: ["filesystem"] },
      input: object({ url: { type: "string", description: "The address of the repository" }, dir: { type: "string" }, branch: { type: "string" }, depth: { type: "integer" } }, ["url"]),
    },
    {
      path: ["git", "status"],
      key: "git.status",
      description: "Get git status",
      tags: ["git"],
      effects: { writes: [], idempotent: true },
      input: object({ cwd: { type: "string" }, short: { type: "boolean" } }),
    },
    {
      path: ["git", "commit"],
      key: "git.commit",
      description: "Create commit",
      tags: ["git"],
      effects: { writes: ["repository"] },
      input: object({ message: { type: "string" }, all: { type: "boolean" }, cwd: { type: "string" } }, ["message"]),
    },
    {
      path: ["json", "query"],
      key: "json.query",
      description: "Find the values at a JSON Pointer or a path in a JSON value",
      tags: ["json"],
      effects: { writes: [], idempotent: true },
      input: object({ value: { description: "The JSON value" }, pointer: { type: "string" } }, ["value", "pointer"]),
    },
    {
      path: ["json", "validate"],
      key: "json.validate",
      description: "Examine a JSON value against a JSON Schema",
      tags: ["json"],
      effects: { writes: [], idempotent: true },
      input: object({ value: { description: "The JSON value" }, schema: { type: "object" } }, ["value", "schema"]),
    },
    {
      path: ["notify", "send"],
      key: "notify.send",
      description: "Send a push notice",
      tags: ["notify"],
      effects: { writes: ["notices"] },
      input: object({ title: { type: "string" }, message: { type: "string" }, priority: { enum: ["low", "default", "high"] } }, ["message"]),
    },
    {
      path: ["llm", "complete"],
      key: "llm.complete",
      description: "Ask a language model, with tools and a structured answer",
      tags: ["llm"],
      effects: { writes: [] },
      input: object({ prompt: { type: "string" }, system: { type: "string" }, maxTokens: { type: "integer" } }, ["prompt"]),
    },
  ],
};

/** The sample catalog. */
export const SAMPLE_CATALOG: Catalog = catalogOfManifest(SAMPLE_MANIFEST);

/**
 * This function gives the entries whose key, package, description or tags hold each word of the search, in the
 * catalog order.
 */
export function filterCatalog(catalog: Catalog, search: string): readonly CatalogEntry[] {
  const words = search.toLowerCase().split(/\s+/).filter((word) => word !== "");
  return catalog.entries.filter((entry) => {
    const text = [entry.key, entry.package ?? "", entry.description ?? "", ...entry.tags].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The group of an entry: its package, or else the first part of its path. */
export function groupOf(entry: CatalogEntry): string {
  return entry.package ?? entry.path[0] ?? "";
}

/** One group of a catalog: the name of its package and its entries. */
export interface CatalogGroup {
  readonly name: string;
  readonly entries: readonly CatalogEntry[];
}

/** This function gives the groups of the entries by package, in the order of their names. Each group keeps the catalog order. */
export function groupCatalog(entries: readonly CatalogEntry[]): readonly CatalogGroup[] {
  const groups = new Map<string, CatalogEntry[]>();
  for (const entry of entries) {
    const name = groupOf(entry);
    const group = groups.get(name);
    if (group === undefined) groups.set(name, [entry]);
    else group.push(entry);
  }
  return [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, items]) => ({ name, entries: items }));
}

/** The empty catalog. The builder shows it while it loads the manifest of the host. */
export const EMPTY_CATALOG: Catalog = { entries: [], problems: [] };

/** The largest manifest that a load reads, in characters. */
export const MAX_MANIFEST_TEXT = 5_000_000;

/**
 * This function loads a manifest from an address. The answer is JSON: a manifest, or the answer of a call of
 * `procedure.manifest` with the manifest in its field `output` or `result`. The load sends no cookie and no
 * referrer, and it stops after 15 seconds. A failure becomes a problem, not an error.
 */
export async function loadCatalog(address: string, fetcher: typeof fetch = fetch): Promise<Catalog> {
  const read = await loadDocument(address, fetcher);
  return read.ok ? catalogOfManifest(read.doc) : { entries: [], problems: [read.problem] };
}

/**
 * This function loads a JSON document from an address: the document, or the field `output` or `result` of the answer
 * of a call. The load sends no cookie and no referrer, and it stops after 15 seconds.
 */
async function loadDocument(address: string, fetcher: typeof fetch): Promise<{ readonly ok: true; readonly doc: unknown } | { readonly ok: false; readonly problem: string }> {
  const fail = (problem: string) => ({ ok: false, problem }) as const;
  let response: Response;
  try {
    response = await fetcher(address, { headers: { accept: "application/json" }, credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(15_000) });
  } catch {
    return fail("The host did not answer. The address can be wrong, the host can refuse other sites (CORS), or an http address cannot load in an https page.");
  }
  if (!response.ok) return fail(`The host answered ${String(response.status)}.`);
  const text = await response.text();
  if (text.length > MAX_MANIFEST_TEXT) return fail(`The manifest has more than ${String(MAX_MANIFEST_TEXT)} characters.`);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("The answer is not JSON.");
  }
  const inner = typeof body === "object" && body !== null ? ((body as Record<string, unknown>)["output"] ?? (body as Record<string, unknown>)["result"]) : undefined;
  return { ok: true, doc: inner ?? body };
}

/** The result of a load of a catalog of a host: a catalog of procedures, a catalog of starts, or a problem. */
export type HostCatalog = { readonly kind: "procedures"; readonly catalog: Catalog } | { readonly kind: "starts"; readonly starts: Starts } | { readonly kind: "problem"; readonly problem: string };

/**
 * This function loads a catalog of a host and reads it by its field `format`. A document of the format
 * `workflow.starts/1` is a catalog of starts. Each other document goes to the reader of a manifest of procedures.
 */
export async function loadHostCatalog(address: string, fetcher: typeof fetch = fetch): Promise<HostCatalog> {
  const read = await loadDocument(address, fetcher);
  if (!read.ok) return { kind: "problem", problem: read.problem };
  if (isRecord(read.doc) && read.doc["format"] === STARTS_FORMAT) return { kind: "starts", starts: startsOf(read.doc) };
  const catalog = catalogOfManifest(read.doc);
  return catalog.entries.length === 0 ? { kind: "problem", problem: catalog.problems.join(" ") || "The manifest has no procedure." } : { kind: "procedures", catalog };
}

const schemaOf = (properties: Readonly<Record<string, unknown>>) => ({ type: "object", properties });

/** The type of the sample catalog of starts: the events of a host and the feeds of a workspace, of the format `workflow.starts/1`. */
export interface SampleStarts {
  readonly format: string;
  readonly events: readonly Readonly<Record<string, unknown>>[];
  readonly feeds: readonly Readonly<Record<string, unknown>>[];
}

/**
 * A sample catalog of starts for the public site: two events of a host and two feeds of a workspace. A host gives
 * the live catalog of a workspace.
 */
export const SAMPLE_STARTS_DOC: SampleStarts = {
  format: STARTS_FORMAT,
  events: [
    {
      event: "message",
      title: "A message",
      description: "A person sends a message to the workspace, or answers one.",
      types: ["new", "reply"],
      data: schemaOf({ from: { type: "string" }, subject: { type: "string" }, text: { type: "string" } }),
    },
    {
      event: "release",
      title: "A release",
      description: "A package of the workspace gets a new version.",
      types: ["published", "withdrawn"],
      data: schemaOf({ package: { type: "string" }, version: { type: "string" } }),
    },
  ],
  feeds: [
    { workspace: "team", collection: "tasks", title: "A task of the team", record: schemaOf({ title: { type: "string" }, status: { type: "string" }, owner: { type: "string" } }) },
    { workspace: "team", collection: "notes", title: "A note of the team", record: schemaOf({ title: { type: "string" }, text: { type: "string" } }) },
  ],
};

/** The sample catalog of starts. */
export const SAMPLE_STARTS: Starts = startsOf(SAMPLE_STARTS_DOC);
