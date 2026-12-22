/** One step of a sequence: its name, the names of the earlier steps that it reads, and if it has an effect. */
export interface StepSpec {
  readonly id: string;
  readonly reads: readonly string[];
  readonly effect: boolean;
}

/** An edge from a step that must come first to a step that must come after it. */
export type Edge = readonly [before: string, after: string];

/** A problem of a written sequence: a reference that it cannot resolve, or an ID that two steps have. */
export interface OrderProblem {
  readonly step: string;
  /** The name that the step reads. For `duplicate-id`, it is the ID that an earlier step has also. */
  readonly reads: string;
  /**
   * `unknown-name`: no step has this name. `read-before-defined`: the step with this name comes later.
   * `duplicate-id`: an earlier step has the same ID, and each read of the ID reaches the earlier step.
   */
  readonly problem: "unknown-name" | "read-before-defined" | "duplicate-id";
}

/** This function gives the place of each ID. When two steps have one ID, the first step has the place. */
function places(steps: readonly StepSpec[]): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  steps.forEach(({ id }, index) => {
    if (!out.has(id)) out.set(id, index);
  });
  return out;
}

/**
 * This function finds the problems of a sequence. A step can read only the steps before it, and each step has its
 * own ID. The time is linear in the count of the steps and their reads (ORDER.LINEAR).
 *
 * @param steps - The steps, in the written order.
 * @returns One problem for each bad reference and for each repeated ID, in the written order.
 */
export function checkSteps(steps: readonly StepSpec[]): readonly OrderProblem[] {
  const problems: OrderProblem[] = [];
  const place = places(steps);
  steps.forEach(({ id, reads }, index) => {
    if (place.get(id) !== index) problems.push({ step: id, reads: id, problem: "duplicate-id" });
    for (const name of reads) {
      const at = place.get(name);
      if (at === undefined) problems.push({ step: id, reads: name, problem: "unknown-name" });
      else if (at >= index) problems.push({ step: id, reads: name, problem: "read-before-defined" });
    }
  });
  return problems;
}

/**
 * This function gives the data edges: a step comes after each earlier step that it reads.
 *
 * @param steps - The steps, in the written order.
 * @returns The edges. A bad reference gives no edge.
 */
export function dataEdges(steps: readonly StepSpec[]): readonly Edge[] {
  const edges: Edge[] = [];
  const place = places(steps);
  steps.forEach(({ id, reads }, index) => {
    for (const name of reads) {
      const at = place.get(name);
      if (at !== undefined && at < index) edges.push([name, id]);
    }
  });
  return edges;
}

/**
 * This function gives the effect edges: each step with an effect comes after the previous step with an effect.
 * Effects keep their written order. Steps without an effect get no effect edge.
 *
 * @param steps - The steps, in the written order.
 * @returns The edges, one for each pair of consecutive effect steps.
 */
export function effectEdges(steps: readonly StepSpec[]): readonly Edge[] {
  const edges: Edge[] = [];
  let previous: string | undefined;
  for (const step of steps) {
    if (!step.effect) continue;
    if (previous !== undefined) edges.push([previous, step.id]);
    previous = step.id;
  }
  return edges;
}

/**
 * This function tells if an order of the steps gives the same meaning as the written order.
 * The order must contain each step one time, and it must obey the data edges and the effect edges.
 *
 * @param steps - The steps, in the written order.
 * @param order - The names of the steps in the order to examine.
 * @returns `true` when the order is permitted.
 */
export function isAllowedOrder(steps: readonly StepSpec[], order: readonly string[]): boolean {
  if (order.length !== steps.length) return false;
  const position = new Map(order.map((id, index) => [id, index] as const));
  if (position.size !== order.length) return false;
  // The order has no name two times. Thus two steps with one ID leave a name of the order with no step.
  const ids = places(steps);
  if (ids.size !== steps.length) return false;
  for (const id of ids.keys()) if (!position.has(id)) return false;
  return [...dataEdges(steps), ...effectEdges(steps)].every(
    ([before, after]) => (position.get(before) ?? 0) < (position.get(after) ?? 0),
  );
}

/**
 * This function puts the steps in layers. Each step goes one layer after the last step that it must follow.
 * The steps of one layer do not depend on each other, thus they can run at the same time. The time is linear in the
 * count of the steps and their reads (ORDER.LINEAR).
 *
 * @param steps - The steps, in the written order.
 * @returns The layers, first to last. Each layer keeps the written order.
 */
export function layers(steps: readonly StepSpec[]): readonly (readonly string[])[] {
  const place = places(steps);
  const depth = new Int32Array(steps.length);
  const result: string[][] = [];
  // The layer after the last step with an effect. Each step with an effect goes there or deeper.
  let afterEffect = 0;
  steps.forEach(({ id, reads, effect }, index) => {
    let own = effect ? afterEffect : 0;
    for (const name of reads) {
      const at = place.get(name);
      if (at !== undefined && at < index) own = Math.max(own, (depth[at] as number) + 1);
    }
    depth[index] = own;
    if (effect) afterEffect = own + 1;
    const layer = result[own];
    if (layer === undefined) result.push([id]);
    else layer.push(id);
  });
  return result;
}
