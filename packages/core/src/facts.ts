import { type Json, type Key, isEnvelope, isKey } from "./doc.ts";
import { type Kind, type KindFacts, type LazyRule, type Side, type World, equationType, lookupKind } from "./world.ts";
import { answerOf } from "./ladder.ts";
import { pathMatches, splitParts } from "./parts.ts";
import { type Cap, type Root, ROOTS, isRef } from "./deref.ts";
import { type Machine, addKind } from "./evaluate.ts";
import { type DocVisit, type WalkOptions, declaredEffects, effectKeys, equationsOf, walk } from "./static.ts";

/**
 * One read of a document: a free reference, with its marks (FACTS.READS). A plan resolves the path of the reference
 * when it evaluates the reference. The static read covers each path that the plan resolves there (FACTS.SOUND). A
 * root that a kind declares in `reads` is a read too, with the path of the root alone.
 */
export interface StaticRead {
  /** The root of the path. */
  readonly root: Root;
  /** The keys after the root, up to the first step that is not a key. */
  readonly keys: readonly Key[];
  /**
   * `true` when each step after the root is a key. Then the plan resolves this path and no other. A step document,
   * for example `nearest`, makes it `false`: the plan resolves a path that starts with the keys.
   */
  readonly exact: boolean;
  /** `true` when only a lazy part reaches the reference. An evaluation can then give a value without this read (FACTS.LAZY). */
  readonly lazy: boolean;
  /** `true` when the position of the reference declares an address. The read gives what the path reaches, not its value. */
  readonly address: boolean;
  /** The path of the reference: its root and its steps. */
  readonly path: readonly Json[];
  /**
   * The keys from the root document to the reference document, through the parts. A read of an equation has the
   * place of the first document of its tree kind (FACTS.EQUATIONS).
   */
  readonly place: readonly Key[];
  /** The keys from the root JSON value to the reference document, or to the document of the kind for an equation. */
  readonly at: readonly Key[];
}

/** The static facts of one document (D24). They depend only on the document and the machine, not on a context. */
export interface DocFacts {
  /**
   * The free references, in the order of the document (FACTS.READS). A reference to a name that a kind binds is not
   * here. The roots that a kind declares in `reads` are here too, each one at the place of its document.
   */
  readonly reads: readonly StaticRead[];
  /** `"run"` when one kind of the document is on the run side for the verb of the facts (FACTS.SIDE, FACTS.VERB-SIDE). */
  readonly side: Side;
  /**
   * The kinds of the effects that the contracts declare for the verb of the facts, each one time (FACTS.EFFECTS,
   * FACTS.VERB-EFFECTS). A kind is a text with dots, or the list of its keys when a key holds a dot (CAP.KEYS).
   */
  readonly effects: readonly Cap[];
  /**
   * `true` when each kind of the document declares `pure`, and the document has no effect and is not volatile. Then
   * its result depends only on what its reads give (FACTS.PURE).
   */
  readonly pure: boolean;
  /** `true` when the result can change while each read gives the same thing, for example with a clock (FACTS.VOLATILE). */
  readonly volatile: boolean;
  /** The number of documents in the document: a hint of the cost of an evaluation. */
  readonly size: number;
}

/** The options of `factsOf`. */
export interface FactsOptions {
  /** The type of a bare root value. */
  readonly declaredType?: string;
  /**
   * The verb whose evaluators the facts describe, as in `prepare`. The default is `eval`. The marks `pure`,
   * `volatile` and `lazy` of a contract describe the code of `eval` only. For another verb, only the hook `facts`
   * describes the code (FACTS.VERB). The side and the effects come from the entry of the verb in `verbEffects`
   * (FACTS.VERB-EFFECTS, D111).
   */
  readonly verb?: string;
  /**
   * This function tells if a read reaches a volatile value of the host, for example a function that reads a clock.
   * A read that it marks makes the document volatile (FACTS.VOLATILE).
   *
   * @param read - The read.
   * @returns `true` when the read reaches a volatile value.
   */
  readonly volatile?: (read: StaticRead) => boolean;
}

/** The lazy rules that cover each part: the rules of a document whose evaluator the contract does not describe. */
const EACH = "each";

/** An empty list. One frozen list serves each empty list of the facts, thus a store of many facts keeps less (PLAN.LEAN). */
const NONE: readonly never[] = /* @__PURE__ */ Object.freeze([]);

/**
 * This function gives a list of the facts with no free room. A list that grows by `push` keeps room for more items,
 * thus a copy of a short list is smaller.
 */
function tight<T>(list: readonly T[]): readonly T[] {
  return list.length === 0 ? NONE : list.slice();
}

/** What a document gives to its parts: its own lazy mark, and the lazy rules of its kind for the parts. */
export interface Above {
  readonly lazy: boolean;
  readonly rules: readonly LazyRule[] | typeof EACH | undefined;
  /** The position of each part among the parts that a rule `after` covers. It is made at the first need. */
  positions?: Map<LazyRule, Map<string, number>>;
}

/**
 * This function gives the name of the evaluator that the ladder finds for a verb (VERB.LADDER). It also tells if
 * the contract of the kind describes that code. The contract describes the code of its kind for its verb `contract`.
 * An own entry for another evaluator has code that the contract does not describe.
 */
function codeOf(
  world: World,
  own: Readonly<Record<string, string>> | undefined,
  kind: Kind,
  verb: string,
  contract: string,
): { readonly name: string | undefined; readonly described: boolean } {
  const found = answerOf(world, own, kind, verb);
  if (verb !== contract) return { name: found?.name, described: false };
  if (found?.rung !== "own") return { name: found?.name, described: true };
  return { name: found.name, described: found.name === answerOf(world, undefined, kind, verb)?.name };
}

/** This function gives the position of a part among the parts that a rule covers, by the split of its document. */
function positionOf(above: Above, parent: DocVisit, rule: LazyRule, slot: readonly Key[]): number {
  const positions = (above.positions ??= new Map());
  let table = positions.get(rule);
  if (table === undefined) {
    table = new Map();
    const split = splitParts(parent.kind?.parts, parent.doc.value);
    let count = 0;
    for (const part of split.ok ? split.parts : []) {
      if (rule.in !== undefined && !rule.in.some((pattern) => pathMatches(part.path, pattern))) continue;
      table.set(JSON.stringify(part.path), count);
      count += 1;
    }
    positions.set(rule, table);
  }
  return table.get(JSON.stringify(slot)) ?? 0;
}

/** This function tells if the lazy rules of a document cover one of its parts. */
export function partLazy(above: Above, parent: DocVisit, slot: readonly Key[]): boolean {
  const rules = above.rules;
  if (rules === undefined) return false;
  if (rules === EACH) return true;
  for (const rule of rules) {
    if (rule.in !== undefined && !rule.in.some((pattern) => pathMatches(slot, pattern))) continue;
    const after = rule.after ?? 0;
    if (after <= 0 || positionOf(above, parent, rule, slot) >= after) return true;
  }
  return false;
}

/** The code of a document for the facts: the answer of the hook, and the lazy rules that the code gives its parts. */
export interface CodeFacts {
  /** `true` when the contract of the kind describes the code. */
  readonly described: boolean;
  /** The answer of the hook `facts` of the machine for the code. */
  readonly answer: KindFacts | undefined;
  /** The lazy rules of the parts (FACTS.LAZY). Code that the contract and the hook do not describe makes each part lazy. */
  readonly rules: Above["rules"];
}

/**
 * This function gives the code of a document of a kind for the facts (FACTS.LAZY). `factsOf` and the graph of
 * attribute instances read the lazy rules with this one function (D107).
 *
 * @param machine - The world and the hook `facts`.
 * @param v - The visit of the document.
 * @param kind - The kind of the document.
 * @param verb - The verb whose code the facts describe.
 * @returns The answer of the hook and the lazy rules.
 */
export function codeFactsOf(machine: Machine, v: DocVisit, kind: Kind, verb: string): CodeFacts {
  const code = codeOf(machine.world, v.declared ? undefined : v.doc.own, kind, verb, "eval");
  const answer = code.name === undefined ? undefined : machine.facts?.(v.typePath ?? [], code.name);
  return { described: code.described, answer, rules: code.described ? (answer?.lazy ?? kind.lazy) : (answer?.lazy ?? EACH) };
}

/**
 * This function gives the static facts of a document, for a schedule (R4 P2, D24). It walks the document one time,
 * by the contracts of its kinds:
 *
 * - `reads`: each free reference, with the root and the keys of its path. A read under a lazy part has the mark
 *   `lazy`, for example a read in a branch of `if`. A read after a step document has `exact: false`. A kind that
 *   declares `reads` adds a read of each of its roots at each document of the kind. A reference with a step document
 *   of the kind also has these reads (FACTS.STEP-READS). The first document of a tree
 *   kind also gets the lazy reads of the equations of its kind (FACTS.EQUATIONS). A read from `self` or from a name
 *   of a rung is not one of them, because it is not free (READS.EQUATION).
 * - `side` and `effects`: from the contract of each kind, for the verb of the facts.
 * - `pure`: each kind declares `pure`, also in an equation, and the document has no effect and is not volatile.
 * - `volatile`: a kind, an operation or a step document declares `volatile`, or the host marks a read.
 *
 * The hook `facts` of the machine answers for a name that a fallback kind covers, for example an operation. Its
 * answer wins over the contract of the kind. The contract of a kind does not describe the evaluator of an own
 * entry. Thus a document with an own entry for another evaluator is not pure, and each of its parts is lazy. The
 * hook can still answer for that evaluator.
 *
 * The option `verb` names the verb whose code the facts describe (FACTS.VERB). The marks of a contract describe the
 * code of `eval`, thus the rule of an own entry applies to each document for another verb. For another verb, the
 * effects are the effects that the entry of the verb in `verbEffects` declares (FACTS.VERB-EFFECTS, D111). A kind is
 * on the run side for that verb when its entry declares an effect (FACTS.VERB-SIDE). A kind without an entry for the
 * verb adds no effect, as in `check` (FACTS.VERB-UNDECLARED). Its code is still not pure without an answer of the hook.
 *
 * A read is one resolution of its path. A reference that the resolution reaches and follows is a part of that read
 * (DEREF.COLLAPSE), not a separate read. The facts depend only on the document and the machine. Thus a host computes
 * them again only after an edit of the document or of the machine.
 *
 * @param machine - The world, the code and the hook `facts`.
 * @param doc - The document, as JSON.
 * @param options - The type of a bare root value, the verb and the volatile reads of the host.
 * @returns The facts.
 */
export function factsOf(machine: Machine, doc: unknown, options: FactsOptions = {}): DocFacts {
  const world = machine.world;
  const hook = machine.facts;
  const reads: StaticRead[] = [];
  const effects: Cap[] = [];
  const above = new Map<DocVisit, Above>();
  let side: Side = "derive";
  let pure = true;
  let volatile = false;
  let size = 0;
  // The tree kinds whose equations the facts walked. The first document of each such kind gets their reads (FACTS.EQUATIONS).
  let seen: Set<Kind> | undefined;
  const note = (isPure: boolean | undefined, isVolatile: boolean | undefined): void => {
    if (isPure !== true) pure = false;
    if (isVolatile === true) volatile = true;
  };
  const add = (read: StaticRead): void => {
    reads.push(read);
    if (options.volatile?.(read) === true) volatile = true;
  };
  /**
   * This function adds a read of each declared root at the place of a document (FACTS.KIND-READS, FACTS.STEP-READS).
   * It is one function for the facts, thus a visit makes no new function.
   */
  const declare = (list: readonly Root[] | undefined, node: DocVisit | undefined, lazy: boolean, place: DocVisit): void => {
    if (list === undefined) return;
    for (const root of list) {
      // In an equation, the root self is the node, thus its read is not free (READS.EQUATION).
      if (node !== undefined && root === "self") continue;
      add({ root, keys: NONE, exact: true, lazy, address: false, path: [root], place: tight(place.place), at: tight(place.at) });
    }
  };
  /**
   * This function walks a document. Without `node`, it walks the document of the facts. With `node`, it walks an
   * equation of a tree kind, and each read gets the place of that node: the first document of the kind.
   */
  const scan = (term: unknown, walkOptions: WalkOptions, verb: string, node: DocVisit | undefined): void => {
    walk(
      world,
      term,
      (v) => {
        if (node === undefined) size += 1;
        const up = v.parent === undefined ? undefined : above.get(v.parent);
        // An equation evaluates only when a demand reaches its attribute, thus each read of an equation is lazy (TREE.LAZY).
        const lazy = node !== undefined || (up !== undefined && v.parent !== undefined && (up.lazy || partLazy(up, v.parent, v.slot)));
        const place = node ?? v;
        const kind = v.kind;
        if (kind === undefined) {
          // A kind that the world does not have gives #KIND?, and the walk does not visit its value.
          pure = false;
          above.set(v, { lazy, rules: undefined });
          return undefined;
        }
        const { described, answer, rules } = codeFactsOf(machine, v, kind, verb);
        above.set(v, { lazy, rules });
        let roots: readonly Root[] | undefined;
        if (described) {
          note(answer?.pure ?? kind.pure, answer?.volatile ?? kind.volatile);
          roots = answer?.reads ?? kind.reads;
        } else {
          // The contract of the kind does not describe this code. Only the hook can.
          note(answer?.pure, answer?.volatile);
          roots = answer?.reads;
        }
        // The code of the kind resolves each of these roots as a whole, at the place of its document (FACTS.KIND-READS).
        declare(roots, node, lazy, place);
        // check and effectsOf read the declared effects with the same function (D27). The verb of the facts selects the
        // declaration: effects for eval, and the entry of verbEffects for another verb (D49, D111).
        // The answer of the hook for the code of eval wins over the contract, also for an own entry (D118).
        const declared = verb === "eval" && answer?.effects !== undefined ? effectKeys(v, answer.effects) : declaredEffects(v, verb);
        // The field side gives the side of eval. For another verb, a declared effect needs a runner, as in check, thus
        // the run side (FACTS.VERB-SIDE).
        const runs = verb === "eval" ? kind.side === "run" : declared.length > 0;
        // An equation evaluates without capabilities, thus an effect in it never reaches the host. It is still not pure.
        if (runs) {
          if (node === undefined) side = "run";
          else pure = false;
        }
        for (const keys of declared) {
          if (node !== undefined) {
            pure = false;
            continue;
          }
          addKind(effects, keys);
        }
        // The equations of a tree kind are code of the kind. The first document of the kind gets their reads (FACTS.EQUATIONS).
        if (kind.tree !== undefined && !(seen ??= new Set()).has(kind)) {
          seen.add(kind);
          const of = equationType(kind);
          for (const { term: equation, names } of equationsOf(kind)) scan(equation, of === undefined ? { names } : { names, declaredType: of }, "eval", place);
        }
        if (!isRef(v.doc)) return undefined;
        const path = v.doc.value;
        const root = path[0];
        if (typeof root !== "string" || !(ROOTS as readonly string[]).includes(root)) return undefined;
        // In an equation, the root self is the node, thus its read is not free. A step out of the tree reads the outer
        // self through the node, and the read of the whole root self that the tree node makes covers it (TREE.SELF).
        if (node !== undefined && root === "self") return undefined;
        let exact = true;
        const keys: Key[] = [];
        for (let index = 1; index < path.length; index += 1) {
          const step = path[index];
          if (exact && isKey(step)) {
            keys.push(step);
            continue;
          }
          exact = false;
          // A step document runs the walker that the ladder finds for the verb step.
          const found = isEnvelope(step) ? lookupKind(world, step.type) : undefined;
          if (found?.ok !== true) {
            pure = false;
            continue;
          }
          const walker = codeOf(world, (step as { readonly own?: Readonly<Record<string, string>> }).own, found.kind, "step", "step");
          const stepAnswer = walker.name === undefined ? undefined : hook?.(found.path, walker.name);
          if (walker.described) note(stepAnswer?.pure ?? found.kind.pure, stepAnswer?.volatile ?? found.kind.volatile);
          else note(stepAnswer?.pure, stepAnswer?.volatile);
          // A walker can resolve a root of its own. The read has the place of the reference (FACTS.STEP-READS).
          declare(stepAnswer?.reads ?? (walker.described ? found.kind.reads : undefined), node, lazy, place);
        }
        const first = path[1];
        // A reference to a name that a kind around it binds reads inside the document: it is not a read. The names of
        // an equation are names that its rung binds (TREE.DOWN, TREE.FOLD).
        if (root === "names" && isKey(first) && v.names.has(String(first))) return undefined;
        add({ root: root as Root, keys: tight(keys), exact, lazy, address: v.address === true, path, place: tight(place.place), at: tight(place.at) });
        return undefined;
      },
      walkOptions,
    );
  };
  scan(doc, options.declaredType === undefined ? {} : { declaredType: options.declaredType }, options.verb ?? "eval", undefined);
  return { reads: tight(reads), side, effects: tight(effects), pure: pure && !volatile && effects.length === 0 && side === "derive", volatile, size };
}
