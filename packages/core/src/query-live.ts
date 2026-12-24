/**
 * A live query: the result of a `query/1` document that stays correct while the rows of its tables change.
 *
 * `liveQuery` reads the tables one time. Then each call of `apply` takes the changed rows and gives the change of the shown rows, a `LivePatch`.
 * The rows are always those of `evaluateQuery` over the same tables, and the reference evaluator is the oracle of the tests.
 *
 * The time of one change:
 *
 * - A change reads the changed rows, and for a join also the rows with their values. It does not read the tables again (`mode` is `incremental`).
 * - A total changes by its derivative (query-live-totals.ts). Only `sum` and `mean` of numbers with a fraction read their group again.
 * - `unwind` changes only the elements of the changed rows, and `distinct` only the rows with the cells of the changed rows.
 * - `sets`, `with`, `windows` and a query in a query have no derivative here (`LiveFullPart`).
 *   Such a query evaluates in full for each change (`mode` is `full`), and the patch still has only the changed rows.
 * - A limit on rows or time stops the change, as it stops the evaluator. The next change evaluates in full, and it goes back to the plan when it can.
 *
 * The rules of the rows:
 *
 * - A row has a table, an id and its values. Each id is one time in its table: a later row replaces an earlier one.
 * - With the row order `arrival`, a new row goes to the end of its table, and a changed row keeps its place. With `id`, the rows have the order of their ids.
 *   With `id`, the result depends on the rows only, and not on the order of the changes.
 * - A change of a table that the query does not name does nothing.
 *
 * The position: a host reads the changes from a log. It gives the position of each batch, and keeps the shown rows and `position` in one transaction.
 * A batch at that position or before it does nothing. Thus each change counts one time, also after a stop of the host.
 *
 * The module has no I/O and no store. Each start and each change makes a span, a point of a histogram, and a log record for a thrown error (query-telemetry.ts).
 */
import { checkSources, MAX_QUERY_ROWS, tablesOfQuery, type CheckedBody, type FilterLanguage, type QueryBody, type QueryColumn, type QueryDocument, type QueryProblem, type QueryResult, type QueryStop } from "./query-document.ts";
import { evaluateQuery, Stopped, type QueryLimits, type QueryRow, type QueryTableData } from "./query-evaluate.ts";
import { fullPartOf, LivePlan, tableRefsOf, type LiveFullPart, type LivePatch, type LiveRow, type PlacedRow } from "./query-live-plan.ts";
import { comparePlaces } from "./query-live-totals.ts";
import { observeLive, type LiveFacts } from "./query-telemetry.ts";

export type { LiveFullPart, LivePatch, LiveRow } from "./query-live-plan.ts";

/** One change of a row of a table: the row with its new values, or no values for a row that goes. */
export interface QueryRowChange {
  readonly table: string;
  readonly id: string;
  readonly values?: Readonly<Record<string, unknown>> | undefined;
}

/** The options of a live query. */
export interface LiveQueryOptions {
  /** The limits of the start and of each change. A host with a time limit starts its clock again before each call. */
  readonly limits?: QueryLimits | undefined;
  /** The order of the rows of each table. The default is `arrival`. */
  readonly rowOrder?: "arrival" | "id" | undefined;
  /** The position of the log that the tables hold. The default is no position. */
  readonly position?: number | undefined;
}

/** How a change got its result: from the changed rows, from a full evaluation, or not at all, because its position is not new. */
export type LiveMode = "incremental" | "full" | "skipped";

/** The result of one change: the change of the shown rows, or the limit that stopped it. After a stop, the shown rows are those of the last good result. */
export type LiveChange =
  | ({ readonly ok: true; readonly mode: LiveMode } & LivePatch)
  | { readonly ok: false; readonly mode: "full"; readonly problems: readonly QueryProblem[]; readonly stopped?: QueryStop | undefined };

/** The start of a live query, or the problems of its document. */
export type LiveQueryStart = { readonly ok: true; readonly live: LiveQuery } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/** The rows of one table of a live query, in the order of their arrival. */
interface LiveTable {
  readonly fields: QueryTableData["fields"];
  readonly rows: Map<string, PlacedRow>;
}

/** One edit of the rows of a table: a row that comes (`1`) or goes (`-1`). */
interface Edit {
  readonly table: string;
  readonly sign: 1 | -1;
  readonly row: PlacedRow;
}

/** The result of one change, with the facts for its span. */
type LiveOutcome = LiveFacts & { readonly change: LiveChange };

const EMPTY: LivePatch = { removed: [], inserted: [] };

/** The state of one live query. `liveQuery` makes it. */
export class LiveQuery {
  /** The columns of the result. */
  readonly columns: readonly QueryColumn[];
  /** The part of the document that makes each change a full evaluation, or undefined. */
  readonly fullPart: LiveFullPart | undefined;
  private readonly query: QueryDocument;
  private readonly body: CheckedBody;
  private readonly filters: FilterLanguage;
  private readonly limits: QueryLimits;
  private readonly byId: boolean;
  private readonly tables: Map<string, LiveTable>;
  private arrivals = 0;
  private plan: LivePlan | undefined;
  /** The shown rows of the last full evaluation. With a plan, the plan has them. */
  private shown: readonly LiveRow[] = [];
  private stop: Extract<LiveChange, { ok: false }> | undefined;
  private at: number | undefined;

  /** This constructor keeps the rows and evaluates nothing. `liveQuery` checks the document first, and starts the query. */
  constructor(checked: { readonly query: QueryDocument; readonly columns: readonly QueryColumn[]; readonly bodies: ReadonlyMap<QueryBody, CheckedBody> }, tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage, options: LiveQueryOptions) {
    this.query = checked.query;
    this.columns = checked.columns;
    this.body = checked.bodies.get(checked.query)!;
    this.filters = filters;
    this.limits = options.limits ?? {};
    this.byId = options.rowOrder === "id";
    this.at = options.position;
    this.fullPart = fullPartOf(checked.query);
    this.tables = new Map(tablesOfQuery(checked.query).map((id) => [id, { fields: tables.get(id)!.fields, rows: new Map() }]));
    for (const [id, table] of this.tables) for (const row of tables.get(id)!.rows) table.rows.set(row.id, this.placed(row, table.rows.get(row.id)));
  }

  /** The position of the last change that this query applied, or of its start. */
  get position(): number | undefined {
    return this.at;
  }

  /** This function gives the shown rows with their keys. After a stop, they are the rows of the last good result. */
  rows(): readonly LiveRow[] {
    return this.plan?.rows() ?? this.shown;
  }

  /** This function gives the result as `evaluateQuery` gives it: the shown rows, or the limit that stopped the last change. */
  result(): QueryResult {
    if (this.stop !== undefined) return { ok: false, problems: this.stop.problems, ...(this.stop.stopped !== undefined && { stopped: this.stop.stopped }) };
    return { ok: true, columns: this.columns, rows: this.rows().map(({ row }) => row) };
  }

  /**
   * This function applies changed rows in their order, and gives the change of the shown rows.
   * With a `position` that is not after the position of this query, it does nothing, and the mode is `skipped`.
   */
  apply(changes: readonly QueryRowChange[], position?: number): LiveChange {
    return observeLive("change", () => {
      if (position !== undefined && this.at !== undefined && position <= this.at) return this.done("skipped", EMPTY, 0);
      const edits = changes.flatMap((change) => this.store(change));
      if (position !== undefined) this.at = position;
      if (edits.length === 0 && this.stop === undefined) return this.done("incremental", EMPTY, 0);
      if (this.plan === undefined) return this.full();
      try {
        this.checkSizes();
        for (const { table, sign, row } of edits) this.feed(this.plan, table, sign, row);
        const { read } = this.plan;
        return this.done("incremental", this.plan.patch(), read);
      } catch (error) {
        // The plan shows the rows of its last patch, so the full evaluation gives the change from them.
        this.shown = this.plan.rows();
        this.plan = undefined;
        if (!(error instanceof Stopped)) throw error;
        return this.full();
      }
    });
  }

  /** This function does the first evaluation. `liveQuery` calls it. */
  start(): LiveChange {
    return observeLive("start", () => this.full());
  }

  /** This function gives the result of a good change, with the facts for its span. */
  private done(mode: LiveMode, patch: LivePatch, rowsRead: number): LiveOutcome {
    const rows = this.plan?.size ?? this.shown.length;
    return { change: { ok: true, mode, ...patch }, tables: this.tables.size, rowsRead, rows };
  }

  /** This function puts one changed row into its table. It gives the edits for the plan: the old row goes, then the new row comes. */
  private store({ table, id, values }: QueryRowChange): Edit[] {
    const rows = this.tables.get(table)?.rows;
    const old = rows?.get(id);
    const edits: Edit[] = old === undefined ? [] : [{ table, sign: -1, row: old }];
    if (values === undefined) rows?.delete(id);
    else if (rows !== undefined) {
      const row = this.placed({ id, values }, old);
      rows.set(id, row);
      edits.push({ table, sign: 1, row });
    }
    return edits;
  }

  /** This function gives a row its place: its id, the place of the row that it replaces, or the end of the table. */
  private placed(row: QueryRow, old: PlacedRow | undefined): PlacedRow {
    return { row, place: this.byId ? row.id : (old?.place ?? this.arrivals++) };
  }

  /** This function stops the query when a table has more rows than the limit, as the evaluator does. */
  private checkSizes(): void {
    for (const { rows } of this.tables.values()) if (rows.size > (this.limits.rows ?? MAX_QUERY_ROWS)) throw new Stopped("rows");
  }

  /** This function gives an edit to each place of the plan that reads the table. */
  private feed(plan: LivePlan, table: string, sign: 1 | -1, row: PlacedRow): void {
    for (const [ref, one] of tableRefsOf(this.query).entries()) if (one.table === table) plan.change(ref, sign, row);
  }

  /** This function makes a new plan from the tables, or gives undefined when the document has no plan or a limit stops it. */
  private load(): { readonly plan: LivePlan; readonly read: number } | undefined {
    if (this.fullPart !== undefined) return undefined;
    try {
      this.checkSizes();
      const plan = new LivePlan(this.query, this.columns, this.body, new Map([...this.tables].map(([id, { fields }]) => [id, fields])), this.filters, this.limits);
      // The joined tables come first. Thus each row of the first table meets all its matches one time.
      for (const [ref, { table }] of [...tableRefsOf(this.query).entries()].toReversed()) for (const row of this.tables.get(table)!.rows.values()) plan.change(ref, 1, row);
      const { read } = plan;
      plan.patch();
      return { plan, read };
    } catch (error) {
      if (!(error instanceof Stopped)) throw error;
      return undefined;
    }
  }

  /** This function evaluates the query over all the rows: with a new plan, or with the reference evaluator when there is none. */
  private full(): LiveOutcome {
    const before = this.shown;
    const loaded = this.load();
    if (loaded !== undefined) {
      this.plan = loaded.plan;
      this.stop = undefined;
      this.shown = [];
      return this.done("full", patchOf(before, this.plan.rows()), loaded.read);
    }
    const tables = new Map([...this.tables].map(([id, { fields, rows }]) => [id, { fields, rows: this.inOrder(rows) }] as const));
    const result = evaluateQuery(this.query, tables, this.filters, this.limits);
    const rowsRead = [...tables.values()].reduce((sum, { rows }) => sum + rows.length, 0);
    if (!result.ok) {
      this.stop = { mode: "full", ...result };
      return { change: this.stop, tables: this.tables.size, rowsRead, rows: 0 };
    }
    this.stop = undefined;
    this.shown = keyedRows(result.rows);
    return this.done("full", patchOf(before, this.shown), rowsRead);
  }

  private inOrder(rows: ReadonlyMap<string, PlacedRow>): QueryRow[] {
    const all = [...rows.values()];
    return (this.byId ? all.toSorted((a, b) => comparePlaces([a.place], [b.place])) : all).map(({ row }) => row);
  }
}

/** This function gives the rows of a full evaluation their keys: the text of the cells and the count of the equal rows before. */
function keyedRows(rows: Extract<QueryResult, { ok: true }>["rows"]): LiveRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const text = JSON.stringify(Object.values(row));
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return { key: `${text}#${count}`, row };
  });
}

/** This function gives the change from one list of shown rows to another. A row with the same key, cells and order is not in it. */
function patchOf(before: readonly LiveRow[], after: readonly LiveRow[]): LivePatch {
  const same = (a: LiveRow, b: LiveRow | undefined): boolean => b !== undefined && Object.entries(a.row).every(([name, cell]) => Object.is(cell, b.row[name]));
  const [old, fresh] = [new Map(before.map((one) => [one.key, one])), new Map(after.map((one) => [one.key, one]))];
  const goes = new Set(before.filter((one) => !same(one, fresh.get(one.key))).map((one) => one.key));
  const removed: { key: string; at: number }[] = [];
  const inserted: (LiveRow & { at: number })[] = [];
  let i = 0;
  for (const [at, one] of after.entries()) {
    const stays = (): boolean => old.has(one.key) && !goes.has(one.key);
    // Each old row before this one moves or goes, so that the rest keeps its order.
    while (stays() && before[i]!.key !== one.key) {
      goes.add(before[i]!.key);
      removed.push({ key: before[i]!.key, at: i++ });
    }
    if (stays()) i += 1;
    else inserted.push({ ...one, at });
  }
  for (; i < before.length; i++) removed.push({ key: before[i]!.key, at: i });
  return { removed, inserted };
}

/** This function applies a patch to a list of shown rows, and gives the new list. A page or a table that keeps the rows of a live query uses it. */
export function applyLivePatch(rows: readonly LiveRow[], { removed, inserted }: LivePatch): LiveRow[] {
  const gone = new Set(removed.map(({ at }) => at));
  const kept = rows.filter((_, at) => !gone.has(at));
  const result: LiveRow[] = [];
  let next = 0;
  for (const { at, key, row } of inserted) {
    while (result.length < at) result.push(kept[next++]!);
    result.push({ key, row });
  }
  return [...result, ...kept.slice(next)];
}

/** This function gives the keys that a patch brings into the shown rows, and the keys that leave them. A row that only moves or changes is in none of the two. */
export function crossingsOf({ removed, inserted }: LivePatch): { readonly entered: readonly string[]; readonly left: readonly string[] } {
  const [gone, come] = [new Set(removed.map(({ key }) => key)), new Set(inserted.map(({ key }) => key))];
  return { entered: [...come].filter((key) => !gone.has(key)), left: [...gone].filter((key) => !come.has(key)) };
}

/**
 * This function starts a live query over the rows of its tables. A bad document gives its problems.
 * The start can stop at a limit: `result` then gives the problem, and a later change starts the query again.
 *
 * `tables` and `filters` are those of `evaluateQuery`. The query keeps its own copy of the list of rows, and it does not change its input.
 */
export function liveQuery(value: unknown, tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage, options: LiveQueryOptions = {}): LiveQueryStart {
  const checked = checkSources(value, new Map([...tables].map(([id, table]) => [id, table.fields])), filters);
  if (!checked.ok) return checked;
  const live = new LiveQuery(checked, tables, filters, options);
  live.start();
  return { ok: true, live };
}
