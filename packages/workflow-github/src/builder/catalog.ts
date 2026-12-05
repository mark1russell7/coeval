import { MANIFEST_FORMAT, type Catalog, type CatalogEntry, catalogOfManifest } from "@mark1russell7/workflow";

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

/** This function gives the entries whose key, description or tags hold each word of the search, in the catalog order. */
export function filterCatalog(catalog: Catalog, search: string): readonly CatalogEntry[] {
  const words = search.toLowerCase().split(/\s+/).filter((word) => word !== "");
  return catalog.entries.filter((entry) => {
    const text = [entry.key, entry.description ?? "", ...entry.tags].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** The largest manifest that a load reads, in characters. */
export const MAX_MANIFEST_TEXT = 5_000_000;

/**
 * This function loads a manifest from an address. The answer is JSON: a manifest, or the answer of a call of
 * `procedure.manifest` with the manifest in its field `output` or `result`. The load sends no cookie and no
 * referrer, and it stops after 15 seconds. A failure becomes a problem, not an error.
 */
export async function loadCatalog(address: string, fetcher: typeof fetch = fetch): Promise<Catalog> {
  const fail = (problem: string): Catalog => ({ entries: [], problems: [problem] });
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
  return catalogOfManifest(inner ?? body);
}
