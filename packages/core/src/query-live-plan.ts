/**
 * The plan of a live query: the state of each step, and the change of the result for changed rows of the tables.
 *
 * - Each join keeps its rows by the values of its columns, on the two sides. A changed row meets only the rows with its values.
 * - `compute`, `where`, `group.compute` and `group.having` are the functions of the reference evaluator, on the changed rows and groups only.
 * - `unwind` gives a changed row one row for each element of its lists.
 * - A group keeps the states of its totals (query-live-totals.ts).
 * - `distinct` keeps the rows of the result with equal cells in the order of their places, and shows the first one.
 * - The result is one sorted list (query-live-order.ts). A limit shows its first rows.
 *
 * The order of the evaluator is the order of the places. The place of a row has one part for each table and one part for each list of `unwind`.
 * A group has the place of its first row.
 */
import { MAX_QUERY_ROWS, aliasOf, columnsOfTable, FILTER_POLICY, isCellOf, queriesIn, QUERY_LIST_TYPE, type FilterLanguage, type QueryBody, type QueryCell, type QueryColumn, type QueryColumnType, type QueryDocument, type QueryFilter, type QueryJoin, type QueryTable, type QueryTables, type QueryUnwind, type CheckedBody } from "./query-document.ts";
import { cellAt, cellsOfRow, computed, keyOf, rowOfTuple, Stopped, tupleKey, withCell, type Cells, type QueryLimits, type QueryRow, type Tuple } from "./query-evaluate.ts";
import { itemAt, itemsOf, placeIn, sizeOf, sortedList, withItem, withoutItem, type SortedList } from "./query-live-order.ts";
import { comparePlaces, liveTotals, type LiveTotal, type Member, type Place } from "./query-live-totals.ts";

/** One row that a live query shows, with its key. */
export interface LiveRow {
  /**
   * The key of the row: the id of its table row. A join has its ids as a JSON list, and `unwind` adds the place of each element to that list.
   * A group has the values of `by` as a JSON list, and a row of `distinct` has its cells as a JSON list.
   */
  readonly key: string;
  readonly row: Readonly<Record<string, QueryCell | null>>;
}

/** The change of the shown rows. `applyLivePatch` applies it to a list. */
export interface LivePatch {
  /** The rows that leave their place, each with its index before the change, from the first to the last. */
  readonly removed: readonly { readonly key: string; readonly at: number }[];
  /** The rows that get a place, each with its index after the change, from the first to the last. A changed or moved row is in the two lists. */
  readonly inserted: readonly (LiveRow & { readonly at: number })[];
}

/** One row of a table with its place in the table. */
export interface PlacedRow {
  readonly place: number | string;
  readonly row: QueryRow;
}

/** One row during the steps before `group`: the id of its row in each table, its place and its cells. After `unwind`, the ids also have the places of the elements. */
interface PlanRow extends Member {
  readonly ids: readonly (string | number | null)[];
}

/** One row of the result before the limit. */
interface OutRow {
  readonly key: string;
  readonly place: Place;
  readonly order: Tuple;
  readonly tuple: Tuple;
}

type Sign = 1 | -1;
type Emit = (sign: Sign, row: PlanRow) => void;

/** The rows of one side of a join, by the text of the values of its columns. */
class Side {
  private readonly rows = new Map<string, Map<string, PlanRow>>();
  private readonly columns: readonly string[];
  readonly keepsAlone: boolean;

  constructor(columns: readonly string[], keepsAlone: boolean) {
    this.columns = columns;
    this.keepsAlone = keepsAlone;
  }

  /** This function gives the text of the values, or undefined for a row that matches nothing because a cell has no value. */
  keyOf(row: PlanRow): string | undefined {
    return this.columns.some((column) => cellAt(row.cells, column) === undefined) ? undefined : keyOf(row.cells, this.columns);
  }

  at(key: string): readonly PlanRow[] {
    return [...(this.rows.get(key)?.values() ?? [])];
  }

  /** This function adds or removes a row, and tells if it is the first row or was the last row of its values. */
  change(sign: Sign, key: string, row: PlanRow): boolean {
    const rows = this.rows.get(key) ?? new Map<string, PlanRow>();
    const id = JSON.stringify(row.ids);
    if (sign === 1) rows.set(id, row);
    else rows.delete(id);
    if (rows.size === 0) this.rows.delete(key);
    else this.rows.set(key, rows);
    return rows.size === (sign === 1 ? 1 : 0);
  }
}

/** One join: the rows of its two sides, and the count of its rows. */
class LiveJoin {
  private readonly left: Side;
  private readonly right: Side;
  private readonly emit: Emit;

  constructor(join: QueryJoin, emit: Emit) {
    const kind = join.kind ?? "inner";
    this.left = new Side(join.on.map((pair) => pair.left), kind === "left" || kind === "full");
    this.right = new Side(join.on.map((pair) => pair.right), kind === "right" || kind === "full");
    this.emit = emit;
  }

  /** This function takes a change of a row of one side. `isLeft` tells the side. */
  change(isLeft: boolean, sign: Sign, row: PlanRow): void {
    const [own, other] = isLeft ? [this.left, this.right] : [this.right, this.left];
    const key = own.keyOf(row);
    const matches = key === undefined ? [] : other.at(key);
    const edge = key !== undefined && own.change(sign, key, row);
    // The rows of the other side are alone until the first match comes, and again after the last match goes.
    const alone = edge && other.keepsAlone ? matches : [];
    if (sign === 1) for (const match of alone) this.emit(-1, joinedRow(isLeft ? undefined : match, isLeft ? match : undefined));
    if (matches.length === 0 && own.keepsAlone) this.emit(sign, joinedRow(isLeft ? row : undefined, isLeft ? undefined : row));
    for (const match of matches) this.emit(sign, joinedRow(isLeft ? row : match, isLeft ? match : row));
    if (sign === -1) for (const match of alone) this.emit(1, joinedRow(isLeft ? undefined : match, isLeft ? match : undefined));
  }
}

/** This function gives the row of a join from the rows of its two sides. The ids and the place of the row of the new table have `null` for each table before it. */
function joinedRow(left: PlanRow | undefined, right: PlanRow | undefined): PlanRow {
  if (left === undefined) return right!;
  const last = right === undefined ? null : right.ids.at(-1)!;
  return { ids: [...left.ids, last], place: [...left.place, right === undefined ? null : right.place.at(-1)!], cells: { ...left.cells, ...right?.cells } };
}

/** This function gives one row for each element of a list, as the evaluator does. A row with no element stays with `keep`, and its place in the list is `null`. */
function unwoundRows({ ids, place, cells }: PlanRow, { column, as, keep }: QueryUnwind, type: QueryColumnType): PlanRow[] {
  const list: unknown = cellAt(cells, column);
  const elements: readonly unknown[] = Array.isArray(list) ? list : [];
  if (elements.length === 0) return keep === true ? [{ ids: [...ids, null], place: [...place, null], cells }] : [];
  return elements.map((element, i) => ({ ids: [...ids, i], place: [...place, i], cells: withCell(cells, as, isCellOf(type, element) ? element : undefined) }));
}

/** One group: its rows, the states of its totals, and its row in the result. */
interface LiveGroup {
  members: SortedList<PlanRow>;
  readonly totals: readonly LiveTotal[];
}

/**
 * A part of a document that a change cannot update alone. `query` is a query in the place of a table, or in `$in` and `$nin`.
 * No document gives `unwind` and `distinct`, because the plan has them (D393). The two names stay for the code that reads them.
 */
export type LiveFullPart = "with" | "sets" | "query" | "unwind" | "windows" | "distinct";

/** This function gives the first part of a document that a change cannot update alone, or undefined when the plan fits the document. */
export function fullPartOf(query: QueryDocument): LiveFullPart | undefined {
  const parts: readonly (readonly [LiveFullPart, boolean])[] = [
    ["with", query.with !== undefined],
    ["sets", query.sets !== undefined],
    ["query", queriesIn(query).length > 0],
    ["windows", query.windows !== undefined],
  ];
  return parts.find(([, has]) => has)?.[0];
}

/** This function gives the tables of a query in the order of `from` and `joins`, each time that the query names one. */
export function tableRefsOf(query: QueryBody): readonly QueryTable[] {
  return [query.from, ...(query.joins ?? [])];
}

/** The plan of one good document that `fullPartOf` gives no part for. The first change of the rows is the load of the tables. */
export class LivePlan {
  /** The count of the rows that the steps read since the last patch: the rows of the tables and of the joins. */
  read = 0;
  private readonly query: QueryDocument;
  private readonly columns: readonly QueryColumn[];
  private readonly sources: readonly string[];
  /** The type of the elements of each list of `unwind`. */
  private readonly elements: readonly QueryColumnType[];
  private readonly tables: QueryTables;
  private readonly limits: QueryLimits;
  private readonly compare: FilterLanguage["compareStorageValues"];
  private readonly where: (row: unknown) => boolean;
  private readonly having: (row: unknown) => boolean;
  private readonly joins: LiveJoin[] = [];
  /** The count of the rows after each join. */
  private readonly sizes: number[] = [];
  /** The count of the rows after each list of `unwind`. */
  private readonly unwound: number[];
  private readonly groups = new Map<string, LiveGroup>();
  private out: SortedList<OutRow>;
  /** With `distinct`: the row of each key, and the rows with equal cells in the order of their places. */
  private readonly origins = new Map<string, OutRow>();
  private readonly equals = new Map<string, SortedList<OutRow>>();
  /** The row of the result with each key, for the changes after the last patch and for the removal of a row. */
  private readonly outs = new Map<string, OutRow>();
  /** The rows of the result before the changes after the last patch, by their key. */
  private readonly before = new Map<string, OutRow | undefined>();
  private readonly touched = new Set<string>();

  constructor(query: QueryDocument, columns: readonly QueryColumn[], { sources, elements }: Pick<CheckedBody, "sources" | "elements">, tables: QueryTables, filters: FilterLanguage, limits: QueryLimits) {
    this.query = query;
    this.columns = columns;
    this.sources = sources;
    this.elements = elements;
    this.unwound = elements.map(() => 0);
    this.tables = tables;
    this.limits = limits;
    this.compare = filters.compareStorageValues;
    const passes = (filter: QueryFilter | undefined): ((row: unknown) => boolean) => (filter === undefined ? () => true : filters.compileSelector(filter, FILTER_POLICY));
    this.where = passes(query.where);
    this.having = passes(query.group?.having);
    this.out = sortedList((a, b) => this.compareOut(a, b));
    for (const [i, join] of (query.joins ?? []).entries()) {
      this.sizes.push(0);
      this.joins.push(new LiveJoin(join, (sign, row) => this.afterJoin(i, sign, row)));
    }
    // With no `by`, all the rows are one group, also when there is no row.
    if (query.group !== undefined && query.group.by === undefined) this.touch("[]");
  }

  /** This function adds or removes one row of the table at the place `ref` of `tableRefsOf`. A limit throws `Stopped`, and the plan is then of no more use. */
  change(ref: number, sign: Sign, { place, row }: PlacedRow): void {
    this.guard(0);
    this.read += 1;
    const table = tableRefsOf(this.query)[ref]!;
    const nothing = Array.from({ length: ref }, () => null);
    const fields = this.tables.get(table.table)!;
    const lists = fields.filter(({ type }) => type === QUERY_LIST_TYPE).map(({ name }) => name);
    const own: PlanRow = { ids: [...nothing, row.id], place: [...nothing, place], cells: cellsOfRow(aliasOf(table), columnsOfTable(fields), row, lists) };
    if (ref === 0) this.enter(0, sign, own);
    else this.joins[ref - 1]!.change(false, sign, own);
  }

  /** This function gives the change of the shown rows since the last patch, and starts the next patch. */
  patch(): LivePatch {
    for (const key of this.touched) this.settle(key);
    this.touched.clear();
    const old = this.out;
    const changes = [...this.before].map(([key, before]) => ({ before, after: this.outs.get(key) })).filter(({ before, after }) => before === undefined || after === undefined || !this.same(before, after));
    this.before.clear();
    this.read = 0;
    const [gone, come] = [changes.flatMap(({ before }) => before ?? []), changes.flatMap(({ after }) => after ?? [])];
    for (const row of gone) this.out = withoutItem(this.out, row);
    for (const row of come) this.out = withItem(this.out, row);
    return this.shownChange(old, gone, come);
  }

  /** The count of the shown rows. */
  get size(): number {
    return Math.min(this.query.limit ?? Infinity, sizeOf(this.out));
  }

  /** This function gives the shown rows: the rows of the result with its limit. */
  rows(): LiveRow[] {
    const { size } = this;
    const shown = size === sizeOf(this.out) ? itemsOf(this.out) : Array.from({ length: size }, (_, i) => itemAt(this.out, i)!);
    return shown.map((one) => this.liveRow(one));
  }

  private guard(rows: number): void {
    if (rows > (this.limits.rows ?? MAX_QUERY_ROWS)) throw new Stopped("rows");
    if (this.limits.expired?.() === true) throw new Stopped("time");
  }

  /** This function gives a row to the join `next`, or to the steps after the last join. */
  private enter(next: number, sign: Sign, row: PlanRow): void {
    if (next < this.joins.length) this.joins[next]!.change(true, sign, row);
    else this.afterJoins(sign, row);
  }

  private afterJoin(join: number, sign: Sign, row: PlanRow): void {
    this.read += 1;
    this.sizes[join]! += sign;
    this.guard(this.sizes[join]!);
    this.enter(join + 1, sign, row);
  }

  /** This function gives a joined row its rows for each list of `unwind`, and gives them to the next steps. */
  private afterJoins(sign: Sign, joined: PlanRow): void {
    let rows: readonly PlanRow[] = [joined];
    for (const [i, unwind] of (this.query.unwind ?? []).entries()) {
      rows = rows.flatMap((row) => unwoundRows(row, unwind, this.elements[i]!));
      this.read += rows.length;
      this.unwound[i]! += sign * rows.length;
      this.guard(this.unwound[i]!);
    }
    for (const row of rows) this.passed(sign, row);
  }

  private passed(sign: Sign, { ids, place, cells: before }: PlanRow): void {
    const cells = computed(before, this.query.compute ?? []);
    if (!this.where(cells)) return;
    const row: PlanRow = { ids, place, cells };
    if (this.query.group === undefined) {
      const key = ids.length === 1 ? String(ids[0]!) : JSON.stringify(ids);
      this.setRow(key, sign === 1 ? this.outRow(key, place, cells) : undefined);
      return;
    }
    const key = keyOf(cells, this.query.group.by ?? []);
    const group = this.touch(key);
    group.members = sign === 1 ? withItem(group.members, row) : withoutItem(group.members, row);
    for (const total of group.totals) total.change(sign, row);
  }

  /** This function gives the group with a key, and marks it for the next patch. */
  private touch(key: string): LiveGroup {
    let group = this.groups.get(key);
    if (group === undefined) {
      group = { members: sortedList((a, b) => comparePlaces(a.place, b.place)), totals: liveTotals(this.query.group!.totals ?? [], this.compare) };
      this.groups.set(key, group);
    }
    this.touched.add(key);
    return group;
  }

  /** This function gives a changed group its row in the result. A group with no row leaves the result, but not the one group of a query with no `by`. */
  private settle(key: string): void {
    const { by = [], totals = [], compute = [] } = this.query.group!;
    const group = this.groups.get(key)!;
    const first = itemAt(group.members, 0);
    if (first === undefined && by.length > 0) {
      this.groups.delete(key);
      this.setRow(key, undefined);
      return;
    }
    const start = by.reduce<Cells>((cells, column) => withCell(cells, column, cellAt(first!.cells, column)), {});
    const counted = totals.reduce<Cells>((cells, total, i) => withCell(cells, total.as, group.totals[i]!.value(() => itemsOf(group.members))), start);
    const cells = computed(counted, compute);
    this.setRow(key, this.having(cells) ? this.outRow(key, first?.place ?? [], cells) : undefined);
  }

  private outRow(key: string, place: Place, cells: Cells): OutRow {
    return { key, place, order: (this.query.order ?? []).map(({ column }) => cellAt(cells, column)), tuple: this.sources.map((column) => cellAt(cells, column)) };
  }

  /** This function sets the row with a key, or removes it. With `distinct`, the result has the first of the rows with equal cells. */
  private setRow(key: string, row: OutRow | undefined): void {
    if (this.query.distinct !== true) {
      this.setOut(key, row);
      return;
    }
    const old = this.origins.get(key);
    if (old !== undefined) this.changeEqual(-1, old);
    if (row === undefined) this.origins.delete(key);
    else {
      this.origins.set(key, row);
      this.changeEqual(1, row);
    }
  }

  /** This function adds or removes one of the rows with equal cells, and gives the result the first one. */
  private changeEqual(sign: Sign, row: OutRow): void {
    const cells = tupleKey(row.tuple);
    const list = this.equals.get(cells) ?? sortedList<OutRow>((a, b) => comparePlaces(a.place, b.place));
    const rows = sign === 1 ? withItem(list, row) : withoutItem(list, row);
    const first = itemAt(rows, 0);
    if (first === undefined) this.equals.delete(cells);
    else this.equals.set(cells, rows);
    this.setOut(cells, first === undefined ? undefined : { ...first, key: cells });
  }

  /** This function sets the row of the result with a key, or removes it. The first change after a patch keeps the row before it. */
  private setOut(key: string, row: OutRow | undefined): void {
    if (!this.before.has(key)) this.before.set(key, this.outs.get(key));
    if (row === undefined) this.outs.delete(key);
    else this.outs.set(key, row);
  }

  /** This function gives the order of two rows of the result: the columns of `order`, then the places. */
  private compareOut(a: OutRow, b: OutRow): number {
    for (const [i, { direction }] of (this.query.order ?? []).entries()) {
      const result = this.compare(a.order[i], b.order[i]);
      if (result !== 0) return direction === "desc" ? -result : result;
    }
    return comparePlaces(a.place, b.place);
  }

  /** This function tells if two rows with one key have the same place in the order and the same cells. */
  private same(a: OutRow, b: OutRow): boolean {
    return comparePlaces(a.place, b.place) === 0 && a.order.every((cell, i) => Object.is(cell, b.order[i])) && a.tuple.every((cell, i) => Object.is(cell, b.tuple[i]));
  }

  private liveRow({ key, tuple }: OutRow): LiveRow {
    return { key, row: rowOfTuple(this.columns, tuple) };
  }

  /**
   * This function gives the change of the first rows, up to the limit, from the changes of the full list.
   * The rows that did not change keep their order. Thus only their last shown rows can cross the limit, and at most one for each changed row.
   */
  private shownChange(old: SortedList<OutRow>, gone: readonly OutRow[], come: readonly OutRow[]): LivePatch {
    const limit = this.query.limit ?? Infinity;
    const placed = (list: SortedList<OutRow>, rows: readonly OutRow[]): { row: OutRow; at: number }[] => rows.map((row) => ({ row, at: placeIn(list, row) })).filter(({ at }) => at < limit);
    const [removed, inserted] = [placed(old, gone), placed(this.out, come)];
    const kept = (list: SortedList<OutRow>, changed: readonly unknown[]): number => Math.min(limit, sizeOf(list)) - changed.length;
    const [keptBefore, keptAfter] = [kept(old, removed), kept(this.out, inserted)];
    /** This function adds the last `count` rows of the shown part that did not change. */
    const cross = (list: SortedList<OutRow>, changes: { row: OutRow; at: number }[], count: number): void => {
      const changed = new Set(changes.map(({ at }) => at));
      for (let at = Math.min(limit, sizeOf(list)) - 1, left = count; left > 0; at--) {
        if (changed.has(at)) continue;
        changes.push({ row: itemAt(list, at)!, at });
        left -= 1;
      }
    };
    cross(old, removed, keptBefore - keptAfter);
    cross(this.out, inserted, keptAfter - keptBefore);
    const sorted = (changes: { row: OutRow; at: number }[]): { row: OutRow; at: number }[] => changes.sort((a, b) => a.at - b.at);
    return { removed: sorted(removed).map(({ row, at }) => ({ key: row.key, at })), inserted: sorted(inserted).map(({ row, at }) => ({ ...this.liveRow(row), at })) };
  }
}
