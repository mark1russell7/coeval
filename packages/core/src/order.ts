import type { Json, Key } from "./doc.ts";

/** One declared effect of a step (EFFECT.COMMUTE). */
export interface EffectUse {
  /** The keys of the kind of the effect. */
  readonly kind: readonly Key[];
  /** The value of the document of the effect, when the type of the document is the kind of the effect. */
  readonly value?: Json;
}

/** One step of a sequence: its name, the names of the earlier steps that it reads, and if it has an effect. */
export interface StepSpec {
  readonly id: string;
  readonly reads: readonly string[];
  readonly effect: boolean;
  /** Each effect that the step can cause, when all of them are known. `stepsCommute` reads the list. */
  readonly effects?: readonly EffectUse[];
}

/** A relation that tells if two steps with effects commute. `stepsCommute` makes one from the contracts of a world. */
export type Commutes = (a: StepSpec, b: StepSpec) => boolean;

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
 * own ID. The time is linear in the count of the steps and their reads (ORDER.LINEAR). With the relation `commutes`, each step with an effect also examines
 * the earlier steps with an effect.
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
 * With the relation `commutes`, two steps that commute get no edge (ORDER.COMMUTE, S4, D298). Each other pair of effect
 * steps keeps its order, also with steps between them. An edge that follows from other effect edges is not in the list.
 *
 * @param steps - The steps, in the written order.
 * @param commutes - The relation of the steps that commute. Without it, no two effect steps commute.
 * @returns The edges, in the order of their second steps.
 */
export function effectEdges(steps: readonly StepSpec[], commutes?: Commutes): readonly Edge[] {
  const edges: Edge[] = [];
  const withEffect = steps.filter((step) => step.effect);
  if (commutes === undefined) {
    for (let index = 1; index < withEffect.length; index += 1) edges.push([(withEffect[index - 1] as StepSpec).id, (withEffect[index] as StepSpec).id]);
    return edges;
  }
  // The effect steps that must come before each effect step, by index.
  const before: ReadonlySet<number>[] = [];
  withEffect.forEach((step, index) => {
    const all = new Set<number>();
    const direct: Edge[] = [];
    for (let at = index - 1; at >= 0; at -= 1) {
      const earlier = withEffect[at] as StepSpec;
      if (all.has(at) || commutes(earlier, step)) continue;
      direct.push([earlier.id, step.id]);
      all.add(at);
      for (const far of before[at] as ReadonlySet<number>) all.add(far);
    }
    before.push(all);
    for (const edge of direct.reverse()) edges.push(edge);
  });
  return edges;
}

/**
 * This function tells if an order of the steps gives the same meaning as the written order.
 * The order must contain each step one time, and it must obey the data edges and the effect edges. When no step fails,
 * a permitted order gives each step the same result.
 *
 * @param steps - The steps, in the written order.
 * @param order - The names of the steps in the order to examine.
 * @param commutes - The relation of the steps that commute, as for `effectEdges`.
 * @returns `true` when the order is permitted.
 */
export function isAllowedOrder(steps: readonly StepSpec[], order: readonly string[], commutes?: Commutes): boolean {
  if (order.length !== steps.length) return false;
  const position = new Map(order.map((id, index) => [id, index] as const));
  if (position.size !== order.length) return false;
  // The order has no name two times. Thus two steps with one ID leave a name of the order with no step.
  const ids = places(steps);
  if (ids.size !== steps.length) return false;
  for (const id of ids.keys()) if (!position.has(id)) return false;
  return [...dataEdges(steps), ...effectEdges(steps, commutes)].every(
    ([before, after]) => (position.get(before) ?? 0) < (position.get(after) ?? 0),
  );
}

/**
 * This function puts the steps in layers. Each step goes one layer after the last step that it must follow.
 * The steps of one layer do not depend on each other, thus they can run at the same time. The time is linear in the
 * count of the steps and their reads (ORDER.LINEAR).
 *
 * @param steps - The steps, in the written order.
 * @param commutes - The relation of the steps that commute, as for `effectEdges`.
 * @returns The layers, first to last. Each layer keeps the written order.
 */
export function layers(steps: readonly StepSpec[], commutes?: Commutes): readonly (readonly string[])[] {
  const place = places(steps);
  const depth = new Int32Array(steps.length);
  const result: string[][] = [];
  // The layer after the last step with an effect. Without a relation, each step with an effect goes there or deeper.
  let afterEffect = 0;
  // With a relation, the indexes of the earlier steps with an effect.
  const withEffect: number[] = [];
  steps.forEach((step, index) => {
    const { id, reads, effect } = step;
    let own = effect && commutes === undefined ? afterEffect : 0;
    for (const name of reads) {
      const at = place.get(name);
      if (at !== undefined && at < index) own = Math.max(own, (depth[at] as number) + 1);
    }
    if (effect && commutes !== undefined) {
      for (const at of withEffect) {
        const after = (depth[at] as number) + 1;
        if (after > own && !commutes(steps[at] as StepSpec, step)) own = after;
      }
      withEffect.push(index);
    }
    depth[index] = own;
    if (effect) afterEffect = own + 1;
    const layer = result[own];
    if (layer === undefined) result.push([id]);
    else layer.push(id);
  });
  return result;
}
