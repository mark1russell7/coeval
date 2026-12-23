/**
 * The sweep of the blobs that no run record names (D365).
 *
 * - An append writes the blob first and the entry last. A stop between the two leaves a blob that no record names, and
 *   `blobsToRelease` does not see it. The sweep reads the keys of the blob store, thus it sees each blob.
 * - A first sweep only notes such a blob, with the time. A later sweep removes it when no record named it for the grace time.
 * - After the removal, the sweep reads the records again. It puts a blob back when a record names it at that time.
 * - `blobRecords` looks for the blob after each append, and puts it again when it is gone. One of the two sees the other
 *   in each order of their steps. Thus runners in other processes can append during a sweep.
 */
import { blobIdsOf } from "./blobs.ts";
import { observeBlobSweep } from "./blob-telemetry.ts";
import type { RunEntry } from "./record.ts";

/** The default of `grace`: a blob that no record names stays for one day. */
export const BLOB_SWEEP_GRACE: number = 24 * 60 * 60_000;

/** The default of `max`: the most blobs that one sweep removes. The sweep holds their bytes until its second read of the records. */
export const BLOB_SWEEP_MAX = 100;

/** The part of a blob store that gives its keys. The blob store of the home of backups fits it, also with sealed blobs. */
export interface SweepKeys {
  /** This method gives the key of each blob in the store. */
  readonly blobKeys: () => AsyncIterable<string>;
  /** This method gives the key of the blob with the id. */
  readonly keyOf: (id: string) => Promise<string>;
}

/** The part of a byte store that the sweep uses. The byte store below the blob store fits it. */
export interface SweepBytes {
  /** This method gives the bytes of the key, or `undefined`. */
  readonly get: (key: string) => Promise<Uint8Array | undefined>;
  /** This method keeps the bytes under the key. */
  readonly put: (key: string, bytes: Uint8Array) => Promise<void>;
  /** This method removes the bytes of the key. It gives `false` when the key had no bytes. */
  readonly delete: (key: string) => Promise<boolean>;
}

/** The run records that the sweep reads. */
export interface SweepRecords {
  /** This function gives the id of each run with a record. A run that is not in this list loses its blobs. */
  readonly runs: () => Promise<Iterable<string>> | Iterable<string>;
  /** This function gives the stored entries of a run: `stored` of `blobRecords`. */
  readonly stored: (run: string) => Promise<readonly RunEntry[]>;
}

/** The state between two sweeps, as JSON data. The host keeps it. With no state, each grace time starts again. */
export interface BlobSweepState {
  /** Each key that no record named at the last sweep, with the wall time of the first sweep that saw it, in milliseconds. */
  readonly orphans: Readonly<Record<string, number>>;
}

/** The options of `sweepBlobs`. */
export interface BlobSweepOptions {
  /** The keys of a blob store that has blobs of these runs only. The sweep removes each other blob. */
  readonly blobs: SweepKeys;
  readonly bytes: SweepBytes;
  readonly records: SweepRecords;
  /** The state of the last sweep. */
  readonly state?: BlobSweepState;
  /** The wall time of the sweep, in milliseconds. */
  readonly now: number;
  /** The time in milliseconds for which a blob that no record names stays. The default is `BLOB_SWEEP_GRACE`. */
  readonly grace?: number;
  /** The most blobs that the sweep removes. The default is `BLOB_SWEEP_MAX`. The next sweep removes the rest. */
  readonly max?: number;
}

/** The report of one sweep. */
export interface BlobSweepReport {
  /** The state for the next sweep. */
  readonly state: BlobSweepState;
  /** The count of the blobs that the store had. */
  readonly blobs: number;
  /** The keys that the sweep removed, in sorted order. */
  readonly removed: readonly string[];
  /** The count of the bytes of the removed blobs, as the byte store holds them. */
  readonly bytes: number;
  /** The keys that a record named again during the sweep. The sweep put them back. */
  readonly restored: readonly string[];
  /** The ids that a record names, and that the store does not have. A read of such a run gives `BlobMissing`. */
  readonly missing: readonly string[];
}

/** This function gives each blob that a record names: the key and the id. */
async function namedBlobs(options: BlobSweepOptions): Promise<Map<string, string>> {
  const named = new Map<string, string>();
  const ids = new Set<string>();
  for (const run of await options.records.runs()) for (const id of blobIdsOf(await options.records.stored(run))) ids.add(id);
  for (const id of ids) named.set(await options.blobs.keyOf(id), id);
  return named;
}

async function sweep(options: BlobSweepOptions): Promise<BlobSweepReport> {
  const { now, bytes } = options;
  const grace = options.grace ?? BLOB_SWEEP_GRACE;
  const max = options.max ?? BLOB_SWEEP_MAX;
  // The keys come before the records. Thus a blob in the list whose entry is in its record is never an orphan.
  const keys: string[] = [];
  for await (const key of options.blobs.blobKeys()) keys.push(key);
  const named = await namedBlobs(options);
  const orphans: Record<string, number> = {};
  const due: string[] = [];
  for (const key of keys.toSorted()) {
    if (named.has(key)) continue;
    // A time after `now` is from a clock that went back. The grace time then starts again.
    const since = Math.min(options.state?.orphans[key] ?? now, now);
    orphans[key] = since;
    if (now - since >= grace && options.state?.orphans[key] !== undefined && due.length < max) due.push(key);
  }

  const held = new Map<string, Uint8Array>();
  for (const key of due) {
    const old = await bytes.get(key);
    if (old !== undefined) held.set(key, old);
  }
  let again: ReadonlyMap<string, string> = named;
  try {
    for (const key of held.keys()) await bytes.delete(key);
    // An append during the removal can name a removed blob. Its entry is in this second read, or its own look finds no blob.
    if (held.size > 0) again = await namedBlobs(options);
  } catch (error) {
    // With no second read, a record can name each of these blobs. Thus all of them go back.
    for (const [key, old] of held) await bytes.put(key, old);
    throw error;
  }
  const restored = [...held.keys()].filter((key) => again.has(key));
  for (const key of restored) await bytes.put(key, held.get(key)!);

  for (const key of due) delete orphans[key];
  const removed = [...held.keys()].filter((key) => !restored.includes(key));
  // A name that came after the list of the keys is not missing, and a run that the host removed names nothing.
  const had = new Set(keys);
  const gone: [string, string][] = [];
  for (const [key, id] of named) if (!had.has(key) && (await bytes.get(key)) === undefined) gone.push([key, id]);
  const last = gone.length === 0 ? named : await namedBlobs(options);
  const missing = gone.flatMap(([key, id]) => (last.has(key) ? [id] : []));
  return { state: { orphans }, blobs: keys.length, removed, bytes: removed.reduce((sum, key) => sum + (held.get(key)?.length ?? 0), 0), restored, missing: missing.sort() };
}

/**
 * This function does one sweep of a blob store that has blobs of the runs only. The host calls it in a loop of
 * `@mark1russell7/service`, and keeps the state between two calls.
 *
 * - A blob goes when no record named it at each sweep of the grace time. The first sweep that sees it removes nothing.
 * - An error of a port goes to the caller, and the old state stays good. A next sweep does the work again.
 * - Each sweep gives one span, one point of a histogram and the count of the removed blobs. An error, or a blob that a
 *   record names and the store does not have, also gives a log record.
 *
 * @param options - The ports, the state of the last sweep and the time.
 * @returns The report, with the state for the next sweep.
 */
export async function sweepBlobs(options: BlobSweepOptions): Promise<BlobSweepReport> {
  return observeBlobSweep(async () => sweep(options));
}
