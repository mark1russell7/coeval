/**
 * The telemetry of the entry `/query`: one span for each evaluation, each change of an incremental plan, and each compile to SQL for SQLite.
 * Each change between names and ids (query-names.ts) has one span and one point of a histogram, and a log record for a thrown error.
 * Each start and each change of a live query (query-live.ts) has the same three.
 *
 * - The tracer comes from the global provider of `@opentelemetry/api`. A host starts the provider, for example with `@mark1russell7/otel-ts`.
 *   With no provider, the span does nothing. This module registers nothing.
 * - The span is a child of the active span of the host, for example the span of a procedure call.
 * - The span has the outcome and three counts. A recursive query, a query with `unwind` and a query with `windows` have one more count for that part. It has no name of a table or a column, no value and no message of an error.
 *   Thus the data of a person stays out of the traces. The points and the log records keep the same rule.
 */

import { context, logs, metrics, SeverityNumber, SpanStatusCode, trace, type Attributes, type Histogram, type MeterProvider, type Span } from "@opentelemetry/api";
import { SCOPE, errorType, now } from "./telemetry.ts";

/** The name of the span of one evaluation. */
export const QUERY_SPAN = "coeval.query.evaluate";

/** The names of the attributes of the span. */
export const QUERY_ATTRIBUTES = {
  /** The outcome, a `QueryOutcome`. */
  outcome: "coeval.query.outcome",
  /** The count of the different tables that the query names. A bad document has 0. */
  tables: "coeval.query.tables",
  /** The count of the rows that the query read from its tables. */
  rowsRead: "coeval.query.rows_read",
  /** The count of the rows of the result. */
  rows: "coeval.query.rows",
  /** The count of the steps of the recursive parts that gave new rows. Only a query with a recursive part has it. */
  recursiveSteps: "coeval.query.recursive_steps",
  /** The count of the rows that `unwind` gave. Only a query that made such rows has it. */
  rowsUnwound: "coeval.query.rows_unwound",
  /** The count of the windows that the query evaluated. Only a query that evaluated a window has it. */
  windows: "coeval.query.windows",
  /** The count of the joined rows that a change of an incremental plan added, replaced or removed. */
  rowsJoined: "coeval.query.rows_joined",
  /** The count of the groups that a change of an incremental plan computed again. */
  groups: "coeval.query.groups",
  /** This value is true when an incremental plan read all the rows of its tables: at its start, and after a stop. */
  full: "coeval.query.full",
  /** The operation between names and ids, a `QueryNameOperation`. */
  operation: "coeval.query.operation",
  /** The count of the steps along links of a document. */
  steps: "coeval.query.steps",
  /** How a live query got its result, a `LiveMode`. */
  mode: "coeval.query.mode",
  /** The count of the shown rows that a change of a live query removed or inserted. */
  rowsChanged: "coeval.query.rows_changed",
  /** The count of the parameters of the SQL text of a compile. */
  parameters: "coeval.query.parameters",
  /** The database of a compile, as in the semantic conventions of OpenTelemetry. Its value is `sqlite`. */
  system: "db.system.name",
  /** The class of a thrown error, as in the semantic conventions of OpenTelemetry. */
  error: "error.type",
} as const;

/** The name of the span of one change of an incremental plan. */
export const QUERY_APPLY_SPAN = "coeval.query.apply";

/** The name of the span of one compile to SQL for SQLite. */
export const QUERY_COMPILE_SPAN = "coeval.query.compile";

/**
 * The operations between names and ids. The name of the span of each one is `coeval.query.<operation>`.
 * `check_cypher` reads a Cypher text and checks its names against a catalog.
 */
export type QueryNameOperation = "bind" | "name" | "expand" | "bind_program" | "name_program" | "check_cypher";

/** The name of the histogram of the durations of the operations between names and ids, in seconds. The count of its points gives the rate. */
export const QUERY_NAMES_DURATION = "coeval.query.names.duration";

/** The event name of the log record of an operation between names and ids that threw. */
export const QUERY_NAMES_FAILURE_EVENT = "coeval.query.names.failure";

/**
 * The outcome of an evaluation.
 * - `done`: the query has a result.
 * - `problems`: the document has problems, and the query read no row.
 * - `stopped`: the limit on rows, on time or on the steps of a recursive part stopped the query.
 * - `error`: the code threw. Only this outcome gives the span an error status.
 */
export type QueryOutcome = "done" | "problems" | "stopped" | "error";

/** The facts of an evaluation that came to its end. */
interface EvaluationFacts {
  readonly outcome: Exclude<QueryOutcome, "error">;
  readonly tables: number;
  readonly rowsRead: number;
  readonly rows: number;
  readonly recursiveSteps?: number | undefined;
  readonly rowsUnwound?: number;
  readonly windows?: number;
}

/** This function ends the span of an operation that threw. The span has the class of the error, and not its message. */
function failed(span: Span, error: unknown): void {
  span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: errorType(error) });
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.end();
}

/** The open span of one evaluation. One of the two functions ends it. */
interface EvaluationSpan {
  readonly end: (facts: EvaluationFacts) => void;
  readonly fail: (error: unknown) => void;
}

/** This function starts the span of one evaluation. */
export function evaluationSpan(): EvaluationSpan {
  const span = trace.getTracer(SCOPE).startSpan(QUERY_SPAN);
  return {
    end: ({ outcome, tables, rowsRead, rows, recursiveSteps, rowsUnwound = 0, windows = 0 }) => {
      span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: outcome, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.rowsRead]: rowsRead, [QUERY_ATTRIBUTES.rows]: rows });
      if (recursiveSteps !== undefined) span.setAttribute(QUERY_ATTRIBUTES.recursiveSteps, recursiveSteps);
      if (rowsUnwound > 0) span.setAttribute(QUERY_ATTRIBUTES.rowsUnwound, rowsUnwound);
      if (windows > 0) span.setAttribute(QUERY_ATTRIBUTES.windows, windows);
      span.end();
    },
    fail: (error) => failed(span, error),
  };
}

/** The facts of a change of an incremental plan that came to its end. */
interface ApplyFacts {
  readonly outcome: "done" | "stopped";
  readonly tables: number;
  readonly rowsRead: number;
  readonly rows: number;
  readonly rowsJoined: number;
  readonly groups: number;
  readonly full: boolean;
}

/** The open span of one change of an incremental plan. One of the two functions ends it. */
interface ApplySpan {
  readonly end: (facts: ApplyFacts) => void;
  readonly fail: (error: unknown) => void;
}

/** This function starts the span of one change of an incremental plan. The span has counts only, as the span of an evaluation. */
export function applySpan(): ApplySpan {
  const span = trace.getTracer(SCOPE).startSpan(QUERY_APPLY_SPAN);
  return {
    end: (facts) => {
      for (const [name, value] of Object.entries(facts)) span.setAttribute(QUERY_ATTRIBUTES[name as keyof ApplyFacts], value);
      span.end();
    },
    fail: (error) => failed(span, error),
  };
}

/** The facts of a compile that came to its end. A compile with problems has no parameters. */
interface CompileFacts {
  readonly outcome: "done" | "problems";
  readonly tables: number;
  readonly parameters: number;
}

/** The open span of one compile. One of the two functions ends it. */
interface CompileSpan {
  readonly end: (facts: CompileFacts) => void;
  readonly fail: (error: unknown) => void;
}

/** This function starts the span of one compile to SQL for SQLite. The span has counts only, as the span of an evaluation. */
export function compileSpan(): CompileSpan {
  const span = trace.getTracer(SCOPE).startSpan(QUERY_COMPILE_SPAN, { attributes: { [QUERY_ATTRIBUTES.system]: "sqlite" } });
  return {
    end: ({ outcome, tables, parameters }) => {
      span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: outcome, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.parameters]: parameters });
      span.end();
    },
    fail: (error) => failed(span, error),
  };
}

/** The histograms of each meter provider, by their name. A host or a test can replace the global provider. */
const histograms = /* @__PURE__ */ new WeakMap<MeterProvider, Map<string, Histogram>>();

/** This function gives the histogram of some durations from the global meter provider. */
function durations(name: string, description: string): Histogram {
  const provider = metrics.getMeterProvider();
  const own = histograms.get(provider) ?? new Map<string, Histogram>();
  histograms.set(provider, own);
  let histogram = own.get(name);
  if (histogram === undefined) {
    histogram = provider.getMeter(SCOPE).createHistogram(name, {
      unit: "s",
      description: `${description} The points with error.type give the errors.`,
      advice: { explicitBucketBoundaries: [0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1] },
    });
    own.set(name, histogram);
  }
  return histogram;
}

/** The facts of an operation between names and ids. An operation with problems has the count 0 for each. */
interface NamesFacts {
  readonly outcome: "done" | "problems";
  readonly tables: number;
  readonly steps: number;
}

/** What one observed operation is: its span, its histogram and its log record. */
interface Observed {
  readonly span: string;
  readonly duration: readonly [name: string, description: string];
  readonly failure: string;
  /** The words of the operation in the log record. */
  readonly words: string;
  /** The attributes that the span, the point and the log record have from the start. */
  readonly point: Attributes;
}

/**
 * This function observes one operation: a span, a point of the histogram, and a log record for a thrown error.
 * The point and the record have the context of the span, so each one has its trace. The error goes to the caller.
 * `factsOf` gives the attributes of the point and the span, and those of the span only.
 */
function observe<T>(one: Observed, run: () => T, factsOf: (value: T) => { readonly point: Attributes; readonly span: Attributes }): T {
  const started = now();
  const span = trace.getTracer(SCOPE).startSpan(one.span);
  const active = trace.setSpan(context.active(), span);
  let point = one.point;
  try {
    // The span of an operation in the run, for example the expand of a check, is a child of this span.
    const value = context.with(active, run);
    const facts = factsOf(value);
    point = { ...point, ...facts.point };
    span.setAttributes({ ...point, ...facts.span });
    return value;
  } catch (error) {
    const type = errorType(error);
    point = { ...point, [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: type };
    span.setAttributes(point);
    span.setStatus({ code: SpanStatusCode.ERROR });
    logs.getLogger(SCOPE).emit({ eventName: one.failure, severityNumber: SeverityNumber.ERROR, severityText: "ERROR", body: `${one.words} failed: ${type}`, attributes: point, context: active });
    throw error;
  } finally {
    span.end();
    durations(...one.duration).record((now() - started) / 1000, point, active);
  }
}

/** This function observes one operation between names and ids. */
export function observeNames<T>(operation: QueryNameOperation, run: () => T, factsOf: (value: T) => NamesFacts): T {
  const observed: Observed = {
    span: `coeval.query.${operation}`,
    duration: [QUERY_NAMES_DURATION, "The duration of each operation between the names and the ids of a query."],
    failure: QUERY_NAMES_FAILURE_EVENT,
    words: `The operation ${operation} of a query`,
    point: { [QUERY_ATTRIBUTES.operation]: operation },
  };
  return observe(observed, run, (value) => {
    const { outcome, tables, steps } = factsOf(value);
    return { point: { [QUERY_ATTRIBUTES.outcome]: outcome }, span: { [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.steps]: steps } };
  });
}

/** The name of the span of each reading of a plan of SQLite. The attribute `mode` is `whole` when a step reads each row of a table, and else `index`. */
export const QUERY_EXPLAIN_SPAN = "coeval.query.explain";

/** The name of the histogram of the durations of the readings of a plan, in seconds. The points with the mode `whole` give the rate of the slow plans. */
export const QUERY_EXPLAIN_DURATION = "coeval.query.explain.duration";

/** The event name of the log record of a reading of a plan that threw. */
export const QUERY_EXPLAIN_FAILURE_EVENT = "coeval.query.explain.failure";

/** This function observes one reading of a plan of SQLite. */
export function observeExplain<T extends { readonly steps: readonly unknown[]; readonly whole: readonly unknown[] }>(run: () => T): T {
  const observed: Observed = {
    span: QUERY_EXPLAIN_SPAN,
    duration: [QUERY_EXPLAIN_DURATION, "The duration of each reading of a plan of SQLite."],
    failure: QUERY_EXPLAIN_FAILURE_EVENT,
    words: "The reading of a plan of SQLite",
    point: { [QUERY_ATTRIBUTES.system]: "sqlite" },
  };
  return observe(observed, run, ({ steps, whole }) => ({
    point: { [QUERY_ATTRIBUTES.outcome]: "done", [QUERY_ATTRIBUTES.mode]: whole.length > 0 ? "whole" : "index" },
    span: { [QUERY_ATTRIBUTES.steps]: steps.length, [QUERY_ATTRIBUTES.tables]: whole.length },
  }));
}

/** The name of the span of the start of a live query and of each of its changes. The attribute `operation` is `start` or `change`. */
export const QUERY_LIVE_SPAN = "coeval.query.live";

/** The name of the histogram of the durations of the starts and changes of the live queries, in seconds. The count of its points gives the rate. */
export const QUERY_LIVE_DURATION = "coeval.query.live.duration";

/** The event name of the log record of a start or a change of a live query that threw. */
export const QUERY_LIVE_FAILURE_EVENT = "coeval.query.live.failure";

/** The counts of one change of a live query. */
export interface LiveFacts {
  readonly tables: number;
  readonly rowsRead: number;
  readonly rows: number;
}

/** The parts of the result of a change that the telemetry reads. */
type ObservedChange = { readonly ok: true; readonly mode: string; readonly removed: readonly unknown[]; readonly inserted: readonly unknown[] } | { readonly ok: false; readonly mode: string };

/** This function observes the start or one change of a live query, and gives its change. */
export function observeLive<C extends ObservedChange>(operation: "start" | "change", run: () => LiveFacts & { readonly change: C }): C {
  const observed: Observed = {
    span: QUERY_LIVE_SPAN,
    duration: [QUERY_LIVE_DURATION, "The duration of each start and each change of a live query."],
    failure: QUERY_LIVE_FAILURE_EVENT,
    words: `The ${operation} of a live query`,
    point: { [QUERY_ATTRIBUTES.operation]: operation },
  };
  return observe(observed, run, ({ change, tables, rowsRead, rows }) => ({
    point: { [QUERY_ATTRIBUTES.outcome]: change.ok ? "done" : "stopped", [QUERY_ATTRIBUTES.mode]: change.mode },
    span: { [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.rowsRead]: rowsRead, [QUERY_ATTRIBUTES.rows]: rows, [QUERY_ATTRIBUTES.rowsChanged]: change.ok ? change.removed.length + change.inserted.length : 0 },
  })).change;
}
