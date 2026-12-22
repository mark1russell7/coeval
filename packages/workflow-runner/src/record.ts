/** The final status of a run. */
export type RunStatus = "succeeded" | "failed" | "refused" | "invalid" | "in-doubt" | "cancelled";

/** The final status of a step. */
export type StepStatus = "succeeded" | "skipped" | "failed" | "timed-out" | "refused" | "in-doubt" | "cancelled";

/** The codes of the refusals that the runner gives to a caller. `#RECURSION!`: the run is over the recursion limit of its workflow. */
export type RefusalCode = "#RECURSION!";

/** The event that started a run. `id` makes the run id: the same event gives the same run. */
export interface TriggerEvent {
  /** The kind of the trigger: `manual`, `schedule`, `event`, `feed` or `call`. */
  readonly kind: string;
  /** The id of the event, for example the id of a delivery or the time of a schedule boundary. */
  readonly id: string;
  /** The data of the event. A reference reads it as `event.data`. */
  readonly data?: unknown;
  /** For an event: the name of the event, for example `push`. A reference reads it as `event.event`. */
  readonly event?: string;
  /** For an event: its type, for example `opened`. A reference reads it as `event.type`. */
  readonly type?: string;
  /** For a feed: the workspace that the feed reads. */
  readonly from?: string;
  /** For a feed: the collection that the feed reads. */
  readonly collection?: string;
  /** For a call: the workspace of the caller. */
  readonly caller?: string;
  /**
   * For a call: the count of the runs above this run in the chain of calls. A start by a person, a schedule or a source has
   * the depth 0. The host gives the depth of the calling run plus 1.
   */
  readonly depth?: number;
  /**
   * The runs above this run, the oldest first: the trace of its origin. The host gives the field `origin` of the call or
   * of the write that caused this event. The runner refuses a run when its document is in the trace too many times.
   */
  readonly origin?: readonly RunOrigin[];
}

/** One run in the trace of the origin of a run: the run id, its workspace and its document. */
export interface RunOrigin {
  readonly run: string;
  readonly workspace: string;
  /** The id of the document: the field `document` of the start request, or the hash of the document. */
  readonly document: string;
}

/** The outcome of one effect, after the redaction of the host. */
export type Outcome = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: string; readonly why: string };

/** One entry of the record of a run. The record is append-only, and it is also the log of a resume. */
export type RunEntry =
  | {
      readonly type: "start";
      readonly run: string;
      readonly docHash: string;
      readonly doc: unknown;
      readonly owner: string;
      readonly workspace: unknown;
      readonly trigger: TriggerEvent;
      readonly inputs: unknown;
      readonly time: number;
      /** The id of the document in the store of the host, from the start request. */
      readonly document?: string;
      /**
       * The W3C `traceparent` of the first span of the run. A resume continues that trace. It holds random ids only. A start
       * with no trace has no field.
       */
      readonly traceparent?: string;
    }
  | { readonly type: "grant"; readonly at: string; readonly from: string; readonly access: "read" | "write"; readonly target: string; readonly ok: boolean; readonly why: string; readonly time: number }
  | { readonly type: "transition"; readonly machine: "workflow.run" | "workflow.step"; readonly instance: string; readonly from: string; readonly on: string; readonly to: string; readonly time: number; readonly due?: number }
  | { readonly type: "rows"; readonly job: string; readonly rows: readonly unknown[]; readonly time: number }
  | { readonly type: "effect-start"; readonly at: string; readonly key: string; readonly try: number; readonly procedure: string; readonly payload: unknown; readonly time: number; /** The number of the call in its try, from 2. The first call has no field. */ readonly call?: number }
  | {
      readonly type: "effect-end";
      readonly at: string;
      readonly outcome: Outcome;
      readonly time: number;
      /** `true` when the outcome comes from the `reconcile` port of the host, not from a call of this runner. */
      readonly reconciled?: boolean;
      /** `true` when the call did not happen and the runner calls again in the same try. The address of the next call ends with its number, for example `~2`. */
      readonly again?: boolean;
      /** The person or the system that gave the outcome to `settle`. */
      readonly by?: string;
    }
  | {
      /**
       * The run that a step called. The entry comes before the first entry of the called run. Thus a resume finds the
       * same run, also when the document of the called workflow changed.
       */
      readonly type: "child";
      /** The address of the effect that made the call. */
      readonly at: string;
      /** The idempotency key of the call: the same for each try. It is also the id of the trigger of the called run. */
      readonly key: string;
      /** The id of the called run. */
      readonly run: string;
      /** The mode of the step. With `call`, the step waits for the end of the run. With `start`, it does not wait. */
      readonly mode: "call" | "start";
      readonly time: number;
    }
  | { readonly type: "step-end"; readonly instance: string; readonly status: StepStatus; readonly value?: unknown; readonly time: number }
  | {
      /**
       * The end of one pass of a repeated step that succeeded (D254). A resume reads this entry and does not evaluate
       * `until` or `carry` again.
       */
      readonly type: "pass";
      /** The step instance of the loop, for example `build/poll`. The pass itself has the instance `build/poll#2`. */
      readonly instance: string;
      /** The number of the pass, from 1. */
      readonly pass: number;
      /** The value of the expression `until` after this pass. `true` ends the loop. */
      readonly until: boolean;
      /** The value of the expression `carry` after this pass, after the redaction. Only a repeat with `carry` has it. */
      readonly carry?: unknown;
      /** The wall time of the start of the next pass, in milliseconds. Only a repeat with `every` has it. */
      readonly due?: number;
      readonly time: number;
    }
  | { readonly type: "job-end"; readonly instance: string; readonly status: StepStatus; readonly outputs?: unknown; readonly time: number }
  | {
      readonly type: "end";
      readonly status: RunStatus;
      readonly why: string;
      /** The code of a refusal that a caller can read, for example `#RECURSION!`. A step that called the run gets this code. */
      readonly code?: RefusalCode;
      /** The outputs of the workflow, from its field `outputs`. Only a run that succeeded has them. */
      readonly outputs?: Readonly<Record<string, unknown>>;
      readonly time: number;
    }
  | {
      readonly type: "lease";
      readonly holder: string;
      /** The wall time at the end of the lease. A release is a lease entry with `until` equal to `time`: the lease ends at once. */
      readonly until: number;
      readonly time: number;
      /**
       * For a release: the wall time at the end of the wait. A recovery does not take the run before this time and one
       * more lease time. A resume takes it at once.
       */
      readonly due?: number;
      /**
       * For a release: the ids of the called runs that the run waits for. A recovery takes the run again after the end
       * of one of them, or after `due`.
       */
      readonly children?: readonly string[];
      /**
       * The random id of the runner instance that wrote the entry. Two live processes with one `holder` have two nonces.
       * An entry of an older runner has no nonce.
       */
      readonly nonce?: string;
    };

/** The answer of a store to an append that another writer took first. */
export class RecordConflict extends Error {
  /** The count of the entries that the store holds. */
  readonly length: number;

  /**
   * This constructor makes the error.
   *
   * @param run - The run id.
   * @param seq - The place that the writer asked for.
   * @param length - The count of the entries that the store holds.
   */
  constructor(run: string, seq: number, length: number) {
    super(`The record of the run ${run} has ${String(length)} entries, not ${String(seq)}. Another runner writes it.`);
    this.name = "RecordConflict";
    this.length = length;
  }
}

/**
 * The store of the records of the runs. An append gives the place of the entry. When the record has another length,
 * the store refuses with `RecordConflict`. Thus two runners cannot write one run (a fenced append).
 */
export interface RunStore {
  /** This function appends one entry at the place `seq`, or it refuses with `RecordConflict`. */
  readonly append: (run: string, seq: number, entry: RunEntry) => Promise<void> | void;
  /** This function gives the entries of a run in their order. A run with no record gives an empty list. */
  readonly read: (run: string) => Promise<readonly RunEntry[]> | readonly RunEntry[];
  /**
   * This function gives the ids of the open runs, as `isOpenRun` tells. An open run has no `end` entry, or `settle`
   * opened it again after its end. The recovery of a runner reads it.
   */
  readonly open?: () => Promise<readonly string[]> | readonly string[];
  /**
   * This function gives the runs of a workspace with a `start` entry at the wall time `since` or later, and with no end as `refused`.
   * The list is in the order of the appends of the `start` entries. The run budget reads it, so the count includes the runs of each runner and stays after a restart.
   * With no such function, each runner counts only its own runs since its start.
   * Each start gives the id of its document, so the share of a document covers each runner too.
   */
  readonly starts?: (owner: string, since: number) => Promise<readonly RunStart[]> | readonly RunStart[];
}

/** The start of a run, for the run budget: the run id and the wall time of its `start` entry. */
export interface RunStart {
  readonly run: string;
  readonly time: number;
  /** The id of the document of the run. The share of a document counts only the starts that have it. */
  readonly document?: string;
}

/** The answer of a resume of a run that another runner holds: its lease is live. */
export class RunHeld extends Error {
  /** The holder of the lease. */
  readonly holder: string;
  /** The wall time at the end of the lease, in milliseconds. */
  readonly until: number;

  /**
   * This constructor makes the error.
   *
   * @param run - The run id.
   * @param holder - The holder of the lease.
   * @param until - The wall time at the end of the lease.
   */
  constructor(run: string, holder: string, until: number) {
    super(`The runner ${holder} holds the run ${run} until ${new Date(until).toISOString()}.`);
    this.name = "RunHeld";
    this.holder = holder;
    this.until = until;
  }
}

/**
 * The answer of a run that moved: another runner took it, for example during a long wait. The run goes on there, thus it did not fail.
 * A `resume` of the run gives its end, or `RunHeld` while the other runner holds it.
 */
export class RunMoved extends RecordConflict {
  /** The run id. */
  readonly run: string;
  /** The holder of the last lease in the record. */
  readonly holder: string;
  /** The wall time at the end of that lease, in milliseconds. */
  readonly until: number;

  /**
   * This constructor makes the error.
   *
   * @param run - The run id.
   * @param seq - The count of the entries that this runner knows.
   * @param length - The count of the entries that the store holds.
   * @param holder - The holder of the last lease in the record.
   * @param until - The wall time at the end of that lease.
   */
  constructor(run: string, seq: number, length: number, holder: string, until: number) {
    super(run, seq, length);
    this.message = `The run ${run} moved to the runner ${holder}. It goes on there.`;
    this.name = "RunMoved";
    this.run = run;
    this.holder = holder;
    this.until = until;
  }
}

/**
 * The answer of a runner after its `close`. The runner starts no more work. A run also gives this answer after the release of its lease.
 * Its record is open then, and another runner can take it at once.
 */
export class RunnerClosed extends Error {
  /** This constructor makes the error. */
  constructor() {
    super("The runner closed. The record of each open run stays, and a runner that is open can resume it.");
    this.name = "RunnerClosed";
  }
}

/** The entry that ends a run. */
export type EndEntry = RunEntry & { readonly type: "end" };

/** This function tells if an entry opens a run again after its end: the answers settled each doubt of the run (D323). */
export function isReopen(entry: RunEntry): boolean {
  return entry.type === "transition" && entry.machine === "workflow.run" && entry.on === "settle";
}

/** This function gives the end of a run: its last `end` entry, or `undefined` for an open run. An `end` before a `settle` of the run is not its end. */
export function endOf(entries: readonly RunEntry[]): EndEntry | undefined {
  const last = entries.findLast((entry) => entry.type === "end" || isReopen(entry));
  return last?.type === "end" ? last : undefined;
}

/** This function tells if a record is the record of an open run. A store uses it for its function `open`. */
export function isOpenRun(entries: readonly RunEntry[]): boolean {
  return entries.length > 0 && endOf(entries) === undefined;
}

/** A store in memory, for tests and for a host with no durable store. Each entry is a copy as JSON. */
export function memoryStore(): RunStore & { readonly runs: () => readonly string[] } {
  const records = new Map<string, RunEntry[]>();
  return {
    append(run, seq, entry) {
      const list = records.get(run) ?? [];
      if (seq !== list.length) throw new RecordConflict(run, seq, list.length);
      list.push(JSON.parse(JSON.stringify(entry)) as RunEntry);
      records.set(run, list);
    },
    read: (run) => [...(records.get(run) ?? [])],
    open: () => [...records].filter(([, list]) => isOpenRun(list)).map(([run]) => run),
    starts: (owner, since) =>
      [...records.values()].flatMap((list) => {
        const first = list[0];
        const refused = list.some((entry) => entry.type === "end" && entry.status === "refused");
        return first?.type === "start" && first.owner === owner && first.time >= since && !refused ? [{ run: first.run, time: first.time, document: first.document ?? first.docHash }] : [];
      }),
    runs: () => [...records.keys()],
  };
}
