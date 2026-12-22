import { STD_CAPS, evaluate, fail, isEnvelope, makeContext, ok, typeName, typed, type Envelope, type EvalFn, type Kind, type Machine, type Result } from "@mark1russell7/coeval";

/** The parent of a part: `evaluate` gets its part sealed, and `inspect` gets the document of its part as data. */
export type SwapMode = "evaluate" | "inspect";

/** This evaluator reads the type of the document in the first position. It does not evaluate that document. */
const readType: EvalFn = ({ data }) => {
  const first: unknown = Array.isArray(data) ? data[0] : undefined;
  return isEnvelope(first) ? ok(typeName(first.type)) : fail("#VALUE!", "The first position needs a document with a type.");
};

/**
 * This function gives a machine whose parent reads the document of its part. The contract of the kind `multiply` then
 * declares no part. Thus the kernel gives the evaluator the value as data, and the seal does not exist.
 *
 * @param machine - The machine of the other kinds.
 * @returns The machine with the parent that inspects.
 */
export function inspectMachine(machine: Machine): Machine {
  const multiply: Kind = { verbs: { eval: "inspect.type" }, parts: { shape: "none" }, summary: "The type of the document in the first position." };
  return {
    ...machine,
    world: { ...machine.world, kinds: { ...machine.world.kinds, multiply } },
    evaluators: { ...machine.evaluators, "inspect.type": readType },
  };
}

/**
 * This function gives the parent document of a part: the part times 10.
 *
 * @param part - The part.
 * @returns The parent.
 */
export function parentOf(part: Envelope): Envelope {
  return typed("multiply", [part, 10]);
}

/**
 * This function evaluates the parent of a part with the kernel.
 *
 * @param machine - The machine of the site.
 * @param mode - The parent: it evaluates its part, or it reads the document of its part.
 * @param part - The part.
 * @returns The result of the parent.
 */
export function swapResult(machine: Machine, mode: SwapMode, part: Envelope): Result {
  return evaluate(mode === "evaluate" ? machine : inspectMachine(machine), parentOf(part), makeContext({}, STD_CAPS)).result;
}
