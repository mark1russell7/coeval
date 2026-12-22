import { type Json, type Key, isEnvelope, isKey, isRecord, typeName } from "./doc.ts";
import { walkerOf } from "./deref.ts";
import { partsOf as docParts } from "./parts.ts";
import { type ValueType, HEADER_KEYS, holdsEnvelope, isUnknown, itemOf, join, stepType } from "./types.ts";
import type { Declared, PartType, TypeInput, TypeRule } from "./typing.ts";

/*
 * The type rules that the formula kit and the standard world share, and the rules of the standard world (D25, D340).
 * A sequence, a branch and a list have the same types with and without a wait. Thus a runner has a rule as an
 * evaluator has one.
 */

/** This function gives a function evaluator or a function runner its type rule (TYPE.RULE). It changes the function. */
export function withType<T extends (...args: never[]) => unknown>(code: T, type: TypeRule): T {
  return Object.assign(code, { type });
}

/** This function gives the text of a list of names for a reason, for example `a, b and c`. */
function listText(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] as string}`;
}

/** This function gives the text of a step of a path: a key, or the kind of a step document in parentheses. */
function stepText(step: unknown): string {
  if (isKey(step)) return String(step);
  return isRecord(step) ? `(${typeName(step["type"] as Parameters<typeof typeName>[0])})` : "(step)";
}

/**
 * This function gives the type of what a step document reaches (TYPE.WALKER, D121). The type rule of its walker gives
 * it. A step document with parts gets its data in the run, thus its type is `unknown`, as for a walker without a rule.
 *
 * @param input - The input of the rule of the reference.
 * @param step - The step document.
 * @param here - The type before the step.
 * @returns The type of what the step reaches.
 */
function walkType(input: TypeInput, step: unknown, here: ValueType): ValueType {
  const rule = walkerOf(input.machine, step)?.type;
  if (rule === undefined) return "unknown";
  const read = docParts(input.machine.world, step);
  if (!read.ok || !read.split.ok || read.split.parts.length > 0) return "unknown";
  return input.contract(rule({ data: read.doc.value, here }), `type of the step ${typeName(read.doc.type)}`);
}

/** The type rule of a reference: the type that its path reaches (TYPE.PATH). An address gives a thing, thus `unknown`. */
export const REF_RULE: TypeRule = {
  read: true,
  reads: (input) => {
    const path = input.doc.value;
    if (input.address || !Array.isArray(path) || path.length === 0) return undefined;
    return path.every((step): step is string => typeof step === "string") ? path : undefined;
  },
  synth: (input, report) => {
    const path = input.doc.value;
    // An address gives a thing, not a value. The check gives #VALUE! for a path that is not a list.
    if (input.address || !Array.isArray(path) || path.length === 0) return "unknown";
    const domains = input.machine.domains;
    const plain = input.machine.plain === true;
    const noField = (missing: readonly string[], index: number): ValueType => {
      const fields = missing.length === 0 ? "" : ` Its fields are ${listText(missing)}.`;
      report({ reason: `The value at ${path.slice(0, index).map(stepText).join(".")} has no field ${String(path[index])}.${fields}` });
      return "unknown";
    };
    let type: ValueType;
    let start: number;
    if (path[0] === "names") {
      const name = path[1];
      // The record of the names holds the error of a failed binding, thus the path ["names"] has no type. A record
      // of names with only the keys of a header is an envelope, and a path into it asks the ladder.
      if (!isKey(name) || (!plain && HEADER_KEYS.has(String(name)))) return "unknown";
      type = input.nameType(String(name)) ?? "unknown";
      start = 2;
    } else {
      const root = input.rootPath(path);
      if ("missing" in root) return noField(root.missing, root.keys - 1);
      type = root.type;
      start = root.keys;
    }
    for (let index = start; ; index += 1) {
      // A path follows a reference document that it reaches, and it asks the ladder for a step into an envelope.
      if (isUnknown(type, domains) || (!plain && holdsEnvelope(type, domains))) return "unknown";
      if (index >= path.length) return type;
      const step = path[index];
      if (!isKey(step)) {
        type = walkType(input, step, type);
        continue;
      }
      const next = stepType(type, step, domains, input.contract);
      if ("missing" in next) return noField(next.missing, index);
      type = next.type;
    }
  },
};

/** The type rule of a list: a list of the join of its items. */
export const LIST_RULE: TypeRule = {
  part: (input, path) => {
    const want = itemOf(input.expected, input.machine.domains);
    return want === undefined ? {} : { expect: want, what: `item ${Number(path[0]) + 1} of the list` };
  },
  synth: (input) => ({ list: input.paths.reduce<ValueType>((type, path) => join(type, input.typeOf(path), input.machine.domains), "never") }),
};

/**
 * This function makes the type rule of an `if`. Each branch gets the type that the document needs, and the proofs of
 * the test (STATIC.OCCURRENCE). The type is the join of the branches.
 *
 * @param test - The function that gives the need of the test.
 * @param otherwise - The type of a missing branch `else`.
 * @param declared - The declarations of the rule, for `checkWorld`.
 * @returns The rule.
 */
export function ifRule(test: (input: TypeInput) => PartType, otherwise: ValueType, declared?: () => readonly Declared[]): TypeRule {
  return {
    ...(declared === undefined ? {} : { declared }),
    first: "test",
    usesProofs: true,
    part: (input, path) => {
      if (path[0] === "test") return test(input);
      const proven = input.provenBy(["test"]);
      const narrow = path[0] === "then" ? proven.yes : proven.no;
      return isUnknown(input.expected, input.machine.domains) ? { narrow } : { expect: input.expected, what: `${String(path[0])} branch of if`, narrow };
    },
    synth: (input) => {
      const value = input.doc.value;
      const has = (key: string): boolean => isRecord(value) && Object.hasOwn(value, key);
      // A missing branch then gives `null`, and only a kind without a needed field then reaches it.
      return join(has("then") ? input.typeOf(["then"]) : "null", has("else") ? input.typeOf(["else"]) : otherwise, input.machine.domains);
    },
  };
}

/** The type rule of a document whose value is its result: the value as `one`. A missing value gives `null`. */
export const DATA_RULE: TypeRule = { synth: (input) => ({ one: [(input.doc.value ?? null) as Json] }) };

/** This function makes the type rule of an operator on numbers. Each part must be a number. */
export function numbersRule(result: ValueType): TypeRule {
  return { part: (input, path) => ({ expect: "number", what: `part ${Number(path[0]) + 1} of ${typeName(input.doc.type)}` }), synth: () => result };
}

/** This function gives the need of a part whose result is the result of the document. */
function passOn(input: TypeInput, what: string): PartType {
  return isUnknown(input.expected, input.machine.domains) ? {} : { expect: input.expected, what };
}

/** The type rule of a document that gives the result of its one part. Another count of parts fails in the run. */
export const ONLY_RULE: TypeRule = {
  part: (input) => passOn(input, `part of ${typeName(input.doc.type)}`),
  synth: (input) => (input.paths.length === 1 ? input.typeOf(input.paths[0] as readonly Key[]) : "unknown"),
};

/** The type rule of an effect. The host gives the result, thus only the contract of the kind can tell its type. */
export const EFFECT_RULE: TypeRule = { synth: () => "unknown" };

/** The value of a document at a path of a part. */
function itemAt(value: unknown, path: readonly Key[]): unknown {
  let here = value;
  for (const key of path) here = (here as Readonly<Record<Key, unknown>> | undefined)?.[key];
  return here;
}

/** The steps of each sequence of a check: the place of each step, and the places of the steps of each name. */
const SEQUENCES = /* @__PURE__ */ new WeakMap<TypeInput, { readonly places: ReadonlyMap<string, number>; readonly named: ReadonlyMap<string, readonly number[]> }>();

/** This function reads the names of a sequence one time (STATIC.LINEAR). */
function sequenceOf(input: TypeInput): { readonly places: ReadonlyMap<string, number>; readonly named: ReadonlyMap<string, readonly number[]> } {
  const known = SEQUENCES.get(input);
  if (known !== undefined) return known;
  const places = new Map<string, number>();
  const named = new Map<string, number[]>();
  input.paths.forEach((path, index) => {
    places.set(path.join("\0"), index);
    const step = itemAt(input.doc.value, path);
    const name = isEnvelope(step) ? step.name : undefined;
    if (typeof name !== "string") return;
    const list = named.get(name);
    if (list === undefined) named.set(name, [index]);
    else list.push(index);
  });
  const made = { places, named };
  SEQUENCES.set(input, made);
  return made;
}

/** This function gives the last number of a rising list that is less than a limit, or -1. */
function lastBelow(list: readonly number[], limit: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((list[middle] as number) < limit) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? -1 : (list[low - 1] as number);
}

/**
 * The type rule of a sequence (TYPE.SEQ). A step reads the type of each earlier step by its name, and the type of the
 * step before it as `last`. The last step gives the type of the sequence, and a sequence with no step gives `null`.
 */
export const SEQ_RULE: TypeRule = {
  part: (input, path) => {
    const { places, named } = sequenceOf(input);
    const own = places.get(path.join("\0")) ?? 0;
    const names = (name: string): ValueType | undefined => {
      const at = name === "last" ? own - 1 : lastBelow(named.get(name) ?? [], own);
      return at < 0 ? undefined : input.typeOf(input.paths[at] as readonly Key[]);
    };
    return { names, ...(own === input.paths.length - 1 ? passOn(input, `last step of ${typeName(input.doc.type)}`) : {}) };
  },
  synth: (input) => (input.paths.length === 0 ? "null" : input.typeOf(input.paths[input.paths.length - 1] as readonly Key[])),
};

/**
 * The type rule of `handle` (TYPE.HANDLE). The clause `return` reads the type of the body as `result`. Each clause
 * `abort` can give the result too. The payload of an effect has the type `unknown`, because no contract tells it.
 */
export const HANDLE_RULE: TypeRule = {
  first: "body",
  part: (input, path) => {
    const after = input.paths.some((each) => each[0] === "return");
    if (path[0] === "return") return { names: { result: input.typeOf(["body"]) }, ...passOn(input, "return of handle") };
    if (path[0] === "body") return after ? {} : passOn(input, "body of handle");
    return path[2] === "abort" ? passOn(input, "clause abort of handle") : {};
  },
  synth: (input) => {
    const after = input.paths.some((each) => each[0] === "return");
    const aborts = input.paths.filter((each) => each[0] === "with" && each[2] === "abort");
    return aborts.reduce<ValueType>((type, path) => join(type, input.typeOf(path), input.machine.domains), input.typeOf([after ? "return" : "body"]));
  },
};
