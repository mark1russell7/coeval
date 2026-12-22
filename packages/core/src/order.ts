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

/** A reference that a sequence cannot resolve. */
export interface OrderProblem {
  readonly step: string;
  readonly reads: string;
  /** `unknown-name`: no step has this name. `read-before-defined`: the step with this name comes later. */
  readonly problem: "unknown-name" | "read-before-defined";
}

/**
 * This function finds the references that a sequence cannot resolve. A step can read only the steps before it.
 *
 * @param steps - The steps, in the written order.
 * @returns One problem for each bad reference, in the written order.
 */
export function checkSteps(steps: readonly StepSpec[]): readonly OrderProblem[] {
  const problems: OrderProblem[] = [];
  steps.forEach((step, index) => {
    for (const name of step.reads) {
      const at = steps.findIndex((other) => other.id === name);
      if (at === -1) problems.push({ step: step.id, reads: name, problem: "unknown-name" });
      else if (at >= index) problems.push({ step: step.id, reads: name, problem: "read-before-defined" });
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
  steps.forEach((step, index) => {
    for (const name of step.reads) {
      const at = steps.findIndex((other) => other.id === name);
      if (at !== -1 && at < index) edges.push([name, step.id]);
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
    edges.push(...direct.reverse());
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
  if (new Set(order).size !== order.length) return false;
  if (!steps.every((step) => order.includes(step.id))) return false;
  const position = new Map(order.map((id, index) => [id, index] as const));
  return [...dataEdges(steps), ...effectEdges(steps, commutes)].every(
    ([before, after]) => (position.get(before) ?? 0) < (position.get(after) ?? 0),
  );
}

/**
 * This function puts the steps in layers. Each step goes one layer after the last step that it must follow.
 * The steps of one layer do not depend on each other, thus they can run at the same time.
 *
 * @param steps - The steps, in the written order.
 * @param commutes - The relation of the steps that commute, as for `effectEdges`.
 * @returns The layers, first to last. Each layer keeps the written order.
 */
export function layers(steps: readonly StepSpec[], commutes?: Commutes): readonly (readonly string[])[] {
  const edges = [...dataEdges(steps), ...effectEdges(steps, commutes)];
  const depth = new Map<string, number>();
  for (const step of steps) {
    const before = edges.filter(([, after]) => after === step.id).map(([first]) => depth.get(first) ?? 0);
    depth.set(step.id, before.length === 0 ? 0 : Math.max(...before) + 1);
  }
  const result: string[][] = [];
  for (const step of steps) {
    const at = depth.get(step.id) ?? 0;
    while (result.length <= at) result.push([]);
    result[at]?.push(step.id);
  }
  return result;
}
