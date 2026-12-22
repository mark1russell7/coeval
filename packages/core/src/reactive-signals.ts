/*
 * The port to a library of signals (S3), and the small library of the kernel behind the same port. The port asks only
 * for what the known libraries share: a signal, a computed and an untracked read. Thus an adapter is three lines.
 */

/** A value that a computed can read. The library records the read (SCHED.ADAPTER). */
export interface ReadableSignal<T> {
  /**
   * This function gives the current value. Inside a computed, the library records the read.
   *
   * @returns The value.
   */
  get(): T;
}

/** A signal: a value that the schedule writes. */
export interface WritableSignal<T> extends ReadableSignal<T> {
  /**
   * This function writes a new value. A write of the same value, by `Object.is`, is not a change.
   *
   * @param value - The new value.
   */
  set(value: T): void;
}

/**
 * A library of signals behind the port of the schedules (SCHED.ADAPTER). The library makes these promises:
 *
 * - A computed runs its code only in `get`, and only when a value that it read has changed.
 * - A computed that did not run again gives the same object again.
 * - The library sees each read of a signal in the code, also a read in a host value.
 */
export interface SignalLibrary {
  /**
   * This function makes a signal.
   *
   * @param value - The first value.
   * @returns The signal.
   */
  signal<T>(value: T): WritableSignal<T>;
  /**
   * This function makes a computed. A schedule makes one computed for each evaluation that it keeps.
   *
   * @param code - The code that gives the value.
   * @returns The computed.
   */
  computed<T>(code: () => T): ReadableSignal<T>;
  /**
   * This function runs code outside the computed or the effect that is active. Thus a demand of a schedule adds no read
   * to the code of the host around it.
   *
   * @param code - The code.
   * @returns The value of the code.
   */
  untracked<T>(code: () => T): T;
}

/** What a computed of the kernel library can read. */
interface Source {
  /** This function gives the version of the value: a changed value has a new version. */
  version(): number;
}

/**
 * This function makes the small library of the kernel (SCHED.ADAPTER). A signal has a version, and a computed keeps the
 * version of each value that it read. A computed compares the versions in the order of its reads, and it runs again at
 * the first change. A signal does not know its readers, thus a dropped computed leaves nothing behind.
 *
 * @returns The library. Two libraries share nothing.
 */
export function versionedSignals(): SignalLibrary {
  let active: Map<Source, number> | undefined;
  // The count of the writes of the library. With no write since its last check, a computed has nothing to compare.
  let writes = 0;

  const within = <T>(reads: Map<Source, number> | undefined, code: () => T): T => {
    const outer = active;
    active = reads;
    try {
      return code();
    } finally {
      active = outer;
    }
  };

  return {
    signal(first) {
      let value = first;
      let version = 0;
      const source: Source = { version: () => version };
      return {
        get() {
          if (active !== undefined && !active.has(source)) active.set(source, version);
          return value;
        },
        set(next) {
          if (Object.is(next, value)) return;
          value = next;
          version += 1;
          writes += 1;
        },
      };
    },
    computed<T>(code: () => T) {
      let held: { readonly value: T; readonly reads: ReadonlyMap<Source, number> } | undefined;
      let checked = -1;
      let version = 0;
      const same = (reads: ReadonlyMap<Source, number>): boolean => {
        for (const [source, seen] of reads) if (source.version() !== seen) return false;
        return true;
      };
      const refresh = (): T => {
        const kept = held;
        if (kept !== undefined && (checked === writes || within(undefined, () => same(kept.reads)))) {
          checked = writes;
          return kept.value;
        }
        const reads = new Map<Source, number>();
        held = undefined;
        const value = within(reads, code);
        held = { value, reads };
        checked = writes;
        version += 1;
        return value;
      };
      const source: Source = {
        version() {
          refresh();
          return version;
        },
      };
      return {
        get() {
          const value = refresh();
          if (active !== undefined && !active.has(source)) active.set(source, version);
          return value;
        },
      };
    },
    untracked: (code) => within(undefined, code),
  };
}
