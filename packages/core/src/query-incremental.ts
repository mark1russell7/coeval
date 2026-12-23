/**
 * The incremental plan of a kept query (`query/1`): a changed row of a table changes only the groups that it touches.
 *
 * The result of the plan is equal to the result of `evaluateQuery` over the current rows. The rows of each table are then in the order of their ids.
 * This is also true for a query that a limit on the rows stops. These rules make it so:
 *
 * - Each join keeps its two sides by the key of the join. A changed row on one side finds its partners on the other side, and the join reads no other row.
 *   A `left` join also keeps the rows with no partner. The first partner of a row removes the row with no partner, and the last one brings it back.
 * - A joined row has one key: the ids of its rows, in the order of the joins. The order of the keys is the order of the rows in the evaluator.
 * - The steps on one joined row (`compute` and `where`) and the steps after the totals are the code of the evaluator. They have no second copy here.
 * - Each group keeps its joined rows and the state of its totals. A change removes the old joined row and adds the new one.
 *   `count` goes forward and back. `sum` and `mean` do too, while each cell is a safe whole number and the sum of the sizes is safe. The result is then exact.
 * - Other numbers, `median` and `percentile` compute their total again from the rows of the changed group only.
 *   `min` and `max` do it when the last cell with the value of the total goes away.
 * - The groups are few in comparison with the rows. So the steps after the totals (`having`, `windows`, `order`, `limit`, `select`) read all the groups at each change.
 *
 * The plan has no I/O, and its caller keeps the rows of the store. Each change makes one span (query-telemetry.ts).
 */

import { docEquals } from "./doc.ts";
import { checkSources, plainFilter, tablesOfQuery, type CheckedBody, type FilterLanguage, type QueryBody, type QueryCell, type QueryColumn, type QueryDocument, type QueryField, type QueryJoin, type QueryProblem, type QueryResult, type QueryTable, type QueryTotal } from "./query-document.ts";
import { cellAt, Evaluation, finite, keyOf, resultOf, totalOf, withCell, type Cells, type QueryLimits, type QueryRow, type QueryTableData } from "./query-evaluate.ts";
import { applySpan } from "./query-telemetry.ts";

/** The answer of `incrementalFit`: the query fits the plan, or the first part that does not fit. */
export type IncrementalFit = { readonly ok: true } | { readonly ok: false; readonly part: string };

/** One change of a row of a table: the new row, or no row for a removed row. */
export interface IncrementalRowChange {
  readonly id: string;
  readonly row: QueryRow | undefined;
}

/** The kept state of one query. `startIncremental` makes it. */
export interface IncrementalQuery {
  readonly query: QueryDocument;
  readonly columns: readonly QueryColumn[];
  /** The result over the current rows. It is a problem with `stopped` when a limit stopped the last change. */
  readonly result: QueryResult;
  /** This function gives the current rows of a table of the query, by id. `rowChangesOf` compares them with the rows of the store. */
  readonly rowsOf: (table: string) => ReadonlyMap<string, QueryRow>;
  /**
   * This function applies the changes of the rows of each table, and gives the new result. For two changes of one id, the last one applies.
   * The plan keeps the row objects, so do not change a row in place. Give a new row.
   * After a stop at a limit, the next call computes the result again from all the rows of the plan.
   */
  readonly apply: (changes: ReadonlyMap<string, readonly IncrementalRowChange[]>, limits?: QueryLimits) => QueryResult;
}

/** The answer of `startIncremental`: the plan, the part of the query that does not fit, or the problems of the document. */
export type IncrementalStart = { readonly ok: true; readonly plan: IncrementalQuery } | { readonly ok: false; readonly part: string } | { readonly ok: false; readonly problems: readonly QueryProblem[] };

/**
 * This function tells if a query fits the plan. Such a query has a `group`. It reads only tables of the store, and it has only inner and left joins.
 * A query that does not fit gives its first part that does not fit. The caller then evaluates it in full.
 */
export function incrementalFit(query: QueryDocument): IncrementalFit {
  const { from, joins = [], where = {}, group } = query;
  const parts: readonly (readonly [string, boolean])[] = [
    ["with", query.with !== undefined],
    ["sets", query.sets !== undefined],
    ["a query in a query", [from, ...joins].some((ref) => ref.query !== undefined) || [where, group?.having ?? {}].some((filter) => plainFilter(filter).members.length > 0)],
    ["a right or full join", joins.some(({ kind }) => kind === "right" || kind === "full")],
    ["unwind", query.unwind !== undefined],
    ["no group", group === undefined],
  ];
  const part = parts.find(([, has]) => has);
  return part === undefined ? { ok: true } : { ok: false, part: part[0] };
}

/**
 * This function gives the changes from the kept rows of a table to its current rows. They are the new rows, the changed rows and the removed rows.
 * A row with equal values is not a change. For two rows with one id, the last one applies.
 */
export function rowChangesOf(before: ReadonlyMap<string, QueryRow>, after: readonly QueryRow[]): IncrementalRowChange[] {
  const current = new Map(after.map((row) => [row.id, row]));
  const changed = [...current.values()].filter((row) => {
    const old = before.get(row.id);
    return old === undefined || (old !== row && !docEquals(old.values, row.values));
  });
  return [...changed.map((row) => ({ id: row.id, row })), ...[...before.keys()].filter((id) => !current.has(id)).map((id) => ({ id, row: undefined }))];
}

/** This function checks a document and starts its plan over the rows of its tables. For two rows with one id, the last one applies. */
export function startIncremental(value: unknown, tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage, limits: QueryLimits = {}): IncrementalStart {
  const checked = checkSources(value, new Map([...tables].map(([id, { fields }]) => [id, fields])), filters);
  if (!checked.ok) return checked;
  const fit = incrementalFit(checked.query);
  if (!fit.ok) return fit;
  const plan = new Plan(checked.query, checked.columns, checked.bodies, tables, filters);
  plan.apply(new Map(tablesOfQuery(checked.query).map((id) => [id, tables.get(id)!.rows.map((row) => ({ id: row.id, row }))])), limits);
  return { ok: true, plan };
}

/** The key of a joined row, for the rows that go through the steps of the evaluator. */
const JOINED = /* @__PURE__ */ Symbol("the key of a joined row");

/**
 * This function gives the text of an id in the key of a joined row. The order of the keys is the order of the lists of ids.
 * For that, each text has an end that is less than each other character. The first character of that end is escaped in the id.
 */
const idText = (id: string): string => `${id.replaceAll("\0", "\0\u0001")}\0\0`;
/** The text in the place of the id for a row with no partner. No id has this text. */
const NO_PARTNER = "\0\u0002";

/** The step after a join. It gets each joined row that comes (`isNew`) or goes. */
type Next = (key: string, cells: Cells, isNew: boolean) => void;

/** This function adds a row below the key of the join, or removes it. A key with no row goes away. */
function keep(side: Map<string, Map<string, Cells>>, on: string, key: string, cells: Cells | undefined): void {
  const rows = side.get(on);
  if (cells !== undefined) {
    if (rows === undefined) side.set(on, new Map([[key, cells]]));
    else rows.set(key, cells);
  } else if (rows?.delete(key) === true && rows.size === 0) side.delete(on);
}

/** One inner or left join, with the rows of its two sides by the key of the join. */
class JoinStep {
  /** The count of the joined rows. */
  size = 0;
  private readonly lefts = new Map<string, Map<string, Cells>>();
  private readonly rights = new Map<string, Map<string, Cells>>();
  private readonly join: QueryJoin;
  private readonly next: Next;

  constructor(join: QueryJoin, next: Next) {
    this.join = join;
    this.next = next;
  }

  /** This function gives the key of the join of a row. A row with a missing cell has no key, and thus no partner. */
  private keyOf(row: Cells, side: "left" | "right"): string | undefined {
    const columns = this.join.on.map((pair) => pair[side]);
    return columns.some((column) => cellAt(row, column) === undefined) ? undefined : keyOf(row, columns);
  }

  private give(key: string, cells: Cells, isNew: boolean): void {
    this.size += isNew ? 1 : -1;
    this.next(key, cells, isNew);
  }

  /** This function adds or removes a row of the tables before the join. */
  left(key: string, cells: Cells, isNew: boolean): void {
    const on = this.keyOf(cells, "left");
    if (on !== undefined) keep(this.lefts, on, key, isNew ? cells : undefined);
    const partners = on === undefined ? undefined : this.rights.get(on);
    if (partners === undefined) {
      if (this.join.kind === "left") this.give(key + NO_PARTNER, cells, isNew);
      return;
    }
    for (const [id, right] of partners) this.give(key + id, { ...cells, ...right }, isNew);
  }

  /** This function adds or removes a row of the table of the join. */
  right(id: string, cells: Cells, isNew: boolean): void {
    const on = this.keyOf(cells, "right");
    if (on === undefined) return;
    const partners = [...(this.lefts.get(on) ?? [])];
    const alone = (): void => {
      if (this.join.kind === "left" && !this.rights.has(on)) for (const [key, left] of partners) this.give(key + NO_PARTNER, left, !isNew);
    };
    // The row with no partner goes before the first partner comes, and it comes after the last partner goes. So no count is too high between them.
    if (isNew) alone();
    for (const [key, left] of partners) this.give(key + id, { ...left, ...cells }, isNew);
    keep(this.rights, on, id, isNew ? cells : undefined);
    if (!isNew) alone();
  }
}

/** The state of one total of one group. `sum` and `size` are for `sum` and `mean`, and `extreme` and `same` are for `min` and `max`. */
interface TotalState {
  /** The count of the cells with a value. */
  count: number;
  /** The count of the cells that are not safe whole numbers. */
  loose: number;
  /** The sum of the safe whole numbers. */
  sum: number;
  /** The sum of the sizes of the safe whole numbers. It is a limit of each partial sum in each order. */
  size: number;
  /** The total, when a cell has a value. */
  extreme: QueryCell | undefined;
  /** The count of the cells that are the value of `extreme`. */
  same: number;
  /** This value is true when the state does not hold the total, and the group must read its rows again. */
  stale: boolean;
}

/** One group: its joined rows by their key, the first key, and the state of each total. */
interface GroupState {
  readonly members: Map<string, Cells>;
  first: string | undefined;
  readonly totals: readonly TotalState[];
  /** The cells of `by` and the totals. */
  cells: Cells;
}

/** The totals that a group keeps with no read of its other rows. The other ones read the rows of the changed group. */
const isSum = ({ fn }: QueryTotal): boolean => fn === "sum" || fn === "mean";
const isExtreme = ({ fn }: QueryTotal): boolean => fn === "min" || fn === "max";

/** This function adds the cell of a new row to a total, or removes the cell of an old one. */
function count(total: QueryTotal, state: TotalState, cell: QueryCell, step: 1 | -1, compare: FilterLanguage["compareStorageValues"]): void {
  state.count += step;
  if (isSum(total)) {
    if (!Number.isSafeInteger(cell)) state.loose += step;
    else {
      state.sum += step * (cell as number);
      state.size += step * Math.abs(cell as number);
      if (state.size > Number.MAX_SAFE_INTEGER) state.stale = true;
    }
  } else if (isExtreme(total) && !state.stale) {
    const order = state.extreme === undefined ? undefined : compare(cell, state.extreme);
    if (Object.is(cell, state.extreme)) {
      state.same += step;
      state.stale = state.same === 0;
    } else if (order === 0) {
      // Two values with one place in the order: the first row decides, for example with 0 and -0.
      state.stale = true;
    } else if (step === 1 && (order === undefined || (total.fn === "min" ? order < 0 : order > 0))) {
      state.extreme = cell;
      state.same = 1;
    }
  }
}

/** The plan of one query. */
class Plan implements IncrementalQuery {
  readonly query: QueryDocument;
  readonly columns: readonly QueryColumn[];
  result: QueryResult;
  private readonly bodies: ReadonlyMap<QueryBody, CheckedBody>;
  private readonly filters: FilterLanguage;
  private readonly fields: ReadonlyMap<string, readonly QueryField[]>;
  private readonly source: ReadonlyMap<string, Map<string, QueryRow>>;
  private readonly by: readonly string[];
  private readonly totals: readonly QueryTotal[];
  private joins: JoinStep[] = [];
  /** The rows that passed `where`: the key of the group of each joined row. */
  private readonly places = new Map<string, string>();
  private readonly groups = new Map<string, GroupState>();
  /** The joined rows that changed in this call. A row that went away has no cells. */
  private readonly pending = new Map<string, Cells | undefined>();
  /** The steps of the evaluator with the limits of this call. */
  private steps: Evaluation;
  /** This value is true when the state does not agree with the rows: before the first change, and after a stop. */
  private stale = true;
  /** This value is true while new rows come. Only then is each count at most the count at the end, so a limit applies to it. */
  private adding = false;

  constructor(query: QueryDocument, columns: readonly QueryColumn[], bodies: ReadonlyMap<QueryBody, CheckedBody>, tables: ReadonlyMap<string, QueryTableData>, filters: FilterLanguage) {
    this.query = query;
    this.columns = columns;
    this.result = { ok: true, columns, rows: [] };
    this.bodies = bodies;
    this.filters = filters;
    const read = tablesOfQuery(query);
    this.fields = new Map(read.map((id) => [id, tables.get(id)!.fields]));
    this.source = new Map(read.map((id) => [id, new Map<string, QueryRow>()]));
    this.by = query.group?.by ?? [];
    this.totals = query.group?.totals ?? [];
    this.steps = this.evaluation({});
  }

  private evaluation(limits: QueryLimits): Evaluation {
    return new Evaluation(new Map(), this.filters, limits, this.bodies, []);
  }

  rowsOf(table: string): ReadonlyMap<string, QueryRow> {
    return this.source.get(table) ?? new Map();
  }

  apply(changes: ReadonlyMap<string, readonly IncrementalRowChange[]>, limits: QueryLimits = {}): QueryResult {
    const span = applySpan();
    try {
      const full = this.stale;
      const removed = new Map<string, readonly QueryRow[]>();
      const added = new Map<string, readonly QueryRow[]>();
      for (const [table, rows] of this.source) {
        const last = new Map((changes.get(table) ?? []).map(({ id, row }) => [id, row]));
        removed.set(table, [...last.keys()].flatMap((id) => rows.get(id) ?? []));
        for (const [id, row] of last) {
          if (row === undefined) rows.delete(id);
          else rows.set(id, row);
        }
        added.set(table, full ? [...rows.values()] : [...last.values()].filter((row) => row !== undefined));
      }
      // The state agrees with the rows only at the end of this call. A stop or an error leaves it stale.
      this.stale = true;
      this.steps = this.evaluation(limits);
      if (full) this.restart();
      let touched: ReadonlySet<GroupState> = new Set();
      let joined = 0;
      const sources = this.bodies.get(this.query)!.sources;
      this.result = resultOf(this.query, this.columns, sources, this.steps, limits, () => {
        if (!full) this.change(removed, false);
        this.change(added, true);
        joined = this.pending.size;
        touched = this.settle();
        return this.steps.finished(this.query, this.grouped());
      });
      this.stale = !this.result.ok;
      const rows = this.result.ok ? this.result.rows.length : 0;
      span.end({ outcome: this.result.ok ? "done" : "stopped", tables: this.source.size, rowsRead: this.steps.rowsRead, rows, rowsJoined: joined, groups: touched.size, full });
      return this.result;
    } catch (error) {
      this.stale = true;
      span.fail(error);
      throw error;
    } finally {
      this.pending.clear();
    }
  }

  /** This function makes an empty state: the joins, the groups and the places of the joined rows. */
  private restart(): void {
    const joins = this.query.joins ?? [];
    this.joins = [];
    // Each join gives its rows to the next one, so the last join is made first.
    for (const [i, join] of [...joins.entries()].toReversed()) this.joins[i] = new JoinStep(join, this.nextOf(i + 1));
    this.places.clear();
    this.groups.clear();
    // With no `by`, all the rows are one group, also when there is no row.
    if (this.by.length === 0) this.groups.set(keyOf({}, []), this.freshGroup());
  }

  /** This function gives the step after the tables before a join. After the last join, it keeps the joined row for the groups. */
  private nextOf(i: number): Next {
    return (key, cells, isNew) => {
      this.steps.guard(this.adding ? this.joins[i - 1]?.size : 0);
      const step = this.joins[i];
      if (step !== undefined) step.left(key, cells, isNew);
      else this.pending.set(key, isNew ? { ...cells, [JOINED]: key } : undefined);
    };
  }

  /** This function takes the changed rows of each table through the joins. The caller removes all old rows before it adds a new row. */
  private change(rows: ReadonlyMap<string, readonly QueryRow[]>, isNew: boolean): void {
    this.adding = isNew;
    const { from, joins = [] } = this.query;
    const place = (ref: QueryTable, put: Next): void => {
      if (isNew) this.steps.guard(this.source.get(ref.table)!.size);
      const read = this.steps.readerOf(ref, this.fields.get(ref.table)!);
      for (const row of rows.get(ref.table)!) put(idText(row.id), read(row), isNew);
    };
    place(from, this.nextOf(0));
    for (const [i, join] of joins.entries()) place(join, (id, cells) => this.joins[i]!.right(id, cells, isNew));
  }

  private freshGroup(): GroupState {
    return { members: new Map(), first: undefined, totals: this.totals.map(() => ({ count: 0, loose: 0, sum: 0, size: 0, extreme: undefined, same: 0, stale: false })), cells: {} };
  }

  /** This function takes the changed joined rows out of their groups and into their new groups. It gives the groups that changed, with their new cells. */
  private settle(): ReadonlySet<GroupState> {
    // A group with no `by` has cells also before its first row.
    const touched = new Set<GroupState>([...this.groups.values()].filter((group) => group.members.size === 0));
    for (const key of this.pending.keys()) {
      const place = this.places.get(key);
      if (place === undefined) continue;
      const group = this.groups.get(place)!;
      this.put(group, group.members.get(key)!, -1);
      group.members.delete(key);
      if (group.first === key) group.first = undefined;
      this.places.delete(key);
      touched.add(group);
    }
    const fresh = [...this.pending.values()].filter((cells) => cells !== undefined);
    for (const cells of this.steps.passed(this.query, fresh)) {
      const key = (cells as { readonly [JOINED]: string })[JOINED];
      const place = keyOf(cells, this.by);
      let group = this.groups.get(place);
      if (group === undefined) this.groups.set(place, (group = this.freshGroup()));
      // A group that lost its first row looks for the new one at the end, over all its rows.
      if (group.members.size === 0 || (group.first !== undefined && key < group.first)) group.first = key;
      group.members.set(key, cells);
      this.put(group, cells, 1);
      this.places.set(key, place);
      touched.add(group);
    }
    for (const group of touched) {
      if (group.members.size > 0 || this.by.length === 0) this.total(group);
      else this.groups.delete(keyOf(group.cells, this.by));
    }
    return touched;
  }

  /** This function adds the cells of a row to the totals of its group, or removes them. */
  private put(group: GroupState, cells: Cells, step: 1 | -1): void {
    for (const [i, total] of this.totals.entries()) {
      const cell = total.column === undefined ? undefined : cellAt(cells, total.column);
      if (cell !== undefined) count(total, group.totals[i]!, cell, step, this.filters.compareStorageValues);
    }
  }

  /** This function gives a changed group its cells. A total that its state does not hold reads the rows of the group, in the order of their keys. */
  private total(group: GroupState): void {
    this.steps.guard();
    const { members } = group;
    if (group.first === undefined) for (const key of members.keys()) if (group.first === undefined || key < group.first) group.first = key;
    let ordered: readonly Cells[] | undefined;
    const rows = (): readonly Cells[] => (ordered ??= [...members.keys()].sort().map((key) => members.get(key)!));
    const compare = this.filters.compareStorageValues;
    const first = group.first === undefined ? {} : members.get(group.first)!;
    group.cells = this.by.reduce<Cells>((cells, column) => withCell(cells, column, cellAt(first, column)), {});
    for (const [i, total] of this.totals.entries()) {
      const state = group.totals[i]!;
      if (state.stale) this.countAgain(total, state, rows());
      group.cells = withCell(group.cells, total.as, this.valueOf(total, state, members.size) ?? (state.count === 0 ? undefined : totalOf(total, rows(), compare)));
    }
  }

  /** This function makes the state of a total again from the rows of its group. */
  private countAgain(total: QueryTotal, state: TotalState, rows: readonly Cells[]): void {
    Object.assign(state, { count: 0, loose: 0, sum: 0, size: 0, extreme: undefined, same: 0, stale: false });
    const cells = rows.map((row) => cellAt(row, total.column!)).filter((cell) => cell !== undefined);
    const compare = this.filters.compareStorageValues;
    if (isExtreme(total)) {
      state.count = cells.length;
      state.extreme = totalOf(total, rows, compare);
      state.same = cells.filter((cell) => Object.is(cell, state.extreme)).length;
      // Another cell with the same place in the order can become the first one.
      state.stale = cells.some((cell) => !Object.is(cell, state.extreme) && compare(cell, state.extreme) === 0);
    } else for (const cell of cells) count(total, state, cell, 1, compare);
  }

  /** This function gives a total from its state. With no value, the total has no cell or it must read the rows of the group. */
  private valueOf(total: QueryTotal, state: TotalState, size: number): QueryCell | undefined {
    if (total.column === undefined) return size;
    if (total.fn === "count") return state.count;
    if (state.count === 0) return undefined;
    if (isExtreme(total)) return state.extreme;
    if (!isSum(total) || state.loose > 0 || state.stale) return undefined;
    return finite(total.fn === "sum" ? state.sum : state.sum / state.count);
  }

  /** This function gives the cells of each group, in the order of the first joined row of each group. */
  private grouped(): readonly Cells[] {
    const groups = [...this.groups.values()];
    return groups.sort((a, b) => ((a.first ?? "") < (b.first ?? "") ? -1 : 1)).map((group) => group.cells);
  }
}
