/**
 * The telemetry of the evaluator of `query/1`: one span for each evaluation.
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
  /** The class of a thrown error, as in the semantic conventions of OpenTelemetry. */
  error: "error.type",
} as const;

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
