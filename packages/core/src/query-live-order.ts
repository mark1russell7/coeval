/**
 * A sorted list on the summary tree of `@mark1russell7/collections`.
 * The summary of a part is its last item, so a search by a comparison is a search of the tree.
 *
 * - A list is a record that does not change. An edit gives a new list, and the old one stays. Thus a caller has the places of an item before and after an edit.
 * - An insert, a removal and a search each do O(log n) comparisons.
 * - The comparison is a total order: it gives 0 only for the same item. Equal cells thus need the place of their row as the last part of the comparison.
 */
import { at, insert, of, remove, search, size, toArray, type SummarySpec, type SummaryTreeRecord } from "@mark1russell7/collections/summary-tree";

/** One sorted list with its comparison. */
export interface SortedList<T extends object> {
  readonly compare: (a: T, b: T) => number;
  readonly tree: SummaryTreeRecord<T, T | undefined>;
}

/** This function gives an empty sorted list. */
export function sortedList<T extends object>(compare: (a: T, b: T) => number): SortedList<T> {
  const spec: SummarySpec<T, T | undefined> = { monoid: { empty: undefined, combine: (left, right) => right ?? left }, measure: (item) => item };
  return { compare, tree: of(spec) };
}

/** This function gives the count of the items before `item`: its place in the list, or the place that it gets. */
export function placeIn<T extends object>(list: SortedList<T>, item: T): number {
  return search(list.tree, (last) => last !== undefined && list.compare(last, item) >= 0)?.index ?? size(list.tree);
}

/** This function gives the list with one more item. */
export function withItem<T extends object>(list: SortedList<T>, item: T): SortedList<T> {
  return { ...list, tree: insert(list.tree, placeIn(list, item), [item]) };
}

/** This function gives the list with no item that is equal to `item`. The list must have it. */
export function withoutItem<T extends object>(list: SortedList<T>, item: T): SortedList<T> {
  const place = placeIn(list, item);
  return { ...list, tree: remove(list.tree, place, place + 1) };
}

/** This function gives the item at a place. A negative place counts from the end. */
export const itemAt = <T extends object>(list: SortedList<T>, place: number): T | undefined => at(list.tree, place);

/** This function gives the count of the items. */
export const sizeOf = <T extends object>(list: SortedList<T>): number => size(list.tree);

/** This function gives the items in their order. */
export const itemsOf = <T extends object>(list: SortedList<T>): T[] => toArray(list.tree);
