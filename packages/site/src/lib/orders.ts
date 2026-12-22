import { isAllowedOrder, type StepSpec } from "@mark1russell7/coeval";

/**
 * This function gives each order of a list.
 *
 * @param items - The items.
 * @returns The orders.
 */
export function permutations<T>(items: readonly T[]): readonly (readonly T[])[] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

/** The count of the orders of a list of steps, and the count of the orders that give the same result. */
export interface OrderCount {
  readonly allowed: number;
  readonly total: number;
}

/**
 * This function counts the orders of a list of steps. The kernel tells if each order gives the same result.
 *
 * @param steps - The steps.
 * @returns The two counts.
 */
export function countOrders(steps: readonly StepSpec[]): OrderCount {
  const orders = permutations(steps.map((step) => step.id));
  return { allowed: orders.filter((order) => isAllowedOrder(steps, order)).length, total: orders.length };
}
