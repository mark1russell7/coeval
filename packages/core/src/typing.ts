import { type Envelope, type Json, type Key, isRecord, typeName } from "./doc.ts";
import type { Machine } from "./evaluate.ts";
import { type EvalError, WORK_LIMIT } from "./errors.ts";
import type { NameCount, ScopeLayer } from "./parts.ts";
import type { DocVisit, Issue, WorldIssue } from "./static.ts";
import { type Domain, type Proof, type StepType, type ValueType, domainOf, fieldTypeOf, fits, isPrecise, isUnknown, itemOf, join, narrowType, typeIssues, typeText, typeWorkSpent, withTypeWork } from "./types.ts";
import { type Kind, type Shape, eachKind, kindAt } from "./world.ts";

/*
 * The check of value types (R5 P3, D25). The pass reads the documents that the walk of `check` visited. It goes down
 * to give each part the type that its position needs, and it goes up to synthesize the type of each document from the
 * types of its parts. A type issue is a static finding: it does not change an evaluation.
 */

/** What a type rule gets for one document. */
export interface TypeInput {
  /** The keys of the kind of the document, after each alias. */
  readonly typePath: readonly Key[];
  /** The document. A bare value has the type that its position declares. */
  readonly doc: Envelope;
  /** The type that the position of the document needs. It is `unknown` when the position needs no type. */
  readonly expected: ValueType;
  /** The paths of the parts in the value, in the order of the value. */
  readonly paths: readonly (readonly Key[])[];
  /** `true` when the position declares an address. A reference there gives a thing, not a value. */
  readonly address: boolean;
  readonly machine: Machine;
  /**
   * This function gives the type of a part that the check typed before. It gives `unknown` for a part that the check
   * did not type yet, and for a part with an issue.
   *
   * @param path - The path of the part in the value.
   * @returns The type of the part.
   */
  typeOf(path: readonly Key[]): ValueType;
  /**
   * This function gives the type of a name: the type that a kind around the document binds. Without such a kind, it
   * gives the type from the option `rootTypes` of the host.
   *
   * @param name - The name.
   * @returns The type, or `undefined` when neither a kind around the document nor the host gives the name a type.
   */
  nameType(name: string): ValueType | undefined;
  /**
   * This function gives the type of a root of the context at the document (TYPE.ROOTS). The host gives the types of
   * `self`, `world` and `event` in the option `rootTypes`. A rule can give other types to its parts. The root `caps`
   * always has the type `CAPS_TYPE`. A rule reads the type of a name with `nameType`, thus the root `names` gives
   * `unknown`.
   *
   * @param root - The root.
   * @returns The type. It is `unknown` for a root without a type, and for a root whose types come on demand.
   */
  rootType(root: string): ValueType;
  /**
   * This function gives the type of the shortest part of a path that has a type (TYPE.ON-DEMAND). A root with one type
   * gives that type at the first key. A root with a `PathTypes` gives the first answer of that function.
   *
   * @param path - The path. Its first key is the root. The function reads the keys before the first step document.
   * @returns The type, or the fields when no field has the last key, and the count of the keys that the answer covers.
   * The type `unknown` with the count 0 tells that no part of the path has an answer.
   */
  rootPath(path: readonly unknown[]): StepType & { readonly keys: number };
  /**
   * This function examines a value type of a contract with `typeIssues`, one time in a check. The first problem of a
   * type becomes an issue at the document. A term with a problem reads as `unknown`.
   *
   * @param type - The value type of the contract.
   * @param what - What the type is, for the reason, for example "the result of ops.add".
   * @returns The type.
   */
  contract(type: unknown, what: string): ValueType;
  /**
   * This function gives the path that a part reads, from the rule `reads` of the part (STATIC.OCCURRENCE).
   *
   * @param path - The path of the part in the value.
   * @returns The path of the read, or `undefined` for each other part.
   */
  readOf(path: readonly Key[]): readonly string[] | undefined;
  /**
   * This function gives what the result of a part proves. Only a rule with `usesProofs` gets this, for a part that the
   * check typed before.
   *
   * @param path - The path of the part in the value.
   * @returns The proofs of the part.
   */
  provenBy(path: readonly Key[]): Proven;
}

/** What a test proves of its paths: `yes` when the test is true, and `no` when it is false (STATIC.OCCURRENCE). */
export interface Proven {
  readonly yes: readonly Proof[];
  readonly no: readonly Proof[];
}

/** What a type rule tells for one part: the type that the part must have, and the types of the names of the part. */
export interface PartType {
  /** The type that the part must have. */
  readonly expect?: ValueType;
  /** What the part is, for the reason of an issue, for example "argument 2 of ops.add". */
  readonly what?: string;
  /**
   * The types of the names that the scope rules of the kind bind for the part. Each other name of the rules gets
   * `unknown`. A rule with many names gives a function, and the check asks it only for a name that a document reads.
   */
  readonly names?: Readonly<Record<string, ValueType>> | ((name: string) => ValueType | undefined);
  /**
   * The types of the roots that the evaluator changes for the part, for example `self` for the attributes of a node.
   * Each other root keeps its type. The parts of an evaluator without a rule get `unknown` for each of these roots.
   */
  readonly roots?: Omit<RootTypes, "names">;
  /** The proofs that hold in the part (STATIC.OCCURRENCE). They narrow the names and the roots of the part. */
  readonly narrow?: readonly Proof[];
  /** `true` when the proofs of `narrow` also hold in each later part. */
  readonly keep?: boolean;
}

/**
 * The types of a root on demand (TYPE.ON-DEMAND, D286), for a store whose schema is too large for one type. The check
 * asks for a path only when a reference of the document reads it. It asks for each path at most one time.
 *
 * The check asks for the keys below the root from the shortest path to the full path, and it stops at the first answer.
 * The other steps of the reference go through the type of the answer (TYPE.PATH).
 *
 * - A value type is the type of what the path reaches. `unknown` also is an answer, and it stops the questions.
 * - `{ missing }` tells that the path reaches nothing. It lists the fields that exist, for the reason of the issue.
 * - `undefined` tells that this path alone has no type. The check then asks for one more key.
 *
 * The host keeps each answer true, as it keeps a type of `RootTypes` true. A path that has an answer does not go
 * through an envelope or a reference document.
 *
 * @param path - The keys below the root, as texts. The first question has no key.
 * @returns The answer.
 */
export type PathTypes = (path: readonly string[]) => ValueType | { readonly missing: readonly string[] } | undefined;

/**
 * The value types of the roots of a context, for a check of types (TYPE.ROOTS). The host gives them in the option
 * `rootTypes` of `check` and `typeCheck`. A root without a type has the type `unknown`. The root `caps` always has the
 * type `CAPS_TYPE`, because the kernel narrows it.
 *
 * The host keeps the types true: each root of the context holds a member of its type. A host thing, or a machine
 * with `adopt`, keeps each step true too. The context binds each name of `names`, thus the option `names` of `check`
 * lists it too. A narrowing also needs one value for two reads of one path (STATIC.OCCURRENCE).
 */
export interface RootTypes {
  /** The type of each name that the host binds. A name of the host without a type here has the type `unknown`. */
  readonly names?: Readonly<Record<string, ValueType>>;
  /** The type of `self`: the node or the position that the document is part of. It can also give its types on demand. */
  readonly self?: ValueType | PathTypes;
  /**
   * The type of `world`, for example the schema of a store. The context then gives the world. A function gives the types
   * of the paths on demand, for a large store (TYPE.ON-DEMAND).
   */
  readonly world?: ValueType | PathTypes;
  /** The type of `event`: the event that started a run. It can also give its types on demand. */
  readonly event?: ValueType | PathTypes;
}

/**
 * The value type of the root `caps`: a list of capabilities. A capability is a text, or a list of keys. The kernel
 * narrows the capabilities for each part, thus the host does not give this type.
 */
export const CAPS_TYPE: ValueType = { list: { union: ["text", { list: { union: ["text", "number"] } }] } };

/** A problem that a type rule finds. Its place is a part of the document, or the document itself. */
export interface TypeProblem {
  /** The path of the part in the value. Without it, the problem is at the document. */
  readonly path?: readonly Key[];
  readonly reason: string;
  readonly expected?: ValueType;
  readonly found?: ValueType;
}

/**
 * The type rule of an evaluator or of a runner: what a check of types knows about the values that the code gives. The
 * code holds its rule in its field `type`. Thus the rule follows the code that the ladder gives a document (TYPE.RULE,
 * TYPE.RUNNER).
 */
export interface TypeRule {
  /** `true` when the document reads a value from outside the document. The check then has no proof of its type (PLAN.GUARD-BOUNDARY). */
  readonly read?: true;
  /**
   * This function tells the type that a part must have, and the types of the names for the part. The check asks it
   * before it types the part. The parts that give the names of a rule `keysAt` come first.
   *
   * @param input - The document, the type that its position needs, and the types of the parts before.
   * @param path - The path of the part in the value.
   * @returns The type of the part and the types of its names.
   */
  readonly part?: (input: TypeInput, path: readonly Key[]) => PartType;
  /**
   * This function synthesizes the type of the document from the types of its parts. It must be sound: each value that
   * the evaluator gives is a member of the type.
   *
   * @param input - The document, the type that its position needs, and the types of its parts.
   * @param report - The function that gets each problem that the rule finds.
   * @returns The type of the document.
   */
  readonly synth: (input: TypeInput, report: (problem: TypeProblem) => void) => ValueType;
  /**
   * This function lists the declarations that the rule reads, for example the signatures of a formula profile
   * (TYPE.WORLD, D110). `checkWorld` with the option `types` examines each one before a document exists. A rule
   * without this function declares nothing.
   *
   * @returns The value types that the rule reads, and the problems that the rule finds in its declarations.
   */
  readonly declared?: () => readonly Declared[];
  /** The field of the value that the check types before each other part. A branch then reads the proofs of its test. */
  readonly first?: string;
  /**
   * This function tells if the check types a part after each part that does not wait. An example is a function argument:
   * its parameters get their types from the other arguments (TYPE.GENERIC). A rule with `first` does not use it.
   *
   * @param input - The document.
   * @param path - The path of the part in the value.
   * @returns `true` for a part that waits.
   */
  readonly waits?: (input: TypeInput, path: readonly Key[]) => boolean;
  /**
   * `true` when each part of the document is an attribute of the `self` of the parts, as in a node of a tree. The check
   * types a part after the parts that it reads from `self`, thus the order of the fields does not change a type.
   */
  readonly attributes?: true;
  /** `true` when the rule reads `provenBy`. The check asks the rule `proves` only of a part of such a rule. */
  readonly usesProofs?: boolean;
  /**
   * This function gives the path that the document reads. A path with a computed step is not such a path.
   *
   * @param input - The document.
   * @returns The path, or `undefined`.
   */
  readonly reads?: (input: TypeInput) => readonly string[] | undefined;
  /**
   * This function gives what the result of the document proves (STATIC.OCCURRENCE).
   *
   * @param input - The document and its parts.
   * @returns The proofs of a true result and of a false result.
   */
  readonly proves?: (input: TypeInput) => Proven;
}

/**
 * One declaration of a type rule (TYPE.WORLD, D110). It is a value type that the rule reads, with what it is. Or it is
 * a problem that the rule finds in a declaration, for example an overload that the check does not select at any time.
 */
export type Declared =
  | {
      /** The keys of the declaration in the declarations of the rule, for example `["sigs", "add", "to"]`. */
      readonly at: readonly Key[];
      /** The value type. `checkWorld` examines it with `typeIssues`. */
      readonly type: unknown;
      /** What the type is, for the reason of an issue, for example "result of a signature of ops.add". */
      readonly what: string;
    }
  | {
      /** The keys of the declaration in the declarations of the rule. */
      readonly at: readonly Key[];
      /** The reason of the problem. */
      readonly problem: string;
    };

/** The type of one document of a check of types. */
export interface Typed {
  /** The keys from the root document to the document. */
  readonly place: readonly Key[];
  /** The keys from the root JSON value to the document. */
  readonly at: readonly Key[];
  /** The type that the check synthesized. A document with an issue has the type `unknown`. */
  readonly type: ValueType;
  /** The type that the position of the document needs, when it needs one. */
  readonly expected?: ValueType;
  /**
   * `true` when the rule of the document tells a read of a value that comes from outside the document. Also `true` for
   * a kind with an effect and a `result`, because the host gives that value (TYPE.INPUT).
   */
  readonly read?: true;
}

/** A place where a promise of the types holds only with a test at run time (PLAN.GUARD). */
export interface Boundary {
  /** The keys from the root document to the document. */
  readonly place: readonly Key[];
  /** The type that the value of the place must have. */
  readonly type: ValueType;
}

/**
 * This function gives the boundaries of a check. A part with an imprecise type at a position that needs a type is a
 * boundary. A read of a known type is a boundary too, because the check trusts the root types (PLAN.GUARD-BOUNDARY).
 *
 * @param typing - The places of a check of types.
 * @param domains - The domains of the machine.
 * @returns The boundaries, in the order of the document.
 */
export function boundariesOf(typing: { readonly places: readonly Typed[] }, domains?: Readonly<Record<string, Domain>>): readonly Boundary[] {
  const found: Boundary[] = [];
  for (const item of typing.places) {
    if (item.expected !== undefined && item.expected !== "unknown" && !isPrecise(item.type, domains)) found.push({ place: item.place, type: item.expected });
    else if (item.read === true && item.type !== "unknown") found.push({ place: item.place, type: item.type });
  }
  return found;
}

/** One document that the walk of a check visited, with what the pass of types needs. The package does not export it. */
export interface TypeNode {
  readonly visit: DocVisit;
  /** The layer of the scope rules of the parent. With `part`, it gives the names that the parent binds for this document. */
  readonly scope: ScopeLayer | undefined;
  /** The index of this document among the parts of its parent. The root has -1. */
  readonly part: number;
  /** The type that the shape of the parent declares for this part. */
  readonly expect: ValueType | undefined;
  /** The indices of the parts that the walk visited, in the order of the value. */
  readonly children: number[];
  /** The evaluator name that the ladder gives for the verb of the check. */
  evaluator: string | undefined;
  /** `true` when the check found an issue at this document. Then its type is `unknown`. */
  marked: boolean;
}

/** The result of a test that proves nothing. */
const NO_PROOFS: Proven = { yes: [], no: [] };

/** The result of the pass of types. */
export interface TypePass {
  readonly type: ValueType;
  readonly issues: readonly Issue[];
  readonly places: readonly Typed[];
}

/** The types that a rule gives the names of a part. */
type NameTypes = PartType["names"];

/** A type that a position needs, and what the position is. */
interface Need {
  readonly type: ValueType;
  readonly what: string;
}

/** The types of the roots that an evaluator can change for its parts. */
interface Roots {
  readonly self: ValueType | OnDemand;
  readonly world: ValueType | OnDemand;
  readonly event: ValueType | OnDemand;
}

/** The types of a root on demand at one place of the pass: the function that gives them and the proofs that hold there. */
interface OnDemand {
  readonly ask: PathTypes;
  readonly proofs: readonly Proof[];
}

/** This function tells if a root gives its types on demand. A value type is JSON data, thus it holds no function. */
function isOnDemand(root: ValueType | OnDemand): root is OnDemand {
  return typeof root === "object" && typeof (root as { readonly ask?: unknown }).ask === "function";
}

/** The answer to one question: a type, the fields of a path that reaches nothing, or no answer. */
type Answer = StepType | undefined;

/** The roots that can change, as a rule gives them in `PartType.roots`. */
const CHANGING = ["self", "world", "event"] as const;

/** The roots of the parts of an evaluator without a rule: such an evaluator can change each root. */
const UNKNOWN_ROOTS: Roots = { self: "unknown", world: "unknown", event: "unknown" };

/**
 * The types of the names at one place of the pass, as a chain (STATIC.LINEAR). A narrowing adds the types of its
 * proofs, and a scope layer adds the names that it binds for one part. A chain keeps no copy of the names around it.
 */
type NameChain =
  | { readonly t: "host"; readonly types: ReadonlyMap<string, ValueType> }
  | { readonly t: "narrow"; readonly up: NameChain; readonly own: ReadonlyMap<string, ValueType> }
  | { readonly t: "bind"; readonly up: NameChain; readonly layer: ScopeLayer; readonly index: number; readonly types: NameTypes };

/** This function gives the type of a name that a scope rule binds. A name without a type from the rule gets `unknown`. */
function boundType(types: NameTypes, name: string): ValueType {
  if (typeof types === "function") return types(name) ?? "unknown";
  return types !== undefined && Object.hasOwn(types, name) ? (types[name] as ValueType) : "unknown";
}

/** This function gives the type of a name in a chain. The time is linear in the length of the chain. */
function chainType(chain: NameChain, name: string): ValueType | undefined {
  let here = chain;
  for (;;) {
    if (here.t === "host") return here.types.get(name);
    if (here.t === "narrow") {
      if (here.own.has(name)) return here.own.get(name);
    } else if (here.layer.sees(here.index, name)) return boundType(here.types, name);
    here = here.up;
  }
}

/** One document on the stack of the pass. */
interface Frame {
  readonly index: number;
  readonly rule: TypeRule | undefined;
  readonly input: TypeInput;
  readonly order: readonly number[];
  next: number;
  readonly typed: Map<string, ValueType>;
  readonly needs: readonly Need[];
  /** The types of the names for the parts. A part with `keep` adds its proofs for the later parts. */
  kept: NameChain;
  roots: Roots;
  /** The proofs of the typed parts, for a rule with `usesProofs`. */
  proven: Map<string, Proven> | undefined;
  /** The last type of each name that the proofs of a part with `keep` narrow. */
  keptTypes: Map<string, ValueType> | undefined;
  /** The types of the proofs of the current part, when the part does not keep them. */
  partTypes: Map<string, ValueType> | undefined;
  /** The layer of the scope rules of the document, the index of the current part, and the types that the rule gives the part. */
  layer: ScopeLayer | undefined;
  at: number;
  bound: NameTypes;
  /** The count of the reasons for which this frame gives a type to each name, and the function that changes it. */
  counts: Map<string, number> | undefined;
  count: NameCount | undefined;
}

function pathKey(path: readonly Key[]): string {
  return JSON.stringify(path.map(String));
}

/** This function gives the type rule of a code name. A runner hides the evaluator of its name, thus also its rule (TYPE.RUNNER). */
export function ruleOf(machine: Machine, name: string | undefined): TypeRule | undefined {
  if (name === undefined) return undefined;
  const runners = machine.runners;
  const code: unknown = runners !== undefined && Object.hasOwn(runners, name) ? runners[name] : Object.hasOwn(machine.evaluators, name) ? machine.evaluators[name] : undefined;
  const rule = (typeof code === "object" && code !== null) || typeof code === "function" ? (code as { readonly type?: unknown }).type : undefined;
  return typeof rule === "object" && rule !== null && typeof (rule as TypeRule).synth === "function" ? (rule as TypeRule) : undefined;
}

/** The parts of a value as a tree of their keys. A leaf has the type of its part. */
interface PartTree {
  type?: ValueType;
  readonly under: Map<string, PartTree>;
}

/** This function gives the type that a part needs from the input of its kind, or `undefined` when the input does not tell it. */
function inputAt(input: ValueType, path: readonly Key[], value: unknown, domains: Machine["domains"]): ValueType | undefined {
  let type: ValueType | undefined = input;
  let here = value;
  for (const key of path) {
    type = Array.isArray(here) ? itemOf(type, domains) : fieldTypeOf(type, String(key), domains);
    if (type === undefined) return undefined;
    here = (here as Readonly<Record<Key, unknown>> | undefined)?.[key];
  }
  return type;
}

/**
 * This function gives the type of the value of a document, with the type of each part in its place (TYPE.INPUT). Data
 * without a part gives `one`. A list with a part gives a list of the join of its items.
 */
function composedType(value: unknown, input: TypeInput): ValueType {
  const root: PartTree = { under: new Map() };
  for (const path of input.paths) {
    let here = root;
    for (const key of path.map(String)) {
      let next = here.under.get(key);
      if (next === undefined) here.under.set(key, (next = { under: new Map() }));
      here = next;
    }
    here.type = input.typeOf(path);
  }
  const domains = input.machine.domains;
  const compose = (item: unknown, tree: PartTree | undefined): ValueType => {
    if (tree?.type !== undefined) return tree.type;
    if (tree === undefined || typeof item !== "object" || item === null) return { one: [item as Json] };
    if (Array.isArray(item)) {
      const data: Json[] = [];
      let type: ValueType = "never";
      item.forEach((each: unknown, index) => {
        const own = tree.under.get(String(index));
        if (own === undefined) data.push(each as Json);
        else type = join(type, compose(each, own), domains);
      });
      return { list: data.length === 0 ? type : join(type, { one: data }, domains) };
    }
    return { record: Object.fromEntries(Object.entries(item).map(([key, each]) => [key, compose(each, tree.under.get(key))])), closed: true };
  };
  return compose(value, root.type === undefined && root.under.size === 0 ? undefined : root);
}

/**
 * This function gives, for each part of each document with a rule `attributes`, the parts that it reads from `self`. A
 * reference that starts with `self` and some keys `parent` reads the document that is that many documents higher. The
 * time is linear in the size of the document (STATIC.LINEAR).
 */
function readsOf(machine: Machine, nodes: readonly TypeNode[]): ReadonlyMap<number, ReadonlySet<string>> | undefined {
  if (!nodes.some((node) => ruleOf(machine, node.evaluator)?.attributes === true)) return undefined;
  const reads = new Map<number, Set<string>>();
  // The nearest part around each document whose parent has such a rule, and the parent.
  const around = new Array<{ readonly owner: number; readonly part: number } | undefined>(nodes.length);
  nodes.forEach((node, index) => {
    const rule = ruleOf(machine, node.evaluator);
    const owns = rule?.attributes === true;
    for (const child of node.children) around[child] = owns ? { owner: index, part: child } : around[index];
    const path: unknown = rule?.reads === undefined ? undefined : node.visit.doc.value;
    if (!Array.isArray(path) || path[0] !== "self") return;
    let at = around[index];
    let step = 1;
    for (; at !== undefined && path[step] === "parent"; step += 1) at = around[at.owner];
    const key: unknown = path[step];
    if (at === undefined || (typeof key !== "string" && typeof key !== "number")) return;
    const known = reads.get(at.part);
    if (known === undefined) reads.set(at.part, new Set([String(key)]));
    else known.add(String(key));
  });
  return reads;
}

/** This function gives the order of the parts of a document with a rule `attributes`: a part comes after the parts that it reads. A cycle keeps the order of the document. */
function attributeOrder(node: TypeNode, nodes: readonly TypeNode[], reads: ReadonlyMap<number, ReadonlySet<string>>): readonly number[] {
  if (!node.children.some((child) => reads.has(child))) return node.children;
  const byKey = new Map(node.children.map((child) => [String((nodes[child] as TypeNode).visit.slot[0]), child]));
  const order: number[] = [];
  const seen = new Set<number>();
  for (const start of node.children) {
    // The stack holds each open part with the names that are left. The pass has no recursion, thus a long chain is safe.
    const stack: { readonly part: number; readonly left: Iterator<string> }[] = [];
    const open = (part: number): void => {
      if (seen.has(part)) return;
      seen.add(part);
      stack.push({ part, left: (reads.get(part) ?? new Set<string>()).values() });
    };
    open(start);
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { readonly part: number; readonly left: Iterator<string> };
      const next = top.left.next();
      if (next.done === true) {
        order.push(top.part);
        stack.pop();
        continue;
      }
      const part = byKey.get(next.value);
      if (part !== undefined) open(part);
    }
  }
  return order;
}

/**
 * This function gives the order of the parts of a document. The part `first` of the rule comes first. Without such a
 * part, the parts that wait come last. Else the parts that give the names of a rule `keysAt` come first.
 */
function orderOf(node: TypeNode, nodes: readonly TypeNode[], rule: TypeRule | undefined, input: TypeInput): readonly number[] {
  const first = rule?.first;
  if (first !== undefined) {
    const isFirst = (index: number): boolean => String((nodes[index] as TypeNode).visit.slot[0]) === first;
    return [...node.children.filter(isFirst), ...node.children.filter((index) => !isFirst(index))];
  }
  if (rule?.waits !== undefined && node.children.length > 1) {
    const waits = (index: number): boolean => {
      try {
        return rule.waits?.(input, (nodes[index] as TypeNode).visit.slot) === true;
      } catch (error) {
        if (typeWorkSpent()) throw error;
        return false;
      }
    };
    const late = new Set(node.children.filter(waits));
    return late.size === 0 ? node.children : [...node.children.filter((index) => !late.has(index)), ...late];
  }
  const sources = (node.visit.kind?.scope ?? []).flatMap((rule) => ("keysAt" in rule.names ? [rule.names.keysAt] : []));
  if (sources.length === 0 || node.children.length < 2) return node.children;
  const gives = (index: number): boolean => {
    const slot = (nodes[index] as TypeNode).visit.slot;
    return sources.some((prefix) => prefix.length <= slot.length && prefix.every((key, at) => String(key) === String(slot[at])));
  };
  return [...node.children.filter(gives), ...node.children.filter((index) => !gives(index))];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * This function checks the value types of the documents that the walk of a check visited (TYPE.CHECK). The walk gives
 * the documents in the order of the document. The pass uses its own stack, thus a deep document cannot overflow the
 * stack of the host.
 *
 * @param machine - The machine of the check.
 * @param nodes - The documents, in the order of the document. The root is the first.
 * @param verb - The verb of the check. The value types of a contract describe the verb `eval` only.
 * @param expect - The type that the root must have.
 * @param rootTypes - The types of the roots and of the names of the host.
 * @param hasEffect - The function that tells if the contract of a document declares an effect for the verb.
 * @returns The type of the root, the type issues in the order of the document, and the type of each document.
 */
export function typePass(machine: Machine, nodes: readonly TypeNode[], verb: string, expect: ValueType | undefined, rootTypes: RootTypes = {}, hasEffect: (node: TypeNode) => boolean = () => false): TypePass {
  if (nodes.length === 0) return { type: "unknown", issues: [], places: [] };
  const domains = machine.domains;
  const contracts = verb === "eval";
  const found: { readonly index: number; readonly issue: Issue }[] = [];
  const types = new Array<ValueType>(nodes.length);
  const needed = new Array<ValueType | undefined>(nodes.length);
  const seen = new Set<unknown>();
  const inputs = new Array<TypeInput>(nodes.length);
  let changes: boolean | undefined;

  // A document with an effect can change a root between two reads, thus only its names narrow (STATIC.OCCURRENCE-EFFECT).
  const rootsChange = (): boolean => (changes ??= nodes.some(hasEffect));

  // The frames on the stack that give a type to a name, by the name, with the deepest frame last (STATIC.LINEAR). A
  // frame gives a type to a name when its layer binds the name for its current part, or when a proof narrows the name.
  // Thus the type of a name at the top of the stack needs no copy of the names around it.
  const owners = new Map<string, Frame[]>();
  const unown = (frame: Frame, name: string): void => {
    const list = owners.get(name);
    if (list === undefined) return;
    // Only the frame on the top of the stack changes, thus its entry is the last.
    if (list[list.length - 1] === frame) list.pop();
    else list.splice(list.lastIndexOf(frame), 1);
    if (list.length === 0) owners.delete(name);
  };
  const define = (frame: Frame, name: string, change: 1 | -1): void => {
    const counts = (frame.counts ??= new Map());
    const was = counts.get(name) ?? 0;
    const now = was + change;
    if (now === 0) counts.delete(name);
    else counts.set(name, now);
    if (was === 0) {
      const list = owners.get(name);
      if (list === undefined) owners.set(name, [frame]);
      else list.push(frame);
    } else if (now === 0) unown(frame, name);
  };
  const leave = (frame: Frame): void => {
    if (frame.counts !== undefined) for (const name of frame.counts.keys()) unown(frame, name);
    frame.counts = undefined;
  };
  // The type that a frame gives a name for its current part: the binding hides the proofs of the part, and they hide the kept proofs.
  const typeIn = (owner: Frame, name: string): ValueType | undefined => {
    if (owner.layer !== undefined && owner.layer.sees(owner.at, name)) return boundType(owner.bound, name);
    if (owner.partTypes?.has(name) === true) return owner.partTypes.get(name);
    if (owner.keptTypes?.has(name) === true) return owner.keptTypes.get(name);
    return chainType(owner.kept, name);
  };
  // The type of a name at the document of the frame on the top of the stack: the deepest frame below it decides.
  const typeBelow = (frame: Frame, name: string): ValueType | undefined => {
    const list = owners.get(name);
    if (list !== undefined) {
      const top = list.length - 1;
      const owner = list[list[top] === frame ? top - 1 : top];
      if (owner !== undefined) return typeIn(owner, name);
    }
    return hostNames.get(name);
  };
  // The type of a name for the parts of the frame on the top of the stack, before the proofs of the current part.
  const keptType = (frame: Frame, name: string): ValueType | undefined => (frame.keptTypes?.has(name) === true ? frame.keptTypes.get(name) : typeBelow(frame, name));

  const issueAt = (index: number, problem: TypeProblem): void => {
    const visit = (nodes[index] as TypeNode).visit;
    const issue: Issue = {
      code: "#TYPE!",
      place: visit.place,
      reason: problem.reason,
      at: visit.at,
      ...(problem.expected === undefined ? {} : { expected: problem.expected }),
      ...(problem.found === undefined ? {} : { found: problem.found }),
    };
    found.push({ index, issue });
  };

  const contract = (index: number, type: unknown, what: string): ValueType => {
    if (!seen.has(type)) {
      seen.add(type);
      const problem = typeIssues(type, domains)[0];
      if (problem !== undefined) issueAt(index, { reason: `The ${what} is not a correct value type. ${problem.reason}` });
    }
    return type as ValueType;
  };

  const enter = (index: number, needs: readonly Need[], names: NameChain, roots: Roots): Frame => {
    const node = nodes[index] as TypeNode;
    const visit = node.visit;
    const typed = new Map<string, ValueType>();
    const input: TypeInput = {
      typePath: visit.typePath ?? [],
      doc: visit.doc,
      // The need of the rule of the parent comes last. It is the type that the rule of this document reads.
      expected: needs.length === 0 ? "unknown" : (needs[needs.length - 1] as Need).type,
      paths: node.children.map((child) => (nodes[child] as TypeNode).visit.slot),
      address: visit.address === true,
      machine,
      typeOf: (path) => typed.get(pathKey(path)) ?? "unknown",
      // On the top of the stack, the frames below decide. A rule that reads the input later reads the chain.
      nameType: (name) => (stack[stack.length - 1] === frame ? typeBelow(frame, name) : chainType(names, name)),
      rootType: (root) => {
        const given = rootOf(roots, root);
        return isOnDemand(given) ? "unknown" : given;
      },
      rootPath: (path) => {
        const root = String(path[0]);
        const given = rootOf(roots, root);
        return isOnDemand(given) ? onDemand(index, root, given, path) : { type: given, keys: 1 };
      },
      contract: (type, what) => contract(index, type, what),
      readOf: (path) => {
        const key = pathKey(path);
        const part = node.children.find((child) => pathKey((nodes[child] as TypeNode).visit.slot) === key);
        const read = part === undefined ? undefined : ruleOf(machine, (nodes[part] as TypeNode).evaluator)?.reads;
        return read === undefined || (nodes[part as number] as TypeNode).marked ? undefined : read(inputs[part as number] as TypeInput);
      },
      provenBy: (path) => frame.proven?.get(pathKey(path)) ?? NO_PROOFS,
    };
    inputs[index] = input;
    const rule = node.marked ? undefined : ruleOf(machine, node.evaluator);
    const frame: Frame = {
      index,
      rule,
      input,
      order: rule?.attributes === true && reads !== undefined ? attributeOrder(node, nodes, reads) : orderOf(node, nodes, rule, input),
      next: 0,
      typed,
      needs,
      kept: names,
      roots,
      proven: undefined,
      keptTypes: undefined,
      partTypes: undefined,
      layer: undefined,
      at: -1,
      bound: undefined,
      counts: undefined,
      count: undefined,
    };
    return frame;
  };

  const ruleFailed = (frame: Frame, error: unknown): void => {
    // The end of the count of work stops the pass, thus a rule does not keep it.
    if (typeWorkSpent()) throw error;
    issueAt(frame.index, { reason: `The type rule of ${(nodes[frame.index] as TypeNode).evaluator ?? "the evaluator"} fails: ${message(error)}` });
  };

  const report = (frame: Frame, problem: TypeProblem): void => {
    const node = nodes[frame.index] as TypeNode;
    const key = problem.path === undefined ? undefined : pathKey(problem.path);
    const part = key === undefined ? undefined : node.children.find((child) => pathKey((nodes[child] as TypeNode).visit.slot) === key);
    issueAt(part ?? frame.index, problem);
  };

  const reads = readsOf(machine, nodes);

  // The answers of each function of types on demand, by the keys of the path. Thus the check asks one time for each path.
  const asked = new Map<PathTypes, Map<string, Answer>>();
  const answerOf = (index: number, root: string, ask: PathTypes, keys: readonly string[]): Answer => {
    let answers = asked.get(ask);
    if (answers === undefined) asked.set(ask, (answers = new Map()));
    const key = pathKey(keys);
    if (answers.has(key)) return answers.get(key);
    const text = (): string => [root, ...keys].join(".");
    let answer: Answer;
    try {
      const given: unknown = ask(keys);
      const missing = isRecord(given) ? given["missing"] : undefined;
      if (Array.isArray(missing)) answer = { missing: missing.map(String) };
      else if (given !== undefined) answer = { type: contract(index, given, `type of the path ${text()}`) };
    } catch (error) {
      if (typeWorkSpent()) throw error;
      issueAt(index, { reason: `The function that gives the types of ${root} fails at ${text()}: ${message(error)}` });
      answer = { type: "unknown" };
    }
    answers.set(key, answer);
    return answer;
  };
  // A proof of a longer path narrows the type of an answer. A proof of a shorter path has no type to narrow.
  const provenAt = (type: ValueType, proofs: readonly Proof[], keys: readonly string[]): ValueType =>
    proofs.reduce<ValueType>((now, proof) => (proof.path.length > keys.length && keys.every((key, at) => key === proof.path[at + 1]) ? narrowType(now, proof, keys.length + 1, domains) : now), type);
  const onDemand = (index: number, root: string, paths: OnDemand, path: readonly unknown[]): StepType & { readonly keys: number } => {
    const end = path.findIndex((step, at) => at > 0 && typeof step !== "string" && typeof step !== "number");
    const keys = path.slice(1, end < 0 ? path.length : end).map(String);
    for (let count = 0; count <= keys.length; count += 1) {
      const prefix = keys.slice(0, count);
      const answer = answerOf(index, root, paths.ask, prefix);
      if (answer === undefined) continue;
      return "missing" in answer ? { ...answer, keys: count + 1 } : { type: provenAt(answer.type, paths.proofs, prefix), keys: count + 1 };
    }
    // Without an answer, a proof alone can give a type.
    for (let count = 0; count <= keys.length; count += 1) {
      const type = provenAt("unknown", paths.proofs, keys.slice(0, count));
      if (!isUnknown(type, domains)) return { type, keys: count + 1 };
    }
    return { type: "unknown", keys: 0 };
  };
  const rootOf = (roots: Roots, root: string): ValueType | OnDemand => (root === "caps" ? CAPS_TYPE : root === "self" || root === "world" || root === "event" ? roots[root] : "unknown");

  // The check examines each type of the host at the root, one time. A kind that binds a name hides the name of the host.
  const hostNames = new Map<string, ValueType>();
  const stack: Frame[] = [];
  // The pass has a count of work (TYPE.WORK, D207). Past the limit, the document on the top of the stack gets `#WORK!`.
  const stop = withTypeWork<EvalError | undefined>(
    machine.maxWork ?? WORK_LIMIT,
    () => {
      const rootNeeds: Need[] = expect === undefined || isUnknown(contract(0, expect, "expected type of the check"), domains) ? [] : [{ type: expect, what: "document" }];
      const given: Readonly<Record<string, ValueType>> = isRecord(rootTypes.names) ? rootTypes.names : {};
      for (const name of Object.keys(given)) hostNames.set(name, contract(0, given[name], `type of the name ${name} of the host`));
      const hostRoot = (root: (typeof CHANGING)[number]): ValueType | OnDemand => {
        const given = rootTypes[root];
        if (typeof given === "function") return { ask: given, proofs: [] };
        return given === undefined ? "unknown" : contract(0, given, `type of the root ${root}`);
      };
      stack.push(enter(0, rootNeeds, { t: "host", types: hostNames }, { self: hostRoot("self"), world: hostRoot("world"), event: hostRoot("event") }));
      while (stack.length > 0) {
        const frame = stack[stack.length - 1] as Frame;
        if (frame.next < frame.order.length) {
          const child = frame.order[frame.next] as number;
          frame.next += 1;
          const node = nodes[child] as TypeNode;
          const slot = node.visit.slot;
          const what = `part ${slot.join(".")} of ${typeName((nodes[frame.index] as TypeNode).visit.doc.type)}`;
          // The proofs of the part before this part end.
          if (frame.partTypes !== undefined) {
            for (const name of frame.partTypes.keys()) define(frame, name, -1);
            frame.partTypes = undefined;
          }
          let part: PartType = {};
          if (frame.rule?.part !== undefined) {
            try {
              part = frame.rule.part(frame.input, slot) ?? {};
            } catch (error) {
              ruleFailed(frame, error);
            }
          }
          const needs: Need[] = [];
          // A need of the type `unknown` needs nothing, thus the pass leaves it out.
          const need = (type: ValueType, text: string): void => {
            if (!isUnknown(type, domains)) needs.push({ type, what: text });
          };
          if (contracts && node.expect !== undefined) need(contract(child, node.expect, `expected type of the ${what}`), what);
          const above = nodes[frame.index] as TypeNode;
          const wanted = contracts && !above.marked ? above.visit.kind?.input : undefined;
          if (wanted !== undefined) {
            const kindText = typeName(above.visit.doc.type);
            const type = inputAt(contract(frame.index, wanted, `input of the kind ${kindText}`), slot, above.visit.doc.value, domains);
            if (type !== undefined) need(type, slot.length === 0 ? `input of ${kindText}` : `part ${slot.join(".")} of the input of ${kindText}`);
          }
          if (part.expect !== undefined) need(part.expect, part.what ?? what);
          let names = frame.kept;
          let kept = frame.roots;
          if (part.narrow !== undefined && part.narrow.length > 0) {
            let own: Map<string, ValueType> | undefined;
            for (const proof of part.narrow) {
              const head = proof.path[0];
              if (head === "names") {
                const name = proof.path[1];
                if (name === undefined) continue;
                own ??= new Map();
                const before = own.has(name) ? own.get(name) : keptType(frame, name);
                own.set(name, narrowType(before ?? "unknown", proof, 2, domains));
              } else if ((head === "self" || head === "world" || head === "event") && !rootsChange()) {
                const before = kept[head];
                kept = { ...kept, [head]: isOnDemand(before) ? { ask: before.ask, proofs: [...before.proofs, proof] } : narrowType(before, proof, 1, domains) };
              }
            }
            if (own !== undefined) names = { t: "narrow", up: names, own };
            if (part.keep === true) {
              frame.kept = names;
              frame.roots = kept;
              const types = (frame.keptTypes ??= new Map());
              for (const [name, type] of own ?? []) {
                if (!types.has(name)) define(frame, name, 1);
                types.set(name, type);
              }
            } else if (own !== undefined) {
              frame.partTypes = own;
              for (const name of own.keys()) define(frame, name, 1);
            }
          }
          const layer = node.scope;
          if (layer !== undefined) {
            // Each name that the scope rules bind hides the name around it. A name without a type from the rule gets
            // `unknown`. The layer changes only the names that differ from the part before (STATIC.LINEAR).
            layer.move(frame.at, node.part, (frame.count ??= (name, change) => define(frame, name, change)));
            frame.layer = layer;
            frame.at = node.part;
            frame.bound = part.names;
            if (layer.seesAny(node.part)) names = { t: "bind", up: names, layer, index: node.part, types: part.names };
          }
          // No contract tells how an evaluator changes the roots, thus only a rule keeps their types for its parts (TYPE.ROOTS).
          let roots = frame.rule === undefined ? UNKNOWN_ROOTS : kept;
          const changes = part.roots;
          if (typeof changes === "object" && changes !== null) {
            const copy: Record<(typeof CHANGING)[number], ValueType | OnDemand> = { ...roots };
            for (const root of CHANGING) {
              const given = changes[root];
              if (given !== undefined) copy[root] = typeof given === "function" ? { ask: given, proofs: [] } : given;
            }
            roots = copy;
          }
          stack.push(enter(child, needs, names, roots));
          continue;
        }
        // The frame stays on the top of the stack until its rules end, thus they read the names without a chain.
        const node = nodes[frame.index] as TypeNode;
        let type: ValueType = "unknown";
        if (!node.marked) {
          let synthesized: ValueType = "unknown";
          if (frame.rule !== undefined) {
            try {
              synthesized = frame.rule.synth(frame.input, (problem) => report(frame, problem));
            } catch (error) {
              ruleFailed(frame, error);
            }
          }
          const result = contracts ? node.visit.kind?.result : undefined;
          type = result === undefined ? synthesized : contract(frame.index, result, `result of the kind ${typeName(node.visit.doc.type)}`);
          const wanted = contracts ? node.visit.kind?.input : undefined;
          if (wanted !== undefined) {
            const kindText = typeName(node.visit.doc.type);
            const needs = contract(frame.index, wanted, `input of the kind ${kindText}`);
            const given = isUnknown(needs, domains) ? "unknown" : composedType(node.visit.doc.value, frame.input);
            if (!fits(given, needs, domains)) {
              issueAt(frame.index, { reason: `The value of ${kindText} has the type ${typeText(given)}. The input of ${kindText} must have the type ${typeText(needs)}.`, expected: needs, found: given });
              type = "unknown";
            }
          }
        }
        for (const need of frame.needs) {
          if (fits(type, need.type, domains)) continue;
          issueAt(frame.index, { reason: `The ${need.what} has the type ${typeText(type)}. It must have the type ${typeText(need.type)}.`, expected: need.type, found: type });
          // A part with an issue gets the type `unknown`, thus one problem does not give a chain of issues.
          type = "unknown";
          break;
        }
        types[frame.index] = type;
        needed[frame.index] = frame.needs.length === 0 ? undefined : (frame.needs[frame.needs.length - 1] as Need).type;
        const parent = stack[stack.length - 2];
        if (parent !== undefined) {
          const key = pathKey(node.visit.slot);
          parent.typed.set(key, type);
          if (parent.rule?.usesProofs === true && frame.rule?.proves !== undefined) {
            try {
              (parent.proven ??= new Map()).set(key, frame.rule.proves(frame.input));
            } catch (error) {
              ruleFailed(frame, error);
            }
          }
        }
        leave(frame);
        stack.pop();
      }
      return undefined;
    },
    (error) => error,
  );
  if (stop !== undefined) {
    const index = stack[stack.length - 1]?.index ?? 0;
    const visit = (nodes[index] as TypeNode).visit;
    found.push({ index, issue: { code: stop.code, place: visit.place, reason: stop.reason, at: visit.at } });
  }

  const places = nodes.map((node, index) => {
    const want = needed[index];
    // The host gives the result of an effect, thus the contract of the kind is a promise of the host (TYPE.INPUT).
    const read = !node.marked && (ruleOf(machine, node.evaluator)?.read === true || (contracts && node.visit.kind?.result !== undefined && hasEffect(node)));
    const entry = { type: types[index] ?? "unknown", ...(want === undefined ? {} : { expected: want }), ...(read ? { read } : {}) } as Typed;
    // The keys of a place are made only when a reader asks for them, as a visit does.
    Object.defineProperty(entry, "place", { enumerable: true, get: () => node.visit.place });
    Object.defineProperty(entry, "at", { enumerable: true, get: () => node.visit.at });
    return entry;
  });
  const issues = found.sort((a, b) => a.index - b.index).map((item) => item.issue);
  return { type: types[0] ?? "unknown", issues, places };
}

/** The owner of a value type of a machine: a kind, a domain or a type rule. */
type Owner = Pick<WorldIssue, "kind" | "fallback" | "domain" | "evaluator">;

/**
 * This function examines each value type of a machine before a document exists (TYPE.WORLD, D110). It reads the
 * `input`, the `result` and each `expect` of each kind. It also reads the parents and the steps of each domain, and the
 * declarations of each type rule. Each problem of `typeIssues` gives one issue with the keys of the bad term.
 *
 * A term shape with `kinds` and `expect` also gets an issue for each kind of its list whose `result` does not fit
 * `expect`. A check of types gives `#TYPE!` at each document of that kind there.
 *
 * @param machine - The machine.
 * @returns The issues: the kinds in the order of the world, then the domains, then the type rules.
 */
export function machineTypeIssues(machine: Machine): readonly WorldIssue[] {
  const domains = machine.domains;
  const world = machine.world;
  const out: WorldIssue[] = [];
  const add = (owner: Owner, at: readonly Key[], reason: string): void => {
    out.push({ code: "#TYPE!", ...owner, verb: "eval", at, reason });
  };
  /** This function examines one value type. It gives `true` when the type has no problem. */
  const examine = (owner: Owner, at: readonly Key[], type: unknown, what: string): boolean => {
    const problems = typeIssues(type, domains);
    for (const problem of problems) add(owner, [...at, ...problem.at], `The ${what} is not a correct value type. ${problem.reason}`);
    return problems.length === 0;
  };
  /**
   * This function finds each kind of the list `kinds` of a term whose result does not fit the `expect` of the term.
   * Only a kind at the path itself counts. A path through an alias or to a fallback kind gives no issue.
   */
  const results = (owner: Owner, kinds: readonly (readonly Key[])[], at: readonly Key[], expect: ValueType): void => {
    if (isUnknown(expect, domains)) return;
    kinds.forEach((path, index) => {
      const found: Kind | undefined = Array.isArray(path) ? kindAt(world, path) : undefined;
      const result = found?.result;
      if (result === undefined || typeIssues(result, domains).length > 0 || fits(result, expect, domains)) return;
      const text = path.join(".");
      add(owner, [...at, "kinds", index], `The kind ${text} has the result ${typeText(result)}, and the part needs the type ${typeText(expect)}. Each document of ${text} here gets #TYPE!.`);
    });
  };

  eachKind(world, (kind, path, fallback) => {
    const owner: Owner = fallback ? { kind: path, fallback: true } : { kind: path };
    const name = fallback ? (path.length === 0 ? "fallback kind of the world" : `fallback kind of ${path.join(".")}`) : `kind ${path.join(".")}`;
    if (kind.input !== undefined) examine(owner, ["input"], kind.input, `input of the ${name}`);
    if (kind.result !== undefined) examine(owner, ["result"], kind.result, `result of the ${name}`);
    // The set holds the shapes on the way, thus a shape that holds itself does not loop.
    const way = new Set<Shape>();
    const shape = (spec: Shape | undefined, at: readonly Key[]): void => {
      if (typeof spec !== "object" || spec === null || way.has(spec)) return;
      way.add(spec);
      const expect = (spec as { readonly expect?: unknown }).expect;
      const where = [...at, "expect"];
      if (expect !== undefined && examine(owner, where, expect, `expected type at ${where.join(".")} of the ${name}`) && spec.shape === "term" && Array.isArray(spec.kinds)) {
        results(owner, spec.kinds, at, expect as ValueType);
      }
      if (spec.shape === "list" || spec.shape === "map") shape(spec.item, [...at, "item"]);
      if (spec.shape === "record") {
        const fields: unknown = spec.fields;
        if (typeof fields === "object" && fields !== null && !Array.isArray(fields)) {
          for (const key of Object.keys(fields)) shape((fields as Readonly<Record<string, Shape>>)[key], [...at, "fields", key]);
        }
        shape(spec.rest, [...at, "rest"]);
      }
      way.delete(spec);
    };
    shape(kind.parts, ["parts"]);
  });

  const table = domains ?? {};
  for (const name of Object.keys(table)) {
    // A table entry with the name of the top or the bottom has no effect (TYPE.OPEN).
    if (name === "unknown" || name === "never") continue;
    const owner: Owner = { kind: [], domain: name };
    const domain = domainOf(name, domains);
    if (domain === undefined) {
      add(owner, ["is"], `The domain ${name} has no test is. Each use of the name ${name} reads as unknown.`);
      continue;
    }
    const under: unknown = domain.under;
    if (Array.isArray(under)) {
      under.forEach((parent: unknown, index) => {
        if (parent === "unknown" || parent === "never") return;
        if (typeof parent !== "string" || domainOf(parent, domains) === undefined) add(owner, ["under", index], `The parent ${String(parent)} of the domain ${name} is not a domain of the machine.`);
      });
    }
    const steps: unknown = domain.steps;
    if (typeof steps === "object" && steps !== null) {
      for (const key of Object.keys(steps)) examine(owner, ["steps", key], (steps as Readonly<Record<string, unknown>>)[key], `type of the step ${key} of the domain ${name}`);
    }
  }

  for (const name of new Set([...Object.keys(machine.evaluators), ...Object.keys(machine.runners ?? {})])) {
    const declared = ruleOf(machine, name)?.declared;
    if (typeof declared !== "function") continue;
    const owner: Owner = { kind: [], evaluator: name };
    let list: readonly Declared[];
    try {
      list = declared();
    } catch (error) {
      add(owner, [], `The type rule of ${name} fails: ${message(error)}`);
      continue;
    }
    for (const item of list) {
      if ("problem" in item) add(owner, item.at, item.problem);
      else examine(owner, item.at, item.type, item.what);
    }
  }
  return out;
}
