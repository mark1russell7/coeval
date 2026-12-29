/**
 * A live query: after each change it has the rows of the reference evaluator, its patches rebuild those rows, and one change does a small amount of work.
 *
 * - [QUERY.LIVE-SAME] After each change of a seeded sequence, the rows are those of a full evaluation. This holds at each limit too.
 * - [QUERY.LIVE-PATCH] The patches from the start give the shown rows, and a replay of the log gives the same table.
 * - [QUERY.LIVE-WORK] One changed row of a large table reads one row and does a small number of comparisons.
 * - [QUERY.LIVE-SPAN] Each start and each change has a span, a point and, for a thrown error, a log record.
 */

import { context, SpanStatusCode } from "@opentelemetry/api";
import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { floorOf, scaled } from "./corpus.test-support.ts";
import { documentArb, FIELDS, TABLES, tablesArb, VALUES } from "./query-documents.test-support.ts";
import { filters } from "./query-filters.test-support.ts";
import {
  applyLivePatch,
  checkQuery,
  crossingsOf,
  evaluateQuery,
  liveQuery,
  QUERY_ATTRIBUTES,
  QUERY_FORMAT,
  QUERY_LIVE_DURATION,
  QUERY_LIVE_FAILURE_EVENT,
  QUERY_LIVE_SPAN,
  QUERY_SPAN,
  type FilterLanguage,
  type LiveChange,
  type LiveFullPart,
  type LiveQuery,
  type LiveQueryOptions,
  type LiveRow,
  type QueryDocument,
  type QueryField,
  type QueryRow,
  type QueryRowChange,
  type QueryTableData,
} from "./query.ts";
import { SyncContext } from "./telemetry.test-support.ts";

/** The seeds of the properties: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 live") | 0]);

type Tables = ReadonlyMap<string, QueryTableData>;

/** This function starts a live query, and fails for a document with a problem. */
function started(query: unknown, tables: Tables, options?: LiveQueryOptions, language: FilterLanguage = filters): LiveQuery {
  const start = liveQuery(query, tables, language, options);
  if (!start.ok) throw new Error(JSON.stringify(start.problems));
  return start.live;
}

/** This function gives the tables after changes, with no code of the live query: a new row goes to the end, and a changed row keeps its place. */
function after(tables: Tables, changes: readonly QueryRowChange[], byId: boolean): Tables {
  const result = new Map([...tables].map(([id, { fields, rows }]) => [id, { fields, rows: [...rows] as QueryRow[] }]));
  for (const { table, id, values } of changes) {
    const rows = result.get(table)?.rows;
    if (rows === undefined) continue;
    const at = rows.findIndex((row) => row.id === id);
    if (values === undefined) rows.splice(at, at < 0 ? 0 : 1);
    else rows.splice(at < 0 ? rows.length : at, at < 0 ? 0 : 1, { id, values });
  }
  if (byId) for (const { rows } of result.values()) rows.sort((a, b) => (a.id < b.id ? -1 : 1));
  return result;
}

/** This function leaves out a document with too many clauses for the filter language. Each other document of the arbitrary is good. */
const onlyGood = (query: QueryDocument): void => fc.pre(checkQuery(query, new Map(TABLES.map((id) => [id, FIELDS])), filters).ok);
const cellsArb = fc.record(Object.fromEntries(FIELDS.map((field) => [field.name, VALUES[field.type as keyof typeof VALUES]])), { requiredKeys: [] });
const changeArb: fc.Arbitrary<QueryRowChange> = fc.record({ table: fc.constantFrom(...TABLES, "no-such-table"), id: fc.integer({ min: 0, max: 9 }).map((n) => `r${n}`), values: fc.option(cellsArb, { nil: undefined, freq: 3 }) });
const batchesArb = fc.array(fc.array(changeArb, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 8 });

describe.each(SEEDS)("a live query, seed %i", (seed) => {
  const holds = <T extends [unknown, ...unknown[]]>(property: fc.Property<T>, numRuns: number, part = 0): Promise<void> => fc.assert(property, { seed: (seed + part) | 0, numRuns: scaled(numRuns) });
  const seen = { incremental: 0, full: 0, stopped: 0 };

  // The 500 sequences are in parts of a fixed size, so no part comes near its timeout on a slow runner (D96).
  it.each([1, 2, 3, 4])("[QUERY.LIVE-SAME] [QUERY.LIVE-PATCH] has the result of a full evaluation after each change, and its patches rebuild it: part %i of 4", async (part) => {
    await holds(
      fc.property(documentArb(), tablesArb(), batchesArb, fc.boolean(), fc.option(fc.integer({ min: 4, max: 20 }), { nil: undefined, freq: 2 }), (query, first, batches, byId, rows) => {
        onlyGood(query);
        const options: LiveQueryOptions = { rowOrder: byId ? "id" : "arrival", ...(rows !== undefined && { limits: { rows } }) };
        let tables = first;
        const live = started(query, tables, options);
        expect(live.result()).toEqual(evaluateQuery(query, tables, filters, options.limits));
        let shown: readonly LiveRow[] = live.rows();
        for (const batch of batches) {
          tables = after(tables, batch, byId);
          const change = live.apply(batch);
          expect(live.result()).toEqual(evaluateQuery(query, tables, filters, options.limits));
          if (change.ok) shown = applyLivePatch(shown, change);
          expect(shown).toEqual(live.rows());
          expect(new Set(shown.map(({ key }) => key)).size).toBe(shown.length);
          seen[change.ok ? (change.mode as "incremental" | "full") : "stopped"] += 1;
        }
        // A new query over the last tables has the same rows: the state has no trace of the path.
        expect(started(query, tables, options).result()).toEqual(live.result());
      }),
      125,
      part - 1,
    );
  });

  it("[QUERY.LIVE-SAME] the four parts reach each mode", () => {
    // The property is empty if the documents never reach a mode.
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(floorOf(40));
  });

  it("[QUERY.LIVE-PATCH] gives the same table for a replay of the log, with each change one time", async () => {
    await holds(
      fc.property(documentArb(), tablesArb(), batchesArb, fc.nat(7), (query, tables, batches, cut) => {
        onlyGood(query);
        const once = started(query, tables, { position: 0 });
        const twice = started(query, tables, { position: 0 });
        for (const [i, batch] of batches.entries()) once.apply(batch, i + 1);
        // The host stops after some batches, and reads the log again from the start.
        for (const [i, batch] of batches.slice(0, cut).entries()) twice.apply(batch, i + 1);
        for (const [i, batch] of batches.entries()) expect(twice.apply(batch, i + 1).mode === "skipped").toBe(i < cut);
        expect(twice.result()).toEqual(once.result());
        expect([once.position, twice.position]).toEqual([batches.length, batches.length]);
      }),
      200,
    );
  });
});

const NUMBERS: readonly QueryField[] = [{ name: "team", type: "text" }, { name: "size", type: "number" }];
const table = (rows: readonly (readonly [id: string, team: string, size: number])[]): Tables => new Map([["asks", { fields: NUMBERS, rows: rows.map(([id, team, size]) => ({ id, values: { team, size } })) }]]);
const ask = (parts: Record<string, unknown>) => ({ format: QUERY_FORMAT, from: { table: "asks" }, ...parts });
const put = (id: string, team: string, size: number): QueryRowChange => ({ table: "asks", id, values: { team, size } });

/** This function gives the parts of a good change. */
function good(change: LiveChange): Extract<LiveChange, { ok: true }> {
  if (!change.ok) throw new Error(JSON.stringify(change.problems));
  return change;
}

describe("a part with no derivative", () => {
  const SIZE = { column: "asks.size", as: "size" };
  const PARTS: readonly (readonly [part: LiveFullPart, query: Record<string, unknown>])[] = [
    ["with", { format: QUERY_FORMAT, with: [{ as: "big", query: { from: { table: "asks" }, where: { "asks.size": { $gt: 2 } }, select: [SIZE] } }], from: { table: "big" } }],
    ["sets", ask({ select: [SIZE], sets: [{ op: "union", query: { from: { table: "asks" }, select: [SIZE] } }] })],
    ["query", { format: QUERY_FORMAT, from: { table: "inner", query: { from: { table: "asks" }, select: [SIZE] } } }],
    ["query", ask({ where: { "asks.size": { $in: { query: { from: { table: "asks" }, where: { "asks.team": "x" }, select: [SIZE] } } } } })],
    ["windows", ask({ windows: [{ as: "place", fn: "rank", order: [{ column: "asks.size" }] }] })],
  ];

  it.each(PARTS)("[QUERY.LIVE-SAME] has the result of a full evaluation: %s", (part, query) => {
    const fields: readonly QueryField[] = [...NUMBERS, { name: "tags", type: "list", items: "text" }];
    const rows = (sizes: readonly number[]): QueryRow[] => sizes.map((size, i) => ({ id: `r${i}`, values: { team: i % 2 === 0 ? "x" : "y", size, tags: [`t${size}`, "all"] } }));
    const first: Tables = new Map([["asks", { fields, rows: rows([5, 3, 1, 3]) }]]);
    const live = started(query, first);
    expect(live.fullPart).toBe(part);
    const changes: QueryRowChange[] = [{ table: "asks", id: "r1", values: { team: "x", size: 9, tags: ["t9"] } }, { table: "asks", id: "r2" }];
    const before = live.rows();
    const change = good(live.apply(changes));
    const last = after(first, changes, false);
    const full = evaluateQuery(query, last, filters);
    expect(full).toMatchObject({ ok: true });
    expect(full).not.toEqual(evaluateQuery(query, first, filters));
    expect(live.result()).toEqual(full);
    expect(change.mode).toBe("full");
    expect(applyLivePatch(before, change)).toEqual(live.rows());
  });
});

describe("the change of the shown rows", () => {
  const TOP = ask({ select: [{ column: "asks.size", as: "size" }], order: [{ column: "asks.size", direction: "desc" }], limit: 2 });

  it("tells which rows enter and leave at a limit", () => {
    const live = started(TOP, table([["a", "x", 5], ["b", "x", 3], ["c", "x", 1]]));
    const change = good(live.apply([put("d", "x", 4)]));
    expect(change).toEqual({ ok: true, mode: "incremental", removed: [{ key: "b", at: 1 }], inserted: [{ key: "d", at: 1, row: { size: 4 } }] });
    expect(crossingsOf(change)).toEqual({ entered: ["d"], left: ["b"] });
    expect(crossingsOf(good(live.apply([{ table: "asks", id: "a" }])))).toEqual({ entered: ["b"], left: ["a"] });
  });

  it("gives a row that moves or changes in the two lists, and no crossing", () => {
    const live = started(TOP, table([["a", "x", 5], ["b", "x", 3]]));
    const change = good(live.apply([put("b", "x", 9)]));
    expect([change.removed, change.inserted]).toEqual([[{ key: "b", at: 1 }], [{ key: "b", at: 0, row: { size: 9 } }]]);
    expect(crossingsOf(change)).toEqual({ entered: [], left: [] });
  });

  it.each([
    ["a row below the limit", put("z", "x", 0)],
    ["a column that the query does not read", put("a", "y", 5)],
    ["a table that the query does not name", { table: "other", id: "a", values: {} }],
    ["a removal of no row", { table: "asks", id: "none" }],
  ])("gives an empty patch for %s", (_kind, change) => {
    const live = started(TOP, table([["a", "x", 5], ["b", "x", 3]]));
    expect(live.apply([change])).toEqual({ ok: true, mode: "incremental", removed: [], inserted: [] });
  });

  it("gives the first of equal cells for min and max, as the evaluator does", () => {
    const query = ask({ group: { totals: [{ as: "least", fn: "min", column: "asks.size" }, { as: "most", fn: "max", column: "asks.size" }] } });
    const live = started(query, table([["a", "x", -0], ["b", "x", 0], ["c", "x", 1]]));
    live.apply([{ table: "asks", id: "c" }]);
    expect(live.result()).toEqual(evaluateQuery(query, table([["a", "x", -0], ["b", "x", 0]]), filters));
  });

  it("goes back to the plan after a stop, with a patch from the last good rows", () => {
    const live = started(ask({}), table([["a", "x", 1], ["b", "x", 2]]), { limits: { rows: 2 } });
    const stopped = live.apply([put("c", "x", 3)]);
    expect(stopped).toMatchObject({ ok: false, mode: "full", stopped: "rows" });
    expect(live.rows().map(({ key }) => key)).toEqual(["a", "b"]);
    expect(live.apply([{ table: "asks", id: "a" }])).toMatchObject({ ok: true, mode: "full", removed: [{ key: "a", at: 0 }], inserted: [{ key: "c", at: 1 }] });
    expect(live.apply([put("b", "x", 7)])).toMatchObject({ ok: true, mode: "incremental" });
  });

  it("stops at the end of its time, and has the change after the next call", () => {
    let expired = false;
    const live = started(ask({}), table([["a", "x", 1]]), { limits: { expired: () => expired } });
    expired = true;
    expect(live.apply([put("b", "x", 2)])).toMatchObject({ ok: false, stopped: "time" });
    expired = false;
    expect(live.apply([])).toMatchObject({ ok: true, inserted: [{ key: "b", at: 1 }] });
  });

  it("gives the problems of a bad document", () => {
    expect(liveQuery(ask({ limit: 0 }), table([]), filters)).toMatchObject({ ok: false, problems: [{ path: "/limit" }] });
  });
});

describe("the lists and the equal rows of a live query", () => {
  const fields: readonly QueryField[] = [...NUMBERS, { name: "tags", type: "list", items: "text" }, { name: "sizes", type: "list", items: "number" }];
  const TAGS = [{ column: "asks.tags", as: "tag" }];
  const tagged = (id: string, team: string, ...tags: unknown[]): QueryRow => ({ id, values: { team, size: tags.length, tags } });
  const lists = (...rows: QueryRow[]): Tables => new Map([["asks", { fields, rows }]]);
  const change = ({ id, values }: QueryRow): QueryRowChange => ({ table: "asks", id, values });

  it("[QUERY.LIVE-PATCH] changes only the rows of the elements of a changed row", () => {
    const live = started(ask({ unwind: TAGS, select: [{ column: "tag" }] }), lists(tagged("a", "x", "one", "two"), tagged("b", "x", "three")));
    expect(live.fullPart).toBeUndefined();
    expect(live.rows().map(({ key }) => key)).toEqual(['["a",0]', '["a",1]', '["b",0]']);
    expect(live.apply([change(tagged("a", "x", "one", "four", "five"))])).toEqual({
      ok: true,
      mode: "incremental",
      removed: [{ key: '["a",1]', at: 1 }],
      inserted: [{ key: '["a",1]', at: 1, row: { tag: "four" } }, { key: '["a",2]', at: 2, row: { tag: "five" } }],
    });
  });

  it("[QUERY.LIVE-PATCH] shows a cell while one row has it", () => {
    const live = started(ask({ select: [{ column: "asks.team", as: "team" }], distinct: true }), table([["a", "x", 1], ["b", "y", 1], ["c", "y", 1]]));
    expect(live.fullPart).toBeUndefined();
    expect(live.rows()).toEqual([{ key: '["x"]', row: { team: "x" } }, { key: '["y"]', row: { team: "y" } }]);
    expect(live.apply([{ table: "asks", id: "c" }])).toEqual({ ok: true, mode: "incremental", removed: [], inserted: [] });
    expect(live.apply([{ table: "asks", id: "b" }])).toEqual({ ok: true, mode: "incremental", removed: [{ key: '["y"]', at: 1 }], inserted: [] });
  });

  it("[QUERY.LIVE-SAME] gives the place of the first equal row when that row goes", () => {
    const live = started(ask({ select: [{ column: "asks.team", as: "team" }], distinct: true }), table([["a", "x", 1], ["b", "y", 1], ["c", "x", 1]]));
    live.apply([{ table: "asks", id: "a" }]);
    expect(live.rows().map(({ row }) => row["team"])).toEqual(["y", "x"]);
  });

  it("[QUERY.LIVE-SAME] stops at the limit on the rows of the elements, and goes back to the plan", () => {
    const query = ask({ unwind: TAGS, select: [{ column: "tag" }] });
    const limits = { rows: 3 };
    const live = started(query, lists(tagged("a", "x", "1", "2"), tagged("b", "x", "3")), { limits });
    expect(live.apply([change(tagged("b", "x", "3", "4"))])).toMatchObject({ ok: false, stopped: "rows" });
    expect(live.apply([change(tagged("a", "x", "1"))])).toMatchObject({ ok: true, mode: "full" });
    expect(live.apply([change(tagged("a", "x", "5"))])).toMatchObject({ ok: true, mode: "incremental" });
  });

  const tagArb = fc.oneof({ weight: 5, arbitrary: fc.constantFrom("a", "b", "c") }, { weight: 1, arbitrary: fc.constantFrom(null, 7) });
  const sizeArb = fc.oneof({ weight: 5, arbitrary: fc.integer({ min: -1, max: 3 }) }, { weight: 1, arbitrary: fc.constantFrom(-0, "no") });
  const valuesArb = fc.record({ team: fc.constantFrom("x", "y"), size: fc.integer({ min: 0, max: 3 }), tags: fc.oneof({ weight: 6, arbitrary: fc.array(tagArb, { maxLength: 3 }) }, { weight: 1, arbitrary: fc.constant("not a list") }), sizes: fc.array(sizeArb, { maxLength: 3 }) }, { requiredKeys: [] });
  const idArb = fc.integer({ min: 0, max: 5 }).map((n) => `r${n}`);
  const stepsArb = fc.array(fc.array(fc.record({ table: fc.constant("asks"), id: idArb, values: fc.option(valuesArb, { nil: undefined, freq: 4 }) }), { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 8 });
  const BOTH = [{ column: "asks.tags", as: "tag" }, { column: "asks.sizes", as: "one", keep: true }];
  const JOINED = { joins: [{ table: "asks", as: "other", kind: "left", on: [{ left: "asks.team", right: "other.team" }] }] };
  const QUERIES: readonly (readonly [name: string, parts: Record<string, unknown>])[] = [
    ["one list", { unwind: TAGS, select: [{ column: "asks._id", as: "id" }, { column: "tag" }] }],
    ["two lists, the second with keep", { unwind: BOTH, select: [{ column: "asks._id", as: "id" }, { column: "tag" }, { column: "one" }], order: [{ column: "one", direction: "desc" }], limit: 4 }],
    ["a list with a filter and a group", { unwind: BOTH, where: { one: { $gte: 0 } }, group: { by: ["tag"], totals: [{ as: "n", fn: "count" }, { as: "sum", fn: "sum", column: "one" }] } }],
    ["a list after a join", { ...JOINED, unwind: [{ column: "other.tags", as: "tag", keep: true }], select: [{ column: "asks._id", as: "id" }, { column: "tag" }] }],
    ["equal rows of a list", { unwind: BOTH, select: [{ column: "tag" }, { column: "one" }], distinct: true, order: [{ column: "tag", direction: "asc" }], limit: 3 }],
    ["equal rows of a join", { ...JOINED, select: [{ column: "asks.size", as: "size" }], distinct: true }],
    ["equal rows of groups", { group: { by: ["asks.team", "asks.size"], totals: [{ as: "n", fn: "count" }] }, select: [{ column: "n" }], distinct: true }],
  ];

  describe.each(SEEDS)("seed %i", (seed) => {
    it.each(QUERIES)("[QUERY.LIVE-SAME] [QUERY.LIVE-PATCH] has the result of a full evaluation after each change: %s", async (_name, parts) => {
      const query = ask(parts);
      let incremental = 0;
      await fc.assert(
        fc.property(fc.uniqueArray(fc.record({ id: idArb, values: valuesArb }), { selector: ({ id }) => id, maxLength: 5 }), stepsArb, fc.boolean(), fc.option(fc.integer({ min: 3, max: 12 }), { nil: undefined, freq: 2 }), (first, batches, byId, rows) => {
          const options: LiveQueryOptions = { rowOrder: byId ? "id" : "arrival", ...(rows !== undefined && { limits: { rows } }) };
          let tables = lists(...(byId ? first.toSorted((a, b) => (a.id < b.id ? -1 : 1)) : first));
          const live = started(query, tables, options);
          let shown = live.rows();
          for (const batch of batches) {
            tables = after(tables, batch, byId);
            const result = live.apply(batch);
            expect(live.result()).toEqual(evaluateQuery(query, tables, filters, options.limits));
            if (result.ok) shown = applyLivePatch(shown, result);
            expect(shown).toEqual(live.rows());
            expect(new Set(shown.map(({ key }) => key)).size).toBe(shown.length);
            if (result.mode === "incremental") incremental += 1;
          }
        }),
        { seed, numRuns: scaled(100) },
      );
      expect(incremental).toBeGreaterThan(floorOf(100));
    });
  });
});

describe("the work of one change", () => {
  const COUNT = 4000;
  const TEAMS = 4;
  const tables = table(Array.from({ length: COUNT }, (_, i) => [`r${i}`, `team ${i % TEAMS}`, (i * 7919) % 5003] as const));
  const TOTALS = [{ as: "n", fn: "count" }, { as: "sum", fn: "sum", column: "asks.size" }, { as: "mean", fn: "mean", column: "asks.size" }, { as: "least", fn: "min", column: "asks.size" }, { as: "most", fn: "max", column: "asks.size" }, { as: "middle", fn: "median", column: "asks.size" }, { as: "p90", fn: "percentile", percent: 90, column: "asks.size" }];

  it.each<[string, Record<string, unknown>]>([
    ["each total of a group", { group: { by: ["asks.team"], totals: TOTALS } }],
    ["an order with a limit", { order: [{ column: "asks.size", direction: "desc" }], limit: 10 }],
    ["a filter", { where: { "asks.size": { $gte: 2500 } } }],
    ["equal rows", { select: [{ column: "asks.team", as: "team" }], distinct: true }],
  ])("[QUERY.LIVE-WORK] is small for %s, and a full evaluation compares many more cells", (_kind, parts) => {
    let compared = 0;
    const counting: FilterLanguage = { ...filters, compareStorageValues: (a, b) => ((compared += 1), filters.compareStorageValues(a, b)) };
    const live = started(ask(parts), tables, undefined, counting);
    for (const size of [5002, 0, 2501]) {
      compared = 0;
      // The change takes away the least, a middle and the largest cell of its group in turn.
      expect(live.apply([put("r0", "team 0", size)]).mode).toBe("incremental");
      // Two edits of a sorted list of 4,000 rows, and some reads of it. The height of a tree of 4,000 rows is at most 18.
      expect(compared).toBeLessThanOrEqual(8 * 18);
    }
  });

  it("[QUERY.LIVE-WORK] reads only the rows of a join with the values of the changed row", async () => {
    const teams: QueryTableData = { fields: [{ name: "name", type: "text" }], rows: Array.from({ length: COUNT }, (_, i) => ({ id: `t${i}`, values: { name: `team ${i}` } })) };
    const capture = captureTelemetry();
    const live = started(ask({ joins: [{ table: "teams", on: [{ left: "asks.team", right: "teams.name" }] }], limit: 5 }), new Map([...tables, ["teams", teams]]));
    const unregister = capture.register();
    live.apply([put("r0", "team 9", 1)]);
    unregister();
    const [span] = await capture.spans();
    // The old row and its match go, and the new row and its match come.
    expect(span!.attributes[QUERY_ATTRIBUTES.rowsRead]).toBe(4);
    await capture.shutdown();
  });
});

describe("the telemetry of a live query", () => {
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

  it("[QUERY.LIVE-SPAN] has a span and a point for the start and for each change, with counts and no value", async () => {
    const live = started(ask({ limit: 2 }), table([["a", "secret", 1], ["b", "secret", 2]]));
    live.apply([put("a", "secret", 3)]);
    live.apply([], 1);
    live.apply([put("a", "secret", 4)], 1);
    const spans = await capture.spans();
    const facts = (operation: string, mode: string, rowsRead: number, rowsChanged: number) => ({ [QUERY_ATTRIBUTES.operation]: operation, [QUERY_ATTRIBUTES.outcome]: "done", [QUERY_ATTRIBUTES.mode]: mode, [QUERY_ATTRIBUTES.tables]: 1, [QUERY_ATTRIBUTES.rowsRead]: rowsRead, [QUERY_ATTRIBUTES.rows]: 2, [QUERY_ATTRIBUTES.rowsChanged]: rowsChanged });
    expect(spans.map(({ name, attributes }) => ({ name, attributes }))).toEqual([facts("start", "full", 2, 2), facts("change", "incremental", 2, 2), facts("change", "incremental", 0, 0), facts("change", "skipped", 0, 0)].map((attributes) => ({ name: QUERY_LIVE_SPAN, attributes })));
    const points = (await capture.metricPoints()).filter(({ name }) => name === QUERY_LIVE_DURATION);
    expect(points.map(({ attributes }) => attributes[QUERY_ATTRIBUTES.mode]).toSorted()).toEqual(["full", "incremental", "skipped"]);
    expect(JSON.stringify([spans.map(({ attributes }) => attributes), points.map(({ attributes }) => attributes)])).not.toContain("secret");
  });

  it("[QUERY.LIVE-SPAN] is the parent of the full evaluation of a query with no plan", async () => {
    started(ask({ windows: [{ as: "place", fn: "rank", order: [{ column: "asks.size" }] }] }), table([["a", "x", 1]]));
    const spans = await capture.spans();
    const [live, inner] = [QUERY_LIVE_SPAN, QUERY_SPAN].map((name) => spans.find((span) => span.name === name)!);
    expect(inner!.parentSpanContext?.spanId).toBe(live!.spanContext().spanId);
  });

  it("[QUERY.LIVE-SPAN] has an error status and a log record for a thrown error, and the next change works", async () => {
    let broken = false;
    const language: FilterLanguage = {
      ...filters,
      compareStorageValues: (a, b) => {
        if (broken) throw new RangeError("secret value");
        return filters.compareStorageValues(a, b);
      },
    };
    const live = started(ask({ order: [{ column: "asks.size" }] }), table([["a", "x", 1], ["b", "x", 2]]), undefined, language);
    await capture.reset();
    broken = true;
    expect(() => live.apply([put("c", "x", 0)])).toThrow("secret value");
    broken = false;
    const [span] = await capture.spans();
    expect(span).toMatchObject({ attributes: { [QUERY_ATTRIBUTES.outcome]: "error", [QUERY_ATTRIBUTES.error]: "RangeError" }, status: { code: SpanStatusCode.ERROR } });
    const records = await capture.logRecords();
    expect(records).toMatchObject([{ eventName: QUERY_LIVE_FAILURE_EVENT, spanContext: { traceId: span!.spanContext().traceId } }]);
    expect(JSON.stringify([span!.attributes, records.map(({ body, attributes }) => [body, attributes])])).not.toContain("secret");
    // The table has the row of the failed change, and the next change gives it.
    expect(live.apply([put("d", "x", 9)])).toMatchObject({ ok: true, mode: "full", inserted: [{ key: "c", at: 0 }, { key: "d", at: 3 }] });
  });
});
