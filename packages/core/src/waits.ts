/*
 * The two readings that each tier of the kernel shares: which answer of a host waits, and how many parts of `all` run at
 * the same time (RUN.THENABLE, RUN.LIMIT). The plan, the reference, the stepper, the recorder and `conform` use them.
 */

/**
 * This function tells if an answer of the host waits (RUN.THENABLE). A promise of another realm and the thenable of a
 * library wait too, thus the test reads the function `then` and not the class. It does not start a lazy thenable.
 *
 * @param value - The answer of the host.
 * @returns `true` when the value has a function `then`.
 */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return ((typeof value === "object" && value !== null) || typeof value === "function") && typeof (value as { readonly then?: unknown }).then === "function";
}

/**
 * This function handles the rejection of a promise that no code reads. A thenable that is not a promise stays as it is,
 * because a call of its `then` can start its work.
 *
 * @param value - The promise or the thenable.
 */
export function unread(value: PromiseLike<unknown>): void {
  if (Object.prototype.toString.call(value) === "[object Promise]") void Promise.resolve(value).catch(() => undefined);
}

/**
 * This function gives the most parts of `all` that run at the same time (RUN.LIMIT). A limit that is not a finite number
 * of 1 or more gives the default: each part. A fraction rounds down.
 *
 * @param concurrency - The limit that the runner gives.
 * @param count - The number of the parts.
 * @returns A whole number of 1 or more.
 */
export function limitOf(concurrency: number | undefined, count: number): number {
  return typeof concurrency === "number" && Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : Math.max(1, count);
}
