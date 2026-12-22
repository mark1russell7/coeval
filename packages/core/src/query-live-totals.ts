/**
 * The derivatives of the totals of a query: one more row or one row less changes a total.
 * The size of the change sets the time, and not the size of the group.
 *
 * Each function of `TOTAL_FUNCTIONS` has a state with two operations, `add` and `remove`, and its value:
 *
 * | Function | The state | One change |
 * | --- | --- | --- |
 * | `count` | The count of the cells | O(1) |
 * | `sum`, `mean` | The exact sum of the whole numbers, and the count of the other numbers | O(1) while each number is whole and the sum is safe |
 * | `min`, `max`, `median`, `percentile` | The sorted cells of the column. Totals of one column share them. | O(log n) |
 *
 * A sum of numbers with a fraction depends on the order of the additions, and the reference evaluator adds from left to right.
 * Thus `sum` and `mean` add the cells of their group again when one of its numbers has a fraction. The value stays equal to that of the evaluator in each bit.
 */
import { quantileSorted } from "@mark1russell7/rigor-statistics";
import type { FilterLanguage, QueryCell, QueryTotal } from "./query-document.ts";
import { cellAt, finite, totalOf, type Cells } from "./query-evaluate.ts";
import { itemAt, placeIn, sizeOf, sortedList, withItem, withoutItem, type SortedList } from "./query-live-order.ts";

/** The place of a row: one part for each table of the query. A table that gives no row to it has `null`, which sorts last. */
export type Place = readonly (number | string | null)[];

/** One row of a group. */
export interface Member {
  readonly place: Place;
  readonly cells: Cells;
}

/** This function gives the order of two places. The parts of one table have one type. */
export function comparePlaces(a: Place, b: Place): number {
  for (const [i, one] of a.entries()) {
    const other = b[i]!;
    if (one === other) continue;
    if (one === null || other === null) return one === null ? 1 : -1;
    return one < other ? -1 : 1;
  }
  return 0;
}

/** The state of one total of one group. */
export interface LiveTotal {
  /** This function changes the state for one more row (`1`) or for one row less (`-1`). */
  readonly change: (sign: 1 | -1, member: Member) => void;
  /** This function gives the value. `members` gives the rows of the group in their order, for a total that must read them again. */
  readonly value: (members: () => readonly Member[]) => QueryCell | undefined;
}

type Compare = FilterLanguage["compareStorageValues"];

/** One cell in the sorted cells of a column. */
interface SortedCell {
  readonly cell: QueryCell;
  readonly place: Place;
}

function countOf({ column }: QueryTotal): LiveTotal {
  let count = 0;
  return {
    change: (sign, { cells }) => {
      if (column === undefined || cellAt(cells, column) !== undefined) count += sign;
    },
    value: () => count,
  };
}

/** The state of `sum` and `mean`. Each part sum of whole numbers is exact while the sum of their sizes is safe. */
function sumOf(total: QueryTotal, compare: Compare): LiveTotal {
  let [sum, sizes, count, others] = [0n, 0n, 0, 0];
  return {
    change: (sign, { cells }) => {
      const cell = cellAt(cells, total.column!) as number | undefined;
      if (cell === undefined) return;
      count += sign;
      if (!Number.isSafeInteger(cell)) {
        others += sign;
        return;
      }
      const whole = BigInt(cell) * BigInt(sign);
      sum += whole;
      sizes += cell < 0 ? -whole : whole;
    },
    value: (members) => {
      if (count === 0) return undefined;
      if (others === 0 && sizes <= BigInt(Number.MAX_SAFE_INTEGER)) return finite(total.fn === "sum" ? Number(sum) : Number(sum) / count);
      return totalOf(total, members().map((member) => member.cells), compare);
    },
  };
}

/** The sorted cells of one column of a group. */
class SortedColumn {
  private list: SortedList<SortedCell>;
  private readonly column: string;
  private readonly compare: Compare;

  constructor(column: string, compare: Compare) {
    this.column = column;
    this.compare = compare;
    this.list = sortedList((a, b) => compare(a.cell, b.cell) || comparePlaces(a.place, b.place));
  }

  change(sign: 1 | -1, { cells, place }: Member): void {
    const cell = cellAt(cells, this.column);
    if (cell === undefined) return;
    this.list = sign === 1 ? withItem(this.list, { cell, place }) : withoutItem(this.list, { cell, place });
  }

  /** This function gives the value of a total over the sorted cells. Of equal cells, the evaluator gives the first in the order of the rows. */
  value({ fn, percent }: QueryTotal): QueryCell | undefined {
    const size = sizeOf(this.list);
    if (size === 0) return undefined;
    if (fn === "min") return itemAt(this.list, 0)!.cell;
    if (fn === "max") {
      const last = itemAt(this.list, -1)!;
      // With no place in the comparison, the search gives the first of the cells that are equal to the last one.
      return itemAt(this.list, placeIn({ ...this.list, compare: (a, b) => this.compare(a.cell, b.cell) }, last))!.cell;
    }
    const at = (size - 1) * (fn === "median" ? 0.5 : percent! / 100);
    const low = Math.floor(at);
    const pair = [itemAt(this.list, low)!, itemAt(this.list, Math.min(low + 1, size - 1))!].map((one) => one.cell as number);
    return finite(quantileSorted(pair, at - low));
  }
}

/** This function gives the states of the totals of a new group. The totals of one column share its sorted cells, and only one of them changes the list. */
export function liveTotals(totals: readonly QueryTotal[], compare: Compare): readonly LiveTotal[] {
  const columns = new Map<string, SortedColumn>();
  return totals.map((total) => {
    if (total.fn === "count") return countOf(total);
    if (total.fn === "sum" || total.fn === "mean") return sumOf(total, compare);
    const known = columns.get(total.column!);
    const sorted = known ?? new SortedColumn(total.column!, compare);
    columns.set(total.column!, sorted);
    return { change: known === undefined ? (sign, member) => sorted.change(sign, member) : () => {}, value: () => sorted.value(total) };
  });
}
