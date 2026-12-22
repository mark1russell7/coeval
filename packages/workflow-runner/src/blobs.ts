/**
 * Large values of a run record in a content-addressed blob store, and the retention rules of the run records.
 *
 * - `blobRecords` wraps a run store. An append moves each large value of the entry to the blob store. The entry keeps the
 *   SHA-256 of the value bytes in its field `blobs`. A read puts each value back, after a check of its SHA-256.
 *   Thus the runner reads the same entries as with no blob store, and a record stays small.
 * - The blob port is the part of a blob store that the adapter needs. The blob store of the home of backups fits it.
 * - `retentionPlan` is a query over the facts of all runs: rules as data keep runs, and each other ended run goes.
 * - `sweepBlobs` of `blob-sweep.ts` removes the blobs that no record names.
 * - `blobsToRelease` gives the blobs that only the removed runs name. A blob that a kept run names stays.
 */
import { readRecord } from "@mark1russell7/optional/read";
import { canonicalJson, sha256Hex } from "@mark1russell7/rigor-generators";
import type { RunEntry, RunStatus, RunStore } from "./record.ts";

/** The part of a content-addressed blob store that the run records need. The id of a blob is the SHA-256 of its bytes. */
export interface RunBlobs {
  /** This method keeps the bytes and gives their id: the SHA-256 of the bytes, as 64 lowercase hex characters. */
  readonly put: (bytes: Uint8Array) => Promise<{ readonly id: string }>;
  /** This method gives the bytes of the blob, or `undefined` when the store does not have it. */
  readonly get: (id: string) => Promise<Uint8Array | undefined>;
  /**
   * This method tells if the store has the blob. With it, an append looks for its blobs after its entry, and puts a blob
   * again when a sweep removed it. A host with a sweep in another process gives this method (D365).
   */
  readonly has?: (id: string) => Promise<boolean>;
}

/** The reference of one value of an entry that moved to the blob store. */
export interface BlobRef {
  /** The place of the value in the entry, as a JSON Pointer, for example `/outcome/value`. */
  readonly at: string;
  /** The id of the blob: the SHA-256 of the UTF-8 bytes of the canonical JSON of the value. */
  readonly id: string;
  /** The count of the bytes of the blob. */
  readonly bytes: number;
}

/** The default of `inlineBytes`: a value of more bytes moves to the blob store. */
export const BLOB_INLINE_BYTES: number = 64 * 1024;

/**
 * The places of the values that can move, for each type of entry. Each place is a path of field names.
 * The other fields of an entry are small and fixed: types, ids, times and status texts.
 */
export const BLOB_FIELDS: Readonly<Partial<Record<RunEntry["type"], readonly (readonly string[])[]>>> = {
  start: [["doc"], ["inputs"], ["trigger", "data"]],
  rows: [["rows"]],
  "effect-start": [["payload"]],
  "effect-end": [["outcome", "value"]],
  "step-end": [["value"]],
  "job-end": [["outputs"]],
  end: [["outputs"]],
};

/** The options of `blobRecords`. */
export interface BlobRecordOptions {
  /** A value with more bytes as canonical JSON moves to the blob store. The default is `BLOB_INLINE_BYTES`. */
  readonly inlineBytes?: number;
}

/** A run store with large values in a blob store. */
export interface BlobRunStore extends RunStore {
  /** This function gives the entries of a run as the inner store holds them: each moved value is `null`, and the field `blobs` names it. */
  readonly stored: (run: string) => Promise<readonly RunEntry[]>;
}

/** The error of a read of a run whose blob is not in the blob store, or does not have the SHA-256 of its id. */
export class BlobMissing extends Error {
  /** The run id. */
  readonly run: string;
  /** The id of the blob. */
  readonly id: string;

  /**
   * This constructor makes the error.
   *
   * @param run - The run id.
   * @param ref - The reference of the value.
   * @param why - The cause: `missing` or `bad`.
   */
  constructor(run: string, ref: BlobRef, why: "missing" | "bad") {
    super(
      why === "missing"
        ? `The blob ${ref.id} of the value ${ref.at} of the run ${run} is not in the blob store.`
        : `The blob ${ref.id} of the value ${ref.at} of the run ${run} does not have the SHA-256 of its id.`,
    );
    this.name = "BlobMissing";
    this.run = run;
    this.id = ref.id;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** This function gives the JSON Pointer of a path of field names. */
const pointerOf = (path: readonly string[]): string => path.map((name) => `/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/** This function gives the value at a path, or `undefined`. */
function valueAt(entry: unknown, path: readonly string[]): unknown {
  let value: unknown = entry;
  for (const name of path) {
    const record = readRecord(value);
    if (record === undefined || !Object.hasOwn(record, name)) return undefined;
    value = record[name];
  }
  return value;
}

/** This function gives a copy of the entry with `value` at the path. Each record on the path must exist. */
function withValueAt(entry: Readonly<Record<string, unknown>>, path: readonly string[], value: unknown): Record<string, unknown> {
  const [name, ...rest] = path;
  if (name === undefined) return { ...entry };
  return { ...entry, [name]: rest.length === 0 ? value : withValueAt(readRecord(entry[name]) ?? {}, rest, value) };
}

/** This function gives the references of the entry, from its field `blobs`. A field of a wrong shape gives no reference. */
function refsOf(entry: unknown): readonly BlobRef[] {
  const list = readRecord(entry)?.["blobs"];
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const ref = readRecord(item);
    return typeof ref?.["at"] === "string" && typeof ref["id"] === "string" && typeof ref["bytes"] === "number" ? [{ at: ref["at"], id: ref["id"], bytes: ref["bytes"] }] : [];
  });
}

/** This function gives the path of field names of a JSON Pointer. */
const pathOf = (pointer: string): string[] =>
  pointer
    .split("/")
    .slice(1)
    .map((name) => name.replaceAll("~1", "/").replaceAll("~0", "~"));

/**
 * This function gives a run store that keeps each large value of an entry in the blob store.
 * - An append moves each value of `BLOB_FIELDS` with more than `inlineBytes` bytes. The blob goes first, and the entry last.
 *   Thus each blob that an entry names is in the store.
 * - With the port `has`, the append looks for each blob again after the entry. It puts a blob that a sweep removed.
 * - The adapter computes the SHA-256 of each blob. A blob store that gives another id stops the append.
 * - A read gives each value back. A blob that is not there, or that has other bytes, gives `BlobMissing`.
 * - The order of the keys of a moved value is the canonical order. A value is JSON: the inner store also keeps JSON.
 */
export function blobRecords(store: RunStore, blobs: RunBlobs, options: BlobRecordOptions = {}): BlobRunStore {
  const inline = options.inlineBytes ?? BLOB_INLINE_BYTES;
  const stored = async (run: string): Promise<readonly RunEntry[]> => store.read(run);

  async function moved(entry: RunEntry): Promise<{ readonly entry: RunEntry; readonly put: ReadonlyMap<string, Uint8Array> }> {
    let next: Record<string, unknown> = { ...entry };
    const refs: BlobRef[] = [];
    const written = new Map<string, Uint8Array>();
    for (const path of BLOB_FIELDS[entry.type] ?? []) {
      const value = valueAt(next, path);
      if (value === undefined) continue;
      const bytes = encoder.encode(canonicalJson(JSON.parse(JSON.stringify(value)) as unknown));
      if (bytes.length <= inline) continue;
      const id = sha256Hex(bytes);
      const put = await blobs.put(bytes);
      if (put.id !== id) throw new Error(`The blob store gave the id ${put.id} for bytes with the SHA-256 ${id}.`);
      next = withValueAt(next, path, null);
      refs.push({ at: pointerOf(path), id, bytes: bytes.length });
      written.set(id, bytes);
    }
    return { entry: (refs.length === 0 ? entry : { ...next, blobs: refs }) as RunEntry, put: written };
  }

  async function append(run: string, seq: number, entry: RunEntry): Promise<void> {
    const { entry: small, put } = await moved(entry);
    await store.append(run, seq, small);
    if (blobs.has === undefined) return;
    // A put of an old blob writes nothing, and a sweep can remove that blob before the entry is in the record.
    for (const [id, bytes] of put) if (!(await blobs.has(id))) await blobs.put(bytes);
  }

  async function resolved(run: string, entry: RunEntry): Promise<RunEntry> {
    const refs = refsOf(entry);
    if (refs.length === 0) return entry;
    const { blobs: _refs, ...rest } = entry as RunEntry & { readonly blobs?: unknown };
    let next: Record<string, unknown> = rest;
    for (const ref of refs) {
      const bytes = await blobs.get(ref.id);
      if (bytes === undefined) throw new BlobMissing(run, ref, "missing");
      if (sha256Hex(bytes) !== ref.id) throw new BlobMissing(run, ref, "bad");
      next = withValueAt(next, pathOf(ref.at), JSON.parse(decoder.decode(bytes)) as unknown);
    }
    return next as RunEntry;
  }

  return {
    append,
    read: async (run) => Promise.all((await stored(run)).map((entry) => resolved(run, entry))),
    ...(store.open === undefined ? {} : { open: store.open }),
    ...(store.starts === undefined ? {} : { starts: store.starts }),
    stored,
  };
}

/** This function gives the ids of the blobs that the stored entries of a run name, each one time. */
export function blobIdsOf(entries: readonly RunEntry[]): string[] {
  return [...new Set(entries.flatMap((entry) => refsOf(entry).map((ref) => ref.id)))].sort();
}

/**
 * This function gives the blobs that the host can remove after it removes runs.
 * Such a blob is named by a removed run and by no kept run.
 * The entries are the stored entries (`stored` of the adapter), not the read entries.
 */
export function blobsToRelease(removed: readonly (readonly RunEntry[])[], kept: readonly (readonly RunEntry[])[]): string[] {
  const live = new Set(kept.flatMap(blobIdsOf));
  return [...new Set(removed.flatMap(blobIdsOf))].filter((id) => !live.has(id)).sort();
}

/** The facts of one run that the retention rules read. */
export interface RunFacts {
  readonly run: string;
  /** The name of the workflow: the field `name` of its document. */
  readonly workflow: string;
  /** The workspace that owns the run. */
  readonly owner: string;
  /** The final status, or `open` for a run with no `end` entry. */
  readonly status: RunStatus | "open";
  /** The wall time of the `start` entry, in milliseconds. */
  readonly started: number;
  /** The wall time of the `end` entry, in milliseconds. */
  readonly ended?: number;
}

/** This function gives the facts of a run from its entries, or `undefined` for a record with no `start` entry first. */
export function runFactsOf(entries: readonly RunEntry[]): RunFacts | undefined {
  const first = entries[0];
  if (first?.type !== "start") return undefined;
  const end = entries.findLast((entry) => entry.type === "end");
  const name = readRecord(readRecord(first.doc)?.["value"])?.["name"];
  return {
    run: first.run,
    workflow: typeof name === "string" ? name : "",
    owner: first.owner,
    status: end?.status ?? "open",
    started: first.time,
    ...(end === undefined ? {} : { ended: end.time }),
  };
}

/** The group in which a rule counts its last runs. */
export type RetentionGroup = "all" | "workflow" | "owner";

/**
 * One retention rule. A rule matches an ended run when each filter that it gives matches.
 * A matched run stays when it ended in the last `days` days.
 * It also stays when it is one of the `last` newest runs of its group, by the time of the end.
 * A rule with no `days` and no `last` keeps each run that it matches.
 */
export interface RetentionRule {
  /** The final status of the runs that the rule matches. With no list, the rule matches each status. */
  readonly status?: readonly RunStatus[];
  /** The name of the workflow of the runs that the rule matches. */
  readonly workflow?: string;
  /** The workspace of the runs that the rule matches. */
  readonly owner?: string;
  /** The age in days of the newest runs that stay, from their end. */
  readonly days?: number;
  /** The count of the newest runs that stay in each group. */
  readonly last?: number;
  /** The group of `last`. The default is `all`: the rule counts all of its matched runs. */
  readonly by?: RetentionGroup;
}

/** The decision of the retention rules. */
export interface RetentionPlan {
  /** Each run that stays, with the cause: the index of the first rule that keeps it, `open` for a run with no end, or `no-rules`. */
  readonly keep: readonly { readonly run: string; readonly by: number | "open" | "no-rules" }[];
  /** The ids of the ended runs that no rule keeps, oldest end first. */
  readonly remove: readonly string[];
}

const DAY_MS = 24 * 60 * 60_000;
const STATUSES: ReadonlySet<string> = new Set<RunStatus>(["succeeded", "failed", "refused", "invalid", "in-doubt", "cancelled"]);

/** This function gives the problems of a list of retention rules, as data from a settings file. An empty list is no problem. */
export function retentionProblems(value: unknown): string[] {
  if (!Array.isArray(value)) return ["The retention rules are not a list."];
  return value.flatMap((item, index) => {
    const rule = readRecord(item);
    const at = `The retention rule ${String(index + 1)}`;
    if (rule === undefined) return [`${at} is not a record.`];
    const problems: string[] = [];
    for (const key of Object.keys(rule)) if (!["status", "workflow", "owner", "days", "last", "by"].includes(key)) problems.push(`${at} has the unknown field ${key}.`);
    const status = rule["status"];
    if (status !== undefined && (!Array.isArray(status) || status.some((one) => typeof one !== "string" || !STATUSES.has(one)))) problems.push(`${at} has a status that is not a final status of a run.`);
    for (const key of ["workflow", "owner"]) if (rule[key] !== undefined && typeof rule[key] !== "string") problems.push(`${at} has a field ${key} that is not a text.`);
    const days = rule["days"];
    if (days !== undefined && !(typeof days === "number" && Number.isFinite(days) && days > 0)) problems.push(`${at} has a field days that is not a positive number.`);
    const last = rule["last"];
    if (last !== undefined && !(typeof last === "number" && Number.isInteger(last) && last >= 0)) problems.push(`${at} has a field last that is not a whole number of 0 or more.`);
    if (rule["by"] !== undefined && !["all", "workflow", "owner"].includes(String(rule["by"]))) problems.push(`${at} has a field by that is not all, workflow or owner.`);
    return problems;
  });
}

/**
 * This function decides which runs stay and which runs go, at the wall time `now`.
 * - A run with no end stays. With no rules, each run stays.
 * - Else an ended run stays when a rule keeps it, and each other ended run goes.
 * - The plan is a pure function of the facts, the rules and the time: the same input gives the same plan.
 */
export function retentionPlan(runs: readonly RunFacts[], rules: readonly RetentionRule[], now: number): RetentionPlan {
  const ended = runs.filter((run) => run.status !== "open").toSorted((a, b) => (b.ended ?? b.started) - (a.ended ?? a.started) || a.run.localeCompare(b.run));
  const keptBy = new Map<string, number>();
  for (const [index, rule] of rules.entries()) {
    const counts = new Map<string, number>();
    for (const run of ended) {
      if (rule.status !== undefined && !rule.status.includes(run.status as RunStatus)) continue;
      if (rule.workflow !== undefined && rule.workflow !== run.workflow) continue;
      if (rule.owner !== undefined && rule.owner !== run.owner) continue;
      const group = rule.by === "workflow" ? run.workflow : rule.by === "owner" ? run.owner : "";
      const rank = counts.get(group) ?? 0;
      counts.set(group, rank + 1);
      const age = now - (run.ended ?? run.started);
      const recent = rule.days !== undefined && age < rule.days * DAY_MS;
      const newest = rule.last !== undefined && rank < rule.last;
      const always = rule.days === undefined && rule.last === undefined;
      if ((recent || newest || always) && !keptBy.has(run.run)) keptBy.set(run.run, index);
    }
  }
  const keep: { readonly run: string; readonly by: number | "open" | "no-rules" }[] = runs.filter((run) => run.status === "open").map((run) => ({ run: run.run, by: "open" as const }));
  const remove: string[] = [];
  for (const run of ended) {
    const by = rules.length === 0 ? "no-rules" : keptBy.get(run.run);
    if (by === undefined) remove.push(run.run);
    else keep.push({ run: run.run, by });
  }
  return { keep, remove: remove.reverse() };
}
