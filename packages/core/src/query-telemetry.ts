/**
 * The telemetry of the entry `/query`: one span for each evaluation, and one span for each compile to SQL for SQLite.
 *
 * - The tracer comes from the global provider of `@opentelemetry/api`. A host starts the provider, for example with `@mark1russell7/otel-ts`.
 *   With no provider, the span does nothing. This module registers nothing.
 * - The span is a child of the active span of the host, for example the span of a procedure call.
 * - The span has the outcome and three counts. It has no name of a table or a column, no value and no message of an error.
 *   Thus the data of a person stays out of the traces.
 */

import { SpanStatusCode, trace } from "@opentelemetry/api";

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
  /** The count of the parameters of the SQL text of a compile. */
  parameters: "coeval.query.parameters",
  /** The database of a compile, as in the semantic conventions of OpenTelemetry. Its value is `sqlite`. */
  system: "db.system.name",
  /** The class of a thrown error, as in the semantic conventions of OpenTelemetry. */
  error: "error.type",
} as const;

/** The name of the span of one compile to SQL for SQLite. */
export const QUERY_COMPILE_SPAN = "coeval.query.compile";

/**
 * The outcome of an evaluation.
 * - `done`: the query has a result.
 * - `problems`: the document has problems, and the query read no row.
 * - `stopped`: the limit on rows or on time stopped the query.
 * - `error`: the code threw. Only this outcome gives the span an error status.
 */
export type QueryOutcome = "done" | "problems" | "stopped" | "error";

/** The facts of an evaluation that came to its end. */
interface EvaluationFacts {
  readonly outcome: Exclude<QueryOutcome, "error">;
  readonly tables: number;
  readonly rowsRead: number;
  readonly rows: number;
}

/** The open span of one evaluation. One of the two functions ends it. */
interface EvaluationSpan {
  readonly end: (facts: EvaluationFacts) => void;
  readonly fail: (error: unknown) => void;
}

/** This function starts the span of one evaluation. */
export function evaluationSpan(): EvaluationSpan {
  const span = trace.getTracer("@mark1russell7/coeval").startSpan(QUERY_SPAN);
  return {
    end: ({ outcome, tables, rowsRead, rows }) => {
      span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: outcome, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.rowsRead]: rowsRead, [QUERY_ATTRIBUTES.rows]: rows });
      span.end();
    },
    fail: (error) => {
      span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: error instanceof Error ? error.name : "_OTHER" });
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    },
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
  const span = trace.getTracer("@mark1russell7/coeval").startSpan(QUERY_COMPILE_SPAN, { attributes: { [QUERY_ATTRIBUTES.system]: "sqlite" } });
  return {
    end: ({ outcome, tables, parameters }) => {
      span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: outcome, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.parameters]: parameters });
      span.end();
    },
    fail: (error) => {
      span.setAttributes({ [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: error instanceof Error ? error.name : "_OTHER" });
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    },
  };
}
