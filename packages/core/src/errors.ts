import type { Key } from "./doc.ts";

/** The codes that the kernel gives. */
export type KernelCode =
  | "#KIND?"
  | "#NOEVAL"
  | "#PART?"
  | "#NAME?"
  | "#REF!"
  | "#N/A"
  | "#CYCLE!"
  | "#STEP?"
  | "#VALUE!"
  | "#NUM!"
  | "#ARGS"
  | "#CAP!"
  | "#CALC!"
  | "#DEPTH!"
  | "#WORK!"
  | "#ABORT"
  | "#REPLAY!"
  | "#TYPE!";

/** The code of an error value. A language can add its own codes. Each code starts with `#`. */
export type ErrorCode = KernelCode | `#${string}`;

/**
 * An error value: a code and a reason. An evaluation gives an error value, and it does not throw.
 *
 * - `place`: the keys from the root document to the document that failed.
 * - `cause`: the error of the host that caused this error, for example the exception of an effect.
 */
export interface EvalError {
  readonly code: ErrorCode;
  readonly reason: string;
  readonly place?: readonly Key[];
  readonly cause?: unknown;
}

/** The result of an evaluation: a value, or an error value. A value can be any value of the host. */
export type Result<V = unknown> = { readonly ok: true; readonly value: V } | { readonly ok: false; readonly error: EvalError };

/** A result with an error value. */
export type Failed = { readonly ok: false; readonly error: EvalError };

/**
 * This function makes a result with a value.
 *
 * @param value - The value.
 * @returns The result.
 */
export function ok<V>(value: V): Result<V> {
  return { ok: true, value };
}

/**
 * This function makes a result with an error value.
 *
 * @param code - The code of the error.
 * @param reason - One sentence that tells the cause.
 * @param more - The place and the cause of the error, when they are known.
 * @returns The result.
 */
export function fail(code: ErrorCode, reason: string, more: { readonly place?: readonly Key[]; readonly cause?: unknown } = {}): Failed {
  return {
    ok: false,
    error: { code, reason, ...(more.place === undefined ? {} : { place: more.place }), ...(more.cause === undefined ? {} : { cause: more.cause }) },
  };
}

/**
 * This function gives a failed result its place, when it has none. A result with a value, or an error with a
 * place, stays the same object.
 *
 * @param result - The result.
 * @param place - The keys from the root document to the document that failed.
 * @returns The result with a place.
 */
export function placed<V>(result: Result<V>, place: readonly Key[]): Result<V> {
  if (result.ok || result.error.place !== undefined) return result;
  return { ok: false, error: { ...result.error, place } };
}

/**
 * The most work of one evaluation for a machine without its own `maxWork` (WORK.LIMIT, D134). One application of a
 * closure is one point. A pass of types has the same limit, and one step of a walk of types is one point (TYPE.WORK, D207).
 */
export const WORK_LIMIT = 200000;

/**
 * This function gives the error of the limit of work. Each tier gives this error (WORK.AGREES), and a pass of types
 * gives it too (TYPE.WORK).
 *
 * @param limit - The limit of the machine.
 * @param what - The work that the limit stops. The default is one evaluation.
 * @returns The error.
 */
export function workFailure(limit: number, what = "one evaluation"): EvalError {
  return fail("#WORK!", `The work of ${what} is more than ${limit} points. The field maxWork of the machine sets the limit.`).error;
}

/**
 * The brand of a `Failure`. It is a global symbol, thus a copy of the kernel knows the failures of each other copy
 * (FAILURE.SYMBOL, D208).
 */
const FAILURE: unique symbol = /* @__PURE__ */ Symbol.for("coeval.failure") as never;

/**
 * An exception that carries an error value through code of the host. A closure of a formula throws it when the
 * host calls the closure and the closure fails. The kernel catches it and gives its error value again.
 */
export class Failure extends Error {
  readonly error: EvalError;

  /**
   * This constructor makes the exception.
   *
   * @param error - The error value that the exception carries.
   */
  constructor(error: EvalError) {
    super(`${error.code} ${error.reason}`);
    this.name = "Failure";
    this.error = error;
    Object.defineProperty(this, FAILURE, { value: true });
  }
}

/**
 * This function tells if an exception is a `Failure` of this copy or of another copy of the kernel (FAILURE.SYMBOL).
 * A copy of the kernel has its own class, thus `instanceof` finds only the failures of its own copy.
 *
 * @param error - The exception.
 * @returns `true` for a `Failure`.
 */
export function isFailure(error: unknown): error is Failure {
  if (error instanceof Failure) return true;
  try {
    return typeof error === "object" && error !== null && (error as { readonly [FAILURE]?: unknown })[FAILURE] === true;
  } catch {
    // A proxy can throw at the read of the brand. Such a value is not a failure.
    return false;
  }
}

/**
 * This function tells if an exception is the overflow of the stack of the host. V8 and JavaScriptCore throw a
 * `RangeError` whose message has "call stack". SpiderMonkey throws an `InternalError` with "too much recursion"
 * (VALUE.DEPTH-HOSTS). A host has no global `InternalError` in another engine, thus the test reads the name.
 *
 * @param error - The exception.
 * @returns `true` for a stack overflow.
 */
export function isStackOverflow(error: unknown): boolean {
  try {
    // A regular expression that compiles near the limit of the stack throws a SyntaxError with the same message.
    // Thus the test reads the message with includes, and it accepts a SyntaxError.
    if (error instanceof RangeError || error instanceof SyntaxError) return error.message.includes("call stack");
    return error instanceof Error && error.name === "InternalError" && error.message.includes("too much recursion");
  } catch {
    // Near the limit of the stack, the test itself can overflow.
    return true;
  }
}

/** The count of the stack overflows that the kernel caught. */
interface Tally {
  count: number;
}

/** The key of the shared count on the global object. Each copy of the kernel uses the same count (D208). */
const OVERFLOWS: unique symbol = /* @__PURE__ */ Symbol.for("coeval.overflows") as never;

/** The count of this copy of the kernel. It is the shared count after the first use. */
let tally: Tally | undefined;

/** This function gives the count that each copy of the kernel shares. A frozen global object gives a count for this copy only. */
function shared(): Tally {
  if (tally !== undefined) return tally;
  const host = globalThis as { [OVERFLOWS]?: Tally };
  let found = host[OVERFLOWS];
  if (found === undefined) {
    found = { count: 0 };
    try {
      Object.defineProperty(host, OVERFLOWS, { value: found });
    } catch {
      // A frozen global object refuses the new field. Then this copy keeps its own count.
    }
  }
  tally = found;
  return found;
}

/**
 * This function counts one stack overflow that the kernel caught. Each catch of the kernel that changes an overflow
 * into a value calls it (D139, D208).
 */
export function countOverflow(): void {
  shared().count += 1;
}

/**
 * This function gives the count of the stack overflows that the kernel caught. A cache compares two counts. Thus it
 * finds an overflow also when a document catches the error (SCHED.DEEP-CYCLE, DURABLE.OVERFLOW).
 *
 * @returns The count since the start of the process, for each copy of the kernel.
 */
export function overflowCount(): number {
  return shared().count;
}

/**
 * This function changes an exception into an error value. A `Failure` gives its error value. A stack overflow
 * gives `#DEPTH!`. Each other exception gives `#CALC!`, with the exception as the cause.
 *
 * @param error - The exception.
 * @param who - A short text that names the code that threw, for example `the evaluator math.add`.
 * @returns The failed result.
 */
export function thrown(error: unknown, who: string): Failed {
  if (isFailure(error)) return { ok: false, error: error.error };
  if (isStackOverflow(error)) {
    countOverflow();
    return fail("#DEPTH!", `The nesting of ${who} is too deep for the stack of the host.`, { cause: error });
  }
  return fail("#CALC!", `${upper(who)} threw: ${describe(error)}`, { cause: error });
}

/**
 * This function changes an exception of the host in an effect into an error value. Each engine uses it
 * (RUN.OUTCOME, D208). A `Failure` and a stack overflow give what `thrown` gives. Each other exception gives `#CALC!`.
 *
 * @param kind - The kind of the effect, for example `http.get`.
 * @param place - The keys from the root document to the document of the effect.
 * @param error - The exception.
 * @returns The failed result, with the place.
 */
export function effectFailed(kind: string, place: readonly Key[], error: unknown): Failed {
  if (isFailure(error) || isStackOverflow(error)) {
    const failed = thrown(error, `the effect ${kind} of the host`);
    return failed.error.place === undefined ? { ok: false, error: { ...failed.error, place } } : failed;
  }
  return fail("#CALC!", `The host failed the effect ${kind}: ${describe(error)}`, { place, cause: error });
}

function upper(text: string): string {
  return text.length === 0 ? text : `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
}

/**
 * This function gives a short text for an exception or any value. It does not throw.
 *
 * @param value - The value.
 * @returns The text.
 */
export function describe(value: unknown): string {
  try {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    return String(value);
  } catch {
    return "(a value without a text)";
  }
}
