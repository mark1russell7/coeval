/**
 * The telemetry of the entry `/query`: one span for each evaluation, each change of an incremental plan, and each compile to SQL for SQLite.
 * Each change between names and ids (query-names.ts) has one span and one point of a histogram, and a log record for a thrown error.
 *
 * - The tracer comes from the global provider of `@opentelemetry/api`. A host starts the provider, for example with `@mark1russell7/otel-ts`.
 *   With no provider, the span does nothing. This module registers nothing.
 * - The span is a child of the active span of the host, for example the span of a procedure call.
 * - The span has the outcome and three counts. A recursive query, a query with `unwind` and a query with `windows` have one more count for that part. It has no name of a table or a column, no value and no message of an error.
 *   Thus the data of a person stays out of the traces. The points and the log records keep the same rule.
 */

import { context, logs, metrics, SeverityNumber, SpanStatusCode, trace, type Attributes, type Histogram, type MeterProvider, type Span } from "@opentelemetry/api";

/** The name of the tracer, the meter and the logger of the entry. */
const SCOPE = "@mark1russell7/coeval";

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
  span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: error instanceof Error ? error.name : "_OTHER" });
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

/** The histogram of each meter provider. A host or a test can replace the global provider. */
const histograms = /* @__PURE__ */ new WeakMap<MeterProvider, Histogram>();

/** This function gives the histogram of the durations from the global meter provider. */
function namesDuration(): Histogram {
  const provider = metrics.getMeterProvider();
  let histogram = histograms.get(provider);
  if (histogram === undefined) {
    histogram = provider.getMeter(SCOPE).createHistogram(QUERY_NAMES_DURATION, {
      unit: "s",
      description: "The duration of each operation between the names and the ids of a query. The points with error.type give the errors.",
      advice: { explicitBucketBoundaries: [0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1] },
    });
    histograms.set(provider, histogram);
  }
  return histogram;
}

/** This function gives the time in milliseconds from the clock of the host. */
const now = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

/** The facts of an operation between names and ids. An operation with problems has the count 0 for each. */
interface NamesFacts {
  readonly outcome: "done" | "problems";
  readonly tables: number;
  readonly steps: number;
}

/**
 * This function observes one operation between names and ids: a span, a point of the histogram, and a log record for a thrown error.
 * The point and the record have the context of the span, so each one has its trace. The error goes to the caller.
 */
export function observeNames<T>(operation: QueryNameOperation, run: () => T, factsOf: (value: T) => NamesFacts): T {
  const started = now();
  const span = trace.getTracer(SCOPE).startSpan(`coeval.query.${operation}`);
  const active = trace.setSpan(context.active(), span);
  let point: Attributes = { [QUERY_ATTRIBUTES.operation]: operation };
  try {
    // The span of an operation in the run, for example the expand of a check, is a child of this span.
    const value = context.with(active, run);
    const { outcome, tables, steps } = factsOf(value);
    point = { ...point, [QUERY_ATTRIBUTES.outcome]: outcome };
    span.setAttributes({ ...point, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.steps]: steps });
    return value;
  } catch (error) {
    const type = error instanceof Error ? error.name : "_OTHER";
    point = { ...point, [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: type };
    span.setAttributes(point);
    span.setStatus({ code: SpanStatusCode.ERROR });
    logs.getLogger(SCOPE).emit({ eventName: QUERY_NAMES_FAILURE_EVENT, severityNumber: SeverityNumber.ERROR, severityText: "ERROR", body: `The operation ${operation} of a query failed: ${type}`, attributes: point, context: active });
    throw error;
  } finally {
    span.end();
    namesDuration().record((now() - started) / 1000, point, active);
  }
}
