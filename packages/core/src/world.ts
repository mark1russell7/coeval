import { type Envelope, type Json, type JsonRecord, type Key, type TypeRef, field, isRecord, typePath } from "./doc.ts";
import type { Cap, Root } from "./deref.ts";
import type { ValueType } from "./types.ts";

/** The two sides of evaluation. `derive` is pure. `run` causes effects in order. */
export type Side = "derive" | "run";

/**
 * Where the parts of a value are: the shape of the value. A part is a typed document that the evaluator gets
 * sealed. `of` is the type of a bare part: a part without an envelope gets this type from its position.
 *
 * - `none`: the value is data. It has no parts.
 * - `term`: the value itself is one part.
 * - `list`: the value is a list. Each item has the shape `item` (the default is a part).
 * - `map`: the value is a record. Each field has the shape `item` (the default is a part).
 * - `record`: the value is a record. Each named field has its shape. A list of names makes each named field a
 *   part. The other fields have the shape `rest` (the default is data). `required` names the fields that must be.
 * - `deep`: each envelope at any depth of the value is a part, and the rest is data.
 * - `text`, `number` and `one`: the value is data of that type. `one` names the values that it permits.
 *
 * A `term` with `address: true` is an address: a reference there gives what its path reaches, not the value. A
 * `term` with `kinds` permits only a part whose type starts with one of the paths. A `record` with `closed: true`
 * permits only its named fields. A `list` with `distinct: true` permits no two equal items.
 *
 * `expect` is the value type that a part must have, as `of` is its type (TYPE.CHECK). A shape with parts gives it to
 * each part that `of` covers. Only a check of types reads it, and it describes the verb `eval`.
 */
export type Shape =
  | { readonly shape: "none" }
  | { readonly shape: "term"; readonly of?: string; readonly address?: boolean; readonly kinds?: readonly (readonly Key[])[]; readonly expect?: ValueType }
  | { readonly shape: "list"; readonly of?: string; readonly item?: Shape; readonly distinct?: boolean; readonly expect?: ValueType }
  | { readonly shape: "map"; readonly of?: string; readonly item?: Shape; readonly expect?: ValueType }
  | {
      readonly shape: "record";
      readonly fields: readonly string[] | Readonly<Record<string, Shape>>;
      readonly of?: string;
      readonly required?: readonly string[];
      readonly rest?: Shape;
      readonly closed?: boolean;
      readonly expect?: ValueType;
    }
  | { readonly shape: "deep"; readonly of?: string; readonly expect?: ValueType }
  | { readonly shape: "text" }
  | { readonly shape: "number"; readonly whole?: boolean; readonly min?: number; readonly max?: number }
  | { readonly shape: "one"; readonly values: readonly Json[] };

/** The former name of `Shape`. */
export type PartsSpec = Shape;

/**
 * Where the names of a scope rule come from.
 *
 * - `fixed`: the names in the list.
 * - `keysAt`: the keys of the record at this path of the value, for example the bindings of a `let`.
 * - `listAt`: the texts of the list at this path of the value, for example the parameters of a `fn`.
 * - `textAt`: the text at this path of the value, or `otherwise` when the value has no text there.
 * - `headers`: the binding name (`name`) of each part that the rule covers.
 */
export type NamesSource =
  | { readonly fixed: readonly string[] }
  | { readonly keysAt: readonly Key[] }
  | { readonly listAt: readonly Key[] }
  | { readonly textAt: readonly Key[]; readonly otherwise?: string }
  | { readonly headers: true };

/**
 * A scope rule of a kind: names that the kind binds, and the parts that see them. The static kit reads the rules,
 * and the evaluator of the kind binds the same names when it evaluates the parts.
 */
export interface ScopeRule {
  readonly names: NamesSource;
  /** The parts that see the names, as patterns of their paths in the value. The key `"*"` matches each key. */
  readonly in: readonly (readonly Key[])[];
  /** `true`: a part sees only the names of the parts before it, as in a sequence. */
  readonly sequential?: boolean;
}

/**
 * A capability rule of a kind: what the kind gives some of its parts from the capabilities of its document. A rule
 * only narrows. A part does not get a capability that its document does not have (CAP.NARROW).
 *
 * - `same`: the parts get the capabilities of the document. This is the default.
 * - `mask`: the parts get no capabilities, as the part of `pure`.
 * - `only`: the parts get only the effects that the capabilities of the document and the list `caps` both permit.
 *
 * `in` names the parts that the rule covers, as patterns of their paths in the value. The key `"*"` matches each
 * key. A rule without `in` covers each part.
 */
export type CapsRule =
  | { readonly rule: "same"; readonly in?: readonly (readonly Key[])[] }
  | { readonly rule: "mask"; readonly in?: readonly (readonly Key[])[] }
  | { readonly rule: "only"; readonly caps: readonly Cap[]; readonly in?: readonly (readonly Key[])[] }
  /**
   * The parts that the rule covers get each kind that the value of the document holds at the path `from`. Each is a
   * clause kind and not a capability (D198). The code of the kind answers these effects with its own clauses
   * (`RunPart.handled`), thus they do not reach the host. The key `"*"` in `from` steps into each item (CAP.GRANT, D146).
   */
  | { readonly rule: "grant"; readonly from: readonly Key[]; readonly in?: readonly (readonly Key[])[] };

/**
 * A lazy rule of a kind names the parts that an evaluation can skip and still give a value. An example is the
 * branches of `if`. The static facts mark each read under such a part (D24).
 *
 * `in` names the parts, as patterns of their paths in the value. The key `"*"` matches each key. A rule without `in`
 * covers each part. With `after: n`, the rule covers only the parts after the first `n` parts that its patterns
 * match. Thus `{ after: 1 }` makes each part lazy except the first part, as in `and`.
 */
export interface LazyRule {
  readonly in?: readonly (readonly Key[])[];
  readonly after?: number;
}

/**
 * An equation of an effect kind: the effects that commute with it (EFFECT.COMMUTE, D298). Two effects commute when both
 * orders leave the host in the same state, and each effect gets the same answer. The relation has no direction, thus
 * one of the two contracts can declare it.
 *
 * - `with`: the other effect, as a text with dots or as keys. It covers each kind under it, as a capability does.
 * - `apart`: a path in the values of the two documents, for example `["key"]`. The effects commute only when the two
 *   documents have different plain data there. A part has no plain data, because its result is not known before the run.
 */
export interface CommuteRule {
  readonly with: Cap;
  readonly apart?: readonly Key[];
}

/**
 * The static facts that a kind declares for its code (D24). The contract of a kind holds them, and the hook `facts`
 * of a machine can give them for a name under a fallback kind. The facts describe the code of `eval`, and of `step`
 * for a step document.
 *
 * - `pure`: `true` when the code of the kind causes no effect. Its result depends only on its data, the results
 *   of its parts and what its paths reach. A kind that reads the context in another way does not declare it,
 *   because the static facts do not see that read.
 * - `volatile`: `true` when its result can change while each read gives the same thing, for example a clock.
 * - `lazy`: the parts that an evaluation can skip and still give a value.
 * - `reads`: the roots that the code of the kind resolves as a whole, with the path of one root. The static facts
 *   give a read of each root at each document of the kind (D44). The tree node reads `self` this way.
 * - `effects`: the effects that the code of `eval` can cause, in the form of the field `effects` of a kind (D27). In
 *   the answer of the hook `facts`, it gives the effects of the code of a name. The contract of a kind does not
 *   describe an own entry for another evaluator, thus only the hook can give its effects (CAP.OWN-EFFECTS, D118).
 * - `drives`: the parts that the code of a runner evaluates itself, without a wait, in the form of the lazy rules. A
 *   step under such a part cannot wait for the host. The check of a run then refuses a part that can wait there
 *   (RUN.DRIVES, D119). Without `drives`, the check assumes that the runner passes each wait of its parts through.
 */
export interface KindFacts {
  readonly pure?: boolean;
  readonly volatile?: boolean;
  readonly lazy?: readonly LazyRule[];
  readonly reads?: readonly Root[];
  readonly effects?: "type" | readonly string[];
  readonly drives?: readonly LazyRule[];
}

/**
 * The declaration of one attribute of the nodes of a kind (D42). The last two rungs of the ladder of an attribute
 * read it (TREE.LADDER). Each term is a document. A bare term gets the type `of` of the parts of the kind.
 *
 * - `copy`: `true` gives a node without an answer of the first three rungs the same attribute of its parent
 *   (TREE.COPY).
 * - `fold`: the value of a node without an answer of the first four rungs. The fold starts with the term `unit`.
 *   Then the term `combine` adds the attribute of each node in the list `children`, one at a time (TREE.FOLD).
 *   `combine` sees the names `acc` and `item`.
 * - `default`: the term that gives the value when no rung before it answers and the declaration has no fold.
 * - `circular`: a cycle of this attribute gives its fixed point, not `#CYCLE!` (TREE.CIRCULAR, D113). Only a cycle
 *   whose attributes each declare `circular` gives a fixed point.
 * - `collect`: the value of a node without an answer of the first four rungs and without a fold. The node combines
 *   the contributions of each node of its subtree (TREE.COLLECT, D122).
 * - `higher`: the value of a node without an answer of the rungs before it. The term gives a document as data. The kit
 *   evaluates that document with the node as `self`, thus its root is a new node under the node (TREE.HIGHER, D126).
 */
export interface AttributeDeclaration {
  readonly copy?: boolean;
  readonly fold?: { readonly unit: Json; readonly combine: Json };
  readonly default?: Json;
  readonly circular?: CircularDeclaration;
  readonly collect?: CollectDeclaration;
  readonly higher?: Json;
}

/**
 * The declaration `collect` of an attribute (TREE.COLLECT, D122). The node of the attribute visits each node of its
 * subtree. It visits the node itself first. Then it visits the nodes in its list `children`, in the order of the list.
 *
 * - `{ unit, combine }`: the collection starts with the term `unit`. The term `combine` then adds the contribution
 *   of each node, with the names `acc` and `item`. A node contributes when its kind has an equation for the
 *   attribute in `tree.contributes`.
 * - `"names"`: the registry of binding names. Its value is a record from the header name of each node to its node
 *   (TREE.NAMED). Two nodes with one name give `#VALUE!` at the read of the registry.
 */
export type CollectDeclaration = { readonly unit: Json; readonly combine: Json } | "names";

/** A declaration `collect` that the kit can use, or the reason of a bad declaration (D122). */
export type CollectRule =
  | { readonly ok: true; readonly names: true }
  | { readonly ok: true; readonly names: false; readonly unit: Json; readonly combine: Json }
  | { readonly ok: false; readonly reason: string };

/** The rule of the registry of binding names. */
const NAMES_RULE: CollectRule = /* @__PURE__ */ Object.freeze({ ok: true, names: true });

/**
 * The declaration `circular` of an attribute (TREE.CIRCULAR, D113). The attribute that a cycle reaches first leads it.
 * The leader evaluates again until no value of the cycle changes.
 *
 * - `start`: the value of the attribute before its first round, as JSON data. The kit does not evaluate it.
 * - `limit`: the most rounds of the leader, a whole number of 1 or more. The default is `CIRCULAR_LIMIT`. A fixed point
 *   has the largest limit of its circular attributes. A cycle that is not stable after the last round gives `#CYCLE!`
 *   (TREE.CIRCULAR-LIMIT).
 */
export interface CircularDeclaration {
  readonly start: Json;
  readonly limit?: number;
}

/** The most generated documents on the way from a node to the root of its tree (TREE.HIGHER-DEPTH, D126). */
export const GENERATION_LIMIT = 64;

/** The most rounds of a circular attribute without its own `limit` (TREE.CIRCULAR-LIMIT, D113). */
export const CIRCULAR_LIMIT = 100;

/** A declaration `circular` that the kit can use: its start value and its limit, or the reason of a bad declaration. */
export type CircularRule = { readonly ok: true; readonly start: Json; readonly limit: number } | { readonly ok: false; readonly reason: string };

/** This function tells if a value is JSON data: `null`, a truth value, a finite number, a text, or a container of them. */
function isJsonData(value: unknown): boolean {
  const stack: unknown[] = [value];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const item = stack.pop();
    if (item === null || typeof item === "string" || typeof item === "boolean") continue;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) return false;
      continue;
    }
    if (!Array.isArray(item) && !isRecord(item)) return false;
    if (seen.has(item)) continue;
    seen.add(item);
    for (const inner of Object.values(item)) stack.push(inner);
  }
  return true;
}

/**
 * This function reads the declaration `circular` of an attribute (D113). The tree kit, the reference, `check` and the
 * graph of attribute instances read it with this one function.
 *
 * @param declared - The value of the field `circular`.
 * @returns The start value and the limit, or the reason when the declaration has no correct form.
 */
export function circularOf(declared: unknown): CircularRule {
  if (!isRecord(declared) || !Object.hasOwn(declared, "start")) return { ok: false, reason: "The declaration circular needs a record with the field start." };
  const start = field(declared, "start");
  if (!isJsonData(start)) return { ok: false, reason: "The start value of the declaration circular must be JSON data." };
  const limit: unknown = Object.hasOwn(declared, "limit") ? field(declared, "limit") : CIRCULAR_LIMIT;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) {
    return { ok: false, reason: "The limit of the declaration circular must be a whole number of 1 or more." };
  }
  return { ok: true, start: start as Json, limit };
}

/**
 * This function reads the declaration `collect` of an attribute (D122). The tree kit, the reference, `check` and the
 * graph of attribute instances read it with this one function.
 *
 * @param declared - The value of the field `collect`.
 * @returns The rule of the collection, or the reason when the declaration has no correct form.
 */
export function collectOf(declared: unknown): CollectRule {
  if (declared === "names") return NAMES_RULE;
  if (!isRecord(declared) || !Object.hasOwn(declared, "unit") || !Object.hasOwn(declared, "combine")) {
    return { ok: false, reason: 'The declaration collect needs the text "names" or a record with the fields unit and combine.' };
  }
  return { ok: true, names: false, unit: field(declared, "unit") as Json, combine: field(declared, "combine") as Json };
}

/**
 * The tree contract of a kind (D42): the equations of the attributes of its nodes. Each equation is a document that
 * evaluates with the node as `self` and without capabilities. A bare equation gets the type `of` of the parts of the
 * kind.
 *
 * - `equations`: the attributes of the node itself. An equation sees no names.
 * - `down`: the attributes of each child of the node. `self` is this node. An equation sees the names `child`,
 *   `index` and `prev` (TREE.DOWN).
 * - `attributes`: the declarations of the attributes of the node, for the rungs `copy` and `default`.
 * - `contributes`: the contribution of the node to each collection of an attribute (TREE.COLLECT, D122). An
 *   equation sees no names.
 * - `at`: the attributes with parameters of the node (TREE.AT, D124). Only the step `tree.at` reads them, and the
 *   equation sees each parameter as a name.
 * - `forwards`: the name of an attribute that gives a node. An attribute that no other rung answers comes from that
 *   node (TREE.FORWARD, D126).
 */
export interface TreeContract {
  readonly equations?: Readonly<Record<string, Json>>;
  readonly down?: Readonly<Record<string, Json>>;
  readonly attributes?: Readonly<Record<string, AttributeDeclaration>>;
  readonly contributes?: Readonly<Record<string, Json>>;
  readonly at?: Readonly<Record<string, AtEquation>>;
  readonly forwards?: string;
}

/**
 * An attribute with parameters (TREE.AT, D124), as `paramAttr` in Kiama. The step `tree.at` gives the arguments. The
 * equation evaluates with the node as `self`, and it sees each parameter as a name, for example `names.width`.
 */
export interface AtEquation {
  /** The names of the parameters. The step gives an argument for each of them, and no other argument. */
  readonly params: readonly string[];
  readonly equation: Json;
}

/** An entry of `tree.at` that the kit can use, or the reason of a bad entry (D124). */
export type AtRule = { readonly ok: true; readonly params: readonly string[]; readonly equation: Json } | { readonly ok: false; readonly reason: string };

/**
 * This function reads an entry of the table `tree.at` (D124). The tree kit, the reference, `check` and the graph of
 * attribute instances read it with this one function.
 *
 * @param declared - The entry.
 * @returns The rule, or the reason when the entry has no correct form.
 */
export function atRuleOf(declared: unknown): AtRule {
  const params = isRecord(declared) ? field(declared, "params") : undefined;
  const good = Array.isArray(params) && params.every((name, index) => typeof name === "string" && params.indexOf(name) === index);
  if (!good || !Object.hasOwn(declared as object, "equation")) {
    return { ok: false, reason: "An entry of tree.at needs a list params of different texts and the field equation." };
  }
  return { ok: true, params: params as readonly string[], equation: field(declared as JsonRecord, "equation") as Json };
}

/** The arguments of a step `tree.at` (D124): the names of the equation and their key, or the reason of bad arguments. */
export type AtArgs = { readonly ok: true; readonly names: Readonly<Record<string, Json>>; readonly key: string } | { readonly ok: false; readonly reason: string };

/**
 * This function examines the arguments of a step `tree.at` (D124). The step gives an argument for each parameter, and
 * no other argument. Each argument is JSON data. The key is the text of `argsKey`, thus two equal arguments give one key.
 *
 * @param params - The parameters of the attribute.
 * @param args - The field `args` of the step.
 * @returns The names of the equation and the key, or the reason.
 */
export function atArgsOf(params: readonly string[], args: unknown): AtArgs {
  if (!isRecord(args)) return { ok: false, reason: "The arguments are a record." };
  const extra = Object.keys(args).find((name) => !params.includes(name));
  if (extra !== undefined) return { ok: false, reason: `The attribute has no parameter ${extra}.` };
  const names: Record<string, Json> = {};
  for (const name of params) {
    if (!Object.hasOwn(args, name)) return { ok: false, reason: `The step gives no argument ${name}.` };
    const value = field(args, name);
    if (argsKey(value) === undefined) return { ok: false, reason: `The argument ${name} is not JSON data, or its key has more than ${MAX_KEY_LENGTH} characters.` };
    Object.defineProperty(names, name, { value, enumerable: true, writable: true, configurable: true });
  }
  return { ok: true, names, key: argsKey(names) as string };
}

/**
 * The most characters of a key of `argsKey` and `documentKey` (D207). A value that shares its parts has a text for each
 * way to a part, thus its key can double at each level. The table of documents of D126 holds as many characters.
 */
export const MAX_KEY_LENGTH = 16_000_000;

/**
 * This function gives the key of a JSON value (D124). The fields of a record are in the order of their names. Two
 * values have the same key only when they are equal by DOC.EQUALS, thus `-0` and `0` have different keys.
 *
 * @param value - The value.
 * @returns The JSON text, or `undefined` for a value that is not JSON data: a number that is not finite, a host value or
 *   a cycle. A key with more than 16000000 characters also gives `undefined` (D207). The walk reads each distinct part
 *   one time, and it stops at that count.
 */
export function argsKey(value: unknown): string | undefined {
  return keyOf(value, true);
}

/**
 * This function gives the structural key of a document (TREE.HIGHER-PLAN, D126). The fields of a record keep their
 * order, because the order of the parts decides the order of the JSON and the first error. Thus one key means one
 * document, and the two documents are equal by DOC.EQUALS.
 *
 * @param doc - The document.
 * @returns The JSON text, or `undefined` for a value that is not JSON data. A key with more than 16000000 characters
 *   also gives `undefined` (D207). The walk reads each distinct part one time, and it stops at that count.
 */
export function documentKey(doc: unknown): string | undefined {
  return keyOf(doc, false);
}

/** A list or a record in the walk of `keyOf`. It holds the index of the item that the walk reads, and the text so far. */
interface KeyFrame {
  readonly source: Readonly<Record<string, unknown>> | readonly unknown[];
  /** The names of a record in the order of the key. A list has `undefined`, and the walk reads its indexes. */
  readonly names: readonly string[] | undefined;
  readonly size: number;
  at: number;
  text: string;
}

/**
 * This function gives the key of a value. The walk keeps its own stack, thus no depth uses the stack of the host
 * (TREE.DEEP). Each text takes its characters from `left`, and a key past that room stops the walk (D207). A container
 * at two places has its text one time. The texts join with `+`, thus the engine does not copy a shared text.
 */
function keyOf(value: unknown, sorted: boolean): string | undefined {
  // The text of each container that the walk read. The empty text marks a container on the way from the root.
  const texts = new Map<object, string>();
  const stack: KeyFrame[] = [];
  let left = MAX_KEY_LENGTH;
  let item = value;
  for (;;) {
    let text: string;
    if (item === null || typeof item === "boolean" || typeof item === "string") text = JSON.stringify(item);
    else if (typeof item === "number") {
      if (!Number.isFinite(item)) return undefined;
      text = Object.is(item, -0) ? "-0" : JSON.stringify(item);
    } else if (Array.isArray(item) || isRecord(item)) {
      const known = texts.get(item);
      // A container on the way again is a cycle.
      if (known === "") return undefined;
      if (known === undefined) {
        const names = Array.isArray(item) ? undefined : sorted ? Object.keys(item).sort() : Object.keys(item);
        const size = names === undefined ? (item as readonly unknown[]).length : names.length;
        if (size > 0) {
          // The two brackets and the commas.
          left -= size + 1;
          if (left < 0) return undefined;
          texts.set(item, "");
          const frame: KeyFrame = { source: item, names, size, at: 0, text: names === undefined ? "[" : "{" };
          stack.push(frame);
          const head = headAt(frame);
          left -= head.length;
          frame.text += head;
          item = partAt(frame);
          continue;
        }
        text = names === undefined ? "[]" : "{}";
      } else text = known;
    } else return undefined;
    left -= text.length;
    if (left < 0) return undefined;
    for (;;) {
      const top = stack[stack.length - 1];
      if (top === undefined) return text;
      top.text += text;
      top.at += 1;
      if (top.at < top.size) {
        const head = headAt(top);
        left -= head.length;
        top.text += `,${head}`;
        item = partAt(top);
        break;
      }
      text = top.text + (top.names === undefined ? "]" : "}");
      texts.set(top.source, text);
      stack.pop();
    }
  }
}

/** This function gives the text before the item at the index of a frame: the name of the field, or no text in a list. */
function headAt(frame: KeyFrame): string {
  return frame.names === undefined ? "" : `${JSON.stringify(frame.names[frame.at])}:`;
}

/** This function gives the item at the index of a frame. A hole of a sparse list is `undefined`. */
function partAt(frame: KeyFrame): unknown {
  return frame.names === undefined ? (frame.source as readonly unknown[])[frame.at] : (frame.source as Readonly<Record<string, unknown>>)[frame.names[frame.at] as string];
}

/**
 * This function gives the type of a bare equation of a kind (D42). It is the type `of` of the shape of its parts, or
 * else the type `of` of the shape `rest` of a record. The plan, the reference and `check` read it with this one function.
 *
 * @param kind - The kind.
 * @returns The type, or `undefined` when the shape declares none.
 */
export function equationType(kind: Kind): string | undefined {
  const parts = kind.parts as { readonly of?: string; readonly rest?: { readonly of?: string } } | undefined;
  return parts?.of ?? parts?.rest?.of;
}

/**
 * A kind gives the name of an evaluator for each verb, and the contract of its value. The contract serves each verb.
 * For each verb, the kernel splits the parts and narrows their capabilities by it, and `check` reads its scope rules.
 * `side` and `effects` tell what the verb `eval` does (VERB.CONTRACT). `verbEffects` tells the effects of the other
 * verbs (VERB.EFFECTS).
 */
export interface Kind extends KindFacts {
  /**
   * The evaluator names, by verb. `eval` evaluates a document, `deref` answers a step on it, and `step` names the
   * walker of a step document. A language adds its own verbs, for example `view` or `format`.
   */
  readonly verbs: Readonly<Record<string, string>>;
  /** Where the parts of the value are. The default is `none`. */
  readonly parts?: Shape;
  /** The names that the kind binds for its parts. */
  readonly scope?: readonly ScopeRule[];
  /**
   * The capabilities that the kind gives its parts, as rules. A part that no rule covers gets the capabilities of
   * the document. A part that several rules cover gets only what each rule permits. The static kit reads the rules,
   * and the kernel narrows the context of each part by them. Thus an evaluator does not narrow the capabilities
   * itself.
   */
  readonly caps?: readonly CapsRule[];
  /** The side of the verb `eval` of the kind. A kind of the run side causes effects. The default is `derive`. */
  readonly side?: Side;
  /**
   * The effects that the verb `eval` of a document of this kind can cause. It is a list of the kinds of the effects.
   * The text `"type"` means that the kind of the effect is the type of the document itself, as for a call. For a
   * procedure entry, the list holds the latent effects of the procedure, and `checkLatent` compares them with its body
   * (CAP.LATENT).
   */
  readonly effects?: "type" | readonly string[];
  /**
   * The effects that the other verbs of a document of this kind can cause, by verb, in the form of `effects`
   * (VERB.EFFECTS, D49). An entry `view: []` declares no effect for `view`. A verb without an entry has no
   * declaration, thus `check` does not test its effects. The field `effects` declares `eval`, thus this field has no
   * entry `eval`.
   */
  readonly verbEffects?: VerbEffects;
  /**
   * The value type of the value of a document for the verb `eval` (TYPE.INPUT). The result of each part is in the
   * place of the part. A check of types gives each part its need from this type, and it examines the full value. For a
   * procedure entry, this is the type of the input of the procedure.
   */
  readonly input?: ValueType;
  /**
   * The effects that commute with the effect of this kind (EFFECT.COMMUTE, D298). `stepsCommute` reads it, thus a
   * schedule can change the order of two such steps. Without this field, each effect keeps its written order. The
   * kernel does not test the declaration: a wrong one gives a wrong order.
   */
  readonly commutes?: readonly CommuteRule[];
  /**
   * The parts that the code of a runner runs at the same time, with `all`, in the form of the lazy rules
   * (EFFECT.CONFLICT, D298). `effectConflicts` reports the effects of such parts that do not commute.
   */
  readonly parallel?: readonly LazyRule[];
  /**
   * The value type of the result of the verb `eval`, when it is fixed (TYPE.SYNTH). A check of types gives it to each
   * document of the kind, in the place of the type that the rule of the evaluator synthesizes.
   */
  readonly result?: ValueType;
  /**
   * The equations and the declarations of the attributes of a node of the decorated tree (D42). Only the evaluator
   * `tree.node` reads them, and `check` checks each equation one time (TREE.LADDER).
   */
  readonly tree?: TreeContract;
  /** One sentence that tells what the kind is. */
  readonly summary?: string;
}

/**
 * The effects that a contract declares for the verbs other than `eval`, by verb (D49). Each entry has the form of the
 * field `effects` of a kind. The type has no entry `eval`, because the field `effects` declares `eval`.
 */
export type VerbEffects = Readonly<Record<string, "type" | readonly string[]>> & { readonly eval?: never };

/**
 * This function gives the effects that the contract of a kind declares for a verb (VERB.EFFECTS, D49). For `eval`,
 * the field `effects` declares them, and a kind without the field declares no effect. For another verb, the entry of
 * `verbEffects` declares them. `check` and `conforms` read the declarations with this one function.
 *
 * @param kind - The kind.
 * @param verb - The verb.
 * @returns The declaration in the form of `effects`, or `undefined` when the contract does not declare the effects of
 *   the verb.
 */
export function effectsOfVerb(kind: Kind, verb: string): "type" | readonly string[] | undefined {
  if (verb === "eval") return kind.effects ?? [];
  const table = kind.verbEffects as Readonly<Record<string, "type" | readonly string[]>> | undefined;
  return table !== undefined && Object.hasOwn(table, verb) ? table[verb] : undefined;
}

/** A namespace: a group of entries under one key of the world. `fallback` is the kind of each other key in it. */
export interface Namespace {
  readonly kinds: Readonly<Record<string, WorldEntry>>;
  readonly fallback?: Kind;
}

/** An alias: a reference to another entry of the world. The lookup follows it (collapse). */
export type Alias = { readonly type: "ref"; readonly value: readonly Json[] };

/** One entry of the world: a kind, a namespace, or an alias. */
export type WorldEntry = Kind | Namespace | Alias;

/**
 * A world holds the kinds and the defaults that answer the questions. `fallback` is the kind of each first key that
 * the world does not have. A world with a fallback is open: each path that starts with an unknown key names a kind.
 */
export interface World {
  readonly kinds: Readonly<Record<string, WorldEntry>>;
  /**
   * The default evaluator of each verb: the last rung of the ladder (LADDER.DEFAULT). It serves each verb, also
   * `deref` and `step`. Without a default of `deref`, a step goes into the value of a document (VERB.LADDER).
   */
  readonly defaults: Readonly<Record<string, string>>;
  readonly fallback?: Kind;
}

/**
 * The result of a lookup of a type in the world. The reasons of a failure:
 *
 * - `unknown`: the world has no entry for a key, and no fallback kind.
 * - `cycle`: the aliases form a cycle. The lookup reached a path a second time.
 * - `too-long`: the lookup followed more than 32 aliases without a path a second time (DEREF.CHAIN-REASON).
 * - `not-a-kind`: the path reaches an entry of the wrong sort. An example is an alias whose target is not in the world.
 * - `computed`: the type is a computed type, thus it has no keys.
 */
export type Lookup =
  | { readonly ok: true; readonly kind: Kind; readonly path: readonly Key[]; readonly aliases: number }
  | { readonly ok: false; readonly reason: "unknown" | "cycle" | "too-long" | "not-a-kind" | "computed"; readonly path: readonly Key[] };

/** The most aliases that one lookup follows (WORLD.ALIAS-LIMIT). */
const MAX_ALIASES = 32;

/** This function tells if two paths of a lookup have the same keys. */
function samePath(a: readonly Key[], b: readonly Key[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false;
  return true;
}

/**
 * This function tells if an entry of the world is a kind.
 *
 * @param entry - The entry.
 * @returns `true` for a kind.
 */
export function isKind(entry: WorldEntry | undefined): entry is Kind {
  return entry !== undefined && Object.hasOwn(entry, "verbs");
}

/**
 * This function tells if an entry of the world is an alias.
 *
 * @param entry - The entry.
 * @returns `true` for an alias.
 */
export function isAlias(entry: WorldEntry | undefined): entry is Alias {
  return entry !== undefined && (entry as { type?: unknown }).type === "ref" && Array.isArray((entry as { value?: unknown }).value);
}

/**
 * This function tells if an entry of the world is a namespace.
 *
 * @param entry - The entry.
 * @returns `true` for a namespace.
 */
export function isNamespace(entry: WorldEntry | undefined): entry is Namespace {
  return entry !== undefined && !isKind(entry) && !isAlias(entry) && Object.hasOwn(entry, "kinds");
}

/**
 * This function visits each kind of a world. These are the kinds of each namespace, at each depth, and the fallback
 * kind of each namespace and of the world. It does not follow an alias, because the kind of an alias has its own place. A
 * fallback kind has the keys of its namespace. It comes after the entries of that namespace. `checkWorld` reads the
 * kinds with this one function.
 *
 * @param world - The world.
 * @param visit - The function that gets each kind, its keys from the root of the world, and `true` for a fallback kind.
 */
export function eachKind(world: World, visit: (kind: Kind, path: readonly Key[], fallback: boolean) => void): void {
  // The set holds the namespaces on the way, thus a namespace that holds itself does not loop.
  const way = new Set<Namespace>();
  const entries = (kinds: Readonly<Record<string, WorldEntry>>, path: readonly Key[]): void => {
    for (const key of Object.keys(kinds)) {
      const entry = kinds[key];
      const here = [...path, key];
      if (isKind(entry)) visit(entry, here, false);
      else if (isNamespace(entry) && !way.has(entry)) {
        way.add(entry);
        entries(entry.kinds, here);
        if (entry.fallback !== undefined) visit(entry.fallback, here, true);
        way.delete(entry);
      }
    }
  };
  entries(world.kinds, []);
  if (world.fallback !== undefined) visit(world.fallback, [], true);
}

/**
 * This function gives the kind at a path of a world, without an alias and without a fallback kind. A namespace on the
 * way gives its entries.
 *
 * @param world - The world.
 * @param path - The keys from the root of the world.
 * @returns The kind, or `undefined` when no kind is at the path.
 */
export function kindAt(world: World, path: readonly Key[]): Kind | undefined {
  let entries = world.kinds;
  let entry: WorldEntry | undefined;
  for (let index = 0; index < path.length; index += 1) {
    entry = entryAt(entries, path[index] as Key);
    if (index === path.length - 1) break;
    if (!isNamespace(entry)) return undefined;
    entries = entry.kinds;
  }
  return isKind(entry) ? entry : undefined;
}

function entryAt(entries: Readonly<Record<string, WorldEntry>>, key: Key): WorldEntry | undefined {
  const name = String(key);
  return Object.hasOwn(entries, name) ? entries[name] : undefined;
}

/**
 * This function finds the kind that a type names. It walks the path from the root of the world, one key at a
 * time. An alias on the way is followed until a kind answers (collapse). A cycle of aliases stops the lookup, and so
 * does a chain of more than 32 aliases. In a
 * namespace with a fallback, a key that the namespace does not have gets the fallback kind. In an open world, a first
 * key that the world does not have gets the fallback kind of the world.
 *
 * @param world - The world.
 * @param type - The reference to the type.
 * @returns The kind and the path of the kind after each alias, or the reason of a failure.
 */
export function lookupKind(world: World, type: TypeRef): Lookup {
  const start = typePath(type);
  if (start === undefined) return { ok: false, reason: "computed", path: [] };
  let path: readonly Key[] = start;
  let aliases = 0;
  // The paths before each alias. The same path again closes a cycle, because the lookup of a path is always the same.
  let seen: (readonly Key[])[] | undefined;
  for (;;) {
    let entries = world.kinds;
    let fallback: Kind | undefined = world.fallback;
    let entry: WorldEntry | undefined;
    let followed = false;
    for (let index = 0; index < path.length; index += 1) {
      const key = path[index] as Key;
      entry = entryAt(entries, key);
      if (entry === undefined) {
        if (fallback !== undefined) return { ok: true, kind: fallback, path, aliases };
        return { ok: false, reason: "unknown", path };
      }
      if (isAlias(entry)) {
        aliases += 1;
        if (aliases > MAX_ALIASES) return { ok: false, reason: "too-long", path };
        const target = entry.value.slice(1);
        if (entry.value[0] !== "world" || !target.every((item) => typeof item === "string" || typeof item === "number")) {
          return { ok: false, reason: "not-a-kind", path };
        }
        seen ??= [];
        seen.push(path);
        path = [...(target as readonly Key[]), ...path.slice(index + 1)];
        const next = path;
        if (seen.some((before) => samePath(before, next))) return { ok: false, reason: "cycle", path };
        followed = true;
        break;
      }
      if (index < path.length - 1) {
        if (!isNamespace(entry)) return { ok: false, reason: "not-a-kind", path };
        entries = entry.kinds;
        fallback = entry.fallback;
      }
    }
    if (followed) continue;
    if (!isKind(entry)) return { ok: false, reason: "not-a-kind", path };
    return { ok: true, kind: entry, path, aliases };
  }
}

/**
 * This function gives the entries of a world as a JSON record, so that a reference can walk it. A kind is a
 * record with its verbs, an alias is a reference document, and a namespace is a record of its entries.
 *
 * @param entries - The entries.
 * @returns The JSON form.
 */
export function entriesAsJson(entries: Readonly<Record<string, WorldEntry>>): Json {
  const out: Record<string, Json> = {};
  for (const [key, entry] of Object.entries(entries)) {
    if (isAlias(entry)) out[key] = { type: "ref", value: entry.value };
    else if (isKind(entry)) out[key] = JSON.parse(JSON.stringify(entry)) as Json;
    else out[key] = entriesAsJson((entry as Namespace).kinds);
  }
  return out;
}

function describeShape(shape: Shape | undefined): Json {
  if (shape === undefined || shape.shape === "none") return "none";
  if (shape.shape === "text") return "a text";
  if (shape.shape === "number") return "a number";
  if (shape.shape === "one") return `one of ${JSON.stringify(shape.values)}`;
  if (shape.shape === "term") return `a part${shape.of === undefined ? "" : ` of ${shape.of}`}`;
  if (shape.shape === "deep") return "each document in the value";
  if (shape.shape === "list") return `a list${shape.of === undefined ? "" : ` of ${shape.of}`}`;
  if (shape.shape === "map") return `a record of parts${shape.of === undefined ? "" : ` of ${shape.of}`}`;
  const names = Array.isArray(shape.fields) ? shape.fields : Object.keys(shape.fields);
  return `the fields ${names.join(", ")}`;
}

/**
 * This function makes the document of a kind, so that a view can draw it as each other document.
 *
 * @param name - The name of the kind.
 * @param kind - The kind.
 * @returns The document of type `kind`.
 */
export function kindDocument(name: string, kind: Kind): Envelope {
  return {
    type: "kind",
    value: { name, verbs: { ...kind.verbs }, parts: describeShape(kind.parts), side: kind.side ?? "derive", summary: kind.summary ?? "" },
  };
}

/**
 * This function tells if a JSON value is the record of a kind.
 *
 * @param value - The value.
 * @returns `true` when the value has verbs.
 */
export function looksLikeKind(value: unknown): boolean {
  return isRecord(value) && isRecord(field(value, "verbs"));
}
