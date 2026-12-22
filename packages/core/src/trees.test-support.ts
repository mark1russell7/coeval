import { type GenerateOptions, type Json, type Machine, STD_MACHINE, type TreeKindOptions, docEquals, generate, generateTreeKinds, placeOf } from "./index.ts";

/*
 * The generated trees of the property tests (GEN.TREES). Only the tests import this file. The index of the package does
 * not export it, and the npm package does not hold it.
 */

/**
 * The seeds of the tree contracts. Together they use each table of a contract. The seeds 4, 5 and 13 find a fixed point
 * that keeps no plain attribute of its round. The seed 13 finds a fixed point that keeps them as final.
 */
export const TREE_SEEDS = [1, 4, 5, 13] as const;

/** The standard machine with generated tree kinds, and the options of `generate` for its documents. */
export interface GeneratedTrees {
  readonly machine: Machine;
  readonly options: Omit<GenerateOptions, "seed">;
}

/** This function adds the kinds of `generateTreeKinds` to the standard machine. */
export function generatedTrees(options: TreeKindOptions, base: Machine = STD_MACHINE): GeneratedTrees {
  const trees = generateTreeKinds(options);
  return { machine: { ...base, world: { ...base.world, kinds: { ...base.world.kinds, ...trees.kinds } } }, options: trees.options };
}

/**
 * This function gives a generated document whose root is a node with children, without malformed choices. The root has
 * no parent, thus its parts `a` and `b` are numbers. More of these documents give a value.
 *
 * @param trees - The machine and the options.
 * @param seed - The seed: a whole number.
 * @returns The document.
 */
export function treeDocument(trees: GeneratedTrees, seed: number): Json {
  for (let turn = 0; ; turn += 1) {
    const doc = generate(trees.machine.world, { ...trees.options, malformed: 0, seed: seed * 1009 + turn }) as { readonly type: Json; readonly value: Readonly<Record<string, Json>> };
    const children = (doc.value["children"] as { readonly value?: Json } | undefined)?.value;
    if (typeof doc.type === "string" && doc.type.startsWith("tree") && Array.isArray(children) && children.length > 0) return { type: doc.type, value: { ...doc.value, a: seed % 4, b: 2 } };
  }
}

/**
 * This function compares two nodes of a tree by their places. Two machines have separate plans, and each tier makes its
 * own nodes, thus identity cannot compare them. A node of the reference has no place, thus its label compares it.
 */
export function sameNode(a: unknown, b: unknown): boolean | undefined {
  if (!isNodeThing(a) || !isNodeThing(b)) return undefined;
  const from = placeOf(a);
  const to = placeOf(b);
  return from === undefined || to === undefined ? a.label === b.label : docEquals(from, to);
}

function isNodeThing(value: unknown): value is { readonly label: string } {
  return typeof value === "object" && value !== null && "deref" in value && "label" in value && String(value.label).startsWith("node ");
}
