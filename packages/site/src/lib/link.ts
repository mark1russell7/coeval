import { STD_CAPS, isRecord, type Cap, type Json } from "@mark1russell7/coeval";

/*
 * The link of the playground (D280). A link carries the document with its context: the names and the capabilities. The
 * text of a link comes from a stranger, thus the reader has limits, and it tells why it refuses a text.
 */

/** The state that a link opens: a document and the context of its evaluation. */
export interface PlaygroundLink {
  readonly doc: Json;
  readonly names: Readonly<Record<string, Json>>;
  readonly caps: readonly Cap[];
}

/** The limits of a text that the playground reads. The pictures and the edits of the site go into each part. */
export const LINK_LIMITS = {
  /** The most characters of the JSON. */
  chars: 50_000,
  /** The most lists and records around one value. A card in a card takes two levels. */
  depth: 100,
  /** The most values: each text, number, list and record counts. */
  values: 5_000,
} as const;

/** The value that a text gives, or the reason why the site refuses it. */
export type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): { readonly ok: false; readonly reason: string } => ({ ok: false, reason });

/**
 * This function reads a JSON text that a person or a link gives. It measures the value with a list and not with calls,
 * thus a deep value cannot overflow the stack.
 *
 * @param text - The text.
 * @returns The value, or the reason why the site refuses the text.
 */
export function readJson(text: string): Read<Json> {
  if (text.length > LINK_LIMITS.chars) return refuse(`The text has ${text.length} characters, and the limit is ${LINK_LIMITS.chars}.`);
  let value: Json;
  try {
    value = JSON.parse(text) as Json;
  } catch (error) {
    return refuse(`The text is not JSON. ${error instanceof Error ? error.message : String(error)}`);
  }
  const stack: { readonly item: Json; readonly depth: number }[] = [{ item: value, depth: 0 }];
  let values = 0;
  while (stack.length > 0) {
    const { item, depth } = stack.pop() as { readonly item: Json; readonly depth: number };
    values += 1;
    if (values > LINK_LIMITS.values) return refuse(`The JSON has more than ${LINK_LIMITS.values} values.`);
    if (typeof item !== "object" || item === null) continue;
    if (depth >= LINK_LIMITS.depth) return refuse(`The JSON is more than ${LINK_LIMITS.depth} levels deep.`);
    for (const inner of Object.values(item)) stack.push({ item: inner as Json, depth: depth + 1 });
  }
  return { ok: true, value };
}

/** This function tells if a value is a capability: a text, or a list of keys. */
function isCap(value: unknown): value is Cap {
  if (typeof value === "string") return true;
  return Array.isArray(value) && value.length > 0 && value.every((key) => typeof key === "string" || typeof key === "number");
}

/**
 * This function reads the text of a hash. The form is `link=` and a record with the fields `doc`, `names` and `caps`.
 * The older form is `doc=` and a document.
 *
 * @param text - The text after `#`, decoded.
 * @returns The state, the reason of a refusal, or `undefined` for a hash that is not a link of the playground.
 */
export function readLink(text: string): Read<PlaygroundLink> | undefined {
  if (text.startsWith("doc=")) {
    const doc = readJson(text.slice("doc=".length));
    return doc.ok ? { ok: true, value: { doc: doc.value, names: {}, caps: STD_CAPS } } : doc;
  }
  if (!text.startsWith("link=")) return undefined;
  const read = readJson(text.slice("link=".length));
  if (!read.ok) return read;
  const link: unknown = read.value;
  if (!isRecord(link) || !Object.hasOwn(link, "doc")) return refuse("The link has no document.");
  const { doc, names = {}, caps = STD_CAPS } = link;
  if (!isRecord(names)) return refuse("The names of the link are not a record.");
  if (!Array.isArray(caps) || !caps.every(isCap)) return refuse("The capabilities of the link are not a list of names.");
  return { ok: true, value: { doc: doc as Json, names: names as Readonly<Record<string, Json>>, caps } };
}

/**
 * This function gives the text of the hash of a link. `readLink` reads it again after the browser decodes it.
 *
 * @param link - The document and its context.
 * @returns The text after `#`, encoded.
 */
export function linkHash({ doc, names, caps }: PlaygroundLink): string {
  return `link=${encodeURIComponent(JSON.stringify({ doc, names, caps }))}`;
}

/**
 * This function gives the address of the playground with a document and its context in the hash.
 *
 * @param link - The document and its context.
 * @returns The address.
 */
export function playgroundHref(link: PlaygroundLink): string {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  return `${base}/playground/#${linkHash(link)}`;
}

/** This function removes the link from the address of the page, so that a new start does not open it again. */
export function dropLink(): void {
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
}
