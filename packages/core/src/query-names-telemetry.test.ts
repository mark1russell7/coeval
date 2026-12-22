// The telemetry of the changes between names and ids: a span, a point of a histogram, and a log record for a thrown error.
import { context, ROOT_CONTEXT, SeverityNumber, SpanStatusCode, trace, type Context, type ContextManager } from "@opentelemetry/api";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindProgram, bindQuery, checkCypher, expandQuery, nameProgram, nameQuery, QUERY_ATTRIBUTES, QUERY_NAMES_DURATION, QUERY_NAMES_FAILURE_EVENT, type QueryCatalog } from "./query.ts";

const PEOPLE = "tbl-secret0001";
const BEDS = "tbl-secret0002";
const NAME = "col-secret0001";
const CATALOG: QueryCatalog = {
  tables: [{ id: PEOPLE, name: "secret-people" }, { id: BEDS, name: "secret-beds" }],
  columns: [{ id: NAME, table: PEOPLE, name: "secretName", type: "text" }, { id: "col-secret0002", table: BEDS, name: "secretOwner", type: "ref", link: "lnk-secret0001", side: "left" }],
  links: [{ id: "lnk-secret0001", cardinality: "one-to-many", left: { table: PEOPLE, name: "secret beds" }, right: { table: BEDS } }],
};
const QUERY = { format: "query/1", from: { table: "secret-people", as: "p" }, joins: [{ of: "p", via: "secret beds", as: "b" }], where: { "p.secretName": "secret value" } };
const STORED = { format: "query/1", bound: true, from: { table: PEOPLE, as: "p" }, joins: [{ of: "p", via: "lnk-secret0001", to: "right", as: "b" }] };

/** A context manager for synchronous code only. The operations have no asynchronous part. */
class SyncContext implements ContextManager {
  private now: Context = ROOT_CONTEXT;
  active(): Context {
    return this.now;
  }
  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(next: Context, fn: F, thisArg?: ThisParameterType<F>, ...args: A): ReturnType<F> {
    const before = this.now;
    this.now = next;
    try {
      return fn.call(thisArg, ...args);
    } finally {
      this.now = before;
    }
  }
  bind<T>(_context: Context, target: T): T {
    return target;
  }
  enable(): this {
    return this;
  }
  disable(): this {
    return this;
  }
}

const capture = captureTelemetry();
let unregister: () => void;
beforeAll(() => {
  unregister = capture.register();
  context.setGlobalContextManager(new SyncContext());
});
beforeEach(() => capture.reset());
afterAll(async () => {
  unregister();
  context.disable();
  await capture.shutdown();
});

describe("the telemetry of the names and the ids of a query", () => {
  it.each<[string, () => { readonly ok: boolean }, "done" | "problems", number, number]>([
    ["bind", () => bindQuery(QUERY, CATALOG), "done", 2, 1],
    ["name", () => nameQuery(STORED, CATALOG), "done", 2, 1],
    ["expand", () => expandQuery(STORED, CATALOG), "done", 2, 1],
    ["bind_program", () => bindProgram({ tag: "ref", path: ["secretName"] }, PEOPLE, CATALOG), "done", 1, 0],
    ["name_program", () => nameProgram({ tag: "ref", path: [NAME] }, PEOPLE, CATALOG), "done", 1, 0],
    ["bind", () => bindQuery({ ...QUERY, from: { table: "secret-pets" } }, CATALOG), "problems", 0, 0],
    ["name", () => nameQuery("secret text", CATALOG), "problems", 0, 0],
  ])("[QUERY.IDS-TELEMETRY] has one span and one point of the histogram for %s", async (operation, run, outcome, tables, steps) => {
    expect(run().ok).toBe(outcome === "done");
    const point = { [QUERY_ATTRIBUTES.operation]: operation, [QUERY_ATTRIBUTES.outcome]: outcome };
    const spans = await capture.spans();
    expect(spans.map((span) => ({ name: span.name, attributes: span.attributes, status: span.status.code }))).toEqual([{ name: `coeval.query.${operation}`, attributes: { ...point, [QUERY_ATTRIBUTES.tables]: tables, [QUERY_ATTRIBUTES.steps]: steps }, status: SpanStatusCode.UNSET }]);
    const points = (await capture.metricPoints()).filter((one) => one.name === QUERY_NAMES_DURATION);
    expect(points.map((one) => one.attributes)).toEqual([point]);
    // Problems are an answer for a person, and not an error of the operation.
    expect(await capture.logRecords()).toEqual([]);
    expect(JSON.stringify([spans[0]!.name, spans[0]!.attributes, spans[0]!.events, spans[0]!.status, points])).not.toContain("secret");
  });

  it("[QUERY.IDS-TELEMETRY] has an error span, a point and a log record in one trace for a thrown error, and not its message", async () => {
    const broken = {
      ...CATALOG,
      get tables(): never {
        throw new RangeError("secret value");
      },
    };
    const parent = trace.getTracer("test").startSpan("parent");
    expect(() => context.with(trace.setSpan(context.active(), parent), () => bindQuery(QUERY, broken))).toThrow("secret value");
    parent.end();
    const span = (await capture.spans()).find((one) => one.name === "coeval.query.bind")!;
    const attributes = { [QUERY_ATTRIBUTES.operation]: "bind", [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: "RangeError" };
    expect(span).toMatchObject({ attributes, status: { code: SpanStatusCode.ERROR }, events: [] });
    expect(span.spanContext().traceId).toBe(parent.spanContext().traceId);
    const [record, ...more] = await capture.logRecords();
    expect(more).toEqual([]);
    expect(record).toMatchObject({ eventName: QUERY_NAMES_FAILURE_EVENT, severityNumber: SeverityNumber.ERROR, attributes, spanContext: { traceId: span.spanContext().traceId, spanId: span.spanContext().spanId } });
    const points = (await capture.metricPoints()).filter((one) => one.name === QUERY_NAMES_DURATION);
    expect(points.map((one) => one.attributes)).toEqual([attributes]);
    expect(JSON.stringify([span.attributes, span.status, record!.body, record!.attributes, points])).not.toContain("secret");
  });

  it("[QUERY.CYPHER-TELEMETRY] has one span for a check of a Cypher text, with the span of its expand as a child, and no name or value", async () => {
    const text = "MATCH (p:`secret-people`)-[:`secret beds`]->(b) WHERE p.secretName = 'secret value' RETURN p.secretName";
    expect(checkCypher(text, CATALOG).ok).toBe(true);
    expect(checkCypher(text.replace("secret beds", "secret bedz"), CATALOG)).toMatchObject({ ok: false, problems: [{ kind: "document", problem: "the table \"secret-people\" has no link \"secret bedz\". The near names are: secret beds. Use one of: secret beds.", place: { start: 28, end: 41, line: 1, column: 29 } }] });
    const spans = await capture.spans();
    const checks = spans.filter((span) => span.name === "coeval.query.check_cypher");
    expect(checks.map((span) => span.attributes)).toEqual([
      { [QUERY_ATTRIBUTES.operation]: "check_cypher", [QUERY_ATTRIBUTES.outcome]: "done", [QUERY_ATTRIBUTES.tables]: 2, [QUERY_ATTRIBUTES.steps]: 1 },
      { [QUERY_ATTRIBUTES.operation]: "check_cypher", [QUERY_ATTRIBUTES.outcome]: "problems", [QUERY_ATTRIBUTES.tables]: 0, [QUERY_ATTRIBUTES.steps]: 0 },
    ]);
    const expands = spans.filter((span) => span.name === "coeval.query.expand");
    expect(expands.map((span) => span.parentSpanContext?.spanId)).toEqual(checks.map((span) => span.spanContext().spanId));
    const points = (await capture.metricPoints()).filter((one) => one.name === QUERY_NAMES_DURATION && one.attributes[QUERY_ATTRIBUTES.operation] === "check_cypher");
    expect(points.map((one) => one.attributes[QUERY_ATTRIBUTES.outcome])).toEqual(["done", "problems"]);
    expect(await capture.logRecords()).toEqual([]);
    expect(JSON.stringify([spans.map((span) => [span.name, span.attributes, span.events]), points])).not.toContain("secret");
  });

  it("[QUERY.IDS-TELEMETRY] gives the same result with no provider", () => {
    const observed = bindQuery(QUERY, CATALOG);
    unregister();
    try {
      expect(bindQuery(QUERY, CATALOG)).toEqual(observed);
    } finally {
      unregister = capture.register();
    }
  });
});
