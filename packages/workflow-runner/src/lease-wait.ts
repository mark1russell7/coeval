import { type RunEntry, endOf, isReopen } from "./record.ts";

/** The entry `lease` of a run record. */
export type LeaseEntry = RunEntry & { readonly type: "lease" };

/**
 * This function gives the last lease of a record with no end. A lease from before a `settle` is not the lease of the
 * open run, because the end of a run ends its lease.
 *
 * @param entries - The entries of the record, from its start.
 * @returns The lease, or `undefined` for a run that ended or that has no lease.
 */
export function leaseOf(entries: readonly RunEntry[]): LeaseEntry | undefined {
  if (endOf(entries) !== undefined) return undefined;
  const last = entries.findLast((entry) => entry.type === "lease" || isReopen(entry));
  return last?.type === "lease" ? last : undefined;
}

/** This function tells if a lease is a release. A release ends the lease at once, also for a reader with another wall clock. */
export function isRelease(lease: LeaseEntry): boolean {
  return lease.until <= lease.time;
}

/** The reader of a wait: the read of a record, the lease time and the holder id of the reader. */
export interface WaitReader {
  /** The read of the record of a called run. */
  readonly read: (run: string) => Promise<readonly RunEntry[]> | readonly RunEntry[];
  /** The lease time of the runners of the store, in milliseconds. */
  readonly lease: number;
  /** The holder id of the runner that asks. A reader that is not a runner gives none. */
  readonly holder?: string;
}

/**
 * This function gives the wall time from which a recovery can take a run with a released lease. It is the end of the wait
 * and one lease time, so the runner of the wait can take the run first. The wait for a called run ends at the end of that
 * run. The same holder id needs no extra time there, because the runner of the wait is this runner before its restart.
 *
 * @param lease - The release.
 * @param reader - The read of a record, the lease time and the holder id of the reader.
 * @returns The wall time. A release with no wait gives 0. A wait for called runs with no end gives `Infinity`.
 */
export async function waitEndOf(lease: LeaseEntry, reader: WaitReader): Promise<number> {
  if (lease.due === undefined && lease.children === undefined) return 0;
  let free = lease.due === undefined ? Infinity : lease.due + reader.lease;
  for (const child of lease.children ?? []) {
    const entries = await reader.read(child);
    // A host can remove the record of a run that ended. Then the wait has no end in the store, and the resume decides.
    if (entries.length === 0) return 0;
    const end = endOf(entries);
    if (end !== undefined) free = Math.min(free, lease.holder === reader.holder ? 0 : end.time + reader.lease);
  }
  return free;
}
