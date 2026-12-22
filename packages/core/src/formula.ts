import { type Json, type Key, docEquals, isKey, isRecord, typeName } from "./doc.ts";
import { partsOf as docParts } from "./parts.ts";
import type { Kind, KindFacts, LazyRule, WorldEntry } from "./world.ts";
import { type CompiledPath, type Context, type Resolution, type Root, compilePath, valueOfThing, walkerOf } from "./deref.ts";
import { type EvalError, type Failed, type Result, Failure, fail, ok, thrown } from "./errors.ts";
import { type Code, type CompileInput, type CompiledEvaluator, type CompiledPart, type Evaluator, type Machine, type Runtime, resolveCompiled, totalCode } from "./evaluate.ts";
import { type MachinePart, mergeMachines } from "./merge.ts";
import { expectedArgument, hidingVar, isGeneric, isOptional, openSignature, paramAt, solveSignature, trialsOf, waits } from "./generics.ts";
import { type Domain, type Proof, type ValueType, HEADER_KEYS, STD_DOMAINS, callable, fieldOf, fits, fnOf, holdsEnvelope, isPrecise, isUnknown, itemOf, join, stepType, typeIssues, typeText } from "./types.ts";
import type { Declared, PartType, Proven, TypeInput, TypeRule } from "./typing.ts";
import { decodeDomain, domainTypeOf } from "./codec.ts";
import { type StaticRead, factsOf } from "./facts.ts";

/** An operation of a formula language: a function of the values of its arguments. */
export type OpFn = (...args: never[]) => unknown;

/**
 * A lazy operation: it gets one function for each argument. It evaluates only the arguments that it needs, for
 * example a default for an error.
 */
export type LazyOp = (args: readonly (() => Result)[]) => Result;

/**
 * The code of an extension: it gives the value of the data of an extension document, in the context of the document.
 * It also gets the domains of the machine, for the codecs of `ext.domain` (D40).
 */
export type ExtFn = (data: Json, context: Context, domains?: Readonly<Record<string, Domain>>) => Result;

/**
 * The rules of one formula language: its operations, and the rules that differ between languages.
 *
 * - `ops`: the operations of the namespace `ops`, by their name (the keys after `ops`, with dots between them).
 * - `lazy`: the operations that evaluate their arguments themselves.
 * - `ext`: the extensions of the namespace `ext`, by their name. The kit has `ext.undefined`, `ext.number` and
 *   `ext.domain`.
 * - `extTypes`: the value type of each extension of `ext`, by its name, for a check of types (TYPE.EXT, D103). An
 *   extension without an entry gives `unknown` (TYPE.GRADUAL). An entry for a standard extension has no effect.
 * - `truthy`: the truth of a value for `if`, `and` and `or`. `undefined` is an error `#VALUE!`. The default
 *   accepts only `true` and `false`.
 * - `truthType`: the value type of a truth for the own `truthy`, for a check of types (TYPE.TRUTH, D81). A test of
 *   `if` and each term of `and` and `or` must fit it. Without it, the check accepts each type there. A profile without
 *   `truthy` ignores it, because the default truth needs `bool`.
 * - `otherwise`: the value of an `if` without `else`. The default is `null`. A profile with this key gives its value,
 *   also `undefined`.
 * - `logic`: what `and` and `or` give: a truth value (the default), or the value that decided.
 * - `omit`: the errors that leave a field out of a `record`, as an absent value.
 * - `missing`: the values that a reference cannot give. Such a value gives `#N/A`.
 * - `check`: a check of the value of an operation, for example "a number must be finite".
 * - `combine`: the error of two or more failed parts of an operation, a `record` or a `list`. With it, each part
 *   evaluates, and one failed part gives its own error. Without it, the first error stops the evaluation.
 * - `pure`: the pure operations, for `factsOf` (D24). `true` names each operation that is not volatile. The default
 *   names no operation.
 * - `pureExt`: the pure extensions of `ext`, by their name, for `factsOf` and the folds of a plan (PLAN.FOLD, D47).
 *   The default names no extension. A standard extension is pure without a name here.
 * - `extReads`: the roots that an extension of `ext` reads from its context, by its name, for `factsOf`
 *   (FACTS.EXT-READS). A read of a root through the context refuses a fold, thus such a pure extension runs at each
 *   evaluation.
 * - `volatile`: the operations whose results can change while their arguments stay the same, for example a clock.
 * - `sigs`: the signatures of the operations, by their name, for a check of types (TYPE.SIGNATURE). A list gives
 *   overloads. An operation without a signature takes and gives `unknown` (TYPE.GRADUAL). A signature can have type
 *   variables, for example for `map` (TYPE.GENERIC).
 *
 * A check of types trusts the signatures. Each operation must give a member of the result of each signature that
 * its arguments match. The hook `check` must keep each result in that type. The function `truthy` must give a truth
 * for each member of `truthType`. Each extension must give a member of its type in `extTypes`.
 */
export interface FormulaProfile {
  readonly ops?: Readonly<Record<string, OpFn>> | ((name: string) => OpFn | undefined);
  readonly lazy?: Readonly<Record<string, LazyOp>>;
  readonly ext?: Readonly<Record<string, ExtFn>>;
  readonly extTypes?: Readonly<Record<string, ValueType>>;
  readonly truthy?: (value: unknown) => boolean | undefined;
  readonly truthType?: ValueType;
  readonly otherwise?: unknown;
  readonly logic?: "boolean" | "value";
  readonly omit?: (error: EvalError) => boolean;
  readonly missing?: (value: unknown) => boolean;
  readonly check?: (value: unknown, op: string) => Result | undefined;
  readonly combine?: (errors: readonly EvalError[]) => EvalError;
  readonly pure?: true | readonly string[];
  readonly pureExt?: readonly string[];
  readonly extReads?: Readonly<Record<string, readonly Root[]>>;
  readonly volatile?: readonly string[];
  readonly sigs?: Readonly<Record<string, Signature | readonly Signature[]>> | ((name: string) => Signature | readonly Signature[] | undefined);
}

/**
 * The signature of an operation: the value types of its parameters and of its result (TYPE.SIGNATURE). A parameter at
 * the end of `params` is optional when `undefined` is a member of its type, for example `unknown`. A later version can add a key.
 */
export interface Signature {
  /**
   * The names of the type variables, for example `["A", "B"]` (TYPE.GENERIC). A text of this list in `params`, `rest` or
   * `to` is the variable, not a base type. The operation keeps the signature for each type in the place of each variable.
   * The check finds the types from the arguments. Thus it knows the parameter types of a function argument: `map` has the
   * parameters `{ list: "A" }` and `{ fn: ["A"], to: "B" }`, and the result `{ list: "B" }`.
   */
  readonly vars?: readonly string[];
  /** The types of the parameters, in order. */
  readonly params: readonly ValueType[];
  /** The type of each argument after the parameters. Without it, the operation takes no more arguments. */
  readonly rest?: ValueType;
  /** The type of the result. */
  readonly to: ValueType;
  /**
   * The type that a true result proves of the first argument, and a false result refutes (STATIC.OCCURRENCE). The
   * operation gives a true result for each member of the type, and for no other value.
   */
  readonly proves?: ValueType;
  /** `true` when a true result tells that the first argument has a value, and a false result that it has none. */
  readonly present?: boolean;
}

/** The most proofs that one test keeps. A proof only adds knowledge, thus the check can leave one out. */
const MAX_PROOFS = 32;

/** The result of a test that proves nothing. */
const NO_PROOFS: Proven = { yes: [], no: [] };

/** The mark of a field that the profile leaves out of a record. */
const SKIPPED: unique symbol = /* @__PURE__ */ Symbol("skipped");

/** The value of a name whose binding failed. A reference to the name gives the error. */
export class Held {
  readonly error: EvalError;

  constructor(error: EvalError) {
    this.error = error;
  }
}

const CLOSURE: unique symbol = /* @__PURE__ */ Symbol.for("coeval.closure") as never;

/** A function that the construct `fn` made. It throws a `Failure` when its body fails. */
export type Closure = ((...args: readonly unknown[]) => unknown) & { readonly [CLOSURE]: { readonly params: readonly string[] } };

/**
 * This function tells if a value is a function that the construct `fn` made.
 *
 * @param value - The value.
 * @returns `true` for a closure.
 */
export function isClosure(value: unknown): value is Closure {
  return typeof value === "function" && (value as Partial<Closure>)[CLOSURE] !== undefined;
}

/**
 * The runtime of an evaluation with the clock of `call` (FORMULA.CALL-DEPTH, D125): the count of the applications of
 * closures that run at this time. The first application adds the field, thus an evaluation without one has no field.
 */
type Clocked = Runtime & { applying?: number; active?: number; top?: Clocked | undefined };

/**
 * The standard extensions: the values that JSON cannot write. `ext.domain` reads a member of a domain through the
 * codec of the domain (EXT.DOMAIN, D40).
 */
export const STD_EXT: Readonly<Record<string, ExtFn>> = {
  undefined: () => ok(undefined),
  number: (data) => {
    if (data === "NaN") return ok(Number.NaN);
    if (data === "Infinity") return ok(Number.POSITIVE_INFINITY);
    if (data === "-Infinity") return ok(Number.NEGATIVE_INFINITY);
    if (data === "-0") return ok(-0);
    return fail("#VALUE!", "The value of ext.number is NaN, Infinity, -Infinity or -0.");
  },
  domain: (data, _context, domains) => decodeDomain(data, domains),
};

/** The truth of a value in the rules of JavaScript: `0`, `""`, `null`, `undefined` and `NaN` are false. */
export function jsTruthy(value: unknown): boolean {
  return Boolean(value);
}

function strictTruthy(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/**
 * This function sets an own data property. Only the key `__proto__` needs `defineProperty`: an assignment to it
 * changes the prototype. An assignment is faster for each other key of a new plain object.
 */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  else target[key] = value;
}

function compiled(compile: (input: CompileInput) => Code, keeps?: true): CompiledEvaluator {
  return keeps === undefined ? { compile } : { compile, keeps };
}

/** This function evaluates parts in order. It gives the value of each part, or the first error. */
function valuesOf(parts: readonly CompiledPart[], ctx: Context, rt: Parameters<Code>[1]): unknown[] | Failed {
  const values = new Array<unknown>(parts.length);
  for (let index = 0; index < parts.length; index += 1) {
    const result = (parts[index] as CompiledPart).code(ctx, rt);
    if (!result.ok) return result;
    values[index] = result.value;
  }
  return values;
}

function partsOf(value: unknown): Readonly<Record<string, CompiledPart>> {
  return isRecord(value) ? (value as unknown as Readonly<Record<string, CompiledPart>>) : {};
}

const LIT_SUMMARY = "A literal: its value is the result.";

/**
 * This function makes the kinds of the formula kit, for a world. The kinds are the shared constructs of D13 and
 * the namespaces `ops` and `ext`. A bare value in a position of a term is a literal.
 *
 * @returns The entries of the world, by their key.
 */
export function formulaKinds(): Readonly<Record<string, WorldEntry>> {
  const term = { shape: "term", of: "lit" } as const;
  const terms = { shape: "list", of: "lit" } as const;
  const kinds: Record<string, Kind | WorldEntry> = {
    lit: { verbs: { eval: "formula.lit" }, pure: true, summary: LIT_SUMMARY },
    ref: { verbs: { eval: "formula.ref" }, pure: true, summary: "A path from a root of the context. Its result is what the path reaches." },
    record: { verbs: { eval: "formula.record" }, parts: { shape: "map", of: "lit" }, pure: true, summary: "A record: each field is a term." },
    list: { verbs: { eval: "formula.list" }, parts: terms, pure: true, summary: "A list: each item is a term." },
    let: {
      verbs: { eval: "formula.let" },
      parts: { shape: "record", fields: { bind: { shape: "map", of: "lit" }, body: term }, required: ["bind", "body"] },
      scope: [{ names: { keysAt: ["bind"] }, in: [["body"]] }],
      pure: true,
      summary: "Names for the body. Each binding sees the names around the let, not the other bindings.",
    },
    fn: {
      verbs: { eval: "formula.fn" },
      parts: { shape: "record", fields: { params: { shape: "list", item: { shape: "text" }, distinct: true }, body: term }, required: ["params", "body"] },
      scope: [{ names: { listAt: ["params"] }, in: [["body"]] }],
      // The body evaluates only when something calls the function.
      pure: true,
      lazy: [{ in: [["body"]] }],
      summary: "A function: its parameters are names for its body.",
    },
    call: {
      verbs: { eval: "formula.call" },
      parts: { shape: "record", fields: { fn: term, args: terms }, required: ["fn"] },
      // A host function in a name is a value. When it is volatile, the host marks its read (FACTS.VOLATILE).
      pure: true,
      summary: "It calls a function with the values of its arguments.",
    },
    if: {
      verbs: { eval: "formula.if" },
      parts: { shape: "record", fields: { test: term, then: term, else: term }, required: ["test", "then"] },
      pure: true,
      lazy: [{ in: [["then"], ["else"]] }],
      summary: "It evaluates the test, then only the branch that the test selects.",
    },
    and: { verbs: { eval: "formula.and" }, parts: terms, pure: true, lazy: [{ after: 1 }], summary: "True when each term is true. It stops at the first false term." },
    or: { verbs: { eval: "formula.or" }, parts: terms, pure: true, lazy: [{ after: 1 }], summary: "True when one term is true. It stops at the first true term." },
    ops: { kinds: {}, fallback: { verbs: { eval: "formula.op" }, parts: terms, summary: "An operation of the language, applied to the values of its terms." } },
    ext: { kinds: {}, fallback: { verbs: { eval: "formula.ext" }, summary: "An extension of the language. Its value is data." } },
  };
  return kinds as Readonly<Record<string, WorldEntry>>;
}

/**
 * This function gives the type of a value of a profile: the value itself as `one`. `undefined` gives the base type
 * `undefined`, because JSON and thus `one` cannot hold it (D48). A function gives `unknown`.
 */
function valueType(value: unknown): ValueType {
  if (value === undefined) return "undefined";
  return typeof value === "function" ? "unknown" : { one: [value as Json] };
}

/** This function tells if a value has the form of a signature: a record with `params` as a list, and `to`. Its `vars` is a list of texts. */
function isSignature(value: unknown): value is Signature {
  if (typeof value !== "object" || value === null || !Array.isArray((value as { readonly params?: unknown }).params) || !Object.hasOwn(value, "to")) return false;
  const vars = (value as { readonly vars?: unknown }).vars;
  return vars === undefined || (Array.isArray(vars) && vars.every((name) => typeof name === "string"));
}

/** This function gives the signatures of an operation as the profile holds them, or `undefined` for no entry. */
function rawSignatures(profile: FormulaProfile, name: string): readonly unknown[] | undefined {
  const sigs = profile.sigs;
  if (sigs === undefined) return undefined;
  let found: unknown;
  if (typeof sigs === "function") {
    try {
      found = sigs(name);
    } catch {
      return undefined;
    }
  } else {
    found = Object.hasOwn(sigs, name) ? sigs[name] : undefined;
  }
  if (found === undefined) return undefined;
  return Array.isArray(found) ? found : [found];
}

/**
 * This function gives each signature of an operation that has the form of a signature, for `conforms` (D137). A
 * signature with type variables gives some signatures without them. The kernel does not export the function.
 *
 * @param profile - The profile.
 * @param name - The name of the operation.
 * @returns The signatures.
 */
export function signaturesOf(profile: FormulaProfile, name: string): readonly Signature[] {
  return (rawSignatures(profile, name) ?? []).filter(isSignature).flatMap((sig) => trialsOf(sig));
}

/** This function tells if two signatures have the same parameters and the same rest parameter. */
function sameParams(a: Signature, b: Signature): boolean {
  if (!docEquals(a.params, b.params) || !docEquals([...(a.vars ?? [])], [...(b.vars ?? [])])) return false;
  return a.rest === undefined ? b.rest === undefined : b.rest !== undefined && docEquals(a.rest, b.rest);
}

/** This function gives the text of a signature, for the reason of an issue. */
function signatureText(sig: Signature): string {
  const params = sig.params.map(typeText);
  if (sig.rest !== undefined) params.push(`...${typeText(sig.rest)}`);
  const vars = isGeneric(sig) ? `<${(sig.vars ?? []).join(", ")}>` : "";
  return `${vars}(${params.join(", ")}) => ${typeText(sig.to)}`;
}

function argumentsText(count: number): string {
  return `${count} argument${count === 1 ? "" : "s"}`;
}

/** This function gives the text of a list of names for a reason, for example `a, b and c`. */
function listText(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] as string}`;
}

/**
 * This function tells if a signature takes a count of arguments. A parameter at the end is optional when its type
 * holds `undefined`, because a missing argument is `undefined`. `unknown` and the base type `undefined` hold it.
 *
 * @returns `undefined` when the number is correct, or else the text of the numbers that the signature takes.
 */
function arityOf(sig: Signature, count: number, domains: Machine["domains"]): string | undefined {
  let least = sig.params.length;
  while (least > 0 && isOptional(sig, sig.params[least - 1] as ValueType, domains)) least -= 1;
  const most = sig.rest === undefined ? sig.params.length : Number.POSITIVE_INFINITY;
  if (count >= least && count <= most) return undefined;
  if (most === Number.POSITIVE_INFINITY) return `at least ${argumentsText(least)}`;
  return least === most ? argumentsText(most) : `${least} to ${argumentsText(most)}`;
}

/**
 * This function gives the types of the arguments that the check typed before an argument (TYPE.GENERIC). The arguments
 * that do not wait come first. The arguments that wait follow, by their index.
 */
function typedArguments(input: TypeInput, sig: Signature, index: number): readonly (ValueType | undefined)[] {
  const domains = input.machine.domains;
  const late = (at: number): boolean => {
    const param = paramAt(sig, at);
    return param !== undefined && waits(sig, param, domains);
  };
  if (!late(index)) return [];
  return input.paths.map((path, at) => (at !== index && (at < index || !late(at)) ? input.typeOf(path) : undefined));
}

/** This function gives the parameters of a document of `fn`: the texts of its list `params`. */
function paramsOf(value: unknown): readonly string[] {
  const params = isRecord(value) ? value["params"] : undefined;
  return Array.isArray(params) ? params.filter((param): param is string => typeof param === "string") : [];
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

/**
 * This function makes the type rules of the formula kit for one profile (TYPE.SYNTH, D25). Each evaluator of the kit
 * holds its rule. The rules read the rules of the profile that change a type: `truthy`, `truthType`, `logic`,
 * `otherwise`, `omit`, `sigs` and `extTypes`.
 */
function formulaTypes(profile: FormulaProfile): Readonly<Record<string, TypeRule>> {
  // The default truth needs a truth value. An own truth needs its declared type, or nothing without a declaration (D81).
  const declared = profile.truthy !== undefined && profile.truthType !== undefined;
  const truth: ValueType | undefined = profile.truthy === undefined ? "bool" : profile.truthType;
  /**
   * The need of a test or a term. The check examines a declared type of a truth as a contract, one time. A declared
   * type with a problem needs nothing, thus one problem gives one issue.
   */
  const truthPart = (input: TypeInput, what: string): PartType => {
    if (truth === undefined) return {};
    if (!declared) return { expect: truth, what };
    const type = input.contract(truth, "truth type of the profile");
    return typeIssues(type, input.machine.domains).length > 0 ? {} : { expect: type, what };
  };
  const logicValue = profile.logic === "value";
  const otherwise = Object.hasOwn(profile, "otherwise") ? valueType(profile.otherwise) : "null";
  const lookup = (name: string): readonly unknown[] | undefined => rawSignatures(profile, name);
  const nameOf = (input: TypeInput): string => input.typePath.slice(1).join(".");
  /** The signatures of an operation. Each type of a signature is a contract, thus the check examines it one time. */
  const signatures = (input: TypeInput): { readonly sigs: readonly Signature[]; readonly bad: boolean } | undefined => {
    const name = nameOf(input);
    const raw = lookup(name);
    if (raw === undefined) return undefined;
    const sigs: Signature[] = [];
    for (const sig of raw) {
      if (!isSignature(sig)) continue;
      const open = openSignature(sig);
      open.params.forEach((param, index) => input.contract(param, `parameter ${index + 1} of a signature of ops.${name}`));
      if (open.rest !== undefined) input.contract(open.rest, `rest parameter of a signature of ops.${name}`);
      input.contract(open.to, `result of a signature of ops.${name}`);
      sigs.push(sig);
    }
    return { sigs, bad: sigs.length !== raw.length };
  };
  /**
   * The declarations of the signatures, for `checkWorld` (TYPE.WORLD, D110). Only a record of signatures lists them.
   * An overload with the parameters of an earlier overload is a problem: the earlier one always fits first.
   */
  const sigsDeclared = (): readonly Declared[] => {
    const sigs = profile.sigs;
    if (sigs === undefined || typeof sigs === "function") return [];
    const out: Declared[] = [];
    for (const name of Object.keys(sigs)) {
      const raw: unknown = sigs[name];
      const list: readonly unknown[] = Array.isArray(raw) ? raw : [raw];
      list.forEach((sig, index) => {
        const at: readonly Key[] = Array.isArray(raw) ? ["sigs", name, index] : ["sigs", name];
        if (!isSignature(sig)) {
          out.push({ at, problem: `A signature of ops.${name} is not a record with params and to. The check does not read it.` });
          return;
        }
        const hiding = hidingVar(sig);
        if (hiding !== undefined) out.push({ at: [...at, "vars"], problem: `The type variable ${hiding} of a signature of ops.${name} hides the base type ${hiding}.` });
        const open = openSignature(sig);
        open.params.forEach((param, position) => out.push({ at: [...at, "params", position], type: param, what: `parameter ${position + 1} of a signature of ops.${name}` }));
        if (open.rest !== undefined) out.push({ at: [...at, "rest"], type: open.rest, what: `rest parameter of a signature of ops.${name}` });
        out.push({ at: [...at, "to"], type: open.to, what: `result of a signature of ops.${name}` });
        if (sig.proves !== undefined) out.push({ at: [...at, "proves"], type: sig.proves, what: `proved type of a signature of ops.${name}` });
        const earlier = list.slice(0, index).findIndex((other) => isSignature(other) && sameParams(other, sig));
        if (earlier >= 0) out.push({ at, problem: `The overload ${index + 1} of ops.${name} has the parameters of the overload ${earlier + 1}. Thus the check never selects it.` });
      });
    }
    return out;
  };
  const logic = (word: "and" | "or"): TypeRule => ({
    usesProofs: true,
    // A later term runs only after a term that did not decide, thus it reads the proof of that result (STATIC.OCCURRENCE-LOGIC).
    part: (input, path) => {
      const index = Number(path[0]);
      const part = truthPart(input, `term ${index + 1} of ${word}`);
      if (index === 0) return part;
      const before = input.provenBy([index - 1]);
      return { ...part, narrow: word === "and" ? before.yes : before.no, keep: true };
    },
    proves: (input) => {
      const each = input.paths.map((path) => input.provenBy(path));
      const all = (side: "yes" | "no"): readonly Proof[] => each.flatMap((proven) => proven[side]).slice(0, MAX_PROOFS);
      const one = each.length === 1 ? (each[0] as Proven) : undefined;
      return word === "and" ? { yes: all("yes"), no: one?.no ?? [] } : { yes: one?.yes ?? [], no: all("no") };
    },
    synth: (input) => {
      if (!logicValue) return "bool";
      // With the logic "value", the result is the term that decided, or the last term.
      if (input.paths.length === 0) return { one: [word === "and"] };
      return input.paths.reduce<ValueType>((type, path) => join(type, input.typeOf(path), input.machine.domains), "never");
    },
  });

  return {
    "formula.lit": { synth: (input) => valueType(input.doc.value) },

    "formula.ref": {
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
          type = input.rootType(String(path[0]));
          start = 1;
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
          if ("missing" in next) {
            const fields = next.missing.length === 0 ? "" : ` Its fields are ${listText(next.missing)}.`;
            report({ reason: `The value at ${path.slice(0, index).map(stepText).join(".")} has no field ${String(step)}.${fields}` });
            return "unknown";
          }
          type = next.type;
        }
      },
    },

    "formula.record": {
      part: (input, path) => {
        const want = fieldOf(input.expected, String(path[0]), input.machine.domains);
        return want === undefined ? {} : { expect: want, what: `field ${String(path[0])} of the record` };
      },
      synth: (input) => {
        const fields: Record<string, ValueType> = {};
        for (const path of input.paths) setOwn(fields, String(path[0]), input.typeOf(path));
        const keys = Object.keys(fields);
        // A profile with omit can leave out each field, thus each field is optional.
        return { record: fields, ...(profile.omit !== undefined && keys.length > 0 ? { optional: keys } : {}), closed: true };
      },
    },

    "formula.list": {
      part: (input, path) => {
        const want = itemOf(input.expected, input.machine.domains);
        return want === undefined ? {} : { expect: want, what: `item ${Number(path[0]) + 1} of the list` };
      },
      synth: (input) => ({ list: input.paths.reduce<ValueType>((type, path) => join(type, input.typeOf(path), input.machine.domains), "never") }),
    },

    "formula.let": {
      part: (input, path) => {
        if (path[0] !== "body") return {};
        // The scope rule keysAt puts the bindings first, thus their types are known here.
        const names: Record<string, ValueType> = {};
        for (const each of input.paths) if (each[0] === "bind" && each.length === 2) setOwn(names, String(each[1]), input.typeOf(each));
        return { names, ...(isUnknown(input.expected, input.machine.domains) ? {} : { expect: input.expected, what: "body of let" }) };
      },
      synth: (input) => input.typeOf(["body"]),
    },

    "formula.fn": {
      part: (input, path) => {
        if (path[0] !== "body") return {};
        // An expected function type gives the types of the parameters. Without it, each parameter is unknown.
        const want = fnOf(input.expected, input.machine.domains);
        const names: Record<string, ValueType> = {};
        paramsOf(input.doc.value).forEach((name, index) => setOwn(names, name, want?.params[index] ?? "unknown"));
        return { names, ...(want === undefined || isUnknown(want.to, input.machine.domains) ? {} : { expect: want.to, what: "body of fn" }) };
      },
      synth: (input) => {
        const want = fnOf(input.expected, input.machine.domains);
        return { fn: paramsOf(input.doc.value).map((_name, index) => want?.params[index] ?? "unknown"), to: input.typeOf(["body"]) };
      },
    },

    "formula.call": {
      synth: (input, report) => {
        const domains = input.machine.domains;
        const target = input.typeOf(["fn"]);
        if (isUnknown(target, domains)) return "unknown";
        const want = fnOf(target, domains);
        if (want === undefined) {
          if (callable(target, domains)) return "unknown";
          report({ path: ["fn"], reason: `The fn of call has the type ${typeText(target)}. It must give a function.`, found: target });
          return "unknown";
        }
        const args = input.paths.filter((path) => path[0] === "args");
        for (const path of args) {
          const index = Number(path[1]);
          const param = want.params[index];
          // The function does not read an argument after its parameters.
          if (param === undefined) continue;
          const found = input.typeOf(path);
          if (!fits(found, param, domains)) {
            report({ path, reason: `The argument ${index + 1} of the call has the type ${typeText(found)}. The function expects the type ${typeText(param)}.`, expected: param, found });
          }
        }
        const missing = want.params.findIndex((param, index) => index >= args.length && !isUnknown(param, domains));
        if (missing !== -1) {
          const param = want.params[missing] as ValueType;
          report({ reason: `The call gives ${argumentsText(args.length)}. The function expects the type ${typeText(param)} for the argument ${missing + 1}.`, expected: param });
        }
        return want.to;
      },
    },

    "formula.if": {
      // The rule of if declares the truth type of the profile, thus one bad truth type gives one issue in checkWorld.
      declared: () => (declared ? [{ at: ["truthType"], type: truth, what: "truth type of the profile" }] : []),
      first: "test",
      usesProofs: true,
      part: (input, path) => {
        if (path[0] === "test") return truthPart(input, "test of if");
        const proven = input.provenBy(["test"]);
        const narrow = path[0] === "then" ? proven.yes : proven.no;
        return isUnknown(input.expected, input.machine.domains) ? { narrow } : { expect: input.expected, what: `${String(path[0])} branch of if`, narrow };
      },
      synth: (input) => {
        const value = input.doc.value;
        const other = isRecord(value) && Object.hasOwn(value, "else") ? input.typeOf(["else"]) : otherwise;
        return join(input.typeOf(["then"]), other, input.machine.domains);
      },
    },

    "formula.and": logic("and"),
    "formula.or": logic("or"),

    "formula.op": {
      declared: sigsDeclared,
      // A function argument waits for the arguments that give the types of its parameters (TYPE.GENERIC).
      waits: (input, path) => {
        const sigs = lookup(nameOf(input));
        const sig = sigs?.length === 1 ? sigs[0] : undefined;
        const param = isSignature(sig) && isGeneric(sig) ? paramAt(sig, Number(path[0])) : undefined;
        return param !== undefined && waits(sig as Signature, param, input.machine.domains);
      },
      proves: (input) => {
        // Overloads select after the check of the arguments, thus only one signature proves.
        const sigs = signatures(input)?.sigs;
        const sig = sigs?.length === 1 ? (sigs[0] as Signature) : undefined;
        if (sig === undefined || (sig.proves === undefined && sig.present !== true) || input.paths.length === 0) return NO_PROOFS;
        const path = input.readOf(input.paths[0] as readonly Key[]);
        if (path === undefined) return NO_PROOFS;
        const yes: Proof[] = [];
        const no: Proof[] = [];
        if (sig.proves !== undefined && typeIssues(input.contract(sig.proves, `proved type of ops.${nameOf(input)}`), input.machine.domains).length === 0) {
          yes.push({ path, fact: "is", type: sig.proves });
          no.push({ path, fact: "not", type: sig.proves });
        }
        if (sig.present === true) {
          yes.push({ path, fact: "present" });
          no.push({ path, fact: "absent" });
        }
        return { yes, no };
      },
      part: (input, path) => {
        const read = signatures(input);
        // Only one signature gives the types of the arguments before their check. Overloads select after it.
        if (read === undefined || read.sigs.length !== 1) return {};
        const sig = read.sigs[0] as Signature;
        const index = Number(path[0]);
        const want = isGeneric(sig) ? expectedArgument(sig, index, typedArguments(input, sig, index), input.machine.domains) : paramAt(sig, index);
        return want === undefined ? {} : { expect: want, what: `argument ${index + 1} of ops.${nameOf(input)}` };
      },
      synth: (input, report) => {
        const read = signatures(input);
        if (read === undefined) return "unknown";
        const name = nameOf(input);
        const domains = input.machine.domains;
        if (read.bad) report({ reason: `A signature of ops.${name} is not a record with params and to. The check does not read it.` });
        const { sigs } = read;
        if (sigs.length === 0) return "unknown";
        const args = input.paths.map((path) => input.typeOf(path));
        if (sigs.length === 1) {
          const sig = sigs[0] as Signature;
          const takes = arityOf(sig, args.length, domains);
          if (takes !== undefined) report({ reason: `The operation ops.${name} takes ${takes}. It gets ${args.length}.` });
          if (!isGeneric(sig)) return sig.to;
          // The signature holds only when each argument fits it, thus a wrong solution gives an issue, not a wrong type.
          const solved = solveSignature(sig, args, domains);
          const wrong = args.findIndex((arg, index) => !fits(arg, paramAt(solved, index) ?? "unknown", domains));
          if (wrong === -1) return solved.to;
          const expected = paramAt(solved, wrong) as ValueType;
          const found = args[wrong] as ValueType;
          report({ path: input.paths[wrong] as readonly Key[], reason: `The argument ${wrong + 1} of ops.${name} has the type ${typeText(found)}. The other arguments need the type ${typeText(expected)}.`, expected, found });
          return "unknown";
        }
        const fitting = sigs
          .filter((sig) => arityOf(sig, args.length, domains) === undefined)
          .map((sig) => solveSignature(sig, args, domains))
          .filter((sig) => args.every((arg, index) => fits(arg, paramAt(sig, index) ?? "unknown", domains)));
        if (fitting.length === 0) {
          const given = args.map(typeText).join(", ");
          report({ reason: `No signature of ops.${name} fits the arguments (${given}). The signatures are ${sigs.map(signatureText).join(" and ")}.` });
          return "unknown";
        }
        const first = fitting[0] as Signature;
        // Precise arguments are members of the first signature that fits. An argument with unknown can match a later one.
        if (fitting.length === 1 || args.every((arg) => isPrecise(arg, domains))) return first.to;
        return fitting.every((sig) => docEquals(sig.to, first.to)) ? first.to : "unknown";
      },
    },

    "formula.ext": {
      declared: () => {
        const types = profile.extTypes;
        const own = profile.ext;
        if (types === undefined || own === undefined) return [];
        // Only the type of an own extension counts. An entry for a standard extension has no effect (D103).
        return Object.keys(types)
          .filter((name) => Object.hasOwn(own, name))
          .map((name) => ({ at: ["extTypes", name], type: types[name], what: `type of ext.${name} in extTypes` }));
      },
      synth: (input) => {
        const name = nameOf(input);
        const own = profile.ext !== undefined && Object.hasOwn(profile.ext, name);
        if (own) {
          // The declared type is a contract. A type with a problem gives unknown, thus one problem gives one issue (D103).
          const types = profile.extTypes;
          const declared = types !== undefined && Object.hasOwn(types, name) ? types[name] : undefined;
          if (declared === undefined) return "unknown";
          const type = input.contract(declared, `type of ext.${name} in extTypes`);
          return typeIssues(type, input.machine.domains).length > 0 ? "unknown" : type;
        }
        // The standard extensions give the values that JSON cannot write, thus each has a base type (D48).
        if (name === "undefined") return "undefined";
        if (name === "number") return "number";
        return name === "domain" ? domainTypeOf(input.doc.value, input.machine.domains) : "unknown";
      },
    },
  };
}

/**
 * This function makes the evaluators of the formula kit for one language. Each evaluator compiles its document
 * one time into code. Each evaluator also holds its type rule, for a check of types (TYPE.SYNTH).
 *
 * Equal profiles give the same evaluator objects (COMPOSE.UNIFY, D46). Thus two machines of one profile merge without
 * a conflict. Each call gives a new record. Each evaluator object is frozen, because many machines can share it.
 *
 * @param profile - The operations and the rules of the language.
 * @returns The evaluators, by their name.
 */
export function formulaEvaluators(profile: FormulaProfile = {}): Readonly<Record<string, Evaluator>> {
  return { ...kitOf(profile).evaluators };
}

/** The declared truth of a profile: its own `truthy` and its `truthType` (D81). */
export interface DeclaredTruth {
  readonly truthy: (value: unknown) => boolean | undefined;
  readonly truthType: ValueType;
}

/** The evaluators of the kit that read the truth of a value. */
const TRUTH_READERS: readonly string[] = ["formula.if", "formula.and", "formula.or"];

/** The declared truth of each evaluator of the kit that reads a truth, for `conforms` (D86). */
const truthByCode = /* @__PURE__ */ new WeakMap<object, DeclaredTruth>();

/**
 * This function gives the declared truth of the profile of an evaluator of the kit (D86). Only `formula.if`,
 * `formula.and` and `formula.or` of a profile with an own `truthy` and a `truthType` have one. The kernel does not
 * export the function.
 *
 * @param code - The evaluator or the runner.
 * @returns The declared truth, or `undefined`.
 */
export function declaredTruthOf(code: unknown): DeclaredTruth | undefined {
  return (typeof code === "object" || typeof code === "function") && code !== null ? truthByCode.get(code) : undefined;
}

/** An evaluator of the kit that reads functions of a profile: its name, and the fields of the profile (D137). */
export interface ProfileReader {
  readonly name: string;
  readonly profile: FormulaProfile;
}

/** The evaluators of the kit that `conforms` examines the functions of a profile with. */
const PROFILE_READERS: readonly string[] = ["formula.op", "formula.ext", "formula.record", "formula.ref"];

/** The profile of each evaluator of the kit that reads its functions, for `conforms` (D137). */
const readerByCode = /* @__PURE__ */ new WeakMap<object, ProfileReader>();

/**
 * This function gives the profile of an evaluator of the kit, when that evaluator reads functions of the profile
 * (D137). The kernel does not export the function.
 *
 * @param code - The evaluator or the runner.
 * @returns The name of the evaluator and the profile, or `undefined`.
 */
export function profileReaderOf(code: unknown): ProfileReader | undefined {
  return (typeof code === "object" || typeof code === "function") && code !== null ? readerByCode.get(code) : undefined;
}

/** This function makes new evaluators of the formula kit for the fields of one profile. */
function makeEvaluators(profile: FormulaProfile): Readonly<Record<string, Evaluator>> {
  const evaluators = formulaCode(profile);
  const types = formulaTypes(profile);
  const { truthy, truthType } = profile;
  const truth = truthy === undefined || truthType === undefined ? undefined : { truthy, truthType };
  const out: Record<string, Evaluator> = {};
  for (const name of Object.keys(evaluators)) {
    const evaluator = evaluators[name] as CompiledEvaluator;
    const type = Object.hasOwn(types, name) ? types[name] : undefined;
    const made = Object.freeze(type === undefined ? evaluator : { ...evaluator, type });
    if (truth !== undefined && TRUTH_READERS.includes(name)) truthByCode.set(made, truth);
    if (PROFILE_READERS.includes(name)) readerByCode.set(made, { name, profile });
    out[name] = made;
  }
  return Object.freeze(out);
}

/** The keys of a profile that the kit reads. The kit ignores each other key. */
const PROFILE_KEYS = /* @__PURE__ */ Object.freeze([
  "ops",
  "lazy",
  "ext",
  "extTypes",
  "truthy",
  "truthType",
  "otherwise",
  "logic",
  "omit",
  "missing",
  "check",
  "combine",
  "pure",
  "pureExt",
  "extReads",
  "volatile",
  "sigs",
] as const satisfies readonly (keyof FormulaProfile)[]);

/** The evaluators and the hooks of the formula kit for one profile, with the fields that made them. */
interface Kit {
  readonly fields: FormulaProfile;
  readonly evaluators: Readonly<Record<string, Evaluator>>;
  readonly known: (path: readonly Key[], evaluator: string) => true | string;
  readonly facts: (path: readonly Key[], code: string) => KindFacts | undefined;
}

/** The number of recent kits that a profile in a new object can find by its fields. */
const RECENT_KITS = 16;

/** The kit of each profile object. A kit goes when its profile object goes. */
const kitsByProfile = /* @__PURE__ */ new WeakMap<object, Kit>();

/** The recent kits, the most recent first. The list holds `RECENT_KITS` kits or fewer. */
const recentKits: Kit[] = [];

/**
 * This function gives the canonical form of a profile: a frozen record of the fields that the kit reads. A field
 * with the value `undefined` is absent, but `otherwise` is present when the profile has it as an own key. A list
 * is a frozen copy. Each other value stays the same object.
 */
function fieldsOf(profile: FormulaProfile): FormulaProfile {
  const out: Record<string, unknown> = {};
  for (const key of PROFILE_KEYS) {
    if (key === "otherwise" ? !Object.hasOwn(profile, key) : profile[key] === undefined) continue;
    const value: unknown = profile[key];
    out[key] = Array.isArray(value) ? Object.freeze([...(value as unknown[])]) : value;
  }
  return Object.freeze(out);
}

/**
 * This function tells if two canonical forms are equal. They must have the same keys. A function, a record and a host
 * value are equal only to themselves. Two lists are equal when their items are the same, in order.
 */
function sameFields(a: FormulaProfile, b: FormulaProfile): boolean {
  const left = a as Readonly<Record<string, unknown>>;
  const right = b as Readonly<Record<string, unknown>>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => {
    if (!Object.hasOwn(right, key)) return false;
    const x = left[key];
    const y = right[key];
    if (Object.is(x, y)) return true;
    return Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((item, index) => Object.is(item, y[index]));
  });
}

/**
 * This function gives the kit of a profile (D46). A profile object that the kit knows, with the same fields, gives its
 * kit. Then a recent kit with equal fields serves a new profile object. Else the function makes a new kit from the
 * canonical form. Thus a later change of a field of the profile object gives a new kit, and an old kit does not change.
 */
function kitOf(profile: FormulaProfile): Kit {
  const fields = fieldsOf(profile);
  const known = kitsByProfile.get(profile);
  if (known !== undefined && sameFields(known.fields, fields)) return known;
  const index = recentKits.findIndex((kit) => sameFields(kit.fields, fields));
  let kit: Kit;
  if (index >= 0) {
    kit = recentKits[index] as Kit;
    recentKits.splice(index, 1);
  } else {
    const hook = makeKnown(fields);
    kit = { fields, evaluators: makeEvaluators(fields), known: hook, facts: makeFacts(fields, hook) };
  }
  recentKits.unshift(kit);
  if (recentKits.length > RECENT_KITS) recentKits.length = RECENT_KITS;
  kitsByProfile.set(profile, kit);
  return kit;
}

/** This function makes the code of the evaluators of the formula kit, without their type rules. */
function formulaCode(profile: FormulaProfile): Readonly<Record<string, CompiledEvaluator>> {
  const truthy = profile.truthy ?? strictTruthy;
  const otherwise = ok(Object.hasOwn(profile, "otherwise") ? profile.otherwise : null);
  const logicValue = profile.logic === "value";
  const omit = profile.omit;
  const missing = profile.missing;
  const check = profile.check;
  const lookup = (name: string): OpFn | undefined => {
    const ops = profile.ops;
    if (ops === undefined) return undefined;
    if (typeof ops === "function") return ops(name);
    return Object.hasOwn(ops, name) ? ops[name] : undefined;
  };
  const notTruth = (what: string): Failed => fail("#VALUE!", `The ${what} must give a truth value.`);
  const combine = profile.combine;
  /** This function evaluates each part. Without `combine`, the first error stops it. A field that `omit` skips is absent. */
  const collect = (parts: readonly CompiledPart[], ctx: Context, rt: Parameters<Code>[1], skip?: (error: EvalError) => boolean): (readonly unknown[]) | Failed => {
    const values = new Array<unknown>(parts.length);
    let errors: EvalError[] | undefined;
    for (let index = 0; index < parts.length; index += 1) {
      const result = (parts[index] as CompiledPart).code(ctx, rt);
      if (result.ok) values[index] = result.value;
      else if (skip !== undefined && skip(result.error)) values[index] = SKIPPED;
      else if (combine === undefined) return result;
      else (errors ??= []).push(result.error);
    }
    // The errors exist only with combine, so the second test only narrows the type.
    if (errors === undefined || combine === undefined) return values;
    return { ok: false, error: errors.length === 1 ? (errors[0] as EvalError) : combine(errors) };
  };

  /*
   * The code of a reference (PLAN.LEAN). The helpers below serve each reference of the language. Each code keeps only
   * what its own reference needs. A reference with a static path keeps its compiled path, its first name and its mark
   * `address`. It does not keep its document, its split or the functions of the other form.
   */

  /** This function gives the result of a resolution of a reference. An address gives what the path reaches: a host thing stays a thing. */
  const give = (found: Resolution, address: boolean): Result => {
    if (!found.ok) return fail(found.code, found.reason);
    if (address) return ok(found.thing);
    const reached = valueOfThing(found.thing);
    if (reached instanceof Held) return { ok: false, error: reached.error };
    if (missing !== undefined && missing(reached)) return fail("#N/A", "The path reaches no value.");
    return ok(reached);
  };
  /** This function gives the error of a name whose binding failed, or `undefined` when the binding holds no error. */
  const held = (ctx: Context, rt: Runtime, head: string | undefined): Failed | undefined => {
    if (head === undefined || !Object.hasOwn(ctx.names, head)) return undefined;
    const bound = ctx.names[head];
    if (!(bound instanceof Held)) return undefined;
    // The result comes from the binding of the name, thus the runtime resolves the name for the list of reads (READS.RECORD).
    rt.resolve(ctx, ["names", head]);
    return { ok: false, error: bound.error };
  };
  /** This function gives the code of a reference with a static path. A path without a first name does not test a binding. */
  const staticRef = (compiledPath: CompiledPath, head: string | undefined, address: boolean): Code =>
    head === undefined
      ? (ctx, rt) => give(resolveCompiled(rt, ctx, compiledPath), address)
      : (ctx, rt) => held(ctx, rt, head) ?? give(resolveCompiled(rt, ctx, compiledPath), address);
  /**
   * This function gives the code of a reference whose step documents are parts, when the kind ref has a deep shape.
   * The steps evaluate first, in order, thus the error of a step comes before the error of a binding (FORMULA.STEPS).
   */
  const stepsRef = (parts: readonly CompiledPart[], fill: CompileInput["fill"], head: string | undefined, address: boolean): Code => {
    return (ctx, rt) => {
      const steps = valuesOf(parts, ctx, rt);
      if (!Array.isArray(steps)) return steps;
      return held(ctx, rt, head) ?? give(rt.resolve(ctx, fill(steps) as readonly unknown[]), address);
    };
  };

  return {
    "formula.lit": compiled(({ doc }) => {
      // A literal cannot fail, thus its code needs no place (PLAN.TOTAL).
      const result = ok(doc.value);
      return totalCode(() => result);
    }),

    "formula.ref": compiled(({ doc, parts, fill, address, machine }) => {
      const path = doc.value;
      if (!Array.isArray(path) || path.length === 0) {
        const bad = fail("#VALUE!", 'The value of ref is a path: a list that starts with a root, for example ["names", "a"].');
        return () => bad;
      }
      // A path through a name whose binding failed gives the error of the binding.
      const head = path[0] === "names" && typeof path[1] === "string" ? path[1] : undefined;
      // A path without parts is static, thus it compiles one time for the machine of the plan (PLAN.PATH).
      if (parts.length === 0) return staticRef(compilePath(machine, path), head, address === true);
      return stepsRef(parts, fill, head, address === true);
    }),

    "formula.step": compiled(({ doc, parts, fill }) => {
      // A step document without parts is its own value. A step document with parts gets the result of each part.
      if (parts.length === 0) {
        const same = ok(doc);
        return totalCode(() => same);
      }
      return (ctx, rt) => {
        const values = valuesOf(parts, ctx, rt);
        return Array.isArray(values) ? ok({ ...doc, value: fill(values) as Json }) : values;
      };
    }),

    "formula.record": compiled(({ value }) => {
      const fields = partsOf(value);
      const keys = Object.keys(fields);
      const codes = keys.map((key) => (fields[key] as CompiledPart).code);
      if (combine !== undefined) {
        // With combine, each field evaluates, and two failed fields give one error.
        const parts = keys.map((key) => fields[key] as CompiledPart);
        return (ctx, rt) => {
          const values = collect(parts, ctx, rt, omit);
          if (!Array.isArray(values)) return values as Failed;
          const out: Record<string, unknown> = {};
          keys.forEach((key, index) => {
            if (values[index] !== SKIPPED) setOwn(out, key, values[index]);
          });
          return ok(out);
        };
      }
      return (ctx, rt) => {
        const out: Record<string, unknown> = {};
        for (let index = 0; index < keys.length; index += 1) {
          const result = (codes[index] as Code)(ctx, rt);
          if (!result.ok) {
            if (omit !== undefined && omit(result.error)) continue;
            return result;
          }
          setOwn(out, keys[index] as string, result.value);
        }
        return ok(out);
      };
    }),

    "formula.list": compiled(({ parts }) => (ctx, rt) => {
      const values = collect(parts, ctx, rt);
      return Array.isArray(values) ? ok(values) : (values as Failed);
    }),

    "formula.let": compiled(({ value }) => {
      const record = partsOf(value);
      const bindings = Object.entries(partsOf(record["bind"]));
      const body = record["body"] as CompiledPart;
      return (ctx, rt) => {
        const names: Record<string, unknown> = { ...ctx.names };
        for (const [name, part] of bindings) {
          const result = part.code(ctx, rt);
          setOwn(names, name, result.ok ? result.value : new Held(result.error));
        }
        return body.code({ ...ctx, names }, rt);
      };
    }),

    "formula.fn": compiled(({ value, data, doc, machine }) => {
      const params = isRecord(data) ? data["params"] : undefined;
      if (!Array.isArray(params) || !params.every((param) => typeof param === "string") || new Set(params).size !== params.length) {
        const bad = fail("#VALUE!", "The params of fn are a list of different texts.");
        return () => bad;
      }
      const names = params as readonly string[];
      const body = partsOf(value)["body"] as CompiledPart;
      // The static reads of the function come at the first closure of an evaluation with a list of reads.
      let known: readonly StaticRead[] | undefined | null = null;
      const reads = (): readonly StaticRead[] | undefined => {
        if (known !== null) return known;
        // Only a pure document reads its context through the runtime alone (FACTS.PURE). Each other closure keeps each root.
        try {
          const facts = factsOf(machine, doc);
          known = facts.pure ? facts.reads : undefined;
        } catch {
          known = undefined;
        }
        return known;
      };
      // The clock of call permits a quarter of the depth limit, because an application nests its body (D125).
      const limit = Math.ceil((machine.maxDepth ?? 1000) / 4);
      return (ctx, rt) => {
        // A closure keeps the context for each later use, thus the list of reads gets each path that it can read (READS.CLOSURE).
        rt.keepsContext?.(ctx, reads);
        const clock = rt as Clocked;
        const closure = (...args: readonly unknown[]): unknown => {
          // Each application counts one level on the runtime of its evaluation, and the count goes down after it (FORMULA.CALL-DEPTH).
          const level = (clock.applying ?? 0) + 1;
          if (level > limit) throw new Failure(fail("#DEPTH!", `The applications of functions nest deeper than ${limit} levels.`).error);
          // WORK.LIMIT: an application is a place where work can multiply, thus each one counts one point (D134).
          rt.spend?.(1);
          // WORK.AFTER: the runtime of the root counts the applications of each runtime of the evaluation. An equation of
          // a tree in the body has its own runtime, and its work does not start a new count.
          const root = clock.top ?? clock;
          clock.applying = level;
          root.active = (root.active ?? 0) + 1;
          try {
            const scope: Record<string, unknown> = { ...ctx.names };
            names.forEach((name, index) => setOwn(scope, name, args[index]));
            const result = body.code({ ...ctx, names: scope }, rt);
            if (!result.ok) throw new Failure(result.error);
            return result.value;
          } finally {
            clock.applying = level - 1;
            root.active = (root.active ?? 1) - 1;
          }
        };
        Object.defineProperty(closure, CLOSURE, { value: { params: names } });
        return ok(closure);
      };
      // A closure uses its runtime after the end of the evaluation (WORK.KEEPS).
    }, true),

    "formula.call": compiled(({ value }) => {
      const record = partsOf(value);
      const fnPart = record["fn"] as CompiledPart;
      const args = Array.isArray(record["args"]) ? (record["args"] as unknown as readonly CompiledPart[]) : [];
      return (ctx, rt) => {
        const fn = fnPart.code(ctx, rt);
        if (!fn.ok) return fn;
        if (typeof fn.value !== "function") return fail("#VALUE!", "The fn of call must give a function.");
        const values = new Array<unknown>(args.length);
        for (let index = 0; index < args.length; index += 1) {
          const result = (args[index] as CompiledPart).code(ctx, rt);
          if (!result.ok) return result;
          values[index] = result.value;
        }
        try {
          return ok((fn.value as (...items: unknown[]) => unknown)(...values));
        } catch (error) {
          return thrown(error, "the function of call");
        }
      };
    }),

    "formula.if": compiled(({ value }) => {
      const record = partsOf(value);
      const test = record["test"] as CompiledPart;
      const then = record["then"] as CompiledPart;
      const other = record["else"];
      return (ctx, rt) => {
        const chosen = test.code(ctx, rt);
        if (!chosen.ok) return chosen;
        const truth = truthy(chosen.value);
        if (truth === undefined) return notTruth("test of if");
        if (truth) return then.code(ctx, rt);
        return other === undefined ? otherwise : other.code(ctx, rt);
      };
    }),

    "formula.and": compiled(({ parts }) => (ctx, rt) => {
      let last: Result = ok(true);
      for (const part of parts) {
        last = part.code(ctx, rt);
        if (!last.ok) return last;
        const truth = truthy(last.value);
        if (truth === undefined) return notTruth("term of and");
        if (!truth) return logicValue ? last : ok(false);
      }
      return logicValue ? last : ok(true);
    }),

    "formula.or": compiled(({ parts }) => (ctx, rt) => {
      let last: Result = ok(false);
      for (const part of parts) {
        last = part.code(ctx, rt);
        if (!last.ok) return last;
        const truth = truthy(last.value);
        if (truth === undefined) return notTruth("term of or");
        if (truth) return logicValue ? last : ok(true);
      }
      return logicValue ? last : ok(false);
    }),

    "formula.op": compiled(({ typePath, parts }) => {
      const name = typePath.slice(1).join(".");
      const lazy = profile.lazy !== undefined && Object.hasOwn(profile.lazy, name) ? profile.lazy[name] : undefined;
      if (lazy !== undefined) {
        return (ctx, rt) => {
          try {
            return lazy(parts.map((part) => () => part.code(ctx, rt)));
          } catch (error) {
            return thrown(error, `the operation ${name}`);
          }
        };
      }
      const fn = lookup(name) as ((...args: unknown[]) => unknown) | undefined;
      if (fn === undefined) {
        const unknown = fail("#NAME?", `The language has no operation ${name}.`);
        return () => unknown;
      }
      const done = (out: unknown): Result => (check === undefined ? ok(out) : (check(out, name) ?? ok(out)));
      const failed = (error: unknown): Result => thrown(error, `the operation ${name}`);
      if (combine !== undefined) {
        return (ctx, rt) => {
          const values = collect(parts, ctx, rt);
          if (!Array.isArray(values)) return values as Failed;
          try {
            return done(fn(...values));
          } catch (error) {
            return failed(error);
          }
        };
      }
      if (parts.length === 1) {
        const [a] = parts as readonly [CompiledPart];
        return (ctx, rt) => {
          const x = a.code(ctx, rt);
          if (!x.ok) return x;
          try {
            return done(fn(x.value));
          } catch (error) {
            return failed(error);
          }
        };
      }
      if (parts.length === 2) {
        const [a, b] = parts as readonly [CompiledPart, CompiledPart];
        return (ctx, rt) => {
          const x = a.code(ctx, rt);
          if (!x.ok) return x;
          const y = b.code(ctx, rt);
          if (!y.ok) return y;
          try {
            return done(fn(x.value, y.value));
          } catch (error) {
            return failed(error);
          }
        };
      }
      return (ctx, rt) => {
        const values = new Array<unknown>(parts.length);
        for (let index = 0; index < parts.length; index += 1) {
          const result = (parts[index] as CompiledPart).code(ctx, rt);
          if (!result.ok) return result;
          values[index] = result.value;
        }
        try {
          return done(fn(...values));
        } catch (error) {
          return failed(error);
        }
      };
    }),

    "formula.ext": compiled(({ typePath, doc, machine }) => {
      const name = typePath.slice(1).join(".");
      const own = profile.ext !== undefined && Object.hasOwn(profile.ext, name) ? profile.ext[name] : undefined;
      const handler = own ?? (Object.hasOwn(STD_EXT, name) ? STD_EXT[name] : undefined);
      if (handler === undefined) {
        const unknown = fail("#NAME?", `The language has no extension ${name}.`);
        return () => unknown;
      }
      return (ctx) => {
        try {
          return handler(doc.value, ctx, machine.domains);
        } catch (error) {
          return thrown(error, `the extension ${name}`);
        }
      };
    }),
  };
}

/**
 * This function makes the hook `known` of the formula kit for one profile (STATIC.KNOWN). The evaluator
 * `formula.op` knows an operation of `lazy` or of `ops`. A profile whose `ops` is a function answers through a call
 * of that function. A function that throws counts as an answer, because the run then gives `#CALC!`. The evaluator
 * `formula.ext` knows an extension of `ext` and each standard extension. The hook knows each name of the other
 * evaluators.
 *
 * Equal profiles give the same hook (D46).
 *
 * @param profile - The operations and the extensions of the language.
 * @returns The hook: `true`, or the reason of the `#NAME?` that the evaluator gives in a run.
 */
export function formulaKnown(profile: FormulaProfile = {}): (path: readonly Key[], evaluator: string) => true | string {
  return kitOf(profile).known;
}

/** This function makes a new hook `known` for the fields of one profile. */
function makeKnown(profile: FormulaProfile): (path: readonly Key[], evaluator: string) => true | string {
  const hasOp = (name: string): boolean => {
    if (profile.lazy !== undefined && Object.hasOwn(profile.lazy, name)) return true;
    const ops = profile.ops;
    if (ops === undefined) return false;
    if (typeof ops !== "function") return Object.hasOwn(ops, name);
    try {
      return ops(name) !== undefined;
    } catch {
      return true;
    }
  };
  const hasExt = (name: string): boolean => (profile.ext !== undefined && Object.hasOwn(profile.ext, name)) || Object.hasOwn(STD_EXT, name);
  return (path, evaluator) => {
    if (evaluator !== "formula.op" && evaluator !== "formula.ext") return true;
    // The evaluators give the same reasons when they do not find the name.
    const name = path.slice(1).join(".");
    if (evaluator === "formula.op") return hasOp(name) ? true : `The language has no operation ${name}.`;
    return hasExt(name) ? true : `The language has no extension ${name}.`;
  };
}

/**
 * The facts of an extension of the profile that `pureExt` does not name. It gets the context, thus it can read outside
 * `resolve`.
 */
const NOT_PURE: KindFacts = /* @__PURE__ */ Object.freeze({ pure: false });

/** The facts of a standard extension, and of an extension that `pureExt` names. */
const PURE: KindFacts = /* @__PURE__ */ Object.freeze({ pure: true });

/** The lazy rule of a lazy operation: it covers each argument. */
const EACH_PART: readonly LazyRule[] = /* @__PURE__ */ Object.freeze([/* @__PURE__ */ Object.freeze({})]);

/**
 * This function makes the hook `facts` of the formula kit for one profile (FACTS.PROFILE, D24). It answers for the
 * operations and the extensions, because one fallback kind covers each of them.
 *
 * - An operation of `lazy` has a lazy rule for each argument.
 * - An operation is pure when the profile names it in `pure`, or when `pure` is `true`. A volatile operation is not pure.
 * - A standard extension is pure. An extension of the profile is pure only when the profile names it in `pureExt` (D47).
 *   Such an extension keeps C4: it reads the context only through `resolve`.
 *
 * Equal profiles give the same hook (D46).
 *
 * @param profile - The operations, the extensions and their facts.
 * @returns The hook: the facts of a name, or `undefined` for the facts of the contract.
 */
export function formulaFacts(profile: FormulaProfile = {}): (path: readonly Key[], code: string) => KindFacts | undefined {
  return kitOf(profile).facts;
}

/** This function makes a new hook `facts` for the fields of one profile, with the hook `known` of the same fields. */
function makeFacts(profile: FormulaProfile, known: (path: readonly Key[], evaluator: string) => true | string): (path: readonly Key[], code: string) => KindFacts | undefined {
  const volatile = new Set(profile.volatile ?? []);
  const pure = profile.pure === true ? undefined : new Set(profile.pure ?? []);
  const pureExt = new Set(profile.pureExt ?? []);
  return (path, code) => {
    if (code !== "formula.op" && code !== "formula.ext") return undefined;
    const name = path.slice(1).join(".");
    if (code === "formula.ext") {
      if (profile.ext !== undefined && Object.hasOwn(profile.ext, name)) {
        const facts = pureExt.has(name) ? PURE : NOT_PURE;
        const reads = profile.extReads !== undefined && Object.hasOwn(profile.extReads, name) ? profile.extReads[name] : undefined;
        return reads === undefined ? facts : { ...facts, reads };
      }
      return Object.hasOwn(STD_EXT, name) ? PURE : undefined;
    }
    // An operation that the language does not have gives #NAME?. The kit gives it no facts.
    if (known(path, code) !== true) return undefined;
    const isVolatile = volatile.has(name);
    const lazy = profile.lazy !== undefined && Object.hasOwn(profile.lazy, name);
    return { pure: !isVolatile && (pure === undefined || pure.has(name)), volatile: isVolatile, ...(lazy ? { lazy: EACH_PART } : {}) };
  };
}

/**
 * This function makes a machine for a formula language. It merges the kit and the parts that the language adds with
 * `mergeMachines`. Thus a kind `ops.*` or a namespace `ops` of the language extends the namespace of the kit, and
 * the fallback of the kit stays. The hook `known` of the kit comes from the profile (`formulaKnown`). A hook `known`
 * of the language answers after it. The hook `facts` of the kit comes from the profile too (`formulaFacts`).
 *
 * A kind or an evaluator of the language that differs from the entry of the kit with its name is a conflict. The
 * language names the path in `replaces` to replace the entry, for example `["world", "kinds", "ref"]` or
 * `["evaluators", "formula.op"]`. Then the hook of the kit does not answer for a replaced evaluator.
 *
 * The kit gives the domains of the kernel (`STD_DOMAINS`). Thus a domain of the language with the name `number` is a
 * conflict. The language names `["domains", "number"]` in `replaces` to replace it.
 *
 * Equal profiles give the same evaluators and the same hooks (COMPOSE.UNIFY, D46). Thus two machines of one profile
 * merge, also when each adds its own language. Two profiles with different fields give different evaluators, and
 * their machines conflict at each evaluator name of the kit.
 *
 * @param profile - The operations and the rules of the language.
 * @param more - The parts of a machine that the language adds, with the paths of the entries that it replaces.
 * @returns The machine.
 * @throws {MergeError} The language and the kit have a conflict.
 */
export function formulaMachine(profile: FormulaProfile = {}, more: MachinePart = {}): Machine {
  const kit = kitOf(profile);
  return mergeMachines({ world: { kinds: formulaKinds() }, evaluators: { ...kit.evaluators }, domains: STD_DOMAINS, known: kit.known, facts: kit.facts }, more);
}
