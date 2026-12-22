import { random } from "@mark1russell7/rigor-generators";

/**
 * This function lists each order of a small list. The count of the orders grows with the factorial of the length.
 *
 * @param items - The items.
 * @returns Each order one time.
 */
export function permutations(items: readonly string[]): string[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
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
