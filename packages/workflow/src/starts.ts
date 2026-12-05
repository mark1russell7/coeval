import { isEnvelope, isRecord } from "@mark1russell7/coeval";
import { type CatalogField, fieldsOfSchema } from "./catalog.ts";

/** The name of the format of a catalog of starts. */
export const STARTS_FORMAT = "workflow.starts/1";

/** The most entries of a catalog of starts. The reader keeps the first ones and gives a problem for the rest. */
export const STARTS_LIMIT = 5000;

/** The kind of a start. An add-on kind of trigger has its own name. */
export type StartKind = "manual" | "schedule" | "event" | "feed" | "call" | (string & {});

/** One start that a workspace can use: a trigger kind, and for an event or a feed, its source. */
export interface StartEntry {
  /** The key: the JSON text of the kind and the parts, for example `["event","push"]`. `startKeyOf` gives the key of a trigger. */
  readonly key: string;
  readonly kind: StartKind;
  readonly label: string;
  readonly description: string;
  /** The trigger document that a builder adds for this start. */
  readonly trigger: unknown;
  /** The types of an event, for example `opened` and `closed`. An empty list puts no limit on the types. */
  readonly types: readonly string[];
  /** The top-level fields of the data of the start. A builder offers them to the condition `when`. */
  readonly fields: readonly CatalogField[];
}

/** A catalog of starts: its entries and the problems of its document. */
export interface Starts {
  readonly entries: readonly StartEntry[];
  readonly problems: readonly string[];
}

/** This function gives the key of a start from its kind and its parts. A key is JSON, thus no part can hide a separator. */
export function startKey(kind: StartKind, ...parts: readonly string[]): string {
  return JSON.stringify([kind, ...parts]);
}

/**
 * This function gives the key of the start of a trigger document. The key of an event is `["event", event]`, and the key
 * of a feed is `["feed", from, collection]`. Each other trigger has its kind as its key.
 *
 * @param trigger - The trigger document, for example `{ type: ["trigger", "event"], value: { event: "push" } }`.
 * @returns The key, or `undefined` when the value is not a trigger or its source is not a text.
 */
export function startKeyOf(trigger: unknown): string | undefined {
  if (!isEnvelope(trigger) || !Array.isArray(trigger.type) || trigger.type[0] !== "trigger" || trigger.type.length < 2) return undefined;
  const kinds = trigger.type.slice(1);
  if (!kinds.every((part): part is string => typeof part === "string")) return undefined;
  const value = isRecord(trigger.value) ? trigger.value : {};
  if (kinds.length === 1 && kinds[0] === "event") return typeof value["event"] === "string" ? startKey("event", value["event"]) : undefined;
  if (kinds.length === 1 && kinds[0] === "feed") {
    return typeof value["from"] === "string" && typeof value["collection"] === "string" ? startKey("feed", value["from"], value["collection"]) : undefined;
  }
  return JSON.stringify(kinds);
}

const base = (kind: "manual" | "schedule" | "call", label: string, description: string, value: Readonly<Record<string, unknown>>): StartEntry => ({
  key: startKey(kind),
  kind,
  label,
  description,
  trigger: { type: ["trigger", kind], value },
  types: [],
  fields: [],
});

/** The starts that each host gives: a click, a schedule and a call by another workflow. */
export const BASE_STARTS: readonly StartEntry[] = [
  base("manual", "A click", "A person starts the workflow, with its inputs.", {}),
  base("schedule", "A time", "The clock starts the workflow at each time of a cron line.", { cron: "0 6 * * 1" }),
  base("call", "A call", "Another workflow calls this workflow, with its inputs.", {}),
];

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

/**
 * This function reads a catalog of starts of the format `workflow.starts/1`. It does not throw: each bad part gives a
 * problem, and the reader keeps the good parts. The catalog always holds the base starts. The reader computes no hash.
 *
 * - `events`: `{ event, title?, description?, types?, data? }`. `data` is the JSON Schema of the data of the event.
 * - `feeds`: `{ workspace, collection, title?, description?, record? }`. `record` is the JSON Schema of a record.
 *
 * @param doc - The catalog document.
 * @returns The base starts, the starts of the document, and the problems.
 */
export function startsOf(doc: unknown): Starts {
  const problems: string[] = [];
  const entries: StartEntry[] = [...BASE_STARTS];
  if (!isRecord(doc) || doc["format"] !== STARTS_FORMAT) return { entries, problems: [`The value is not a catalog of the format ${STARTS_FORMAT}.`] };
  const keys = new Set(entries.map((entry) => entry.key));
  const add = (entry: StartEntry, where: string): void => {
    if (keys.has(entry.key)) problems.push(`${where} repeats the start ${entry.label}. The catalog keeps the first one.`);
    else if (entries.length - BASE_STARTS.length >= STARTS_LIMIT) problems.push(`${where} is past the limit of ${String(STARTS_LIMIT)} starts.`);
    else {
      keys.add(entry.key);
      entries.push(entry);
    }
  };
  const list = (field: string): readonly unknown[] => {
    const value = doc[field];
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    problems.push(`The field ${field} is not a list.`);
    return [];
  };
  list("events").forEach((item, index) => {
    const where = `The event ${String(index + 1)}`;
    const event = isRecord(item) ? text(item["event"]) : undefined;
    if (!isRecord(item) || event === undefined) return void problems.push(`${where} has no name in its field event.`);
    const rawTypes = item["types"];
    const types = Array.isArray(rawTypes) ? rawTypes.filter((type): type is string => typeof type === "string") : [];
    if (rawTypes !== undefined && (!Array.isArray(rawTypes) || types.length !== rawTypes.length)) problems.push(`${where} has types that are not a list of texts.`);
    add(
      {
        key: startKey("event", event),
        kind: "event",
        label: text(item["title"]) ?? event,
        description: text(item["description"]) ?? `The event ${event} of the host starts the workflow.`,
        trigger: { type: ["trigger", "event"], value: { event } },
        types: [...new Set(types)],
        fields: fieldsOfSchema(item["data"]),
      },
      where,
    );
  });
  list("feeds").forEach((item, index) => {
    const where = `The feed ${String(index + 1)}`;
    const workspace = isRecord(item) ? text(item["workspace"]) : undefined;
    const collection = isRecord(item) ? text(item["collection"]) : undefined;
    if (!isRecord(item) || workspace === undefined || collection === undefined) return void problems.push(`${where} needs a workspace and a collection.`);
    add(
      {
        key: startKey("feed", workspace, collection),
        kind: "feed",
        label: text(item["title"]) ?? `${collection} of ${workspace}`,
        description: text(item["description"]) ?? `A new or changed record of ${collection} of the workspace ${workspace} starts the workflow.`,
        trigger: { type: ["trigger", "feed"], value: { from: workspace, collection } },
        types: [],
        fields: fieldsOfSchema(item["record"]),
      },
      where,
    );
  });
  return { entries, problems };
}
