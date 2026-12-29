/**
 * The incremental plan of `query/1`: a changed row changes only the groups that it touches.
 *
 * The property test makes a query with joins, and a sequence of changes of its tables. After each change, the result of the plan is the result of the
 * evaluator over all the rows. It is also the same problem when a limit stops the query. The count of the rows that a change reads shows that the work is small.
 */

import { seedOf, seedsFrom } from "@mark1russell7/rigor-generators";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { floorOf, scaled } from "./corpus.test-support.ts";
import * as query1 from "./query.ts";
import { filters } from "./query-filters.test-support.ts";

type Parts = Record<string, unknown>;
type Rows = ReadonlyMap<string, readonly query1.QueryRow[]>;
type Changes = ReadonlyMap<string, readonly query1.IncrementalRowChange[]>;

/** The seeds of the property: `COEVAL_SEED=<n>` gives other seeds, and a failure prints its seed. */
const SEEDS = seedsFrom(process.env["COEVAL_SEED"], [seedOf("query/1 incremental") | 0]);

const row = (id: string, values: Record<string, unknown>): query1.QueryRow => ({ id, values });
const FIELDS: query1.QueryTables = new Map<string, readonly query1.QueryField[]>([
  ["tasks", [{ name: "state", type: "text" }, { name: "hours", type: "number" }, { name: "who", type: "ref", table: "people" }, { name: "parent", type: "ref", table: "tasks" }]],
  ["people", [{ name: "name", type: "text" }, { name: "team", type: "text" }, { name: "rate", type: "number" }]],
  ["teams", [{ name: "code", type: "text" }, { name: "floor", type: "number" }]],
]);
const PEOPLE = [row("p1", { name: "Ann", team: "red", rate: 10 }), row("p2", { name: "Bo", team: "blue", rate: 20 }), row("p3", { name: "Cy" })];
const TASKS = [row("t1", { state: "open", hours: 1, who: "p1" }), row("t2", { state: "open", hours: 2, who: "p2" }), row("t3", { state: "done", hours: 4, who: "p1", parent: "t1" }), row("t4", { state: "open", hours: 8 })];
const STORE: Rows = new Map([["tasks", TASKS], ["people", PEOPLE], ["teams", [row("m1", { code: "red", floor: 1 })]]]);

const JOIN = { table: "people", as: "p", on: [{ left: "t.who", right: "p._id" }] };
const TOTALS = [{ as: "n", fn: "count" }, { as: "spent", fn: "sum", column: "t.hours" }];
const document = (parts: Parts): query1.QueryDocument => ({ format: query1.QUERY_FORMAT, from: { table: "tasks", as: "t" }, ...parts }) as query1.QueryDocument;
const byName = (kind?: string): query1.QueryDocument => document({ joins: [{ ...JOIN, ...(kind && { kind }) }], group: { by: ["p.name"], totals: TOTALS } });

const inOrder = (rows: Iterable<query1.QueryRow>): query1.QueryRow[] => [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
/** This function gives the tables with their rows in the order of the ids. This is the order of the plan. */
const dataOf = (rows: Rows): ReadonlyMap<string, query1.QueryTableData> => new Map([...FIELDS].map(([id, fields]) => [id, { fields, rows: inOrder(rows.get(id) ?? []) }]));

function started(query: query1.QueryDocument, rows: Rows = STORE, limits?: query1.QueryLimits): query1.IncrementalQuery {
  const start = query1.startIncremental(query, dataOf(rows), filters, limits);
  if (!start.ok) throw new Error(JSON.stringify([start, query]));
  return start.plan;
}
const cells = (result: query1.QueryResult): unknown[][] => {
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.rows.map((one) => Object.values(one));
};
const change = (table: string, ...rows: readonly (query1.QueryRow | string)[]): Changes => new Map([[table, rows.map((one) => (typeof one === "string" ? { id: one, row: undefined } : { id: one.id, row: one }))]]);

describe("the incremental plan", () => {
  it("[QUERY.INCREMENTAL] moves a row from one group to the other one when its link changes", () => {
    const plan = started(byName());
    expect(cells(plan.result)).toEqual([["Ann", 2, 5], ["Bo", 1, 2]]);
    expect(cells(plan.apply(change("tasks", row("t3", { state: "done", hours: 4, who: "p2" }))))).toEqual([["Ann", 1, 1], ["Bo", 2, 6]]);
    expect(plan.rowsOf("tasks").get("t3")?.values["who"]).toBe("p2");
  });

  it("[QUERY.INCREMENTAL] changes each partner of a changed row of the joined table", () => {
    const plan = started(byName());
    expect(cells(plan.apply(change("people", row("p1", { name: "Bo" }))))).toEqual([["Bo", 3, 7]]);
    expect(cells(plan.apply(change("people", "p1")))).toEqual([["Bo", 1, 2]]);
  });

  it("[QUERY.INCREMENTAL] keeps a row with no partner in a left join, and only while it has none", () => {
    const plan = started(byName("left"));
    expect(cells(plan.result)).toEqual([["Ann", 2, 5], ["Bo", 1, 2], [null, 1, 8]]);
    expect(cells(plan.apply(change("people", "p1", "p2")))).toEqual([[null, 4, 15]]);
    expect(cells(plan.apply(change("people", PEOPLE[1]!)))).toEqual([[null, 3, 13], ["Bo", 1, 2]]);
  });

  it("[QUERY.INCREMENTAL] applies changes of two tables together, and the last change of an id", () => {
    const plan = started(byName());
    const changes = new Map([...change("tasks", "t1", row("t5", { hours: 1, who: "p9" }), row("t5", { hours: 3, who: "p4" })), ...change("people", row("p4", { name: "Di" })), ...change("elsewhere", "x")]);
    expect(cells(plan.apply(changes))).toEqual([["Bo", 1, 2], ["Ann", 1, 4], ["Di", 1, 3]]);
  });

  it("[QUERY.INCREMENTAL] follows a table that the query reads two times", () => {
    const query = document({ joins: [{ table: "tasks", as: "up", kind: "left", on: [{ left: "t.parent", right: "up._id" }] }], group: { by: ["up.state"], totals: TOTALS } });
    const plan = started(query);
    expect(cells(plan.result)).toEqual([[null, 3, 11], ["open", 1, 4]]);
    expect(cells(plan.apply(change("tasks", row("t1", { state: "done", hours: 1, parent: "t1" }))))).toEqual([["done", 2, 5], [null, 2, 10]]);
  });

  it("[QUERY.INCREMENTAL] keeps one group with no rows when there is no by", () => {
    const plan = started(document({ group: { totals: TOTALS } }));
    expect(cells(plan.apply(change("tasks", "t1", "t2", "t3", "t4")))).toEqual([[0, null]]);
    expect(cells(plan.apply(change("tasks", TASKS[1]!)))).toEqual([[1, 2]]);
  });

  it("[QUERY.INCREMENTAL-STOP] gives the problem of a limit, and the next change computes the result again", () => {
    const plan = started(byName(), STORE, { rows: 4 });
    const more = change("tasks", row("t5", { hours: 1, who: "p1" }));
    expect(plan.apply(more, { rows: 4 })).toMatchObject({ ok: false, stopped: "rows" });
    expect(plan.result).toMatchObject({ ok: false, stopped: "rows" });
    expect(cells(plan.apply(new Map()))).toEqual([["Ann", 3, 6], ["Bo", 1, 2]]);
    expect(plan.apply(more, { expired: () => true })).toMatchObject({ ok: false, stopped: "time" });
    expect(cells(plan.apply(change("tasks", "t5")))).toEqual([["Ann", 2, 5], ["Bo", 1, 2]]);
    expect(started(byName(), STORE, { rows: 1 }).result).toMatchObject({ ok: false, stopped: "rows" });
  });

  it("[QUERY.INCREMENTAL-STOP] stops in the middle of one changed row with too many partners", () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`t${i}`, { state: "open", who: "p1" }));
    const same = (as: string): Parts => ({ table: "tasks", as, on: [{ left: "t.state", right: `${as}.state` }] });
    const query = document({ from: { table: "people", as: "p" }, joins: [{ table: "tasks", as: "t", on: [{ left: "p._id", right: "t.who" }] }, same("a"), same("b"), same("c")], group: { totals: [{ as: "n", fn: "count" }] } });
    const plan = started(query, new Map([["tasks", many]]), { rows: 1000 });
    expect(cells(plan.result)).toEqual([[0]]);
    let reads = 0;
    expect(plan.apply(change("people", PEOPLE[0]!), { rows: 1000, expired: () => (reads += 1) > 5000 })).toMatchObject({ stopped: "rows" });
  });

  it("[QUERY.INCREMENTAL-STOP] computes again after an error of the filter language", () => {
    let fails = false;
    const language: query1.FilterLanguage = { ...filters, compileSelector: (...args) => (fails ? () => { throw new Error("no"); } : filters.compileSelector(...args)) };
    const start = query1.startIncremental(document({ where: { "t.state": "open" }, group: { totals: TOTALS } }), dataOf(STORE), language);
    if (!start.ok || !("plan" in start)) throw new Error("no plan");
    fails = true;
    expect(() => start.plan.apply(change("tasks", row("t1", { state: "done" })))).toThrow("no");
    fails = false;
    expect(cells(start.plan.apply(new Map()))).toEqual([[2, 10]]);
  });

  it.each<[string, Parts]>([
    ["with", { with: [{ as: "w", query: { from: { table: "tasks" }, select: [{ column: "tasks._id", as: "id" }] } }] }],
    ["sets", { sets: [{ op: "union", query: byName() }] }],
    ["a query in a query", { from: { table: "t", query: { from: { table: "tasks" } } } }],
    ["a query in a query", { where: { "t.who": { $in: { query: { from: { table: "people" }, select: [{ column: "people._id", as: "id" }] } } } } }],
    ["a right or full join", { joins: [{ ...JOIN, kind: "full" }] }],
    ["unwind", { unwind: [{ column: "t.tags", as: "tag" }] }],
    ["no group", { group: undefined }],
  ])("[QUERY.INCREMENTAL-FIT] tells the part that does not fit: %s", (part, parts) => {
    expect(query1.incrementalFit({ ...byName(), joins: [], ...parts } as query1.QueryDocument)).toEqual({ ok: false, part });
  });

  it("[QUERY.INCREMENTAL-FIT] gives no plan for a query that does not fit or that has a problem", () => {
    expect(query1.incrementalFit(byName("left"))).toEqual({ ok: true });
    expect(query1.startIncremental(document({}), dataOf(STORE), filters)).toEqual({ ok: false, part: "no group" });
    expect(query1.startIncremental(document({ group: { by: ["t.gone"] } }), dataOf(STORE), filters)).toMatchObject({ ok: false, problems: [{ path: "/group/by/0" }] });
  });

  it("[QUERY.INCREMENTAL-CHANGES] gives the new, the changed and the removed rows, and no row with equal values", () => {
    const before = new Map(TASKS.map((one) => [one.id, one]));
    const [t1, t2, , t4] = TASKS as [query1.QueryRow, query1.QueryRow, query1.QueryRow, query1.QueryRow];
    const [changed, added] = [row("t2", { ...t2.values, hours: 3 }), row("t5", {})];
    expect(query1.rowChangesOf(before, [t1, row("t2", {}), changed, added, row("t4", { ...t4.values })])).toEqual([{ id: "t2", row: changed }, { id: "t5", row: added }, { id: "t3", row: undefined }]);
  });

  it("[QUERY.INCREMENTAL-WORK] reads only the changed row and its partners", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => row(`t${i}`, { hours: i, who: `p${i % 50}` }));
    const people = Array.from({ length: 50 }, (_, i) => row(`p${i}`, { name: `n${i}` }));
    const capture = captureTelemetry();
    const unregister = capture.register();
    try {
      const plan = started(byName(), new Map([["tasks", many], ["people", people]]));
      plan.apply(change("tasks", row("t7", { hours: 1, who: "p8" })));
      plan.apply(change("people", row("p3", { name: "new" })));
      plan.apply(change("tasks", row("t7", { hours: 1 })), { rows: 10 });
      const spans = (await capture.spans()).filter((span) => span.name === query1.QUERY_APPLY_SPAN);
      const names = ["outcome", "full", "tables", "rowsRead", "rowsJoined", "groups", "rows"] as const;
      expect(spans.map(({ attributes }) => names.map((name) => attributes[query1.QUERY_ATTRIBUTES[name]]))).toEqual([
        ["done", true, 2, 1050, 1000, 50, 50],
        ["done", false, 2, 2, 2, 2, 50],
        ["done", false, 2, 2, 20, 2, 50],
        ["stopped", false, 2, 1, 0, 0, 0],
      ]);
    } finally {
      unregister();
      await capture.shutdown();
    }
  });
});

const some = (...values: readonly unknown[]): fc.Arbitrary<unknown> => fc.constantFrom(...values, undefined);
/** Numbers that make a sum exact, not exact or too large, two zeros, and a cell of a wrong type. */
const numberArb = some(0, -0, 1, 1, 2, 5, -3, 0.1, 0.2, 1e300, 2 ** 53 - 1, 2 ** 52, "x");
/** Ids whose order as texts is not the order of their lists in a simple join of texts. */
const IDS = ["", "a", "a\0", "a\u0001", "ab", "b", "c", "\0\0"];
const VALUES: Readonly<Record<string, fc.Arbitrary<Record<string, unknown>>>> = {
  tasks: fc.record({ state: some("open", "done"), hours: numberArb, who: some(...IDS, "gone"), parent: some(...IDS) }),
  people: fc.record({ name: some("Ann", "Bo"), team: some("red", "blue"), rate: numberArb }),
  teams: fc.record({ code: some("red", "blue"), floor: some(1, 2) }),
};
const TABLES = ["tasks", "people", "teams"] as const;
const changeArb: fc.Arbitrary<Changes> = fc
  .array(fc.constantFrom(...TABLES, "tasks" as const).chain((table) => fc.record({ table: fc.constant(table), id: fc.constantFrom(...IDS), values: fc.option(VALUES[table]!, { freq: 3 }) })), { maxLength: 4 })
  .map((list) => new Map(TABLES.map((table) => [table, list.filter((one) => one.table === table).map(({ id, values }) => ({ id, row: values === null ? undefined : row(id, values) }))])));
const startArb: fc.Arbitrary<Rows> = fc.record(Object.fromEntries(TABLES.map((table) => [table, fc.uniqueArray(fc.tuple(fc.constantFrom(...IDS), VALUES[table]!), { selector: ([id]) => id })]))).map((tables) => new Map(TABLES.map((table) => [table, tables[table]!.map(([id, values]) => row(id, values))])));

/** The queries: each one has 0 to 3 joins, and each part after the group is there or not. */
const queryArb: fc.Arbitrary<query1.QueryDocument> = fc.gen().map((pick) => {
  const flip = (): boolean => pick(fc.boolean);
  const one = <T>(list: readonly T[]): T => list[pick(fc.nat, { max: list.length - 1 })]!;
  const kind = (): Parts => one([{}, { kind: "inner" }, { kind: "left" }, { kind: "left" }]);
  const texts = ["t.state", "t.who"];
  const numbers = ["t.hours"];
  const joins: Parts[] = [];
  if (pick(fc.nat, { max: 4 }) > 0) {
    joins.push({ ...JOIN, ...kind() });
    texts.push("p.name", "p.team");
    numbers.push("p.rate");
    if (flip()) {
      joins.push({ table: "teams", as: "m", ...kind(), on: [{ left: "p.team", right: "m.code" }, ...(flip() ? [{ left: "p.rate", right: "m.floor" }] : [])] });
      texts.push("m.code");
      numbers.push("m.floor");
    }
  }
  if (flip()) {
    joins.push({ table: "tasks", as: "up", ...kind(), on: [one([{ left: "t.parent", right: "up._id" }, { left: "t.state", right: "up.state" }])] });
    texts.push("up.state");
    numbers.push("up.hours");
  }
  const compute = flip() && [{ as: "twice", value: { op: "add", args: [{ column: one(numbers) }, { column: one(numbers) }] } }];
  if (compute) numbers.push("twice");
  const by = [...new Set(Array.from({ length: pick(fc.nat, { max: 2 }) }, () => one([...texts, ...numbers])))];
  const totals = Array.from({ length: 1 + pick(fc.nat, { max: 3 }) }, (_, i) => {
    const fn = one(["count", "sum", "sum", "min", "max", "mean", "median", "percentile"]);
    if (fn === "count") return { as: `v${i}`, fn, ...(flip() && { column: one(texts) }) };
    return { as: `v${i}`, fn, column: one(fn === "min" || fn === "max" ? [...texts.filter((name) => name !== "t.who"), ...numbers] : numbers), ...(fn === "percentile" && { percent: 30 }) };
  });
  const last = [...by, ...totals.map((total) => total.as)];
  const windows = flip() && [{ as: "place", fn: "rank", order: [{ column: one(last) }] }];
  if (windows) last.push("place");
  const [distinct, column] = [flip() && flip(), one(last)];
  const select = (distinct || flip()) && { select: [{ column, as: "k" }], distinct };
  return document({
    ...(joins.length > 0 && { joins }),
    ...(compute && { compute }),
    ...(flip() && { where: { [one([...texts, ...numbers])]: { $exists: true } } }),
    group: { ...(by.length > 0 && { by }), totals: [...totals, { as: "n", fn: "count" }], ...(flip() && { compute: [{ as: "more", value: { op: "multiply", args: [{ column: "n" }, { value: 2 }] } }] }), ...(flip() && { having: { n: { $gt: 1 } } }) },
    ...(windows && { windows }),
    ...select,
    ...(flip() && { order: [{ column: distinct ? column : one(last), direction: one(["asc", "desc"]) }] }),
    ...(flip() && { limit: 2 }),
  });
});

describe.each(SEEDS)("the plan and the full evaluation, seed %i", (seed) => {
  it("[QUERY.INCREMENTAL-SAME] gives the result of the evaluator after each change, also at a limit", async () => {
    const seen = new Map<string, number>();
    const note = (key: string, is = true): void => void (is && seen.set(key, (seen.get(key) ?? 0) + 1));
    await fc.assert(
      fc.property(queryArb, startArb, fc.array(changeArb, { minLength: 1, maxLength: 8 }), fc.constantFrom(6, 10, 10_000, 10_000), (given, rows, changes, limit) => {
        const store = new Map(TABLES.map((table) => [table as string, new Map(rows.get(table)!.map((one) => [one.id, one]))]));
        const limits = { rows: limit };
        const full = (): query1.QueryResult => query1.evaluateQuery(given, dataOf(new Map([...store].map(([id, own]) => [id, [...own.values()]]))), filters, limits);
        const plan = started(given, rows, limits);
        expect(plan.result).toEqual(full());
        for (const batch of changes) {
          for (const [table, list] of batch) for (const { id, row: next } of list) next === undefined ? store.get(table)!.delete(id) : store.get(table)!.set(id, next);
          const before = plan.result;
          const result = plan.apply(batch, limits);
          expect(result).toEqual(full());
          note("changed", result.ok && before.ok && JSON.stringify(result.rows) !== JSON.stringify(before.rows));
          note("stopped", !result.ok);
          note("again", result.ok && !before.ok);
          note(`${given.joins?.length ?? 0} joins`, result.ok && result.rows.length > 1);
        }
      }),
      { seed, numRuns: scaled(400) },
    );
    for (const [key, least] of [["changed", 300], ["stopped", 50], ["again", 10], ["0 joins", 20], ["1 joins", 50], ["2 joins", 50], ["3 joins", 20]] as const) expect(seen.get(key) ?? 0, key).toBeGreaterThan(floorOf(least));
  });
});
