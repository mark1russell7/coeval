import { isAllowedOrder, type StepSpec } from "@mark1russell7/coeval";
import { random } from "@mark1russell7/rigor-generators";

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

/** The seed of the random orders. The first click gives the same order for each reader, and each click gives the next one. */
const ORDER_SEED = "coeval order diagram";

/**
 * This function gives the random order of one trial. The number of the trial gives the draw, thus a reader can tell
 * another reader which order broke.
 *
 * @param items - The steps.
 * @param count - The number of the trial, from 1.
 * @returns The steps in a random order.
 */
export function trialOrder(items: readonly string[], count: number): readonly string[] {
  return random(ORDER_SEED).fork(String(count)).shuffle(items);
}
