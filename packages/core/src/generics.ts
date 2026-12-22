import type { Json } from "./doc.ts";
import { type Domain, type Form, type ValueType, MAX_TYPE_DEPTH, STD_DOMAINS, fits, formOf, isPrecise, isUnknown, join, member } from "./types.ts";

/*
 * Type variables of a signature (R5 P9, D350). A variable is a name of the list `vars` of the signature. A signature
 * with variables stands for each signature that has one type in the place of each variable. The check finds one such
 * signature for the arguments, and then it checks the arguments against it. Thus a wrong solution gives an issue, and
 * it does not give a wrong type.
 */

/** The domains of a machine. */
type Domains = Readonly<Record<string, Domain>> | undefined;

/** The part of a signature that these functions read. */
export interface Generic {
  readonly vars?: readonly string[];
  readonly params: readonly ValueType[];
  readonly rest?: ValueType;
  readonly to: ValueType;
}

/** What the arguments tell of one variable: the types that they give it, and the types that they take from it. */
interface Bounds {
  /** The join of the types of the values that the arguments give. */
  gives: ValueType | undefined;
  /** The types that the functions of the arguments take. */
  readonly takes: ValueType[];
}

/** This function tells if a signature has type variables. */
export function isGeneric(sig: Generic): boolean {
  return sig.vars !== undefined && sig.vars.length > 0;
}

/**
 * This function puts a type in the place of each variable of a type. A term without a variable stays the same object.
 *
 * @param type - The type.
 * @param of - The function that gives the type of a name, or `undefined` for a name that is not a variable.
 * @returns The type without the variables.
 */
export function replaceVars(type: ValueType, of: (name: string) => ValueType | undefined): ValueType {
  const memo = new Map<object, ValueType>();
  const visit = (term: ValueType, depth: number): ValueType => {
    if (typeof term === "string") return of(term) ?? term;
    // A term that is too deep reads as `unknown`, thus its variables do not count.
    if (typeof term !== "object" || term === null || depth > MAX_TYPE_DEPTH) return term;
    const known = memo.get(term);
    if (known !== undefined) return known;
    const made = rebuild(term, (part) => visit(part, depth + 1));
    memo.set(term, made);
    return made;
  };
  return visit(type, 0);
}

/** This function makes a term again with new parts. When no part changes, it gives the same term. */
function rebuild(term: Exclude<ValueType, string>, change: (part: ValueType) => ValueType): ValueType {
  let changed = false;
  const next = (part: ValueType): ValueType => {
    const made = change(part);
    if (made !== part) changed = true;
    return made;
  };
  let made: ValueType = term;
  if ("list" in term) made = { list: next(term.list) };
  else if ("union" in term && Array.isArray(term.union)) made = { union: term.union.map(next) };
  else if ("fn" in term && Array.isArray(term.fn)) made = { fn: term.fn.map(next), to: next(term.to) };
  else if ("record" in term && typeof term.record === "object" && term.record !== null) {
    made = { ...term, record: Object.fromEntries(Object.entries(term.record).map(([key, part]) => [key, next(part)])) };
  }
  return changed ? made : term;
}

/** This function gives the parts of a term: the types that the term holds. */
function partsOf(form: Form): readonly ValueType[] {
  if (form.t === "list") return [form.item];
  if (form.t === "record") return Object.values(form.fields);
  if (form.t === "fn") return [...form.params, form.to];
  return form.t === "union" ? form.members : [];
}

/** This function tells if a test is true for a type or for a type in it, at each depth. */
function some(type: ValueType, domains: Domains, test: (form: Form, type: ValueType) => boolean): boolean {
  const seen = new Set<unknown>();
  const stack: ValueType[] = [type];
  for (let term = stack.pop(); term !== undefined; term = stack.pop()) {
    if (typeof term === "object" && term !== null) {
      if (seen.has(term)) continue;
      seen.add(term);
    }
    const form = formOf(term, domains);
    if (test(form, term)) return true;
    stack.push(...partsOf(form));
  }
  return false;
}

/** This function gives the type of a parameter at an index, or `undefined` after the last parameter. */
export function paramAt(sig: Generic, index: number): ValueType | undefined {
  return index < sig.params.length ? sig.params[index] : sig.rest;
}

/** The types of the parameters of each signature with `unknown` for each variable. The check examines each object one time. */
const opened = /* @__PURE__ */ new WeakMap<Generic, Generic>();

/**
 * This function gives a signature with `unknown` in the place of each variable. A signature gives the same object each
 * time. A signature without variables gives itself.
 */
export function openSignature<S extends Generic>(sig: S): S {
  if (!isGeneric(sig)) return sig;
  const known = opened.get(sig);
  if (known !== undefined) return known as S;
  const made = instantiate(sig, () => "unknown");
  opened.set(sig, made);
  return made;
}

/** This function gives a signature with a type in the place of each variable. */
export function instantiate<S extends Generic>(sig: S, of: (name: string) => ValueType): S {
  const vars = sig.vars ?? [];
  const change = (type: ValueType): ValueType => replaceVars(type, (name) => (vars.includes(name) ? of(name) : undefined));
  const { vars: _vars, ...rest } = sig;
  return { ...rest, params: sig.params.map(change), ...(sig.rest === undefined ? {} : { rest: change(sig.rest) }), to: change(sig.to) } as unknown as S;
}

/** This function tells if a parameter is optional: `undefined` is a member of its type. A variable alone does not hold it. */
export function isOptional(sig: Generic, param: ValueType, domains: Domains): boolean {
  return member(undefined, replaceVars(param, (name) => (sig.vars?.includes(name) === true ? "never" : undefined)), domains);
}

/**
 * This function tells if a parameter waits for the other arguments: its type holds a function type with a variable.
 * The check types such an argument after each argument without a function.
 */
export function waits(sig: Generic, param: ValueType, domains: Domains): boolean {
  if (!isGeneric(sig)) return false;
  // A variable has no domain, thus it has the form of the top.
  return some(param, domains, (form, type) => form.t === "fn" && some(type, domains, (_form, part) => typeof part === "string" && sig.vars?.includes(part) === true));
}

/** The types that the solver matched with each term of a parameter. */
type Seen = Map<unknown, Set<unknown>>;

/** The variables of a signature, with what the arguments tell of them. */
class Solver {
  private readonly bounds = new Map<string, Bounds>();
  private readonly domains: Domains;
  private readonly withVar = new Map<unknown, boolean>();
  // A type can share its parts (TYPE.SHARED), and a second visit of a part adds nothing. Thus each part gets one visit.
  private readonly matched: readonly [Seen, Seen] = [new Map(), new Map()];
  private readonly openedTerms: readonly [Set<unknown>, Set<unknown>] = [new Set(), new Set()];

  constructor(vars: readonly string[], domains: Domains) {
    this.domains = domains;
    for (const name of vars) this.bounds.set(name, { gives: undefined, takes: [] });
  }

  private hasVar(type: ValueType): boolean {
    let answer = this.withVar.get(type);
    if (answer === undefined) {
      answer = some(type, this.domains, (_form, term) => typeof term === "string" && this.bounds.has(term));
      this.withVar.set(type, answer);
    }
    return answer;
  }

  /** This method adds a type to a variable. `gives` is `false` in the position of a parameter of a function. */
  private add(name: string, type: ValueType, gives: boolean): void {
    const bounds = this.bounds.get(name) as Bounds;
    if (gives) bounds.gives = bounds.gives === undefined ? type : join(bounds.gives, type, this.domains);
    else bounds.takes.push(type);
  }

  /** This method gives `unknown` to each variable of a type, because the argument does not tell its type. */
  private open(param: ValueType, gives: boolean, depth: number): void {
    if (depth > MAX_TYPE_DEPTH || !this.hasVar(param)) return;
    if (typeof param === "string") {
      this.add(param, "unknown", gives);
      return;
    }
    const seen = this.openedTerms[gives ? 0 : 1];
    if (seen.has(param)) return;
    seen.add(param);
    const form = formOf(param, this.domains);
    if (form.t === "fn") {
      for (const item of form.params) this.open(item, !gives, depth + 1);
      this.open(form.to, gives, depth + 1);
    } else for (const item of partsOf(form)) this.open(item, gives, depth + 1);
  }

  /** This method compares the type of an argument with the type of its parameter, and it adds what each variable gets. */
  match(param: ValueType, found: ValueType, gives = true, depth = 0): void {
    if (typeof param === "string") {
      if (this.bounds.has(param)) this.add(param, found, gives);
      return;
    }
    if (!this.hasVar(param)) return;
    const seen = this.matched[gives ? 0 : 1];
    const known = seen.get(param);
    if (known?.has(found) === true) return;
    if (known === undefined) seen.set(param, new Set([found]));
    else known.add(found);
    const want = formOf(param, this.domains);
    const have = formOf(found, this.domains);
    // No value has the type `never`, thus it tells nothing.
    if (have.t === "bottom") return;
    if (depth > MAX_TYPE_DEPTH) this.open(param, gives, depth);
    else if (want.t === "union") this.matchUnion(param, want.members, found, have, gives, depth);
    else if (have.t === "union") for (const item of have.members) this.match(param, item, gives, depth + 1);
    else if (want.t === "list" && have.t === "list") this.match(want.item, have.item, gives, depth + 1);
    else if (want.t === "list" && have.t === "one" && have.values.every((value) => Array.isArray(value))) {
      const items = (have.values as readonly (readonly Json[])[]).flat();
      if (items.length > 0) this.match(want.item, { one: items }, gives, depth + 1);
    } else if (want.t === "record" && have.t === "record") {
      for (const key of Object.keys(want.fields)) {
        const field = Object.hasOwn(have.fields, key) ? have.fields[key] : undefined;
        if (field !== undefined) this.match(want.fields[key] as ValueType, field, gives, depth + 1);
        else if (!have.closed) this.open(want.fields[key] as ValueType, gives, depth + 1);
      }
    } else if (want.t === "record" && have.t === "one" && have.values.every(isPlain)) {
      for (const key of Object.keys(want.fields)) {
        const values = (have.values as readonly Readonly<Record<string, Json>>[]).flatMap((value) => (Object.hasOwn(value, key) ? [value[key] as Json] : []));
        if (values.length > 0) this.match(want.fields[key] as ValueType, { one: values }, gives, depth + 1);
      }
    } else if (want.t === "fn" && have.t === "fn") {
      // The operation gives the arguments of the function, and it takes the result.
      want.params.forEach((item, index) => {
        const taken = have.params[index];
        if (taken !== undefined) this.match(item, taken, !gives, depth + 1);
      });
      this.match(want.to, have.to, gives, depth + 1);
    } else this.open(param, gives, depth);
  }

  /** This method matches a type with a union: a member that fits a type without a variable tells nothing of the variables. */
  private matchUnion(param: ValueType, members: readonly ValueType[], found: ValueType, have: Form, gives: boolean, depth: number): void {
    const generic = members.filter((item) => this.hasVar(item));
    const plain: ValueType = { union: members.filter((item) => !this.hasVar(item)) };
    const target = generic.length === 1 ? (generic[0] as ValueType) : undefined;
    if (target === undefined || isUnknown(found, this.domains)) {
      this.open(param, gives, depth);
      return;
    }
    if (have.t === "one") {
      const values = have.values.filter((value) => !member(value, plain, this.domains));
      if (values.length > 0) this.match(target, { one: values }, gives, depth + 1);
      return;
    }
    const items = have.t === "union" ? have.members : [found];
    // `unknown` fits each type, but its values can be values of the variable too.
    for (const item of items) if (!isPrecise(item, this.domains) || !fits(item, plain, this.domains)) this.match(target, item, gives, depth + 1);
  }

  /**
   * This method gives the solution of a variable. It is the join of the types that the arguments give. Without one, it
   * is the one type that each function takes. Each other variable is `unknown`.
   */
  solution(name: string): ValueType {
    const bounds = this.bounds.get(name) as Bounds;
    if (bounds.gives !== undefined) return bounds.gives;
    const [first, ...others] = bounds.takes;
    return first !== undefined && others.every((item) => fits(item, first, this.domains) && fits(first, item, this.domains)) ? first : "unknown";
  }
}

/** This function tells if a JSON value is a plain record. */
function isPlain(value: Json): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** This function gives the names of the variables that a type gives, or that a function in it gives as its result. */
function given(sig: Generic, param: ValueType, domains: Domains): ReadonlySet<string> {
  const out = new Set<string>();
  const seen: readonly [Set<unknown>, Set<unknown>] = [new Set(), new Set()];
  const stack: [ValueType, boolean][] = [[param, true]];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    const [term, gives] = top;
    if (typeof term === "string") {
      if (gives && sig.vars?.includes(term) === true) out.add(term);
      continue;
    }
    const known = seen[gives ? 0 : 1];
    if (known.has(term)) continue;
    known.add(term);
    const form = formOf(term, domains);
    if (form.t === "fn") {
      for (const item of form.params) stack.push([item, !gives]);
      stack.push([form.to, gives]);
    } else for (const item of partsOf(form)) stack.push([item, gives]);
  }
  return out;
}

/**
 * This function gives the type that one argument must have, before the check types it (TYPE.GENERIC). An argument
 * without a function gets the type of its parameter with `unknown` for each variable. A function argument gets the
 * solution of each variable that only the arguments before it in the order of the check give. Another variable is
 * `unknown`, because a later type can change its solution. The variable of the result of a function is also `unknown`.
 *
 * @param sig - The signature.
 * @param index - The index of the argument.
 * @param args - The types of the arguments that the check typed before, and `undefined` for each other argument.
 * @param domains - The domains of the machine.
 * @returns The type.
 */
export function expectedArgument(sig: Generic, index: number, args: readonly (ValueType | undefined)[], domains: Domains): ValueType | undefined {
  const param = paramAt(sig, index);
  if (param === undefined || !isGeneric(sig)) return param;
  if (!waits(sig, param, domains)) return paramAt(openSignature(sig), index);
  const solver = new Solver(sig.vars ?? [], domains);
  const later = new Set<string>();
  args.forEach((arg, at) => {
    const other = paramAt(sig, at);
    if (other === undefined) return;
    if (arg !== undefined && at !== index) solver.match(other, arg);
    else for (const name of given(sig, other, domains)) later.add(name);
  });
  return replaceVars(param, (name) => (sig.vars?.includes(name) !== true ? undefined : later.has(name) ? "unknown" : solver.solution(name)));
}

/**
 * This function gives the signature without variables that the check uses for the arguments (TYPE.GENERIC). The caller
 * checks each argument against it.
 *
 * @param sig - The signature.
 * @param args - The types of the arguments.
 * @param domains - The domains of the machine.
 * @returns The signature with the solution of each variable.
 */
export function solveSignature<S extends Generic>(sig: S, args: readonly ValueType[], domains: Domains): S {
  if (!isGeneric(sig)) return sig;
  const solver = new Solver(sig.vars ?? [], domains);
  args.forEach((arg, index) => {
    const param = paramAt(sig, index);
    if (param !== undefined) solver.match(param, arg);
  });
  return instantiate(sig, (name) => solver.solution(name));
}

/** The types that a test of a signature puts in the place of the variables. */
const TRIALS: readonly ValueType[] = ["number", "text", "bool"];

/**
 * This function gives signatures without variables for a test of an operation (D137). A signature with variables holds
 * for each type, thus a test with some types can show that the operation breaks it.
 */
export function trialsOf<S extends Generic>(sig: S): readonly S[] {
  const vars = sig.vars ?? [];
  if (vars.length === 0) return [sig];
  return TRIALS.map((_type, shift) => instantiate(sig, (name) => TRIALS[(vars.indexOf(name) + shift) % TRIALS.length] as ValueType));
}

/** This function gives the first variable that hides a base type of the kernel, or `undefined`. */
export function hidingVar(sig: Generic): string | undefined {
  return sig.vars?.find((name) => name === "unknown" || name === "never" || Object.hasOwn(STD_DOMAINS, name));
}
