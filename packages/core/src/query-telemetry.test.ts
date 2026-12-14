// The span of an evaluation of query/1: one for each evaluation, with counts, and with no name and no value of the tables.
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { filters } from "./query-filters.test-support.ts";
import { evaluateQuery, QUERY_ATTRIBUTES, QUERY_FORMAT, QUERY_SPAN, type FilterLanguage, type QueryLimits, type QueryTableData } from "./query.ts";

const TABLES = new Map<string, QueryTableData>([
  ["secret-orders", { fields: [{ name: "secretPart", type: "text" }], rows: ["secret bolt", "secret nut", "secret bolt"].map((secretPart, i) => ({ id: `secret-${i}`, values: { secretPart } })) }],
  ["secret-parts", { fields: [{ name: "secretName", type: "text" }], rows: [{ id: "secret-p", values: { secretName: "secret bolt" } }] }],
]);
const JOIN = { joins: [{ table: "secret-parts", on: [{ left: "secret-orders.secretPart", right: "secret-parts.secretName" }] }] };

const capture = captureTelemetry();
let unregister: () => void;
beforeAll(() => {
  unregister = capture.register();
});
beforeEach(() => capture.reset());
afterAll(async () => {
  unregister();
  await capture.shutdown();
});

const evaluate = (parts: Record<string, unknown>, limits?: QueryLimits, language: FilterLanguage = filters) => evaluateQuery({ format: QUERY_FORMAT, from: { table: "secret-orders" }, ...parts }, TABLES, language, limits);

/** This function gives the attributes of the span of an evaluation. */
const facts = (outcome: string, tables: number, rowsRead: number, rows: number) => ({ [QUERY_ATTRIBUTES.outcome]: outcome, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.rowsRead]: rowsRead, [QUERY_ATTRIBUTES.rows]: rows });

describe("the span of an evaluation", () => {
  it.each<[string, Record<string, unknown>, QueryLimits | undefined, ReturnType<typeof facts>]>([
    ["a query of one table", {}, undefined, facts("done", 1, 3, 3)],
    ["a query with a join and a limit", { ...JOIN, limit: 1 }, undefined, facts("done", 2, 4, 1)],
    ["a join of a table with itself, which reads it two times", { joins: [{ table: "secret-orders", as: "b", on: [{ left: "secret-orders._id", right: "b._id" }] }] }, undefined, facts("done", 1, 6, 3)],
    ["a bad document", { where: { secretColumn: "secret value" } }, undefined, facts("problems", 0, 0, 0)],
    ["a query over the limit on rows", {}, { rows: 2 }, facts("stopped", 1, 0, 0)],
    ["a query over the limit on time", JOIN, { expired: () => true }, facts("stopped", 2, 0, 0)],
  ])("[QUERY.SPAN] has the outcome and the counts for %s", async (_kind, parts, limits, attributes) => {
    evaluate(parts, limits);
    const spans = await capture.spans();
    expect(spans.map((span) => ({ name: span.name, attributes: span.attributes, status: span.status.code }))).toEqual([{ name: QUERY_SPAN, attributes, status: SpanStatusCode.UNSET }]);
    expect(JSON.stringify([spans[0]!.name, spans[0]!.attributes, spans[0]!.events, spans[0]!.status])).not.toContain("secret");
  });

  it("[QUERY.SPAN] has an error status for a thrown error, and not its message", async () => {
    const broken: FilterLanguage = {
      ...filters,
      compileSelector: () => {
        throw new RangeError("secret value");
      },
    };
    expect(() => evaluate({ where: {} }, undefined, broken)).toThrow("secret value");
    const [span, ...more] = await capture.spans();
    expect(more).toEqual([]);
    expect(span).toMatchObject({ attributes: { [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: "RangeError" }, status: { code: SpanStatusCode.ERROR }, events: [] });
    expect(JSON.stringify([span!.attributes, span!.status])).not.toContain("secret");
  });

  it("[QUERY.SPAN] gives the same result with no provider", () => {
    const traced = evaluate(JOIN);
    trace.disable();
    try {
      expect(evaluate(JOIN)).toEqual(traced);
    } finally {
      unregister();
      unregister = capture.register();
    }
  });
});
