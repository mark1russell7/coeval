import { type Envelope, type Json, type Key, type TypeRef, isEnvelope, isKey, typeName } from "./doc.ts";
import { type PartSlot, type Split, ScopeLayer, partsOf, pathMatches } from "./parts.ts";
import { answerOf, ask, type Answer } from "./ladder.ts";
import type { CapsRule, Kind, KindFacts, Side } from "./world.ts";
import { type Domain, type ValueType, member, typeText } from "./types.ts";
import type { Boundary, TypeRule } from "./typing.ts";
import type { StaticRead } from "./facts.ts";
import { isThenable, limitOf, unread } from "./waits.ts";
import { type ErrorCode, type EvalError, type Result, Failure, WORK_LIMIT, effectFailed, fail, ok, overflowCount, placed, thrown, describe, workFailure } from "./errors.ts";
import {
  type Cap,
  type CompiledPath,
  type Context,
  type Followed,
  type Hop,
  type Navigator,
  type Resolution,
  type ResolveOptions,
  type Root,
  type Thing,
  ROOTS,
  context as makeRootContext,
  derefStep,
  followCount,
  isHostThing,
  isRef,
  resolve,
  resolveFollowing,
  worldThing,
  THING,
} from "./deref.ts";

export type { Context } from "./deref.ts";
export type { ErrorCode, EvalError, Result } from "./errors.ts";
export { WORK_LIMIT, fail, ok, workFailure } from "./errors.ts";

/**
 * This function makes a context with names and capabilities. The other roots are empty, and an evaluation sets
 * the world.
 *
 * @param names - The names and their values.
 * @param caps - The effects that the term can cause.
 * @param self - The node of the term, if it has one.
 * @returns The context.
 */
export function makeContext(names: Readonly<Record<string, unknown>> = {}, caps: readonly Cap[] = [], self: Thing = null): Context {
  return makeRootContext({ names, caps, self });
}

/**
 * This function gives the keys of a capability or of a kind of effect: a text is split at its dots.
 *
 * @param kind - The text or the keys.
 * @returns The keys, as texts.
 */
export function capKeys(kind: Cap): readonly string[] {
  return typeof kind === "string" ? kind.split(".") : kind.map(String);
}

/**
 * This function gives the capability with the given keys: the inverse of `capKeys` (CAP.KEYS). The result is a text
 * with dots when the text gives the keys back. Else a key holds a dot, or there is no key, and the result is the list
 * of the keys. Thus two kinds of effects give two capabilities.
 *
 * @param keys - The keys of the kind.
 * @returns The text, or the list of the keys.
 */
export function capOf(keys: readonly Key[]): Cap {
  const texts = keys.map(String);
  return texts.length === 0 || texts.some((key) => key.includes(".")) ? texts : texts.join(".");
}

/**
 * This function gives the text of a capability for a reason: the text with dots, or the JSON of its keys. The form
 * follows `capOf`, thus two kinds have two texts.
 */
export function capText(kind: Cap): string {
  const cap = capOf(capKeys(kind));
  return typeof cap === "string" ? cap : JSON.stringify(cap);
}

/** This function adds the kind with the given keys to a list of kinds, one time. */
export function addKind(kinds: Cap[], keys: readonly Key[]): void {
  const cap = capOf(keys);
  if (typeof cap === "string" ? kinds.includes(cap) : kinds.some((kind) => typeof kind !== "string" && kind.length === cap.length && kind.every((key, index) => key === cap[index]))) return;
  kinds.push(cap);
}

/**
 * This function tells if the capabilities permit an effect. A capability permits the kind of its name, and each kind
 * under it: `store` permits `store.update`. The comparison is key by key, thus `fs.read` does not permit the
 * kind with the keys `fs` and `read.json`.
 *
 * @param caps - The capabilities of the context.
 * @param kind - The kind of the effect: a text with dots, or its keys.
 * @returns `true` when one capability permits it.
 */
export function permits(caps: readonly Cap[], kind: Cap): boolean {
  const want = capKeys(kind);
  return caps.some((cap) => {
    const have = capKeys(cap);
    return have.length <= want.length && have.every((key, index) => key === want[index]);
  });
}

/**
 * This function narrows a context for a part. The part keeps the meet `intersectCaps` of its list and the list of its
 * parent (CAP.MEET). Thus an evaluator cannot give a part more effects than it has. A context whose list the parent
 * permits stays the same object.
 *
 * @param parent - The context of the parent.
 * @param next - The context that the evaluator gives the part.
 * @returns The context of the part.
 */
export function narrow(parent: Context, next: Context): Context {
  if (next === parent || next.caps === parent.caps) return next;
  const caps = intersectCaps(next.caps, parent.caps);
  return caps === next.caps ? next : { ...next, caps };
}

/** No capabilities. One list serves each masked part. */
const NO_CAPS: readonly Cap[] = /* @__PURE__ */ Object.freeze([]);

/** No capability rules. One list serves each part that no rule narrows. */
const NO_RULES: readonly CapsRule[] = /* @__PURE__ */ Object.freeze([]);

/**
 * This function gives the capabilities that two lists both permit: the meet (CAP.MEET). An effect is permitted by the
 * result when each list permits it. Each tier uses this one function, thus a read of the root `caps` gives one list.
 *
 * When the list `b` permits each capability of `a`, the result is the list `a` itself. Else, when `a` permits each
 * capability of `b`, the result is the list `b` itself. Each other result has each capability of the two lists that
 * both permit, first those of `b` and then those of `a`. It has no capability that another one of the result permits.
 *
 * @param a - The first list, for example the capabilities of a document.
 * @param b - The second list, for example the list of a rule `only`.
 * @returns The capabilities that both lists permit.
 */
export function intersectCaps(a: readonly Cap[], b: readonly Cap[]): readonly Cap[] {
  if (a.every((cap) => permits(b, cap))) return a;
  if (b.every((cap) => permits(a, cap))) return b;
  let out: readonly Cap[] = NO_CAPS;
  for (const cap of [...b, ...a]) {
    if (!permits(a, cap) || !permits(b, cap) || permits(out, cap)) continue;
    out = [...out.filter((finer) => !permits([cap], finer)), cap];
  }
  return out;
}

/** This function gives the capability rules of a kind that cover a part and change its capabilities. */
function rulesFor(rules: readonly CapsRule[] | undefined, path: readonly Key[]): readonly CapsRule[] {
  if (rules === undefined || rules.length === 0) return NO_RULES;
  const out = rules.filter((rule) => rule.rule !== "same" && rule.rule !== "grant" && (rule.in === undefined || rule.in.some((pattern) => pathMatches(path, pattern))));
  return out.length === 0 ? NO_RULES : out;
}

/** This function applies the rules that cover a part to the capabilities of its document. */
function capsUnder(rules: readonly CapsRule[], caps: readonly Cap[]): readonly Cap[] {
  let out = caps;
  for (const rule of rules) {
    if (rule.rule === "mask") return NO_CAPS;
    if (rule.rule === "only") out = intersectCaps(out, rule.caps);
  }
  return out;
}

/**
 * This function gives the capabilities that a kind gives one of its parts, by the capability rules of its contract.
 * The kernel and the static kit both use it, thus a run and a check narrow the same way.
 *
 * @param rules - The capability rules of the kind (`Kind.caps`).
 * @param path - The path of the part in the value of the document.
 * @param caps - The capabilities of the document.
 * @returns The capabilities of the part: the same list or a smaller one.
 */
export function partCaps(rules: readonly CapsRule[] | undefined, path: readonly Key[], caps: readonly Cap[]): readonly Cap[] {
  return capsUnder(rulesFor(rules, path), caps);
}

/**
 * This function tells if a value names a kind of effects: a text, or a list of keys (CAP.KEYS).
 *
 * @param value - The value.
 * @returns `true` for a text or a list of keys.
 */
export function isCap(value: unknown): value is Cap {
  return typeof value === "string" || (Array.isArray(value) && value.every(isKey));
}

/** This function collects the values at a path in a value. The key `"*"` steps into each item of a list. */
function collectAt(value: unknown, path: readonly Key[], index: number, out: Cap[]): void {
  if (index === path.length) {
    if (isCap(value)) out.push(value);
    return;
  }
  const key = path[index] as Key;
  if (key === "*") {
    if (Array.isArray(value)) for (const item of value) collectAt(item, path, index + 1, out);
    return;
  }
  if (typeof value === "object" && value !== null) collectAt((value as Record<Key, unknown>)[key], path, index + 1, out);
}

/**
 * This function gives the capabilities that the rules `grant` of a kind give one part (CAP.GRANT). The check and the
 * walk read them from the document. The kernel gets the same list from the clauses of the runner.
 *
 * @param rules - The capability rules of the kind (`Kind.caps`).
 * @param path - The path of the part in the value of the document.
 * @param value - The value of the document.
 * @returns The capabilities that the rules add, or an empty list.
 */
export function partGrants(rules: readonly CapsRule[] | undefined, path: readonly Key[], value: unknown): readonly Cap[] {
  return grantsOf(rules, path, value) ?? NO_CAPS;
}

/**
 * This function gives the kinds that a runner can answer in one part (HANDLE.PART). The plan, the reference and
 * `conforms` give the function `handled` only to a part that has them.
 *
 * @param rules - The capability rules of the kind (`Kind.caps`).
 * @param path - The path of the part in the value of the document.
 * @param value - The value of the document.
 * @returns The kinds that the rules `grant` read from the document, or `undefined` when no rule `grant` covers the part.
 */
export function grantsOf(rules: readonly CapsRule[] | undefined, path: readonly Key[], value: unknown): readonly Cap[] | undefined {
  if (rules === undefined) return undefined;
  let out: Cap[] | undefined;
  for (const rule of rules) {
    if (rule.rule !== "grant" || (rule.in !== undefined && !rule.in.some((pattern) => pathMatches(path, pattern)))) continue;
    collectAt(value, rule.from, 0, (out ??= []));
  }
  return out;
}

/**
 * This function gives the clause kinds of a part under a new frame (CAP.GRANT). They are the clause kinds of the
 * document, and the kinds that both a clause answers and the rule `grant` reads from the document. Thus a clause for a
 * kind that the document does not name permits no effect.
 *
 * @param own - The clause kinds of the document.
 * @param grants - The kinds of `grantsOf`.
 * @param clauses - The clauses of the frame.
 * @returns The clause kinds of the part, before the rules of the kind narrow them.
 */
export function clauseKinds(own: readonly Cap[] | undefined, grants: readonly Cap[], clauses: readonly Clause[]): readonly Cap[] {
  const added = intersectCaps(clauses.map((clause) => clause.op), grants);
  return own === undefined ? added : [...own, ...added.filter((kind) => !permits(own, kind))];
}

/**
 * One clause of a handler (D146): the effects under `op` go to `answer` and not to the host. The clause runs in place,
 * as a part of the effect that it answers. Its result is the result of that effect.
 */
export interface Clause {
  /** The kind of the effects: the clause answers this kind and each kind under it (CAP.KEYS). */
  readonly op: Cap;
  /**
   * This function answers one effect. It sees only the payload (HANDLE.SEALED).
   *
   * @param payload - The data of the effect.
   * @returns The steps that give the result of the effect.
   */
  answer(payload: unknown): Steps;
}

/** The clauses of one active `handle`, and the frame around it. */
interface Frame {
  readonly clauses: readonly Clause[];
  readonly outer: Frame | undefined;
  /** The runtime of the evaluation that started the frame. A frame of another evaluation has ended. */
  readonly owner: Runtime;
  /** `true` after the body ends. A closure can leave the body with the context of the frame (HANDLE.ENDED). */
  ended: boolean;
}

/**
 * The key of the frame of a context. Like the grant, it stays through a spread of a context, and only the kernel writes
 * it. It is not a root (D10): a document cannot read it (HANDLE.SEALED).
 */
const FRAME = /* @__PURE__ */ Symbol("coeval.frame");

/** A context that can have a frame. */
type Framed = Context & { readonly [FRAME]?: Frame };

/** This function gives the frame of a context, when it has one. */
function frameOf(ctx: Context): Frame | undefined {
  return (ctx as Framed)[FRAME];
}

/**
 * The key of the clause kinds of a context (CAP.GRANT, D198): the kinds that the frames of the context answer. They are
 * not capabilities. Thus a read of the root `caps` and the rule `permits` of the host do not see them. A context that
 * code makes without a spread has none (HANDLE.KINDS). A spread of a context keeps them, and only the kernel writes
 * them.
 */
const HANDLES = /* @__PURE__ */ Symbol("coeval.handles");

/** A context that can have clause kinds. */
type Handling = Context & { readonly [HANDLES]?: readonly Cap[] };

/**
 * This function gives the clause kinds of a context. When the code wrote its own list of capabilities, the context
 * keeps only the clause kinds that this list permits (HANDLE.NARROW). The code does not see the clause kinds, thus such
 * a list keeps a clause kind only when the host also granted it.
 */
function handlesOf(ctx: Context): readonly Cap[] | undefined {
  const own = (ctx as Handling)[HANDLES];
  return own === undefined || (ctx as Granted)[GRANT] === ctx.caps ? own : intersectCaps(own, ctx.caps);
}

/**
 * This function gives the clause kinds of a context that code gives a part (CAP.MEET, HANDLE.KINDS). A spread of the
 * context of the parent keeps them. A list of capabilities that the code wrote narrows them. A part also keeps only
 * the kinds that its parent can cause, by the host or by a clause.
 */
function partHandles(parent: Context, next: Context, own: readonly Cap[]): readonly Cap[] {
  const outer = (parent as Handling)[HANDLES];
  if (next.caps === parent.caps && own === outer) return own;
  const kept = next.caps === parent.caps ? own : intersectCaps(own, next.caps);
  return intersectCaps(kept, outer === undefined ? parent.caps : [...parent.caps, ...outer]);
}

/** This function finds the frame and the clause that answer an effect. The innermost frame wins, then the first clause. */
function clauseFor(start: Frame, keys: readonly Key[]): { readonly frame: Frame; readonly clause: Clause } | undefined {
  for (let frame: Frame | undefined = start; frame !== undefined; frame = frame.outer) {
    for (const clause of frame.clauses) if (permits([clause.op], keys)) return { frame, clause };
  }
  return undefined;
}

/**
 * The key of the grant of a context (CAP.NARROW-CODE): the capabilities that the kernel gave the document of the
 * context. A spread of a context keeps its grant. Thus compiled code passes the grant on in each context that it makes
 * from the context of its document. Only the kernel writes a grant.
 */
const GRANT = /* @__PURE__ */ Symbol("coeval.grant");

/**
 * The key of the epoch of a grant (CAP.NARROW-KEPT). The epoch is the list of capabilities that the host gave the root
 * of the evaluation of the grant. A spread of a context keeps its epoch, as it keeps its grant. An
 * effect and a resolution read a context of another epoch as a context without a grant. The root has no field of
 * the epoch, because its grant is the list of the host (`epochOf`).
 */
const EPOCH = /* @__PURE__ */ Symbol("coeval.epoch");

/** A context with the grant of the kernel and the epoch of that grant. */
type Granted = Context & { readonly [GRANT]?: readonly Cap[]; readonly [EPOCH]?: readonly Cap[] | undefined };

/**
 * This function gives the epoch of the grant of a context (CAP.NARROW-KEPT). A context without the field of the epoch
 * has the epoch of its grant. Only a root has no field, thus its grant is the list of the host. The root then has
 * one field fewer, and each evaluation makes it faster (K154).
 */
function epochOf(ctx: Context): readonly Cap[] | undefined {
  return (ctx as Granted)[EPOCH] ?? (ctx as Granted)[GRANT];
}

/**
 * This function gives the capabilities that a context and its grant both permit, the meet `intersectCaps` (CAP.MEET).
 * A context whose grant is its own list gives that list after one comparison. A context without a grant gives none.
 */
function grantedCaps(ctx: Context): readonly Cap[] {
  const grant = (ctx as Granted)[GRANT];
  if (grant === ctx.caps) return grant;
  return grant === undefined ? NO_CAPS : intersectCaps(ctx.caps, grant);
}

/**
 * This function gives a context whose capabilities its grant permits (CAP.NARROW-CODE, CAP.MEET). A context whose grant
 * is its own list of capabilities stays the same object. Each other context keeps the meet of its list and its grant,
 * and a context without a grant keeps none. The result has the grant of its capabilities.
 */
export function granted(ctx: Context): Context {
  return (ctx as Granted)[GRANT] === ctx.caps ? ctx : regranted(ctx);
}

/**
 * This function is the rare path of `granted`, in a function of its own, because each part of the plan calls `granted`.
 * A list that the code wrote also narrows the clause kinds (HANDLE.NARROW).
 */
function regranted(ctx: Context): Context {
  const caps = grantedCaps(ctx);
  if ((ctx as Handling)[HANDLES] !== undefined) {
    const handling: Granted & Handling = { ...ctx, caps, [GRANT]: caps, [EPOCH]: epochOf(ctx), [HANDLES]: handlesOf(ctx) as readonly Cap[] };
    return handling;
  }
  const out: Granted = { ...ctx, caps, [GRANT]: caps, [EPOCH]: epochOf(ctx) };
  return out;
}

/**
 * This function tells if a list of capabilities is equal to the epoch of the evaluation (CAP.EPOCH-EQUAL). An equal list
 * has the same length, and at each index the same text or the same keys in the same order. The runtime uses it only
 * when the two lists are not the same object. Thus a host that gives a new copy of its list for each evaluation keeps
 * the grant of a kept context.
 */
function sameCaps(caps: readonly Cap[] | undefined, epoch: readonly Cap[]): boolean {
  if (caps === undefined || caps.length !== epoch.length) return false;
  for (let index = 0; index < caps.length; index += 1) {
    const a = caps[index] as Cap;
    const b = epoch[index] as Cap;
    if (a === b) continue;
    if (typeof a === "string" || typeof b === "string" || a.length !== b.length) return false;
    for (let key = 0; key < a.length; key += 1) if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * This function tells if a context has the epoch of the evaluation: the same list, or an equal list (CAP.NARROW-KEPT,
 * CAP.EPOCH-EQUAL). The comparison of the entries happens only when the two lists are not the same object.
 */
function inEpoch(ctx: Context, epoch: readonly Cap[]): boolean {
  const own = epochOf(ctx);
  return own === epoch || sameCaps(own, epoch);
}

/**
 * This function gives a context of another epoch the epoch of the evaluation, without capabilities (CAP.NARROW-KEPT).
 * Thus the context reads as a context without a grant. The kernel cannot know the document of the context in this
 * evaluation.
 */
function ungranted(ctx: Context, epoch: readonly Cap[]): Context {
  const out: Granted = { ...ctx, caps: NO_CAPS, [GRANT]: NO_CAPS, [EPOCH]: epoch };
  return out;
}

/**
 * This function gives the context in which the runtime resolves a path of compiled code (CAP.CAPS-GRANT, CAP.MEET).
 * The context has the meet of its list and its grant, and a context without a grant has none. Thus a read of the root
 * `caps` and a walker of a step document get the capabilities of the document from a widened context.
 * A context that the code narrowed keeps its own list. A context whose list does not change stays the same object.
 *
 * A context of another epoch has no capabilities (CAP.NARROW-KEPT). An equal list of the host is the same epoch
 * (CAP.EPOCH-EQUAL). The first test answers for a context of the epoch whose grant is its list, for example the root.
 * The other contexts go to `readableOther`, thus the hot part of the function stays small (K154).
 */
function readable(ctx: Context, epoch: readonly Cap[]): Context {
  const grant = (ctx as Granted)[GRANT];
  if (grant === ctx.caps && ((ctx as Granted)[EPOCH] ?? grant) === epoch) return ctx;
  return readableOther(ctx, epoch);
}

/** This function gives the result of `readable` for each other context: a context of another epoch or a narrowed context. */
function readableOther(ctx: Context, epoch: readonly Cap[]): Context {
  if (!inEpoch(ctx, epoch)) return ctx.caps.length === 0 ? ctx : ungranted(ctx, epoch);
  const caps = grantedCaps(ctx);
  if (caps === ctx.caps || (caps.length === 0 && ctx.caps.length === 0)) return ctx;
  const out: Granted = { ...ctx, caps, [GRANT]: caps, [EPOCH]: epochOf(ctx) };
  return out;
}

/**
 * This function gives the context of a part of a function evaluator. It is the context that the evaluator gives,
 * narrowed by the context of the document (CAP.NARROW), with the grant of its capabilities. The grant has the epoch
 * of the document, because the document permits each of its capabilities (CAP.NARROW-KEPT).
 */
function handed(parent: Context, next: Context): Context {
  const own = (next as Handling)[HANDLES];
  if (own !== undefined) return handedKinds(parent, next, own);
  const ctx = narrow(parent, next);
  const epoch = epochOf(parent);
  if ((ctx as Granted)[GRANT] === ctx.caps && epochOf(ctx) === epoch) return ctx;
  const out: Granted = { ...ctx, [GRANT]: ctx.caps, [EPOCH]: epoch };
  return out;
}

/** This function is `handed` for a context with clause kinds (HANDLE.KINDS). A context without them gets no clause. */
function handedKinds(parent: Context, next: Context, own: readonly Cap[]): Context {
  const ctx = narrow(parent, next);
  const epoch = epochOf(parent);
  const handles = partHandles(parent, next, own);
  if ((ctx as Granted)[GRANT] === ctx.caps && epochOf(ctx) === epoch && (ctx as Handling)[HANDLES] === handles) return ctx;
  const out: Granted & Handling = { ...ctx, [GRANT]: ctx.caps, [EPOCH]: epoch, [HANDLES]: handles };
  return out;
}

/**
 * The steps of an evaluation that can wait. It yields a promise only when the host makes it wait. A runner takes the
 * result of a part with `yield*`, thus a run goes on at once until an effect waits. A runner does not yield a
 * promise itself: it uses `yield*` on the steps that the kernel gives.
 */
export type Steps = Generator<Promise<unknown>, Result, unknown>;

/** An effect that an evaluation caused, in the order of the effects. */
export interface Effect {
  /** The number of effects before this effect. Under `all`, this number follows the order of the host. */
  readonly index: number;
  /** The kind of the effect, as a text with dots. */
  readonly kind: string;
  /** The keys of the kind of the effect. */
  readonly path: readonly Key[];
  readonly payload: unknown;
  /** The ID of the trace node that caused the effect, or -1 without a trace. */
  readonly node: number;
  /** The number of events before the effect. The effect comes before the end of its node. */
  readonly at: number;
  /** The keys from the root document to the document that caused the effect. */
  readonly place: readonly Key[];
  /** The context of the document that caused the effect: its names, its node and its capabilities. */
  readonly context: Context;
  /**
   * The stable address of the effect (RUN.ADDRESS). The order of the host does not change it. The address has the
   * keys of the place, a `#` and the count of the earlier effects at that place in its scope. An example is
   * `1/bind/x#0`. Each item of `all` is a scope, and its prefix comes first: `all0.1/` is the item 1 of the first `all`
   * of the scope. The kernel gives each effect its address.
   */
  readonly address?: string;
  /**
   * The outcome of the effect: the result that it gave its document (RUN.OUTCOME). The kernel sets it when the answer
   * comes. It stays `undefined` when the run stops first, for example at an abort.
   */
  readonly outcome?: Result;
}

/**
 * One read of an evaluation: a path that code resolved, and what the path reached (READS.RECORD, D26). A schedule
 * keeps the list of the reads of an evaluation. `verifyReads` resolves each free read again in a new context, and it
 * tells if the old result stays valid.
 */
export interface Read {
  /** The path that the code resolved: its root, and its steps with the value of each step document. */
  readonly path: readonly unknown[];
  /**
   * What the path reached: the thing, or the error of the resolution. A host thing stays a thing. An exception of the
   * host gives its error value.
   */
  readonly reached: Result;
  /**
   * `true` when the read reads the context of the evaluation (READS.FREE). A read of a name that a kind binds, for
   * example a name of `let`, is not free. A read of a `self` that a kind sets is not free either, for example a node
   * of a tree. A path without a root is not free. `verifyReads` resolves only the free reads again.
   *
   * A reference in the data resolves in the context of the reader (DEREF.READER). A read in a context of a kind can
   * follow such a reference. Then the path of each reference is its own read after this read (READS.BOUND-REF, D210).
   * This read is then not free, and the kernel keeps its whole root.
   */
  readonly free: boolean;
  /**
   * `true` when the kernel adds the read, because a value keeps the context for later (READS.KEPT). Such a read has
   * a whole root as its path, or a path that a closure can read (READS.CLOSURE).
   */
  readonly kept?: true;
  /** The hops of the resolution, only when the code asked for them. `verifyReads` then compares each hop too. */
  readonly hops?: readonly Hop[];
  /**
   * `true` when the read is in the context at the root and its resolution followed a reference in the data
   * (READS.BOUND-REF, D210). Each reference then resolves in the context at the root, thus `verifyReads` resolves the
   * read again. A free read without this mark is changed when its new resolution follows a reference.
   */
  readonly followed?: true;
}

/** The text that names a resolution in the error of an exception of the host. */
const READ_FAILED = "the resolution of a path";

/**
 * This function gives what a resolution reached as a result: the thing, or the error with its code and its reason.
 * The record of a read and `verifyReads` share it.
 *
 * @param found - The resolution.
 * @returns The result.
 */
export function reachedOf(found: Resolution): Result {
  return found.ok ? ok(found.thing) : fail(found.code, found.reason);
}

/**
 * This function resolves the path of a read, and it gives an exception of the host as an error value. The record of
 * a kept read and `verifyReads` use it.
 *
 * @param nav - The world and the code of the evaluators.
 * @param ctx - The context.
 * @param path - The path.
 * @param hops - `true` records each hop.
 * @param followed - The list that gets each reference that the resolution follows, or `undefined`.
 * @returns What the path reached, and the hops when the resolution gave them.
 */
export function readAgain(
  nav: Navigator,
  ctx: Context,
  path: readonly unknown[],
  hops: boolean,
  followed?: Followed[],
): { readonly reached: Result; readonly hops?: readonly Hop[] } {
  try {
    const found = followed === undefined ? resolve(nav, ctx, path, hops ? WITH_HOPS : WITHOUT_HOPS) : resolveFollowing(nav, ctx, path, followed, hops);
    return hops ? { reached: reachedOf(found), hops: found.hops } : { reached: reachedOf(found) };
  } catch (error) {
    return { reached: thrown(error, READ_FAILED) };
  }
}

/**
 * This function tells if a read reads the context at the root of the evaluation (READS.FREE). A kind can bind a name
 * or set `self` for its parts, and a read of that binding is not free. A path without a root reads no context. A read
 * of each other root is free. When a kind changes such a root, the read resolves again to another value, thus
 * `verifyReads` only does more work.
 */
function isFree(root: Context, ctx: Context, path: readonly unknown[]): boolean {
  const head = path[0];
  if (head === "self") return ctx === root || Object.is(ctx.self, root.self);
  if (head !== "names") return typeof head === "string" && (ROOTS as readonly string[]).includes(head);
  if (ctx === root || ctx.names === root.names) return true;
  const name = path[1];
  // A read of the whole record of the names reads each free name too.
  if (!isKey(name)) return true;
  const key = String(name);
  const has = Object.hasOwn(ctx.names, key);
  return has === Object.hasOwn(root.names, key) && (!has || Object.is(ctx.names[key], root.names[key]));
}

/**
 * The host side of a run: it does one effect, and gives its result. A promise or another thenable makes the run wait
 * (RUN.THENABLE). A throw or a rejection is an error value. A `Failure` gives its own error value, and a stack overflow
 * gives `#DEPTH!`. In an evaluation, this function is a mock: it answers at once, and a promise from it gives `#CALC!`
 * (RUN.MOCK).
 */
export type Perform = (effect: Effect) => unknown;

/** The key of the journal of a recorder or of a replayer, on its function. Two copies of the kernel share it. */
export const JOURNAL: unique symbol = /* @__PURE__ */ Symbol.for("coeval.journal") as never;

/**
 * The journal of a recorder or of a replayer, on its function `perform`. The kernel tells it the order in which the
 * waits of each `all` settle. In a replay, the kernel asks the journal for that order (RUN.RECORD, RUN.REPLAY).
 */
export interface Journal {
  /**
   * This function gets the item whose wait settled.
   *
   * @param all - The address of the `all`, for example `all0` or `all0.1/all0`.
   * @param item - The index of the item.
   */
  readonly settled?: (all: string, item: number) => void;
  /**
   * This function gives the item whose wait settles next.
   *
   * @param all - The address of the `all`.
   * @param waiting - The indices of the items that wait.
   * @param before - The number of the waits of this `all` that settled before this call. The kernel gives it, thus a
   *   replayer keeps no state of a run (RUN.REPLAY-RUNS). An older copy of the kernel does not give it.
   * @returns The index of an item that waits, or `undefined` for the order of the host.
   */
  readonly next?: (all: string, waiting: readonly number[], before?: number) => number | undefined;
}

/** This function gives the journal of a function `perform`, when it has one. */
function journalOf(perform: Perform | undefined): Journal | undefined {
  return perform === undefined ? undefined : (perform as { readonly [JOURNAL]?: Journal })[JOURNAL];
}

/**
 * The scope of the addresses of effects (RUN.ADDRESS). The root of an evaluation is one scope, and each item of `all`
 * is a scope. The code of one scope does not interleave with itself, thus its counts do not depend on the host.
 */
interface Scope {
  /** The text before each address of the scope, for example `all0.1/`. */
  readonly prefix: string;
  /** The number of earlier effects at each place, by the text of the place. It is made at the first effect. */
  counts: Map<string, number> | undefined;
  /** The number of earlier uses of `all` in the scope. */
  alls: number;
}

/**
 * This function gives the text of a place in an address: each key, with a slash between two keys. A text key with
 * other characters than letters, digits, `_`, `$` and `-` gets quotes.
 *
 * @param place - The keys from the root document to a document.
 * @returns The text of the place.
 */
export function placeText(place: readonly Key[]): string {
  let text = "";
  for (let index = 0; index < place.length; index += 1) {
    const key = place[index] as Key;
    if (index > 0) text += "/";
    text += typeof key === "number" || /^[\w$-]+$/.test(key) ? String(key) : JSON.stringify(key);
  }
  return text;
}

/** An effect while the kernel waits for its outcome. */
type Recorded = { -readonly [K in keyof Effect]: Effect[K] };

/** The work of one node that an equation makes (WORK.NODE, D134). A node costs more than an application. */
export const NODE_WORK = 8;

/**
 * The count of the work of one evaluation: an object of the evaluation that keeps the count between two entries.
 */
export interface WorkCount {
  work?: number;
}

/**
 * The evaluation that runs at this time, and its count of work (WORK.CALLER). A closure adds its work here, also when
 * another evaluation made it. `machine` is `undefined` when no evaluation runs, and its field `maxWork` is the limit.
 *
 * The record holds the machine and a number, and not the runtime. A runtime in a shared record escapes from the code
 * of a plan, and the engine then allocates it at each evaluation.
 */
export const RUNNING: { machine: Machine | undefined; work: number } = { machine: undefined, work: 0 };

/**
 * This function runs a step of an evaluation. The work of the step goes in the count of that evaluation, and the
 * evaluation around the step continues its own count after it.
 *
 * @param count - The object that holds the count of the evaluation.
 * @param machine - The machine of the evaluation, with its limit.
 * @param step - The step.
 * @returns The result of the step.
 */
export function counting<T>(count: WorkCount, machine: Machine, step: () => T): T {
  const outer = RUNNING.machine;
  const spent = RUNNING.work;
  RUNNING.machine = machine;
  RUNNING.work = count.work ?? 0;
  try {
    return step();
  } finally {
    count.work = RUNNING.work;
    RUNNING.machine = outer;
    RUNNING.work = spent;
  }
}

/**
 * This function adds work to the count of the evaluation that runs (WORK.LIMIT).
 *
 * @param points - The work.
 * @returns The error `#WORK!` when the count is over the limit, or `undefined`.
 */
export function overWork(points: number): EvalError | undefined {
  RUNNING.work += points;
  const limit = RUNNING.machine?.maxWork ?? WORK_LIMIT;
  return RUNNING.work > limit ? workFailure(limit) : undefined;
}

/**
 * The runtime of one evaluation or run. Compiled code gets it with the context, and asks it to resolve paths and
 * to cause effects.
 */
export interface Runtime {
  readonly machine: Machine;
  /** `true` in a run: the host does each effect, and a part that waits needs a parent that can wait. */
  readonly running: boolean;
  /** `true` when a node that this runtime makes costs work: in an equation of a tree (WORK.NODE) and in a fold. */
  readonly nested?: boolean;
  /**
   * This optional function adds work to the count of the evaluation (WORK.LIMIT). A runtime without it counts nothing.
   *
   * @param points - The work.
   * @throws {Failure} The error `#WORK!`, when the count is over the limit of the machine.
   */
  spend?(points: number): void;
  /**
   * This optional function starts a call from the host when no evaluation runs (WORK.AFTER). The work of the call goes in
   * one count.
   *
   * @param step - The call.
   * @returns The result of the call.
   */
  entered?<T>(step: () => T): T;
  /**
   * This function resolves a path from a context.
   *
   * @param ctx - The context.
   * @param path - The steps. The first step is a root.
   * @param options - `hops: true` records each hop. The default records them only in a traced evaluation.
   * @returns What the path reached, or an error.
   */
  resolve(ctx: Context, path: readonly unknown[], options?: ResolveOptions): Resolution;
  /**
   * This function causes an effect from an evaluator. In a run, an evaluator cannot cause an effect: the host does
   * each effect, thus only a runner can wait for it.
   *
   * @param ctx - The context of the document. It gives only the capabilities that the document has (CAP.NARROW-CODE).
   * @param kind - The kind of the effect.
   * @param payload - The data of the effect.
   * @param place - The place of the document.
   * @returns The answer of the mock, the payload without a mock, or an error value.
   */
  effect(ctx: Context, kind: Cap, payload: unknown, place: readonly Key[]): Result;
  /**
   * This function causes an effect from a runner. In a run, the host does it, and the steps wait when the host
   * waits.
   *
   * @param ctx - The context of the document. It gives only the capabilities that the document has (CAP.NARROW-CODE).
   * @param kind - The kind of the effect.
   * @param payload - The data of the effect.
   * @param place - The place of the document.
   * @returns The steps that give the result of the host, or an error value.
   */
  runEffect(ctx: Context, kind: Cap, payload: unknown, place: readonly Key[]): Steps;
  /**
   * This function drives several steps at the same time. When one waits, the others go on.
   *
   * @param list - One function for each item. Each function starts the steps of its item.
   * @param options - The most items that run at the same time, and the stop at the first failure.
   * @returns The steps that give each result, in the order of the list.
   */
  all(list: readonly (() => Steps)[], options?: AllOptions): Generator<Promise<unknown>, readonly Result[], unknown>;
  /**
   * This optional function tells the runtime that a value keeps the context for later, for example a closure of
   * `fn`. A later use of the value reads that context, and no evaluation records these reads. Thus the list of reads
   * gets a kept read of each path that the value can read (READS.CLOSURE). Without the static reads, the list gets a
   * read of each root of the context (READS.KEPT).
   *
   * @param context - The context that the value keeps.
   * @param reads - This function gives the static reads of the value, or `undefined` when they are not known.
   */
  keepsContext?(context?: Context, reads?: () => readonly StaticRead[] | undefined): void;
}

/**
 * The options of a drive of parts at the same time.
 *
 * - `concurrency`: the most parts that run at the same time. The default is each part. A value that is not a finite
 *   number of 1 or more gives the default (RUN.LIMIT).
 * - `failFast`: `true` stops at the first part that fails. The parts that did not start do not start, the parts that
 *   run stop at their wait, and the results come at once. Each part without a result gives `#ABORT`.
 */
export interface AllOptions {
  readonly concurrency?: number;
  readonly failFast?: boolean;
}

/**
 * Compiled code: the evaluation of a document in a context. The code gives each part a context that it makes from
 * its own context with a spread. The part then keeps only the capabilities of the document (CAP.NARROW-CODE). A
 * context that the code makes without a spread gives the part no capabilities.
 */
export type Code = (ctx: Context, rt: Runtime) => Result;

/**
 * Compiled code that can wait: the run of a document in a context. Its parts keep only the capabilities of the
 * document, as for `Code`.
 */
export type RunCode = (ctx: Context, rt: Runtime) => Steps;

/** A compiled part: its place in its parent, its binding name, and its code. It has no field with its value. */
export interface CompiledPart {
  /** The path in the value of the parent as one text, for example `0` or `bind.x`. */
  readonly key: string;
  /** The keys from the value of the parent to the part. */
  readonly path: readonly Key[];
  /** The binding name from the header of the part. */
  readonly name?: string;
  /** The code that evaluates the part. */
  readonly code: Code;
  /** The code that runs the part. Its steps can wait. */
  readonly run: RunCode;
}

/** The input of a compiler: the document, its kind, and its parts, compiled. */
export interface CompileInput {
  /** The text of the type of the document, for example `add` or `math.sum` after its alias. */
  readonly kind: string;
  /** The keys of the kind after each alias. */
  readonly typePath: readonly Key[];
  readonly doc: Envelope;
  /** The value of the document with a compiled part in the place of each part. */
  readonly value: unknown;
  /** The value of the document without its parts. */
  readonly data: Json;
  /** The compiled parts, in the order of the value. */
  readonly parts: readonly CompiledPart[];
  /** The keys from the root document to this document. */
  readonly place: readonly Key[];
  readonly machine: Machine;
  /**
   * This function gives the value of the document with an item in the place of each part. The containers on the way
   * to a part are new. The data around the parts stays the same objects.
   *
   * @param items - One item for each part, in the order of `parts`, for example the results of the parts.
   * @returns The value with the items.
   */
  fill(items: readonly unknown[]): unknown;
  /** `true` when the position of the document declares an address. A reference there gives the thing, not its value. */
  readonly address?: boolean;
}

/**
 * A sealed part. An evaluator can read the binding name of a part and evaluate it. It cannot read the value of the
 * part, thus two parts that give the same results can replace each other.
 */
export interface Part {
  /** The path in the value of the parent as one text, for example `0` or `bind.x`. */
  readonly key: string;
  /** The keys from the value of the parent to the part. */
  readonly path: readonly Key[];
  /** The binding name from the header of the part. */
  readonly name?: string;
  /**
   * This function evaluates the part. Each call is a new evaluation.
   *
   * @param context - The context for the part. The default is the context of the parent.
   * @returns The result of the part.
   */
  evaluate(context?: Context): Result;
}

/** The input of an evaluator. */
export interface EvalInput {
  /** The text of the type of the document, for example `add` or `math.sum` after its alias. */
  readonly kind: string;
  /** The keys of the kind after each alias. */
  readonly typePath: readonly Key[];
  readonly doc: Envelope;
  /** The value of the document with a sealed part in the place of each part. */
  readonly value: unknown;
  /** The value of the document without its parts. */
  readonly data: Json;
  /** The parts, in the order of the value. */
  readonly parts: readonly Part[];
  /** The context of the document. */
  readonly context: Context;
  /** The keys from the root document to this document. */
  readonly place: readonly Key[];
  /** The machine of the evaluation, for example for its domains (D40). The kernel sets it. */
  readonly machine?: Machine;
  /** `true` when the position of the document declares an address. */
  readonly address?: boolean;
  /**
   * This function resolves a path from the context of the document.
   *
   * @param path - The steps. The first step is a root.
   * @param options - `hops: true` records each hop.
   * @returns What the path reached, or an error.
   */
  resolve(path: readonly unknown[], options?: ResolveOptions): Resolution;
  /**
   * This function causes an effect. The context must have the capability for the kind of the effect. In a run, an
   * evaluator cannot cause an effect: the host does each effect, thus only a runner can wait for it.
   *
   * @param kind - The kind of the effect, for example `log`.
   * @param payload - The data of the effect.
   * @returns The answer of the mock, the payload without a mock, or an error value, for example `#CAP!`.
   */
  effect(kind: Cap, payload: unknown): Result;
  /**
   * This function gives the value of the document with an item in the place of each part, for example the result of
   * each part. The containers on the way to a part are new. The data around the parts stays the same objects.
   *
   * @param items - One item for each part, in the order of `parts`.
   * @returns The value with the items.
   */
  fill(items: readonly unknown[]): unknown;
}

/** A part for a runner. Its evaluation can wait for the effects in it. */
export interface RunPart {
  /** The path in the value of the parent as one text. */
  readonly key: string;
  /** The keys from the value of the parent to the part. */
  readonly path: readonly Key[];
  /** The binding name from the header of the part. */
  readonly name?: string;
  /**
   * This function evaluates the part. Each call is a new evaluation. Take its result with `yield*`.
   *
   * @param context - The context for the part. The default is the context of the parent.
   * @returns The steps of the evaluation of the part.
   */
  evaluate(context?: Context): Steps;
  /**
   * This function evaluates the part under clauses that answer its effects (D146). The kernel sets it on each part that
   * a rule `grant` of the kind covers (HANDLE.PART). A part that a runner makes itself has none, and a compiled runner
   * gets no such part. A clause answers only the kinds that the rule reads from the document (CAP.GRANT).
   *
   * @param clauses - The clauses, in order. An effect goes to the first clause that names its kind.
   * @returns The steps of the evaluation of the part.
   */
  handled?(clauses: readonly Clause[]): Steps;
}

/** The input of a runner: the input of an evaluator, with parts and effects that can wait. */
export interface RunInput {
  readonly kind: string;
  readonly typePath: readonly Key[];
  readonly doc: Envelope;
  /** The value of the document with a part for a runner in the place of each part. */
  readonly value: unknown;
  readonly data: Json;
  readonly parts: readonly RunPart[];
  readonly context: Context;
  readonly place: readonly Key[];
  /** The machine of the evaluation, for example for its domains (D40). The kernel sets it. */
  readonly machine?: Machine;
  resolve(path: readonly unknown[], options?: ResolveOptions): Resolution;
  /**
   * This function causes an effect. In a run, the host does the effect, and the steps wait when the host waits. In
   * an evaluation, a mock answers the effect at once, or the effect gives its payload. Take its result with `yield*`.
   *
   * @param kind - The kind of the effect, for example `log`.
   * @param payload - The data of the effect.
   * @returns The steps that give the result of the host, or an error value.
   */
  effect(kind: Cap, payload: unknown): Steps;
  /**
   * This function evaluates parts at the same time. Take the results with `yield*`. A runner can give its own parts,
   * for example a part with a different context: each part needs only the function `evaluate`.
   *
   * @param parts - The parts.
   * @param options - The most parts that run at the same time, and the stop at the first failure.
   * @returns The steps that give each result, in the order of the parts.
   */
  all(parts: readonly RunPart[], options?: AllOptions): Generator<Promise<unknown>, readonly Result[], unknown>;
  /**
   * This function gives the value of the document with an item in the place of each part, for example the result of
   * each part. The containers on the way to a part are new. The data around the parts stays the same objects.
   *
   * @param items - One item for each part, in the order of `parts`.
   * @returns The value with the items.
   */
  fill(items: readonly unknown[]): unknown;
}

/** An evaluator that is a function of its input. The kernel calls it for each evaluation. */
export interface EvalFn {
  (input: EvalInput): Result;
  /** The type rule of the evaluator (TYPE.RULE). Only a check reads it. */
  readonly type?: TypeRule;
}

/** An evaluator that compiles a document one time into code. The code then evaluates it many times. */
export interface CompiledEvaluator {
  /**
   * This function compiles a document.
   *
   * @param input - The document, its kind and its compiled parts.
   * @returns The code that evaluates the document.
   */
  readonly compile: (input: CompileInput) => Code;
  /**
   * The type rule of the evaluator: the value types that a check of types gives its documents and their parts
   * (TYPE.RULE). Only a check reads it. An evaluator without a rule gives `unknown`.
   */
  readonly type?: TypeRule;
  /**
   * `true` when a value that the code gives can use its runtime after the end of the evaluation (WORK.KEEPS). The plan
   * then marks that end. A compiled evaluator without this field gives no such value.
   */
  readonly keeps?: boolean;
}

/**
 * A compiled evaluator whose code adds no work and applies no closure (WORK.QUIET). A plan with only such evaluators does
 * not write the record `RUNNING`. The field is for the evaluators of this package, thus the public type does not have it.
 */
export interface QuietEvaluator extends CompiledEvaluator {
  readonly quiet: true;
}

/** An evaluator: a function of its input, or a compiler. */
export type Evaluator = EvalFn | CompiledEvaluator;

/** A runner that is a generator function of its input. */
export interface RunFn {
  (input: RunInput): Steps;
  /** The type rule of the runner (TYPE.RUNNER). Only a check reads it. A runner without a rule gives `unknown`. */
  readonly type?: TypeRule;
}

/** A runner that compiles a document one time into code that can wait. */
export interface CompiledRunner {
  /**
   * This function compiles a document.
   *
   * @param input - The document, its kind and its compiled parts.
   * @returns The code that runs the document.
   */
  readonly compileRun: (input: CompileInput) => RunCode;
  /** The type rule of the runner (TYPE.RUNNER). Only a check reads it. A runner without a rule gives `unknown`. */
  readonly type?: TypeRule;
}

/**
 * A runner: the code of a kind whose parts or effects can wait. The same runner serves an evaluation, which does
 * not wait at any time, and a run, in which the host does each effect.
 */
export type Runner = RunFn | CompiledRunner;

/**
 * A machine: a world of kinds, and the code of each evaluator name, of each `deref` and of each walker.
 *
 * - `maxDepth`: the deepest nesting of documents. The default is 1000.
 * - `maxWork`: the most work of one evaluation (WORK.LIMIT, D134) and of one check of types (TYPE.WORK, D207). The
 *   default is `WORK_LIMIT`.
 * - `permits`: the rule of the host for an effect. The default is the function `permits` on the capabilities. A run,
 *   `check` and `effectsOf` ask it (CAP.PERMITS). In a check, its context has only the capabilities and the world.
 * - `known`: the names that the evaluators know, for `check`. Without it, `check` does not check such names.
 * - `domains`: the value domains of the language, by the name of their base type (D22).
 * - `facts`: the static facts of the names that a fallback kind covers, for `factsOf` (D24).
 */
export interface Machine extends Navigator {
  readonly evaluators: Readonly<Record<string, Evaluator>>;
  /** The runners, by evaluator name. A runner wins over an evaluator of the same name. */
  readonly runners?: Readonly<Record<string, Runner>>;
  readonly maxDepth?: number;
  readonly maxWork?: number;
  readonly permits?: (caps: readonly Cap[], kind: readonly Key[], context: Context) => boolean;
  /**
   * This function tells if an evaluator knows the name in the path of a kind. An example is the operation
   * `["ops", "add"]` of a formula language: a fallback kind names it, and the evaluator finds it in a table.
   * `check` asks it for each document with an evaluator. The function must be pure.
   *
   * @param path - The keys of the kind of the document, after each alias.
   * @param evaluator - The name of the evaluator that the ladder of the verb of the check gives the document.
   * @returns `true` when the evaluator knows the name, or else the reason of the `#NAME?` that a run gives.
   */
  readonly known?: (path: readonly Key[], evaluator: string) => true | string;
  /**
   * The value domains of the language, by the name of their base type, for example a color or a unit of length. A
   * check reads them through `fits` and `member`. A domain of the kernel that the table does not name comes from
   * `STD_DOMAINS`.
   */
  readonly domains?: Readonly<Record<string, Domain>>;
  /**
   * This function gives the static facts of the code of a name, for `factsOf` (D24). An example is the operation
   * `["ops", "now"]` of a formula language: a fallback kind names it, and only the language knows that it is volatile.
   * Each field of the answer wins over the same field of the contract of the kind. The function must be pure.
   *
   * @param path - The keys of the kind of the document, after each alias.
   * @param code - The name of the evaluator of the document, or of the walker of a step document.
   * @returns The facts, or `undefined` for the facts of the contract.
   */
  readonly facts?: (path: readonly Key[], code: string) => KindFacts | undefined;
}

/** One evaluation in a trace. The children are the evaluations of its parts, in the order that they started. */
export interface TraceNode {
  readonly id: number;
  /** The keys from the root document to this document, as texts. */
  readonly path: readonly string[];
  /** The document. A bare value has the type that its position declares. */
  readonly doc: Envelope;
  /** `true` when the type came from the container and not from an envelope. */
  readonly declared: boolean;
  /** The answer of the ladder to the verb of the plan, `eval` by default. */
  readonly answer: Answer;
  readonly side: Side;
  /** The names that the document could read when its evaluation started. */
  readonly names: readonly string[];
  /** The names and their values when the evaluation started. */
  readonly scope: Readonly<Record<string, unknown>>;
  /** The capabilities that the document had when its evaluation started. */
  readonly caps: readonly Cap[];
  /** A short text for the root `self` when the evaluation started. */
  readonly self: string;
  /** The time of the start. Each start and each end takes one tick. */
  readonly enter: number;
  /** The time of the end. */
  readonly exit: number;
  readonly result: Result;
  readonly children: readonly TraceNode[];
  /** The indices of the effects that this document caused itself. */
  readonly effects: readonly number[];
}

/** The record of one evaluation of a document. */
export interface Run {
  readonly result: Result;
  readonly trace: TraceNode;
  readonly effects: readonly Effect[];
  /** The number of ticks. */
  readonly time: number;
}

interface Building {
  id: number;
  path: readonly string[];
  doc: Envelope;
  declared: boolean;
  answer: Answer;
  side: Side;
  names: readonly string[];
  scope: Readonly<Record<string, unknown>>;
  caps: readonly Cap[];
  self: string;
  enter: number;
  exit: number;
  result: Result;
  children: Building[];
  effects: number[];
}

/** What a trace node knows from the compilation. */
interface Meta {
  readonly path: readonly string[];
  readonly doc: Envelope;
  readonly declared: boolean;
  readonly answer: Answer;
  readonly side: Side;
}

function selfLabel(self: Thing): string {
  try {
    if (isHostThing(self)) return self.label;
    if (self === null || self === undefined) return "none";
    return (JSON.stringify(self) ?? describe(self)).slice(0, 40);
  } catch {
    return describe(self).slice(0, 40);
  }
}

const NO_ANSWER: Answer = { verb: "eval", error: "no-answer", steps: [] };

/** A signal of the host that stops a run: the shape of the standard `AbortSignal`. */
export interface StopSignal {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { readonly once?: boolean }): void;
  /**
   * This function removes a listener. A run removes its listener at its end, thus a signal that lives for many runs
   * keeps nothing of them (RUN.LISTENER). A signal without the function keeps one listener for each run.
   */
  removeEventListener?(type: "abort", listener: () => void): void;
}

/**
 * The options of `plan.run`. A plan keeps the verb and the declared type of its `prepare`, thus these options do not
 * have them (PLAN.RUN-OPTIONS).
 */
export interface PlanRunOptions {
  /** The host code that does each effect. Without it, an effect gives its payload, as in an evaluation. */
  readonly perform?: Perform;
  /** A signal of the host. When it aborts, the run stops with `#ABORT`. */
  readonly signal?: StopSignal;
  /**
   * A list that gets each read, in the order of the resolutions (READS.RECORD). Under `all`, the order of the host
   * decides the order of the reads of the items.
   */
  readonly reads?: Read[];
}

/** The options of `run`: the options of `plan.run`, and the type of a bare root value and the verb for `prepare`. */
export interface RunOptions extends PlanRunOptions {
  /** The type of a bare root value. */
  readonly declaredType?: string;
  /** The boundaries that test their values (PLAN.GUARD). The default is none. */
  readonly guards?: readonly Boundary[];
  /** The verb of `run`, for example `format`. The default is `eval` (VERB.PREPARE). */
  readonly verb?: string;
}

/** The options of an evaluation of a plan. */
export interface EvalOptions {
  /** A list that gets each effect, in its order. */
  readonly effects?: Effect[];
  /**
   * The mock of the host (RUN.MOCK). It answers each effect at once, and its answer is the result of the effect.
   * Without it, an effect gives its payload (RUN.EVAL).
   */
  readonly perform?: Perform;
  /**
   * A list that gets each read, in the order of the resolutions (READS.RECORD). Without it, the plan records no read,
   * and each resolution costs one more test.
   */
  readonly reads?: Read[];
}

/** The options of `evaluate`. */
export interface EvaluateOptions {
  /** The type of a bare root value. */
  readonly declaredType?: string;
  /** The verb that goes up the ladder at each document, for example `format`. The default is `eval` (VERB.PREPARE). */
  readonly verb?: string;
  /** The mock of the host (RUN.MOCK). Without it, an effect gives its payload (RUN.EVAL). */
  readonly perform?: Perform;
  /** A list that gets each read, in the order of the resolutions (READS.RECORD). */
  readonly reads?: Read[];
  /** The boundaries that test their values (PLAN.GUARD). The default is none. */
  readonly guards?: readonly Boundary[];
}

/** The options of a resolution without a record of hops, and with one. One object of each serves each call. */
const WITHOUT_HOPS: ResolveOptions = /* @__PURE__ */ Object.freeze({ hops: false });
const WITH_HOPS: ResolveOptions = /* @__PURE__ */ Object.freeze({ hops: true });

/** The record of the reads of one evaluation (READS.RECORD). */
interface Reading {
  readonly list: Read[];
  /** The context at the root of the evaluation. A free read has the binding of this context. */
  readonly root: Context;
  /** `true` after the kernel added a read of each root (READS.KEPT). */
  kept: boolean;
  /** `true` after the kernel added the read of the root `self`. */
  self: boolean;
  /** The paths of the kept reads of closures, as JSON texts (READS.CLOSURE). The set is made at the first such read. */
  paths?: Set<string>;
}

/** The walk of a kept path: the path, and what it reached when a host thing answered a step with `known`. */
interface KeptWalk {
  readonly path: readonly unknown[];
  /** What the path reached. Without it, the read resolves its path with `readAgain`. */
  readonly reached?: Result;
}

/**
 * This function gives the path of a kept read (READS.CLOSURE). The evaluation did not ask for the read. Thus the read
 * does not step into a host thing with `deref`. A host thing with `known` answers a step without new work
 * (SCHED.CLOSURE). Each other host thing ends the path, and a host thing that does not know the step ends it too.
 * A reference in the data reads the context of its reader, thus the function then gives `undefined`.
 *
 * @param nav - The world and the code of the evaluators.
 * @param root - The context at the root of the evaluation.
 * @param path - The root and the keys of the static read.
 * @returns The path of the kept read with what it reached after a step of `known`, or `undefined` for a reference on the way.
 */
function keptPath(nav: Navigator, root: Context, path: readonly unknown[]): KeptWalk | undefined {
  const adopt = nav.adopt ?? ((value: unknown): Thing => value);
  let here = adopt(root[path[0] as Root]);
  // This mark is `true` after a step of `known`. Then the walk gives what the path reached, and no resolution follows.
  let known = false;
  const end = (index: number): KeptWalk => {
    const kept = index >= path.length ? path : path.slice(0, index);
    return known ? { path: kept, reached: ok(here) } : { path: kept };
  };
  for (let index = 1; ; index += 1) {
    if (isHostThing(here)) {
      if (index >= path.length || here.known === undefined) return end(index);
      let step: { readonly thing: Thing } | undefined;
      try {
        step = here.known(path[index] as Key);
      } catch (error) {
        // A failed value gives its error to the read, as an exception in `readAgain` does.
        return { path: path.slice(0, index + 1), reached: thrown(error, READ_FAILED) };
      }
      if (step === undefined) return end(index);
      known = true;
      here = adopt(step.thing);
      continue;
    }
    if (nav.plain !== true && isRef(here)) return undefined;
    if (index >= path.length) return end(index);
    const reached = derefStep(nav, here, path[index] as Key);
    // A step that reaches nothing fails, and the resolution of the path fails at the same step.
    if (reached === undefined) return known ? end(index) : { path };
    here = adopt(reached.thing);
  }
}

/** The largest count of values that `leavesRoot` reads. A root with more values keeps each whole root. */
const LEAVES_LIMIT = 1000;

/**
 * This function tells if a walk in a root can reach another root (READS.CLOSURE-WALK). A step document can walk to each
 * part of the root, thus a reference at each place of the data counts. A reference to the same root with keys only
 * stays in the root. The function does not run code of a host. A host thing, a getter and a document whose kind has a
 * `deref` can give a reference, thus they count as one.
 *
 * @param nav - The world and the code of the evaluators.
 * @param value - The thing at the root.
 * @param root - The name of the root.
 * @returns `true` when a walk can leave the root, or when the root has too many values to tell.
 */
function leavesRoot(nav: Navigator, value: Thing, root: Root): boolean {
  if (nav.plain === true) return false;
  const adopt = nav.adopt ?? ((item: unknown): Thing => item);
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  let count = 1;
  while (stack.length > 0) {
    const item = adopt(stack.pop());
    if (typeof item !== "object" || item === null || seen.has(item)) continue;
    seen.add(item);
    if (isHostThing(item)) return true;
    if (isRef(item)) {
      if (item.value[0] !== root || !item.value.every(isKey)) return true;
      continue;
    }
    if (nav.derefs !== undefined && isEnvelope(item)) return true;
    const names = Object.keys(item);
    count += names.length;
    if (count > LEAVES_LIMIT) return true;
    for (const name of names) {
      const field = Object.getOwnPropertyDescriptor(item, name);
      if (field?.get !== undefined) return true;
      stack.push(field?.value);
    }
  }
  return false;
}

/**
 * This function resolves the path of a kept read. A reference on the path can reach a node of a schedule, thus the
 * resolution goes through `keeping` of the root `world` (SCHED.OWN-NODE).
 *
 * @param nav - The world and the code of the evaluators.
 * @param ctx - The context.
 * @param path - The path of the kept read.
 * @returns What the path reaches.
 */
function readKept(nav: Navigator, ctx: Context, path: readonly unknown[]): Result {
  const read = (): Result => readAgain(nav, ctx, path, false).reached;
  const world = ctx.world;
  return isHostThing(world) && world.keeping !== undefined ? world.keeping(read) : read();
}

/**
 * This function resolves the path of a kept read again, for `verifyReads` (SCHED.CLOSURE). It walks the path as
 * `keptPath` did. A host thing with `known` answers its step. A path without such a step resolves with `readKept`.
 *
 * @param nav - The world and the code of the evaluators.
 * @param ctx - The new context.
 * @param path - The path of the kept read.
 * @returns What the path reaches, or `undefined` when a host does not know a step yet. Then the read changed.
 */
export function keptAgain(nav: Navigator, ctx: Context, path: readonly unknown[]): Result | undefined {
  const adopt = nav.adopt ?? ((value: unknown): Thing => value);
  let here = adopt(ctx[path[0] as Root]);
  let known = false;
  // Before a step of `known`, each other answer of the walk is the answer of `readAgain`, as before SCHED.CLOSURE.
  const other = (): Result | undefined => (known ? undefined : readKept(nav, ctx, path));
  for (let index = 1; index < path.length; index += 1) {
    if (isHostThing(here)) {
      if (here.known === undefined) return other();
      let step: { readonly thing: Thing } | undefined;
      try {
        step = here.known(path[index] as Key);
      } catch (error) {
        return thrown(error, READ_FAILED);
      }
      if (step === undefined) return undefined;
      known = true;
      here = adopt(step.thing);
      continue;
    }
    if (nav.plain !== true && isRef(here)) return other();
    const reached = derefStep(nav, here, path[index] as Key);
    if (reached === undefined) return other();
    here = adopt(reached.thing);
  }
  if (!known) return other();
  return nav.plain !== true && isRef(here) ? undefined : ok(here);
}

/**
 * The references that the resolutions of the recorded reads follow (READS.BOUND-REF). One list serves each read, thus
 * a read without a reference adds no object. A read takes the entries after its own start, and it removes them. A
 * nested evaluation in a host thing adds its entries after the entries of the outer read, and removes them too.
 */
const FOLLOWED: Followed[] = [];

/**
 * This function tells if a context reads the roots `names` and `self` of the context at the root of the evaluation.
 * A reference in the data of such a context resolves as in the context at the root.
 */
function rootLike(root: Context, ctx: Context): boolean {
  return ctx === root || (ctx.names === root.names && Object.is(ctx.self, root.self));
}

/** This function makes the record of the reads of an evaluation, when the host gives a list. */
function readingOf(list: Read[] | undefined, root: Context): Reading | undefined {
  return list === undefined ? undefined : { list, root, kept: false, self: false };
}

/** This class holds the state of one evaluation or run: the machine, the effects, the clock and the trace. */
class Session implements Runtime {
  /**
   * The count of the work between two entries, on the runtime of the root of the evaluation (WORK.LIMIT). While the
   * evaluation runs, the count is in `RUNNING`. The first entry adds the field.
   */
  declare work?: number;
  /** The count of the applications of closures that run at this time. `formula.fn` writes it (FORMULA.CALL-DEPTH). */
  declare applying?: number;
  /** The text of each object that was `self` in the trace. The first text adds the field. */
  declare private labels?: WeakMap<object, string>;
  readonly machine: Machine;
  /**
   * The epoch of the evaluation: the list of capabilities that the host gave the root (CAP.NARROW-KEPT). A context
   * keeps its grant only in an evaluation of the same epoch.
   */
  readonly epoch: readonly Cap[];
  readonly running: boolean;
  readonly traced: boolean;
  readonly perform: Perform | undefined;
  /**
   * The runtime of the root, on the runtime of an equation of a tree (WORK.EQUATION). The runtime of a root holds
   * itself after the end of its evaluation (WORK.AFTER, WORK.KEEPS), thus the end mark adds no field to the object.
   * Each runtime has this field, thus a tree and its equations have one object shape.
   */
  top: Session | undefined;
  /**
   * The record of the reads. Without it, a resolution records nothing. A nested evaluation of an equation of a tree
   * shares the record of the evaluation around it (READS.EQUATION).
   */
  readonly reading: Reading | undefined;

  /** The list of the effects. It is made at the first effect, thus an evaluation without effects makes no list. */
  private list: Effect[] | undefined;
  tick = 0;
  nextId = 0;
  /**
   * The count of the drives without a wait that are active at this time. In a run, an effect under such a drive does
   * not reach the host (RUN.HELD).
   */
  held = 0;
  current: Building | undefined;
  readonly holder: Building | undefined;
  /**
   * The scope of the addresses of the code that runs at this time (RUN.ADDRESS). `all` changes it for each item. The
   * root scope is made at the first effect or `all`, thus an evaluation without effects makes no scope.
   */
  private scope: Scope | undefined;

  constructor(
    machine: Machine,
    epoch: readonly Cap[],
    running: boolean,
    traced: boolean,
    perform: Perform | undefined,
    top: Session | undefined,
    effects: Effect[] | undefined,
    reading: Reading | undefined = undefined,
  ) {
    this.machine = machine;
    this.epoch = epoch;
    this.running = running;
    this.traced = traced;
    this.perform = perform;
    this.top = top;
    this.reading = reading;
    this.list = effects;
    this.holder = traced ? holderNode() : undefined;
    this.current = this.holder;
  }

  /** This getter gives the count of the effects. It makes no list. */
  get caused(): number {
    return this.list?.length ?? 0;
  }

  /** This getter gives `true` for the runtime of an equation of a tree (WORK.NODE). */
  get nested(): boolean {
    const top = this.top;
    return top !== undefined && top !== this;
  }

  /**
   * This function adds work to the count of the evaluation that runs (WORK.LIMIT, WORK.CALLER). Each equation of a
   * tree adds to the count of its tree. A closure adds to the count of the evaluation that applies it. When no
   * evaluation runs, the point is an entry from the host.
   *
   * @param points - The work.
   * @throws {Failure} The error `#WORK!`, when the count is over the limit of the machine.
   */
  spend(points: number): void {
    if (RUNNING.machine === undefined) {
      this.entered(() => this.spend(points));
      return;
    }
    const error = overWork(points);
    if (error !== undefined) throw new Failure(error);
  }

  /**
   * This function starts an entry from the host when no evaluation runs. After the end of the evaluation, each entry
   * starts a new count (WORK.AFTER). Between two steps of a run, the entry adds to the count of the run.
   */
  entered<T>(step: () => T): T {
    const root = this.top ?? this;
    if (root.top === root) root.work = 0;
    return counting(root, root.machine, step);
  }

  /**
   * `true` when the runtime is as new after an evaluation, thus the next position of a list can use it (PLAN.EACH). No
   * code counted work, caused an effect or started a scope. The plan did not mark the end, thus no value of the
   * evaluation keeps the runtime (WORK.KEEPS).
   */
  get fresh(): boolean {
    return this.top === undefined && this.work === undefined && this.list === undefined && this.scope === undefined;
  }

  /** The effects of the evaluation, in their order. */
  get effects(): Effect[] {
    return (this.list ??= []);
  }

  /** `true` when the evaluation records its reads. Then folded code evaluates again, thus each read goes in the list (PLAN.FOLD). */
  get recording(): boolean {
    return this.reading !== undefined;
  }

  /**
   * This function resolves a path in the context that the grant permits (CAP.CAPS-GRANT, CAP.MEET). Thus the root
   * `caps` and a walker of a step document get the capabilities of the document.
   */
  resolve(ctx: Context, path: readonly unknown[], options?: ResolveOptions): Resolution {
    return this.read(readable(ctx, this.epoch), path, undefined, options);
  }

  /**
   * This function resolves a compiled path (PLAN.PATH). Without a list of reads and without a trace, the compiled
   * path answers at once. Each other resolution records its read, as `resolve` does. The path resolves in the context
   * that the grant permits (CAP.CAPS-GRANT, CAP.MEET).
   */
  resolvePath(given: Context, compiled: CompiledPath): Resolution {
    const ctx = readable(given, this.epoch);
    if (this.reading === undefined && !this.traced && compiled.nav === this.machine) return compiled.resolve(ctx);
    return this.read(ctx, compiled.path, compiled, undefined);
  }

  /**
   * This function is `read` for the usual read of a formula: a name of the root context, without hops. Such a read is
   * free, thus it needs no test of its context (READS.RECORD).
   */
  private readName({ list }: Reading, ctx: Context, compiled: CompiledPath): Resolution {
    const { path } = compiled;
    const follows = followCount();
    let found: Resolution;
    try {
      found = compiled.resolve(ctx);
    } catch (error) {
      list.push({ path, reached: thrown(error, READ_FAILED), free: true });
      throw error;
    }
    // Each reference of this read resolves in the context at the root, thus the count is enough for the mark (READS.BOUND-REF).
    list.push(followCount() === follows ? { path, reached: reachedOf(found), free: true } : { path, reached: reachedOf(found), free: true, followed: true });
    return found;
  }

  /** This function resolves a path, and records its read when the evaluation has a list of reads (READS.RECORD). */
  private read(ctx: Context, path: readonly unknown[], compiled: CompiledPath | undefined, options: ResolveOptions | undefined): Resolution {
    const hops = options?.hops ?? this.traced;
    const reading = this.reading;
    if (reading === undefined) return this.find(ctx, path, compiled, hops);
    if (ctx === reading.root && path[0] === "names" && !hops && compiled?.nav === this.machine) return this.readName(reading, ctx, compiled);
    const free = isFree(reading.root, ctx, path);
    // A kind that sets another self can give the old self on, as the parent of a node of a tree does (READS.KEPT).
    if (!free && path[0] === "self" && !reading.self) this.keep(reading, ["self"]);
    const start = FOLLOWED.length;
    const follows = followCount();
    let found: Resolution;
    try {
      found = resolveFollowing(this.machine, ctx, path, FOLLOWED, hops, compiled);
    } catch (error) {
      FOLLOWED.length = start;
      // The exception ends the walk, thus the followed references have no result. The evaluation then keeps each whole
      // root (READS.BOUND-DATA).
      if (followCount() !== follows && !rootLike(reading.root, ctx)) this.keepsContext();
      this.push(reading, path, thrown(error, READ_FAILED), free, undefined, false);
      throw error;
    }
    // Only the full algorithm follows a reference in the data. Such a read gives more reads (READS.BOUND-REF).
    if (FOLLOWED.length !== start) return this.bound(reading, ctx, path, found, free, options?.hops === true, start);
    // A free read of the whole root self already holds what a kept read of self holds, as the root of a tree reads it.
    if (free && path.length === 1 && path[0] === "self") reading.self = true;
    const asked = options?.hops === true;
    reading.list.push(asked ? { path, reached: reachedOf(found), free, hops: found.hops } : { path, reached: reachedOf(found), free });
    return found;
  }

  /**
   * This function records a read whose resolution followed a reference in the data (READS.BOUND-REF). The list
   * `FOLLOWED` holds each such reference after the index `start`. The function removes these entries.
   *
   * @param asked - `true` when the code asked for the hops. The read then keeps them.
   * @returns What the path reached.
   */
  private bound(reading: Reading, ctx: Context, path: readonly unknown[], found: Resolution, free: boolean, asked: boolean, start: number): Resolution {
    const followed = FOLLOWED.slice(start);
    FOLLOWED.length = start;
    const hops = asked ? found.hops : undefined;
    // Each reference resolves as in the context at the root, thus verifyReads can resolve the read again (READS.BOUND-REF).
    if (rootLike(reading.root, ctx)) {
      this.push(reading, path, reachedOf(found), free, hops, free);
      return found;
    }
    // A reference resolves in the context of its reader, thus verifyReads cannot resolve this read again in the context
    // at the root. The whole root of the read stays, and the path of each reference is its own read (READS.BOUND-REF).
    if (free) this.keepRoot(reading, path[0] as Root);
    this.push(reading, path, reachedOf(found), false, hops, false);
    for (let index = 0; index < followed.length; index += 1) {
      const entry = followed[index] as Followed;
      const inner = (followed[index + 1]?.depth ?? -1) > entry.depth;
      let own = isFree(reading.root, ctx, entry.path);
      if (!own && entry.path[0] === "self" && !reading.self) this.keep(reading, ["self"]);
      else if (own && inner) {
        own = false;
        this.keepRoot(reading, entry.path[0] as Root);
      }
      // The walk of the path of each entry ended, thus the entry has what the path reached.
      this.push(reading, entry.path, reachedOf(entry.reached as Resolution), own, undefined, false);
    }
    return found;
  }

  /**
   * This function adds one read to the list (READS.RECORD). A free read of the whole root `self` holds each path of
   * self (READS.KEPT).
   *
   * @param followed - `true` gives the mark `followed`: the free read is in the context at the root, and its resolution followed a reference.
   */
  private push(reading: Reading, path: readonly unknown[], reached: Result, free: boolean, hops: readonly Hop[] | undefined, followed: boolean): void {
    // A free read of the whole root self already holds what a kept read of self holds, as the root of a tree reads it.
    if (free && path.length === 1 && path[0] === "self") reading.self = true;
    if (hops === undefined) reading.list.push(followed ? { path, reached, free, followed: true } : { path, reached, free });
    else reading.list.push(followed ? { path, reached, free, hops, followed: true } : { path, reached, free, hops });
  }

  /**
   * This function keeps the whole root of a read once (READS.BOUND-REF). A kept read of the whole root already holds it.
   * Thus a closure that reads in that root later adds no kept read (READS.CLOSURE).
   */
  private keepRoot(reading: Reading, root: Root): void {
    if (reading.kept || (root === "self" && reading.self) || !(ROOTS as readonly unknown[]).includes(root)) return;
    const paths = (reading.paths ??= new Set());
    const text = JSON.stringify([root]);
    if (paths.has(text)) return;
    paths.add(text);
    this.keep(reading, [root]);
  }

  /**
   * This function resolves the steps of a path. A compiled path of this machine answers a resolution without hops. A
   * resolution with hops, and a path that compiled for another navigator, resolve the steps again.
   */
  private find(ctx: Context, path: readonly unknown[], compiled: CompiledPath | undefined, hops: boolean): Resolution {
    if (compiled !== undefined && !hops && compiled.nav === this.machine) return compiled.resolve(ctx);
    return resolve(this.machine, ctx, path, hops ? WITH_HOPS : WITHOUT_HOPS);
  }

  keepsContext(ctx?: Context, reads?: () => readonly StaticRead[] | undefined): void {
    const reading = this.reading;
    if (reading === undefined || reading.kept) return;
    const known = ctx === undefined ? undefined : reads?.();
    // A value without its static reads can read each root later (READS.KEPT).
    if (ctx !== undefined && known !== undefined && known.every((read) => this.keepRead(reading, ctx, read))) return;
    reading.kept = true;
    this.keep(reading, reading.self ? ROOTS.filter((root) => root !== "self") : ROOTS);
  }

  /**
   * This function adds the kept read of one static read of a closure (READS.CLOSURE). The read resolves from the
   * context at the root, one time in an evaluation. A name that a kind binds in the kept context gives no read,
   * because the reads of its binding are already in the list. A reference in the data of the binding resolves in the
   * context of the closure, thus such a read keeps each whole root (READS.BOUND-REF).
   *
   * @returns `false` when the read can meet a reference to another root in the data. Then the closure keeps each whole root.
   */
  private keepRead(reading: Reading, ctx: Context, read: StaticRead): boolean {
    const root = read.root;
    const exact: readonly unknown[] = [root, ...read.keys];
    if (!isFree(reading.root, ctx, exact)) {
      // A step document can walk outside the keys of its path, thus the walk cannot see each reference in the binding.
      if (!read.exact || keptPath(this.machine, ctx, exact) === undefined) return false;
      // A kind that sets another self can give the old self on, as for a direct read (READS.KEPT).
      if (root === "self" && !reading.self) this.keep(reading, ["self"]);
      return true;
    }
    // A read of the whole root self already holds each path of self.
    if (root === "self" && reading.self) return true;
    // A step document can walk outside the keys of its path, thus such a read keeps the whole root.
    const walk = keptPath(this.machine, reading.root, read.exact ? exact : [root]);
    if (walk === undefined) return false;
    // Such a step can also reach a reference to another root, thus the closure then keeps each whole root (READS.CLOSURE-WALK).
    if (!read.exact && leavesRoot(this.machine, reading.root[root], root)) return false;
    const path = walk.path;
    const paths = (reading.paths ??= new Set());
    const text = JSON.stringify(path);
    if (paths.has(text) || paths.has(JSON.stringify([root]))) return true;
    paths.add(text);
    if (path.length === 1 && root === "self") reading.self = true;
    reading.list.push({ path, reached: walk.reached ?? readKept(this.machine, reading.root, path), free: true, kept: true });
    return true;
  }

  /**
   * This function adds a read of each whole root to the list, from the context at the root (READS.KEPT). An exception
   * of the host gives the error value of the read, because the evaluation did not ask for the read.
   */
  private keep(reading: Reading, roots: readonly Root[]): void {
    for (const root of roots) {
      if (root === "self") reading.self = true;
      const path = [root];
      reading.list.push({ path, reached: readKept(this.machine, reading.root, path), free: true, kept: true });
    }
  }

  private permitted(ctx: Context, keys: readonly Key[]): boolean {
    return this.machine.permits === undefined ? permits(ctx.caps, keys) : this.machine.permits(ctx.caps, keys, ctx);
  }

  /**
   * This function checks the capability of an effect, and records the effect with its address (RUN.ADDRESS). The
   * context keeps only the capabilities of its grant, thus compiled code cannot widen the context of its own effect
   * (CAP.NARROW-CODE). A context of another epoch has no capabilities, thus code cannot keep a context for a later
   * evaluation with fewer capabilities (CAP.NARROW-KEPT). An equal list of the host is the same epoch (CAP.EPOCH-EQUAL).
   */
  private record(given: Context, kind: Cap, payload: unknown, place: readonly Key[]): Result | Recorded {
    const ctx = inEpoch(given, this.epoch) ? granted(given) : ungranted(given, this.epoch);
    const keys = typeof kind === "string" ? kind.split(".") : kind;
    const text = keys.join(".");
    if (!this.permitted(ctx, keys)) return fail("#CAP!", `The context has no capability for the effect ${text}.`, { place });
    const node = this.current;
    const list = this.effects;
    const scope = (this.scope ??= { prefix: "", counts: undefined, alls: 0 });
    const at = placeText(place);
    const counts = (scope.counts ??= new Map<string, number>());
    const count = counts.get(at) ?? 0;
    counts.set(at, count + 1);
    const effect: Recorded = {
      index: list.length,
      kind: text,
      path: keys,
      payload,
      node: node?.id ?? -1,
      at: this.tick,
      place,
      context: ctx,
      address: `${scope.prefix}${at}#${count}`,
    };
    list.push(effect);
    if (node !== undefined) node.effects.push(effect.index);
    return effect;
  }

  /**
   * This function answers an effect at once, without a wait: the mock gives the result, or the effect gives its
   * payload without a mock (RUN.MOCK, RUN.EVAL). A promise from the mock gives `#CALC!`.
   */
  private answer(effect: Recorded, place: readonly Key[]): Result {
    const perform = this.perform;
    if (perform === undefined) return (effect.outcome = ok(effect.payload));
    let done: unknown;
    try {
      done = perform(effect);
      if (!isThenable(done)) return (effect.outcome = ok(done));
    } catch (error) {
      return (effect.outcome = effectFailed(effect.kind, place, error));
    }
    // The evaluation does not read the promise, thus its rejection must not be unhandled.
    unread(done);
    return (effect.outcome = fail("#CALC!", `The mock gave a promise for the effect ${effect.kind}, and an evaluation does not wait.`, { place }));
  }

  /**
   * This function finds the clause that answers an effect (D146). Without it, the effect goes on to the host. The
   * clause kinds of the context decide, by the rule of the kernel and not by the rule `permits` of the host (D198). An
   * effect that they do not permit gets no clause, thus `record` checks it as an effect of the host (HANDLE.NARROW). A
   * context of another epoch has no clause kinds (CAP.NARROW-KEPT). A clause of a frame that has ended gives `#CAP!`
   * (HANDLE.ENDED).
   */
  private clauseOf(given: Context, start: Frame, kind: Cap, place: readonly Key[]): Clause | Result | undefined {
    if (!inEpoch(given, this.epoch)) return undefined;
    const handles = handlesOf(given);
    const keys = typeof kind === "string" ? kind.split(".") : kind;
    if (handles === undefined || !permits(handles, keys)) return undefined;
    const found = clauseFor(start, keys);
    if (found === undefined) return undefined;
    if (found.frame.ended || found.frame.owner !== this) return fail("#CAP!", `The handler of the effect ${keys.join(".")} has ended.`, { place });
    return found.clause;
  }

  effect(ctx: Context, kind: Cap, payload: unknown, place: readonly Key[]): Result {
    const text = typeof kind === "string" ? kind : kind.join(".");
    if (this.running) return fail("#CALC!", `The effect ${text} needs a runner: in a run, the host does each effect.`, { place });
    const frame = frameOf(ctx);
    const clause = frame === undefined ? undefined : this.clauseOf(ctx, frame, kind, place);
    if (clause !== undefined) return "ok" in clause ? clause : drive(clause.answer(payload), text);
    const made = this.record(ctx, kind, payload, place);
    return "ok" in made ? made : this.answer(made, place);
  }

  *runEffect(ctx: Context, kind: Cap, payload: unknown, place: readonly Key[]): Steps {
    const frame = frameOf(ctx);
    const clause = frame === undefined ? undefined : this.clauseOf(ctx, frame, kind, place);
    if (clause !== undefined) return "ok" in clause ? clause : yield* clause.answer(payload);
    const made = this.record(ctx, kind, payload, place);
    if ("ok" in made) return made;
    if (!this.running) return this.answer(made, place);
    if (this.held > 0) {
      // The parent cannot wait for the answer of the host, thus the host does not get the effect (RUN.HELD). The test comes
      // before the test of `perform`: a run without a host gives the same result as a run with one.
      made.outcome = fail("#CALC!", heldReason(made.kind), { place });
      // The drive stops at this wait, and gives the #CALC! of the runner.
      yield HELD;
      return made.outcome;
    }
    const perform = this.perform;
    if (perform === undefined) return this.answer(made, place);
    let done: unknown;
    try {
      done = perform(made);
      if (!isThenable(done)) return (made.outcome = ok(done));
    } catch (error) {
      return (made.outcome = effectFailed(made.kind, place, error));
    }
    const result = (yield Promise.resolve(done).then(
      (value: unknown) => ok(value),
      (error: unknown) => effectFailed(made.kind, place, error),
    )) as Result;
    // A run that stops at this wait does not reach this line, thus the effect keeps no outcome (RUN.OUTCOME).
    return (made.outcome = result);
  }

  *all(list: readonly (() => Steps)[], options: AllOptions = {}): Generator<Promise<unknown>, readonly Result[], unknown> {
    const results: Result[] = new Array<Result>(list.length);
    const limit = limitOf(options.concurrency, list.length);
    const failFast = options.failFast === true;
    // The address of this call, and a scope for each item (RUN.ADDRESS). The journal of a replay reads the address.
    const outer = (this.scope ??= { prefix: "", counts: undefined, alls: 0 });
    const address = `${outer.prefix}all${outer.alls}`;
    outer.alls += 1;
    const scopes: Scope[] = new Array<Scope>(list.length);
    const journal = journalOf(this.perform);
    let failed = false;
    interface Active {
      readonly index: number;
      readonly steps: Steps;
    }
    /** An item with a wait that settled, and the input of its next step. */
    interface Settled {
      readonly item: Active;
      readonly value?: unknown;
      readonly error?: unknown;
      readonly threw: boolean;
    }
    const active: Active[] = [];
    // The items whose wait settled, in the order of the host. Each wait gets one reaction, thus a slow wait keeps no
    // reaction for each turn of the loop (RUN.ALL-QUEUE).
    const queue: Settled[] = [];
    let wake: () => void = () => undefined;
    const arrive = (settled: Settled): void => {
      queue.push(settled);
      wake();
    };
    let next = 0;
    let before = 0;
    const settle = (index: number, result: Result): void => {
      results[index] = result;
      if (failFast && !result.ok) failed = true;
    };
    const advance = (index: number, steps: Steps, input: { readonly value?: unknown; readonly error?: unknown; readonly threw: boolean }): void => {
      let step: IteratorResult<Promise<unknown>, Result>;
      const before = this.scope;
      this.scope = scopes[index] as Scope;
      try {
        step = input.threw ? steps.throw(input.error) : steps.next(input.value);
      } catch (error) {
        settle(index, thrown(error, "a part"));
        return;
      } finally {
        this.scope = before;
      }
      if (step.done === true) {
        settle(index, step.value);
        return;
      }
      const item: Active = { index, steps };
      active.push(item);
      step.value.then(
        (value) => arrive({ item, value, threw: false }),
        (error: unknown) => arrive({ item, error, threw: true }),
      );
    };
    const start = (): void => {
      while (!failed && active.length < limit && next < list.length) {
        const index = next;
        next += 1;
        const scope: Scope = { prefix: `${address}.${index}/`, counts: undefined, alls: 0 };
        scopes[index] = scope;
        const begin = list[index] as () => Steps;
        let steps: Steps;
        const before = this.scope;
        this.scope = scope;
        try {
          steps = begin();
        } catch (error) {
          settle(index, thrown(error, "a part"));
          continue;
        } finally {
          this.scope = before;
        }
        advance(index, steps, { threw: false });
      }
    };
    const stopped = fail("#ABORT", "The part stopped: a part before it failed, and the parts run with failFast.");
    try {
      start();
      while (active.length > 0 && !failed) {
        // A replay settles the waits in the recorded order. Each other run takes the first wait that settles.
        const chosen = journal?.next?.(address, active.map((item) => item.index), before);
        const pick = chosen === undefined ? undefined : active.find((item) => item.index === chosen);
        const at = (): number => (pick === undefined ? (queue.length === 0 ? -1 : 0) : queue.findIndex((entry) => entry.item === pick));
        // Each item that goes on takes one wait of these steps, also when its own wait settled before. Thus an `all`
        // around these steps counts the same waits in a run and in its replay (RUN.REPLAY).
        yield new Promise<void>((resolve) => {
          wake = () => {
            if (at() >= 0) resolve();
          };
          wake();
        });
        const [settled] = queue.splice(at(), 1) as [Settled];
        journal?.settled?.(address, settled.item.index);
        before += 1;
        active.splice(active.indexOf(settled.item), 1);
        advance(settled.item.index, settled.item.steps, settled);
        start();
      }
    } finally {
      // The items that wait stop here: after a failure with `failFast`, and when the parent of these steps stops (RUN.UNWIND).
      for (const item of active) {
        const around: Scope | undefined = this.scope;
        this.scope = scopes[item.index] as Scope;
        unwind(item.steps, stopped);
        this.scope = around;
      }
    }
    if (failed) for (let index = 0; index < list.length; index += 1) results[index] ??= stopped;
    return results;
  }

  /**
   * This function gives the text of the root `self` for a trace. The text needs the JSON of the whole object, thus the
   * trace makes it one time for each object (TRACE.SELF).
   */
  private labelOf(self: Thing): string {
    if (typeof self !== "object" || self === null || isHostThing(self)) return selfLabel(self);
    const labels = (this.labels ??= new WeakMap());
    let label = labels.get(self);
    if (label === undefined) {
      label = selfLabel(self);
      labels.set(self, label);
    }
    return label;
  }

  enter(meta: Meta, ctx: Context): Building {
    const node: Building = {
      id: this.nextId,
      path: meta.path,
      doc: meta.doc,
      declared: meta.declared,
      answer: meta.answer,
      side: meta.side,
      names: Object.keys(ctx.names),
      scope: ctx.names,
      caps: ctx.caps,
      self: this.labelOf(ctx.self),
      enter: this.tick,
      exit: this.tick,
      result: fail("#NOEVAL", "The evaluation did not end."),
      children: [],
      effects: [],
    };
    this.nextId += 1;
    this.tick += 1;
    (this.current ?? (this.holder as Building)).children.push(node);
    return node;
  }

  exit(node: Building, result: Result): void {
    node.result = result;
    node.exit = this.tick;
    this.tick += 1;
  }
}

/**
 * This function resolves a compiled path through a runtime (PLAN.PATH). The runtime of the kernel uses the compiled
 * path. Each other runtime gets the steps through `resolve`, thus a runtime that wraps another runtime sees each path
 * (PLAN.PATH-ROUTE). The result and the list of reads are the same as for `rt.resolve(ctx, compiled.path)`
 * (PLAN.PATH-READS).
 *
 * @param rt - The runtime.
 * @param ctx - The context.
 * @param compiled - The compiled path, from `compilePath`.
 * @returns What the path reached, or an error.
 */
export function resolveCompiled(rt: Runtime, ctx: Context, compiled: CompiledPath): Resolution {
  return rt instanceof Session ? rt.resolvePath(ctx, compiled) : rt.resolve(ctx, compiled.path);
}

function holderNode(): Building {
  return {
    id: -1,
    path: [],
    doc: { type: "?", value: null },
    declared: false,
    answer: NO_ANSWER,
    side: "derive",
    names: [],
    scope: {},
    caps: [],
    self: "none",
    enter: 0,
    exit: 0,
    result: ok(null),
    children: [],
    effects: [],
  };
}

/**
 * This function gives the reason of a runner that waits where its parent cannot wait (RUN.WAIT). The plan, the
 * reference and `check` with the option `run` give the same reason.
 *
 * @param kindText - The text of the type of the runner document.
 * @returns The reason.
 */
export function waitedReason(kindText: string): string {
  return `${kindText} waits for effects, and its parent cannot wait. Give the parent a runner.`;
}

/**
 * This function gives the reason of an effect that a run does not give to the host: the parent of its runner cannot
 * wait (RUN.HELD). The plan and the reference give the same reason.
 *
 * @param kind - The kind of the effect.
 * @returns The reason.
 */
export function heldReason(kind: Cap): string {
  const text = typeof kind === "string" ? kind : kind.join(".");
  return `The parent of the runner cannot wait, thus the host does not get the effect ${text}.`;
}

/** The wait of an effect that a run does not give to the host. A drive without a wait stops at it (RUN.HELD). */
const HELD: Promise<unknown> = /* @__PURE__ */ Promise.resolve(undefined);

/** The limit of the turns of `unwind`. The code of a `finally` with an endless loop of waits then stops too. */
const UNWIND_TURNS = 100;

/**
 * This function stops steps at their wait. The `finally` code of each runner in the steps runs, from the inner runner
 * to the outer runner (RUN.UNWIND). A `finally` that waits gets no answer: it stops at its wait, and the runner around
 * it stops next. An exception of such code ends the steps too, and it does not change the result.
 */
function unwind(steps: Pick<Steps, "return">, result: Result): void {
  try {
    for (let turn = 0; turn < UNWIND_TURNS; turn += 1) {
      const step = steps.return(result);
      if (step.done === true) return;
      void step.value.catch(() => undefined);
    }
  } catch {
    // The finally code of a runner threw. The steps end with the abort.
  }
}

/** This function drives steps that cannot wait. A step that waits stops the steps, and gives `#CALC!`. */
function drive(steps: Steps, kindText: string): Result {
  const step = steps.next();
  if (step.done === true) return step.value;
  unread(step.value);
  const waited = fail("#CALC!", waitedReason(kindText));
  unwind(steps, waited);
  return waited;
}

const ABORTED = /* @__PURE__ */ Symbol("aborted");

/**
 * This function drives steps that can wait. The steps before the first wait happen at once, in the call. One listener
 * serves the run: it settles the current wait, and the run removes it at its end (RUN.LISTENER).
 */
async function driveWaiting(s: Session, given: Steps, signal: StopSignal | undefined): Promise<Result> {
  // The work of each step goes in the count of the run, and no count stays open while the run waits (WORK.CALLER).
  const step = (go: () => IteratorResult<Promise<unknown>, Result>): IteratorResult<Promise<unknown>, Result> => counting(s, s.machine, go);
  const steps = {
    next: (value?: unknown) => step(() => given.next(value)),
    throw: (error: unknown) => step(() => given.throw(error)),
    return: (result: Result) => step(() => given.return(result)),
  };
  const abort = (): Result => {
    const reason = fail("#ABORT", `The host stopped the run: ${describe(signal?.reason ?? "no reason")}`, { cause: signal?.reason });
    unwind(steps, reason);
    return reason;
  };
  if (signal?.aborted === true) return abort();
  let stop: (() => void) | undefined;
  const onAbort = (): void => stop?.();
  signal?.addEventListener("abort", onAbort, { once: true });
  /** This function gives a wait that also settles when the signal aborts. Only the current wait holds a reaction. */
  const orAbort = (wait: Promise<unknown>): Promise<unknown> =>
    new Promise((resolve, reject) => {
      stop = () => resolve(ABORTED);
      wait.then(resolve, reject);
      if (signal?.aborted === true) stop();
    });
  try {
    let step = steps.next();
    while (step.done !== true) {
      let value: unknown;
      try {
        value = await (signal === undefined ? step.value : orAbort(step.value));
      } catch (error) {
        step = steps.throw(error);
        continue;
      }
      if (value === ABORTED) return abort();
      step = steps.next(value);
    }
    return step.value;
  } finally {
    stop = undefined;
    signal?.removeEventListener?.("abort", onAbort);
  }
}

function isCompiledEvaluator(evaluator: Evaluator): evaluator is CompiledEvaluator {
  return typeof evaluator === "object" && evaluator !== null && typeof (evaluator as CompiledEvaluator).compile === "function";
}

function isCompiledRunner(runner: Runner): runner is CompiledRunner {
  return typeof runner === "object" && runner !== null && typeof (runner as CompiledRunner).compileRun === "function";
}

/** The options of a compilation. */
export interface PrepareOptions {
  /** The type of a bare root value. */
  readonly declaredType?: string;
  /** `true`: each evaluation records a trace. The default is `false`. */
  readonly trace?: boolean;
  /**
   * The verb that goes up the ladder at each document, for example `format`. Each part evaluates with the same verb.
   * The default is `eval` (VERB.PREPARE).
   */
  readonly verb?: string;
  /**
   * `false`: no part of the plan folds. The default is `true`. Then a closed pure part of a plan without a trace
   * evaluates one time, when the plan compiles. Its result is one frozen value for each evaluation (PLAN.FOLD).
   */
  readonly fold?: boolean;
  /**
   * The values that the host declares fixed for each evaluation of the plan (PLAN.FIXED, D60). The field `names` gives
   * a value for each fixed name. A path from a fixed name then resolves one time, when the plan compiles, and a pure
   * part that reads only fixed names folds. Only a deeply frozen value of plain data fixes its name.
   *
   * Each folded part compares the value of its names with one own-key test and `Object.is`. A different value gives
   * the code without the fold. A plan without folds ignores this option.
   */
  readonly fixed?: { readonly names?: Readonly<Record<string, unknown>> };
  /**
   * The boundaries of the document, from `boundariesOf` (PLAN.GUARD, D149). A value that is not a member of the type of
   * its boundary gives `#VALUE!` at that place. The default is none, and a plan then has no test.
   */
  readonly guards?: readonly Boundary[];
  /**
   * The compiler of regions, for example `jsRegions` (PLAN.REGION, D316). Formula documents that are next to each other
   * then go into one function of generated JavaScript. The default is none, and each document then keeps its closure.
   *
   * Give it only to a plan that evaluates many times, because each region costs a compilation of the host. A plan with a
   * trace has no regions. A host that refuses generated code gets the closures (PLAN.REGION-REFUSED).
   */
  readonly regions?: RegionCompiler;
}

/** A document that a region can hold. Only the compiler of regions reads it. */
export interface RegionNode {
  /** The count of the documents in the region of this node. */
  readonly size: number;
  /** The closure of the document. */
  readonly code: Code;
}

/**
 * A compiler of regions (PLAN.REGION). The kernel gives one, `jsRegions`, and a host does not write its own. The
 * plan calls it while it compiles.
 */
export interface RegionCompiler {
  /**
   * This function tells if a document can go in a region. It gives the function that makes the node of the document from
   * its closure, or `undefined` when the document keeps its closure.
   *
   * @param evaluator - The evaluator of the document.
   * @param input - The document with the closures of its parts.
   * @param parts - The node of each part, or `undefined` for a part that keeps its closure.
   */
  readonly join: (evaluator: Evaluator, input: CompileInput, parts: readonly (RegionNode | undefined)[]) => ((code: Code) => RegionNode) | undefined;
  /** This function gives the node of a part that folded to a value. */
  readonly constant: (value: unknown, code: Code) => RegionNode;
  /** This function gives the code of the region that starts at a node, or the closure of the node. */
  readonly code: (node: RegionNode, machine: Machine) => Code;
}

/** A compiled document. It evaluates many times, and it does the work of the ladder one time. */
export interface Plan {
  readonly machine: Machine;
  /** `true` when each evaluation records a trace. */
  readonly traced: boolean;
  /** The compiled root document. */
  readonly root: CompiledPart;
  /**
   * This function evaluates the document. It does not wait, and the host does no effect. A mock can answer each
   * effect at once (RUN.MOCK).
   *
   * @param context - The names and the capabilities at the root.
   * @param options - A list that gets the effects, the mock of the host and a list that gets the reads.
   * @returns The result.
   */
  evaluate(context?: Context, options?: EvalOptions): Result;
  /**
   * This function evaluates the document at many positions, for example in each row of a sheet column (PLAN.EACH). The
   * root `self` is the position, and each other root comes from one context. The results are the same as those of one
   * `evaluate` for each position with the context `{ ...context, self }`. The document does not compile again.
   *
   * @param positions - The value of the root `self` at each position.
   * @param context - The other roots of each position.
   * @param options - The options of `evaluate`. Each position adds to the same lists, and the same mock answers it.
   * @returns The result of each position, in the order of the positions.
   */
  evaluateEach(positions: readonly unknown[], context?: Context, options?: EvalOptions): readonly Result[];
  /**
   * This function runs the document: the host does each effect, and the run waits when the host waits.
   *
   * @param context - The names and the capabilities at the root.
   * @param options - The host code that does the effects, a signal to stop the run and a list that gets the reads.
   * @returns The result, when the run ends.
   */
  run(context?: Context, options?: PlanRunOptions): Promise<Result>;
}

/** The counts of one part of a watched plan. The code of the part calls it only in an evaluation or a run (TUNE.COUNT). */
export interface PartCounter {
  /** The function gets the context of the part at the start of each call. It must not throw. */
  enter(ctx: Context): void;
  /** The function gets the result of each call that ends without an exception. It must not throw. */
  leave(result: Result): void;
}

/**
 * This function gives the counter of a part, or `undefined` for a part that needs no counts. The compiler calls it one
 * time for each part, with the names that the part reads and does not bind. The names are `undefined` when the part
 * cannot fold (PLAN.FOLD).
 */
export type PartWatch = (place: readonly Key[], free: readonly string[] | undefined) => PartCounter | undefined;

interface Compiler {
  readonly machine: Machine;
  readonly traced: boolean;
  readonly maxDepth: number;
  /** The verb that goes up the ladder at each document. */
  readonly verb: string;
  /** The answer of a document that the ladder did not see, in a trace. */
  readonly noAnswer: Answer;
  /** `true` when closed pure parts fold (PLAN.FOLD). A plan with a trace does not fold. */
  readonly fold: boolean;
  /** The fixed names and their values, or `undefined` when the plan has none (PLAN.FIXED). */
  readonly fixed: Readonly<Record<string, unknown>> | undefined;
  /** The types of the boundaries by their place, or `undefined` when the plan has no guard (PLAN.GUARD). */
  readonly guards: ReadonlyMap<string, ValueType> | undefined;
  /** The compiler of regions, or `undefined` for closures only (PLAN.REGION). */
  readonly regions: RegionCompiler | undefined;
  /** The watch of the parts, or `undefined` when the plan counts nothing (TUNE.COUNT). */
  readonly watch: PartWatch | undefined;
  /** The runtime of the folds of this compilation. The first fold makes it. */
  probe?: Probe;
  /** `true` when a document of this compilation can use its runtime after the end of the evaluation (WORK.KEEPS). */
  keeps?: boolean;
  /**
   * Each object with parts that this compilation read, with its shared code when it has one (PLAN.SHARED-PART). The
   * value `null` marks an object without shared code.
   */
  readonly seen: Map<object, SharedPart | null>;
  /** The count of the objects with parts that compiled again (PLAN.SHARED-WORK). */
  again: number;
  /** The most objects with parts that can compile again (PLAN.SHARED-WORK). */
  readonly maxAgain: number;
  /** The count of the open second compilations. Inside one, the compiler watches each place and each region (PLAN.SHARED-PART). */
  watching: number;
  /** The deepest document of the subtree that compiles at this time. */
  deepest: number;
  /** `true` when a document of the subtree that compiles at this time read its place, or has an error with a place. */
  placed: boolean;
  /** `true` when a document of this compilation can add work or apply a closure (WORK.QUIET). */
  counts?: boolean;
}

/** The code of an object that a document holds at more than one place (PLAN.SHARED-PART). */
interface SharedPart {
  /** The declared type of the object. Another declared type reads the object as another document. */
  readonly declared: string | undefined;
  readonly compiled: Compiled;
  /** The count of the levels of documents under the object. */
  readonly height: number;
}

/**
 * This function gives a compiled part with its counter. The probe of a fold is not an evaluation, thus it adds nothing.
 * A plan without a watch gets the part as it is.
 */
function watched(c: Compiler, own: Compiled, place: readonly Key[]): Compiled {
  const counter = c.watch?.(place, own.free);
  if (counter === undefined) return own;
  const { code, run } = own;
  const counted: Code = (ctx, rt) => {
    if (rt instanceof Probe) return code(ctx, rt);
    counter.enter(ctx);
    const result = code(ctx, rt);
    counter.leave(result);
    return result;
  };
  if (run === undefined) return { ...own, code: counted };
  const steps: RunCode = function* (ctx, rt) {
    counter.enter(ctx);
    const result = yield* run(ctx, rt);
    counter.leave(result);
    return result;
  };
  return { ...own, code: counted, run: steps };
}

function failing(c: Compiler, meta: Meta, place: readonly Key[], code: ErrorCode, reason: string): Compiled {
  return failingWith(c, meta, fail(code, reason, { place }));
}

/** This function gives the code of a document that fails with one result at each evaluation. */
function failingWith(c: Compiler, meta: Meta, result: Result): Compiled {
  c.placed = true;
  const plain: Code = () => result;
  return finish(c, meta, plain, undefined);
}

/**
 * This function gives the code of a document whose compilation throws outside a compiler of the machine. An example is
 * an overflow of the stack of the host. The document fails at its place, and it has a node in a trace
 * (PLAN.FAIL-PART).
 */
function broken(c: Compiler, item: unknown, place: readonly Key[], declared: string | undefined, error: unknown): Compiled {
  let meta = NO_META;
  if (c.traced) {
    meta = { path: place.map(String), doc: { type: declared ?? "?", value: item as Json }, declared: true, answer: c.noAnswer, side: "derive" };
    try {
      if (isEnvelope(item)) meta = { ...meta, doc: item, declared: false };
    } catch {
      // A read of the document can throw again. The node then holds the value without its type.
    }
  }
  return failingWith(c, meta, placed(thrown(error, "the compilation"), place));
}

/**
 * This function gives the code of a document in a trace. Each node records the context that its grant permits
 * (CAP.NARROW-CODE), as the code of the document gets it.
 */
function finish(c: Compiler, meta: Meta, code: Code, steps: RunCode | undefined): Compiled {
  if (!c.traced) return { code, run: steps };
  const run = steps ?? runOf(code);
  const tracedCode: Code = (given, rt) => {
    const ctx = granted(given);
    const s = rt as Session;
    const node = s.enter(meta, ctx);
    const before = s.current;
    s.current = node;
    let result: Result;
    try {
      result = code(ctx, rt);
    } finally {
      s.current = before;
    }
    s.exit(node, result);
    return result;
  };
  const tracedRun: RunCode = function* (given, rt) {
    const ctx = granted(given);
    const s = rt as Session;
    const node = s.enter(meta, ctx);
    const steps = run(ctx, rt);
    let input: unknown;
    let threw = false;
    // `true` while the steps of the document wait. A parent that stops these steps then ends them here (RUN.UNWIND).
    let waits = false;
    try {
      for (;;) {
        const before = s.current;
        s.current = node;
        let step: IteratorResult<Promise<unknown>, Result>;
        try {
          step = threw ? steps.throw(input) : steps.next(input);
        } finally {
          s.current = before;
        }
        if (step.done === true) {
          s.exit(node, step.value);
          return step.value;
        }
        waits = true;
        try {
          input = yield step.value;
          threw = false;
        } catch (error) {
          input = error;
          threw = true;
        }
        waits = false;
      }
    } finally {
      if (waits) {
        const before = s.current;
        s.current = node;
        unwind(steps, UNWOUND);
        s.current = before;
      }
    }
  };
  return { code: tracedCode, run: tracedRun };
}

/** The result that a traced document gives its steps when its parent stops it. No reader sees it. */
const UNWOUND: Result = /* @__PURE__ */ fail("#ABORT", "The parent stopped the document.");

/** The meta of a node of a compilation without a trace. Only a trace reads the meta of a node. */
const NO_META: Meta = /* @__PURE__ */ Object.freeze({ path: [], doc: { type: "?", value: null }, declared: false, answer: NO_ANSWER, side: "derive" });

/**
 * This function compiles an object again, at one more place. An object that the document holds at more than one place
 * compiles two times at most, when its code does not depend on its place. The second compilation finds this. Thus an
 * object at one place costs only its entry in the map (PLAN.SHARED-PART). Each other compilation again adds to one
 * count (PLAN.SHARED-WORK). The first compilation does not call the function, thus the stack gets no frame for it.
 *
 * @throws {Failure} The error `#WORK!`, when the count is over the limit of the machine.
 */
function compileAgain(c: Compiler, value: object, shared: SharedPart | null, place: readonly Key[], declared: string | undefined, depth: number, address: boolean): Compiled {
  if (shared !== null && shared.declared === declared && depth + shared.height <= c.maxDepth) {
    c.deepest = Math.max(c.deepest, depth + shared.height);
    return shared.compiled;
  }
  c.again += 1;
  if (c.again > c.maxAgain) throw new Failure(workFailure(c.maxAgain));
  // A trace, a guard, an address and a counter have the place of the document in them.
  if (!c.fold || c.guards !== undefined || address || c.watch !== undefined) return compileNode(c, value, place, declared, depth, address);
  const { deepest, placed: before } = c;
  c.deepest = depth;
  c.placed = false;
  c.watching += 1;
  // The compilation goes on after an exception in a part (PLAN.FAIL-PART), thus the state comes back in each case.
  try {
    const compiled = compileNode(c, value, place, declared, depth, address, true);
    if (!c.placed && compiled.fixed === true) c.seen.set(value, { declared, compiled, height: c.deepest - depth });
    return compiled;
  } finally {
    c.watching -= 1;
    c.deepest = Math.max(c.deepest, deepest);
    c.placed ||= before;
  }
}

function compileNode(c: Compiler, value: unknown, place: readonly Key[], declared: string | undefined, depth: number, address = false, again = false): Compiled {
  if (depth > c.deepest) c.deepest = depth;
  const world = c.machine.world;
  const read = partsOf(world, value, declared);
  if (!read.ok) {
    const meta: Meta = c.traced ? { path: place.map(String), doc: { type: "?", value: value as Json }, declared: true, answer: c.noAnswer, side: "derive" } : NO_META;
    return failing(c, meta, place, read.code, read.reason);
  }
  const { doc, kind, split } = read;
  const envelope = read.declared ? undefined : doc;
  const meta0: Meta = c.traced ? { path: place.map(String), doc, declared: read.declared, answer: c.noAnswer, side: "derive" } : NO_META;
  if (depth > c.maxDepth) return failing(c, meta0, place, "#DEPTH!", `The nesting is deeper than ${c.maxDepth} documents.`);

  let meta = meta0;
  let name: string | undefined;
  let unknown: boolean;
  let quick: ReturnType<typeof answerOf>;
  if (c.traced) {
    const answer = ask(world, envelope ?? {}, c.verb, declared === undefined ? {} : { declaredType: declared });
    meta = { ...meta0, answer, side: kind?.side ?? "derive" };
    name = answer.evaluator;
    unknown = answer.error === "unknown-kind";
  } else {
    // A document has a type here, thus a kind that the read did not find is a kind that the world does not have.
    quick = answerOf(world, envelope?.own, kind ?? null, c.verb);
    name = quick?.name;
    unknown = quick === undefined && kind === undefined;
  }
  const kindText = typeName(doc.type);
  if (unknown) return failing(c, meta, place, "#KIND?", `The world has no kind ${kindText}.`);
  const runners = c.machine.runners ?? {};
  const runner = name !== undefined && Object.hasOwn(runners, name) ? runners[name] : undefined;
  const evaluator = name !== undefined && Object.hasOwn(c.machine.evaluators, name) ? c.machine.evaluators[name] : undefined;
  if (name === undefined || (runner === undefined && evaluator === undefined)) {
    return failing(c, meta, place, "#NOEVAL", `No rung gives an evaluator for ${kindText}.`);
  }

  if (!split.ok) return failing(c, meta, place, "#VALUE!", split.reason);
  // The free names of each part, for the fold of this document (PLAN.FOLD). A plan without folds does not collect them.
  const frees: (readonly string[] | undefined)[] | undefined = c.fold ? [] : undefined;
  if (split.parts.length > 0 && !again && typeof value === "object" && value !== null) c.seen.set(value, null);
  // The compiled parts, for the regions of this document (PLAN.REGION). A plan without regions does not collect them.
  const owns: Compiled[] | undefined = c.regions === undefined ? undefined : [];
  let parts: CompiledPart[] = split.parts.map((slot) => {
    const item = slot.item;
    // The capability rules of the contract narrow the context of the part, thus no evaluator can forget them.
    const at = slot.path.length === 0 ? place : place.concat(slot.path);
    const shared = typeof item === "object" && item !== null ? c.seen.get(item) : undefined;
    let own: Compiled;
    try {
      own = shared === undefined ? compileNode(c, item, at, slot.of, depth + 1, slot.address === true) : compileAgain(c, item as object, shared, at, slot.of, depth + 1, slot.address === true);
    } catch (error) {
      // Past its limit of work, the compilation stops, and the plan fails (PLAN.SHARED-WORK).
      if (c.again > c.maxAgain) throw error;
      own = broken(c, item, at, slot.of, error);
    }
    own = watched(c, own, at);
    frees?.push(own.free);
    const rules = rulesFor(kind?.caps, slot.path);
    // The gate of a part is code of its own, thus a region starts under it.
    const compiled = rules.length === 0 ? own : gated(rules, regioned(c, own));
    owns?.push(compiled);
    // The binding name is in the header of an envelope. Most parts have no name, thus the cheap test comes first.
    const header = typeof (item as { readonly name?: unknown } | null)?.name === "string" && isEnvelope(item) ? (item as { readonly name: string }).name : undefined;
    const run = compiled.run ?? runOf(compiled.code);
    return header === undefined
      ? { key: slot.key, path: slot.path, code: compiled.code, run }
      : { key: slot.key, path: slot.path, name: header, code: compiled.code, run };
  });
  const typePath = read.typePath ?? [];
  const inputOf = (parts: readonly CompiledPart[]): CompileInput => ({
    kind: kindText,
    typePath,
    doc,
    value: split.parts.length === 0 ? doc.value : split.fill(parts),
    data: split.data,
    parts,
    place,
    machine: c.machine,
    fill: fillOf(split, doc),
    ...(address ? { address: true } : {}),
  });
  let input = inputOf(parts);
  const guard = guardOf(c, place);
  const joined = owns === undefined || runner !== undefined || guard !== undefined ? undefined : c.regions?.join(evaluator as Evaluator, input, owns.map((own) => own.node));
  // A document outside a region calls the region of each part (PLAN.REGION).
  if (joined === undefined && owns?.some((own) => own.node !== undefined) === true) {
    parts = parts.map((part, index) => {
      const own = owns[index] as Compiled;
      const compiled = regioned(c, own);
      return compiled === own ? part : { ...part, code: compiled.code, run: runOf(compiled.code) };
    });
    input = inputOf(parts);
  }
  // A region uses its place only for an error, and `watchFailure` tells the probe about each error.
  if (c.watching > 0) watchPlace(c, input);
  // A compiler that throws fails its own document when that document evaluates, with its place (PLAN.FAIL-LATE).
  if (runner !== undefined) {
    c.keeps = true;
    c.counts = true;
    let inner: RunCode;
    try {
      inner = isCompiledRunner(runner) ? runner.compileRun(input) : interpretRun(runner, input, split.fill, kind?.caps);
    } catch (error) {
      return failingWith(c, meta, placed(thrown(error, `the runner ${name}`), place));
    }
    const run = placedRun(guard === undefined ? inner : guardRun(inner, guard, c.machine.domains), place, name);
    return finish(c, meta, runnerCode(run, place, kindText), run);
  }

  if (!isCompiledEvaluator(evaluator as Evaluator) || (evaluator as CompiledEvaluator).keeps === true) c.keeps = true;
  if ((evaluator as Partial<QuietEvaluator>).quiet !== true) c.counts = true;
  let inner: Code;
  try {
    inner = isCompiledEvaluator(evaluator as Evaluator) ? (evaluator as CompiledEvaluator).compile(input) : interpret(evaluator as EvalFn, input, split.fill);
  } catch (error) {
    return failingWith(c, meta, placed(thrown(error, `the evaluator ${name}`), place));
  }
  // Code that cannot fail needs no place and no catch, and it does not read the context of its grant (PLAN.TOTAL).
  const done = finish(c, meta, guard !== undefined ? placedCode(guardCode(inner, guard, c.machine.domains), place, name) : TOTAL.has(inner) ? inner : placedCode(inner, place, name), undefined);
  // A document that folds becomes a constant of the region around it, thus only the other returns have the node.
  const node = joined?.(done.code);
  if (frees === undefined || kind === undefined || !pureCode(c, envelope, kind, typePath, name, quick)) return withNode(done, node);
  const free = freeOf(doc, kind, split.parts, frees);
  if (free === undefined) return withNode(done, node);
  if (free.length === 0) return folded(c, done, undefined);
  // A part that reads only fixed names folds, and its code compares the values of these names (PLAN.FIXED).
  const fixed = c.fixed;
  if (fixed !== undefined && free.every((each) => Object.hasOwn(fixed, each))) return folded(c, done, free);
  return withNode({ code: done.code, run: done.run, free }, node);
}

/*
 * The fold of a closed pure part (PLAN.FOLD, D43). A part folds when it evaluates one time at compile time, and its
 * code then gives that one result. These conditions make the result the same as at each evaluation:
 *
 * - The code of the part and of each part in it is pure, and the kind declares no effect and no run side.
 * - The part reads no name that it does not bind (STATIC.REFS). A reference is the only document that reads a name.
 * - The evaluation at compile time gets an empty context and a probe runtime. The probe resolves only the names that
 *   the part binds. It refuses each other read, each effect and each closure that keeps its context.
 *
 * A refusal, an exception, the error #DEPTH! and a result that is not plain data cancel the fold.
 */

/** The free names of a closed part. */
const CLOSED: readonly string[] = /* @__PURE__ */ Object.freeze([]);

/**
 * This function tells if the code of a document is pure, by the facts of D24 (FACTS.PURE). It reads the facts as
 * `factsOf` reads them. A kind with a run side, with declared effects or with volatile code is not pure here.
 */
function pureCode(c: Compiler, envelope: Envelope | undefined, kind: Kind, typePath: readonly Key[], name: string, quick: ReturnType<typeof answerOf>): boolean {
  if (kind.side === "run" || (kind.effects !== undefined && kind.effects.length > 0)) return false;
  let answer: KindFacts | undefined;
  try {
    answer = c.machine.facts?.(typePath, name);
  } catch {
    return false;
  }
  // The effects of the answer of the hook make the code not pure, also for an own entry (D118).
  if (answer?.effects !== undefined && answer.effects.length > 0) return false;
  // The contract of the kind describes the code of its own name, or an own entry that names the same code (D24).
  const described = c.verb === "eval" && (envelope === undefined || quick?.rung !== "own" || name === answerOf(c.machine.world, undefined, kind, c.verb)?.name);
  const pure = described ? (answer?.pure ?? kind.pure) : answer?.pure;
  const volatile = described ? (answer?.volatile ?? kind.volatile) : answer?.volatile;
  return pure === true && volatile !== true;
}

/** The count of free names that `freeOf` finds with a scan. A longer list keeps a set (STATIC.LINEAR). */
const SCAN_LIMIT = 8;

/**
 * This function gives the names that a document reads and does not bind, or `undefined` when the document can read
 * other roots. A reference reads the name of its path. Each other document reads the free names of its parts, less
 * the names that its scope rules give each part (STATIC.REFS).
 */
function freeOf(doc: Envelope, kind: Kind, slots: readonly PartSlot[], frees: readonly (readonly string[] | undefined)[]): readonly string[] | undefined {
  if (isRef(doc)) {
    const path = doc.value;
    if (path.length < 2 || path[0] !== "names" || !path.every((step, index) => index === 0 || isKey(step))) return undefined;
    return [String(path[1])];
  }
  // The layer reads the scope rules one time (STATIC.LINEAR). A short list finds a name with a scan, with no set to
  // make. A longer list keeps a set, thus the time stays linear in the count of the names.
  let layer: ScopeLayer | undefined | null = null;
  let out: string[] | undefined;
  let listed: Set<string> | undefined;
  for (let index = 0; index < frees.length; index += 1) {
    const free = frees[index];
    if (free === undefined) return undefined;
    if (free.length === 0) continue;
    if (layer === null) layer = ScopeLayer.of(kind.scope, doc.value, slots);
    for (const name of free) {
      if (layer?.sees(index, name) === true) continue;
      if (out === undefined) {
        out = [name];
        continue;
      }
      if (listed === undefined) {
        if (out.length < SCAN_LIMIT) {
          if (!out.includes(name)) out.push(name);
          continue;
        }
        listed = new Set(out);
      }
      if (listed.has(name)) continue;
      listed.add(name);
      out.push(name);
    }
  }
  return out ?? CLOSED;
}

/** This class is the runtime of a fold. It reads only the names that the folded part binds, and it causes no effect. */
class Probe implements Runtime {
  readonly machine: Machine;
  readonly running = false;
  /** `true` after the part asked for something that a fold cannot give. */
  refused = false;
  /** A node in a fold costs work, thus a tree stops the fold before it evaluates an equation (WORK.PREPARE). */
  readonly nested = true;
  /** The count of the names that the part read. */
  reads = 0;
  /** `true` after a document in the part gave an error. The value of the part can then hold the place of the error. */
  failed = false;
  /**
   * The context of the folded part. Its roots `self`, `event` and `names` are traps: a direct read of a field
   * refuses the fold, as a resolution of these roots does. A copy of the record of the names reads no field.
   */
  readonly root: Context;

  constructor(machine: Machine) {
    this.machine = machine;
    const refuse = (): void => {
      this.refused = true;
    };
    const root: Granted = {
      self: trap(refuse, false),
      event: trap(refuse, false),
      names: trap(refuse, true) as Readonly<Record<string, unknown>>,
      world: worldThing(machine.world),
      caps: NO_CAPS,
      [GRANT]: NO_CAPS,
    };
    this.root = root;
  }

  /** The context of a part that folds with fixed names: the context of the probe, with the fixed names (PLAN.FIXED). */
  private withFixed: Context | undefined;

  /**
   * This function gives the context of a part that folds with fixed names. Its root `names` holds only the fixed
   * names, thus the probe resolves each fixed name and refuses each other name.
   *
   * @param fixed - The fixed names and their values.
   * @returns The context.
   */
  fixedRoot(fixed: Readonly<Record<string, unknown>>): Context {
    return (this.withFixed ??= { ...this.root, names: fixed });
  }

  /** The fixed names of the part in the fold, or `undefined` for a part without fixed names. */
  fixed: Readonly<Record<string, unknown>> | undefined;

  /** This function tells if a path reads a name that the folded part binds, and not a fixed name. */
  private binds(ctx: Context, path: readonly unknown[]): boolean {
    const name = path[1];
    if (path[0] !== "names" || !isKey(name)) return false;
    const key = String(name);
    return Object.hasOwn(ctx.names, key) && (this.fixed === undefined || !Object.hasOwn(this.fixed, key));
  }

  resolve(ctx: Context, path: readonly unknown[]): Resolution {
    const name = path[1];
    if (path[0] === "names" && isKey(name) && Object.hasOwn(ctx.names, String(name))) {
      this.reads += 1;
      const followed: Followed[] = [];
      const found = resolveFollowing(this.machine, ctx, path, followed, true);
      // A reference in the data resolves in the context of its reader, thus it can read a free name (DEREF.READER). A
      // reference to a name that the part binds reads no context (READS.BOUND-REF). The code of a fold with fixed
      // names compares only the names of its static reads, thus a reference to a fixed name refuses the fold.
      for (let index = 0; index < followed.length; index += 1) {
        if (!this.binds(ctx, (followed[index] as Followed).path)) this.refused = true;
      }
      return found;
    }
    this.refused = true;
    return { ok: false, code: "#REF!", reason: "A folded part reads only the names that it binds.", hops: [] };
  }

  effect(): Result {
    this.refused = true;
    return fail("#CAP!", "A folded part causes no effect.");
  }

  *runEffect(): Steps {
    return this.effect();
  }

  *all(): Generator<Promise<unknown>, readonly Result[], unknown> {
    this.refused = true;
    return [];
  }

  keepsContext(): void {
    this.refused = true;
  }

  /** This function stops the fold at the first point of work, thus `prepare` does no such work (WORK.PREPARE). */
  spend(): void {
    this.refused = true;
    throw new Failure(workFailure(0));
  }
}

/**
 * This function makes a trap for a root of the context of a fold. Each read of a field calls `refuse`. A trap of the
 * names gives no keys, thus a copy of the names reads no field.
 */
function trap(refuse: () => void, copies: boolean): object {
  const no = (): undefined => {
    refuse();
    return undefined;
  };
  return new Proxy(
    {},
    {
      get: no,
      getOwnPropertyDescriptor: no,
      has: () => (refuse(), false),
      ownKeys: () => {
        if (!copies) refuse();
        return [];
      },
      getPrototypeOf: () => (refuse(), null),
      set: () => (refuse(), false),
      defineProperty: () => (refuse(), false),
      deleteProperty: () => (refuse(), false),
    },
  );
}

/**
 * This function folds the code of a closed pure part. The part evaluates one time with the probe. Its result becomes
 * one deeply frozen copy, and the code gives that copy at each evaluation (PLAN.SHARED). A fold that the probe cancels
 * gives the code without free names, thus no parent tries the fold again.
 */
function folded(c: Compiler, done: Compiled, fixed: readonly string[] | undefined): Compiled {
  const probe = (c.probe ??= new Probe(c.machine));
  probe.refused = false;
  probe.reads = 0;
  probe.fixed = fixed === undefined ? undefined : c.fixed;
  probe.failed = false;
  let constant: Result | undefined;
  let clean = false;
  const before = overflowCount();
  try {
    const root = fixed === undefined ? probe.root : probe.fixedRoot(c.fixed as Readonly<Record<string, unknown>>);
    const result = done.code(root, probe);
    // A part that caught a stack overflow gives a value of the depth of the stack, thus it does not fold (D208).
    const whole = overflowCount() === before;
    clean = result.ok && whole;
    if (!probe.refused && whole && (result.ok || result.error.code !== "#DEPTH!")) constant = sharedCopy(result) as Result | undefined;
  } catch {
    constant = undefined;
  }
  // The part is pure and closed, thus each evaluation takes the way of this one. Without an error, no place can show.
  const steady = fixed === undefined && !probe.refused && !probe.failed && clean;
  // A cancelled fold keeps the closure, thus the document stays outside each region.
  if (constant === undefined) return steady ? { code: done.code, run: done.run, fixed: true } : { code: done.code, run: done.run };
  const value = constant;
  if (!value.ok) c.placed = true;
  const original = done.code;
  if (fixed !== undefined) return { code: fixedCode(fixed, c.fixed as Readonly<Record<string, unknown>>, value, original), run: undefined, free: fixed };
  if (probe.reads === 0) {
    const code: Code = () => value;
    return withNode({ code, run: undefined, free: CLOSED, fixed: steady }, value.ok ? c.regions?.constant(value.value, code) : undefined);
  }
  // The part reads its own names. A list of reads gets each read, thus the code evaluates again (READS.RECORD).
  return { code: (ctx, rt) => (rt instanceof Session && !rt.traced && !rt.recording ? value : original(ctx, rt)), run: undefined, free: CLOSED, fixed: steady };
}

/**
 * This function gives the code of a part that folded with fixed names (PLAN.FIXED, D60). The code gives the folded
 * value when the context has the fixed value of each name, by an own-key test and `Object.is`. A fixed value is
 * deeply frozen, thus the same object gives the same result. Each other context, a list of reads and another runtime
 * get the code without the fold. The probe of a parent fold gets the folded value, and it counts a read.
 */
function fixedCode(names: readonly string[], fixed: Readonly<Record<string, unknown>>, value: Result, original: Code): Code {
  if (names.length === 1) {
    const name = names[0] as string;
    const want = fixed[name];
    return (ctx, rt) => {
      const given = ctx.names;
      return Object.hasOwn(given, name) && Object.is(given[name], want) && folds(rt) ? value : original(ctx, rt);
    };
  }
  const wants = names.map((name) => fixed[name]);
  return (ctx, rt) => {
    const given = ctx.names;
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index] as string;
      if (!Object.hasOwn(given, name) || !Object.is(given[name], wants[index])) return original(ctx, rt);
    }
    return folds(rt) ? value : original(ctx, rt);
  };
}

/**
 * This function tells if the code of a part with fixed names can give its folded value in a runtime. The probe of a
 * fold counts the read of the part, as the code without the fold reads the names.
 */
function folds(rt: Runtime): boolean {
  if (rt instanceof Session) return !rt.recording;
  if (!(rt instanceof Probe)) return false;
  rt.reads += 1;
  return true;
}

/**
 * This function gives the fixed names of the options of `prepare` (PLAN.FIXED). A name fixes only when its value is
 * deeply frozen plain data. Then no change in place can make the folded value stale.
 *
 * @returns A record without a prototype, or `undefined` when no name fixes.
 */
function fixedNamesOf(given: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, unknown>> | undefined {
  if (given === undefined) return undefined;
  let out: Record<string, unknown> | undefined;
  for (const name of Object.keys(given)) {
    const value = given[name];
    if (!frozenPlain(value)) continue;
    out ??= Object.create(null) as Record<string, unknown>;
    Object.defineProperty(out, name, { value, enumerable: true });
  }
  return out;
}

/**
 * This function tells if a value is plain data, as `sharedCopy` reads it, and if each of its objects is frozen. The walk
 * keeps its own stack, thus a value of any depth gets an answer (PLAN.DEEP).
 */
export function frozenPlain(value: unknown): boolean {
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  try {
    while (stack.length > 0) {
      const here = stack.pop();
      if (typeof here === "function") return false;
      if (typeof here !== "object" || here === null || SHARED.has(here) || seen.has(here)) continue;
      if (!Object.isFrozen(here)) return false;
      seen.add(here);
      const proto: unknown = Object.getPrototypeOf(here);
      if (Array.isArray(here) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return false;
      for (const key of Reflect.ownKeys(here)) {
        const field = Object.getOwnPropertyDescriptor(here, key);
        if (typeof key !== "string" || field === undefined || !("value" in field)) return false;
        stack.push(field.value);
      }
    }
    return true;
  } catch {
    // A trap of a proxy can throw.
    return false;
  }
}

/** The objects that a fold made. Each one is deeply frozen, thus a later fold uses it again and does not copy it. */
const SHARED: WeakSet<object> = /* @__PURE__ */ new WeakSet();

/** The mark of a value that is not plain data. */
const NOT_PLAIN: unique symbol = /* @__PURE__ */ Symbol("not plain");

/**
 * This function gives a deeply frozen copy of plain data, or `undefined` for other values. Plain data is a primitive or
 * an array without holes and extra keys. It is also a record of enumerable data fields with the prototype of an object
 * or no prototype. The copy keeps cycles and shared objects. The objects of the host do not change. The tier `fixed`
 * of `agree` uses it. The package does not export it.
 *
 * The walk keeps its own stack, thus a value of any depth gets its copy (PLAN.DEEP). Each object of the copy is in
 * `SHARED`, thus a later copy of a part of it is that part, and no work.
 *
 * @param value - The value.
 * @returns The frozen copy, or `undefined`.
 */
export function sharedCopy(value: unknown): unknown {
  try {
    const out = copyPlain(value, new Map());
    return out === NOT_PLAIN ? undefined : out;
  } catch {
    // A trap of a proxy can throw.
    return undefined;
  }
}

/** The mark of an object that the walk of `copyPlain` opens: it is not shared, and the walk did not see it. */
const OPEN: unique symbol = /* @__PURE__ */ Symbol("open");

/** An object in the walk of `copyPlain`: the source, its copy, and the index of the key that the walk copies. */
interface CopyFrame {
  readonly source: object;
  readonly out: Record<string, unknown> | unknown[];
  /** The keys of a record. A list has `undefined`, and the walk reads its indexes. */
  readonly keys: readonly (string | symbol)[] | undefined;
  readonly size: number;
  at: number;
}

/**
 * This function copies one value for `sharedCopy`. The map holds the copy of each object that the copy saw. The walk
 * reads the fields in the order of a recursive walk, and it freezes each copy after the copies of its fields.
 */
function copyPlain(value: unknown, memo: Map<object, unknown>): unknown {
  const first = copyLeaf(value, memo);
  if (first !== OPEN) return first;
  const root = openCopy(value as object, memo);
  if (root === undefined) return NOT_PLAIN;
  const stack: CopyFrame[] = [root];
  for (;;) {
    const top = stack[stack.length - 1] as CopyFrame;
    if (top.at === top.size) {
      Object.freeze(top.out);
      SHARED.add(top.out);
      stack.pop();
      const parent = stack[stack.length - 1];
      if (parent === undefined) return top.out;
      putCopy(parent, top.out);
      continue;
    }
    const key = top.keys === undefined ? top.at : (top.keys[top.at] as string | symbol);
    if (typeof key === "symbol") return NOT_PLAIN;
    const field = Object.getOwnPropertyDescriptor(top.source, key);
    if (field === undefined || !("value" in field) || field.enumerable !== true) return NOT_PLAIN;
    const item = copyLeaf(field.value, memo);
    if (item === NOT_PLAIN) return NOT_PLAIN;
    if (item !== OPEN) {
      putCopy(top, item);
      continue;
    }
    const child = openCopy(field.value as object, memo);
    if (child === undefined) return NOT_PLAIN;
    stack.push(child);
  }
}

/** This function gives the copy of a value without a walk, `NOT_PLAIN` for a function, or `OPEN` for a new object. */
function copyLeaf(value: unknown, memo: Map<object, unknown>): unknown {
  if (typeof value === "function") return NOT_PLAIN;
  if (typeof value !== "object" || value === null || SHARED.has(value)) return value;
  return memo.get(value) ?? OPEN;
}

/** This function starts the copy of an object, or it gives `undefined` when the object is not plain data. */
function openCopy(value: object, memo: Map<object, unknown>): CopyFrame | undefined {
  const proto: unknown = Object.getPrototypeOf(value);
  const keys = Reflect.ownKeys(value);
  if (Array.isArray(value)) {
    if (proto !== Array.prototype || keys.length !== value.length + 1) return undefined;
    const list: unknown[] = [];
    memo.set(value, list);
    return { source: value, out: list, keys: undefined, size: value.length, at: 0 };
  }
  if (proto !== Object.prototype && proto !== null) return undefined;
  const record: Record<string, unknown> = proto === null ? (Object.create(null) as Record<string, unknown>) : {};
  memo.set(value, record);
  return { source: value, out: record, keys, size: keys.length, at: 0 };
}

/** This function puts the copy of the field at the index `at` of a frame into the copy of the frame, and steps on. */
function putCopy(frame: CopyFrame, item: unknown): void {
  if (frame.keys === undefined) (frame.out as unknown[]).push(item);
  else {
    const key = frame.keys[frame.at] as string;
    // The key __proto__ is a field of the data, thus it does not set the prototype of the copy.
    if (key === "__proto__") Object.defineProperty(frame.out, key, { value: item, enumerable: true, writable: true, configurable: true });
    else (frame.out as Record<string, unknown>)[key] = item;
  }
  frame.at += 1;
}

/*
 * The helpers below make the closures that a plan keeps. Each one has its own small scope. A closure that a
 * compilation made in its own scope keeps each variable of that scope that any closure there reads, for example
 * the split of the value. Thus a plan with these helpers keeps only its code.
 */

/**
 * The compiled code that cannot fail (PLAN.TOTAL). Such code gives a value and throws nothing. It does not read its
 * context or its runtime. Only the kits of the kernel mark code, thus the code of a host always gets its grant.
 */
const TOTAL: WeakSet<Code> = /* @__PURE__ */ new WeakSet();

/**
 * This function marks compiled code that cannot fail (PLAN.TOTAL). Then `compileNode` does not wrap the code in
 * `placedCode`, thus a literal costs one call. The kits of the kernel use it. The package does not export it.
 *
 * @param code - The code. It gives a value and throws nothing. It does not read its context or its runtime.
 * @returns The same code.
 */
export function totalCode(code: Code): Code {
  TOTAL.add(code);
  return code;
}

/**
 * This function gives the code of a document: the code of its evaluator, with the place of each error and of each
 * exception. The code gets the context that its grant permits, thus a compiled parent cannot widen it (CAP.NARROW-CODE).
 *
 * Each document of a plan calls `placedCall`. The first optimizing compiler of V8 puts a function into its caller only
 * below 100 bytes of bytecode. Thus `placedCall` has only the path of a value, and one call for all other paths.
 * `bench/inline.test.ts` holds the size.
 */
function placedCode(inner: Code, place: readonly Key[], name: string): Code {
  const placedCall: Code = (ctx, rt) => {
    let result: Result | undefined;
    let caught: unknown;
    try {
      result = inner(granted(ctx), rt);
      if (result.ok) return result;
    } catch (error) {
      result = undefined;
      caught = error;
    }
    return failedCall(result, caught, rt, place, name);
  };
  return placedCall;
}

/**
 * This function is the path of `placedCode` for all that is not a value: an error, or an exception when `result` is
 * `undefined`. A bad result of a host, for example a failure with no error, is an exception too.
 */
function failedCall(result: Result | undefined, caught: unknown, rt: Runtime, place: readonly Key[], name: string): Result {
  if (result === undefined) return threwAt(caught, name, rt, place);
  try {
    return failedAt(result, rt, place);
  } catch (error) {
    return threwAt(error, name, rt, place);
  }
}

/** This function changes an exception into an error with its place. */
function threwAt(error: unknown, name: string, rt: Runtime, place: readonly Key[]): Result {
  return failedAt(thrown(error, `the evaluator ${name}`), rt, place);
}

/**
 * This function gives an error its place. It also tells the probe of a fold about the error (PLAN.SHARED-PART).
 */
function failedAt(result: Result, rt: Runtime, place: readonly Key[]): Result {
  if (rt instanceof Probe) rt.failed = true;
  return placed(result, place);
}

/** This function narrows a context with clause kinds by capability rules. The rules narrow the clause kinds as they narrow the capabilities (HANDLE.NARROW). */
function underKinds(rules: readonly CapsRule[], ctx: Context, own: readonly Cap[]): Context {
  const caps = capsUnder(rules, ctx.caps);
  const handles = capsUnder(rules, own);
  const same = caps === ctx.caps || (caps.length === 0 && ctx.caps.length === 0);
  if (same && (handles === own || (handles.length === 0 && own.length === 0))) return ctx;
  const out: Granted & Handling = { ...ctx, caps, [GRANT]: caps, [EPOCH]: epochOf(ctx), [HANDLES]: handles };
  return out;
}

/**
 * This function gives the code of a part that capability rules cover. The code narrows the context of the part by
 * the rules before the part starts. First the context keeps only the capabilities of its grant, thus a compiled
 * parent cannot widen the capabilities that the rules narrow (CAP.NARROW-CODE).
 */
function gated(rules: readonly CapsRule[], part: Compiled): Compiled {
  const inner = part.code;
  const steps = part.run;
  const under = (given: Context): Context => {
    const ctx = granted(given);
    const own = (ctx as Handling)[HANDLES];
    if (own !== undefined) return underKinds(rules, ctx, own);
    const caps = capsUnder(rules, ctx.caps);
    if (caps === ctx.caps || (caps.length === 0 && ctx.caps.length === 0)) return ctx;
    const out: Granted = { ...ctx, caps, [GRANT]: caps, [EPOCH]: epochOf(ctx) };
    return out;
  };
  // The steps of an evaluator are `runOf` of its code, thus `runOf` of this code narrows the context the same way.
  return { code: (ctx, rt) => inner(under(ctx), rt), run: steps === undefined ? undefined : (ctx, rt) => steps(under(ctx), rt) };
}

/**
 * This function gives the steps of a runner, with the place of each error and of each exception. The steps get the
 * context that its grant permits (CAP.NARROW-CODE).
 */
/** This function gives the key of a place in the guards of a plan. */
function guardKey(place: readonly Key[]): string {
  return JSON.stringify(place.map(String));
}

/** This function gives the type of the boundary at a place, when the plan has one (PLAN.GUARD). */
function guardOf(c: Compiler, place: readonly Key[]): ValueType | undefined {
  return c.guards?.get(guardKey(place));
}

/** This function gives the result of a part of a boundary: a value that is not a member gives `#VALUE!` (PLAN.GUARD). */
function guarded(result: Result, type: ValueType, domains: Readonly<Record<string, Domain>> | undefined): Result {
  if (!result.ok || member(result.value, type, domains)) return result;
  return fail("#VALUE!", `The value is not a member of ${typeText(type)}, the type of its boundary.`);
}

/** This function adds the test of a boundary to the code of a part. */
function guardCode(inner: Code, type: ValueType, domains: Readonly<Record<string, Domain>> | undefined): Code {
  return (ctx, rt) => guarded(inner(ctx, rt), type, domains);
}

/** This function adds the test of a boundary to the steps of a part. */
function guardRun(inner: RunCode, type: ValueType, domains: Readonly<Record<string, Domain>> | undefined): RunCode {
  return function* (ctx, rt) {
    return guarded(yield* inner(ctx, rt), type, domains);
  };
}

function placedRun(inner: RunCode, place: readonly Key[], name: string): RunCode {
  return function* (ctx, rt) {
    try {
      return placed(yield* inner(granted(ctx), rt), place);
    } catch (error) {
      return placed(thrown(error, `the runner ${name}`), place);
    }
  };
}

/**
 * This function gives the code of a runner under a parent that cannot wait: its steps, driven without a wait. An
 * evaluation and a run both drive them (RUN.DRIVE-NESTED). Only a step that really waits gives `#CALC!`, at the place
 * of the runner, where the error started (RUN.WAIT). In a run, an effect under the runner does not reach the host,
 * because the parent cannot wait for its answer (RUN.HELD).
 */
function runnerCode(run: RunCode, place: readonly Key[], kindText: string): Code {
  return (ctx, rt) => {
    if (!rt.running || !(rt instanceof Session)) return placed(drive(run(ctx, rt), kindText), place);
    rt.held += 1;
    try {
      return placed(drive(run(ctx, rt), kindText), place);
    } finally {
      rt.held -= 1;
    }
  };
}

/**
 * The code of a compiled document. The steps of a run are `undefined` for an evaluator: they are `runOf(code)`, and a
 * plan makes them only for a run (PLAN.LEAN).
 */
interface Compiled {
  readonly code: Code;
  readonly run: RunCode | undefined;
  /**
   * The names that the document reads and does not bind, when it is pure. An empty list marks a folded document.
   * `undefined` marks a document that cannot fold, or a plan without folds (PLAN.FOLD).
   */
  readonly free?: readonly string[];
  /** `true` for a closed pure document that gave a value with no error in its fold (PLAN.SHARED-PART). */
  readonly fixed?: boolean;
  /** The node of the document in a region, when the plan has regions and the document can join one (PLAN.REGION). */
  readonly node?: RegionNode | undefined;
}

/** This function tells the compiler when the code of a document reads its place (PLAN.SHARED-PART). */
function watchPlace(c: Compiler, input: CompileInput): void {
  const place = input.place;
  const get = (): readonly Key[] => {
    c.placed = true;
    return place;
  };
  Object.defineProperty(input, "place", { enumerable: true, configurable: true, get });
}

/** This function gives a compiled document with its node. A plan without regions makes no new object. */
function withNode(own: Compiled, node: RegionNode | undefined): Compiled {
  return node === undefined ? own : { ...own, node };
}

/** This function gives the code of a region that tells the probe of a fold about each error (PLAN.SHARED-PART). The code of a document does the same. */
function watchFailure(code: Code): Code {
  return (ctx, rt) => {
    const result = code(ctx, rt);
    if (!result.ok && rt instanceof Probe) rt.failed = true;
    return result;
  };
}

/** This function gives a compiled document whose code is its region, for a parent that calls its closure (PLAN.REGION). */
function regioned(c: Compiler, own: Compiled): Compiled {
  if (c.regions === undefined || own.node === undefined) return own;
  const code = c.regions.code(own.node, c.machine);
  if (code === own.code) return own;
  return { ...own, code: c.watching > 0 ? watchFailure(code) : code, node: undefined };
}

/**
 * This function gives the names of a context for the quick reads of a region, or `undefined` when each reference goes to
 * its closure (PLAN.REGION-READ). A list of reads, a trace, another runtime, another machine and names that are not a
 * plain record go there. The package does not export the function.
 */
export function plainNames(ctx: Context, rt: Runtime, machine: Machine): Readonly<Record<string, unknown>> | undefined {
  if (!(rt instanceof Session) || rt.recording || rt.traced || rt.machine !== machine) return undefined;
  const names = ctx.names as Readonly<Record<string, unknown>> & { readonly [THING]?: unknown };
  return typeof names === "object" && names !== null && names["type"] === undefined && names[THING] !== true && !Array.isArray(names) ? names : undefined;
}

/** This function gives the steps of a run of an evaluator. The code runs at the first step, and it does not wait. */
function runOf(code: Code): RunCode {
  return function* (ctx, rt) {
    return code(ctx, rt);
  };
}

/** This function gives the fill of a compile input: the value with an item in the place of each part. */
function fillOf(split: Extract<Split, { readonly ok: true }>, doc: Envelope): <P>(items: readonly P[]) => unknown {
  return (items) => (split.parts.length === 0 ? doc.value : split.fill(items));
}

/**
 * The key of the runtime on the input of an evaluator. Only the kernel reads it. The node of a tree evaluates its
 * equations in the evaluation of this runtime, thus their reads go in its list (READS.EQUATION). A copy of the input
 * with a spread keeps the key.
 */
export const RUNTIME: unique symbol = /* @__PURE__ */ Symbol("coeval.runtime") as never;

/** The input of an evaluator, with the runtime of its evaluation. */
export interface InputWithRuntime extends EvalInput {
  readonly [RUNTIME]?: Runtime;
}

/**
 * This function gives the runtime of the root of an evaluation. A tree and its equations have one root, and an
 * evaluation that a host operation starts has its own root (TREE.CIRCULAR-NESTED).
 *
 * @param runtime - The runtime of a document or of an equation, or `undefined`.
 * @returns The runtime of the root, or the argument when it has no root.
 */
export function rootRuntime(runtime: Runtime | undefined): Runtime | undefined {
  return runtime instanceof Session ? (runtime.top ?? runtime) : runtime;
}

/**
 * This function gives the count of the effects of an evaluation. The kit of the tree evaluates a tree a second time only
 * when the first time caused no effect (TREE.LONG-CHAIN).
 *
 * @param runtime - The runtime of a document or of an equation, or `undefined`.
 * @returns The count.
 */
export function effectCount(runtime: Runtime | undefined): number {
  return runtime instanceof Session ? runtime.caused : 0;
}

/**
 * This function evaluates a plan inside the evaluation of another runtime, for example an equation of a tree inside
 * the evaluation of its tree (READS.EQUATION). The plan gets its own runtime, as in `plan.evaluate`. The reads of the
 * plan go in the record of the reads of `outer`, and its work goes in the count of `outer` (WORK.EQUATION). The context
 * at the root of `outer` tells which reads are free (READS.FREE). Without a session, the function gives `plan.evaluate(context)`.
 *
 * @param plan - The plan.
 * @param context - The context of the plan.
 * @param outer - The runtime of the evaluation around the plan, or `undefined`.
 * @returns The result.
 */
export function evaluateWithin(plan: Plan, context: Context, outer: Runtime | undefined): Result {
  if (!(outer instanceof Session) || !(plan instanceof CompiledPlan)) return plan.evaluate(context);
  // A host reads a node after the end of its evaluation: the equations of that read share one count (WORK.AFTER).
  if (RUNNING.machine === undefined) return outer.entered(() => evaluateWithin(plan, context, outer));
  const machine = plan.machine;
  const ctx = rootContext(machine, context);
  return plan.code(ctx, new Session(machine, ctx.caps, false, plan.traced, undefined, outer.top ?? outer, undefined, outer.reading));
}

function interpret(fn: EvalFn, input: CompileInput, fill: <P>(handles: readonly P[]) => unknown): Code {
  const { kind, typePath, doc, data, place, machine } = input;
  const address = input.address === true ? { address: true } : {};
  // The code keeps the fill and not the whole input, thus it does not keep the compiled value of the document (PLAN.LEAN).
  const refill = input.fill;
  const compiled = input.parts;
  const hasParts = compiled.length > 0;
  return (ctx, rt) => {
    const parts: Part[] = compiled.map((part) => ({
      key: part.key,
      path: part.path,
      ...(part.name === undefined ? {} : { name: part.name }),
      evaluate: (override?: Context) => part.code(override === undefined ? ctx : handed(ctx, override), rt),
    }));
    return fn({
      kind,
      typePath,
      doc,
      value: hasParts ? fill(parts) : doc.value,
      data,
      parts,
      context: ctx,
      place,
      machine,
      ...address,
      resolve: (path, options) => rt.resolve(ctx, path, options),
      effect: (effectKind, payload) => rt.effect(ctx, effectKind, payload, place),
      fill: refill,
      [RUNTIME]: rt,
    } as InputWithRuntime);
  };
}

/**
 * This function runs a part under a new frame (D146). The part keeps the capabilities of the document, and it gets the
 * kinds of the clauses as clause kinds, not as capabilities (CAP.GRANT, D198). A rule around an effect narrows them as
 * it narrows a capability (HANDLE.NARROW). The frame ends with the steps.
 */
function* handling(given: Context, grants: readonly Cap[], clauses: readonly Clause[], rt: Runtime, run: (ctx: Context) => Steps): Steps {
  const ctx = granted(given);
  const frame: Frame = { clauses, outer: frameOf(ctx), owner: rt, ended: false };
  const handles = clauseKinds((ctx as Handling)[HANDLES], grants, clauses);
  const inner: Handling & Framed = { ...ctx, [FRAME]: frame, [HANDLES]: handles };
  try {
    return yield* run(inner);
  } finally {
    frame.ended = true;
  }
}

/**
 * This function gives the field `handled` of a part, or no field (HANDLE.PART). A part has it only when a rule `grant` of
 * its kind covers the part.
 *
 * @param grants - The kinds of `grantsOf`.
 * @param run - The steps of the part under a frame, with the kinds of the rule and the clauses.
 * @returns An object to spread into the part.
 */
export function handledPart(grants: readonly Cap[] | undefined, run: (grants: readonly Cap[], clauses: readonly Clause[]) => Steps): Pick<RunPart, "handled"> {
  return grants === undefined ? {} : { handled: (clauses) => run(grants, clauses) };
}

function interpretRun(fn: RunFn, input: CompileInput, fill: <P>(handles: readonly P[]) => unknown, rules: readonly CapsRule[] | undefined): RunCode {
  const { kind, typePath, doc, data, place, machine } = input;
  const refill = input.fill;
  const compiled = input.parts;
  const hasParts = compiled.length > 0;
  // Only a kind with a rule grant pays for the kinds of its parts: most runners stay as fast as before.
  const grants = rules?.some((rule) => rule.rule === "grant") === true ? compiled.map((part) => grantsOf(rules, part.path, doc.value)) : undefined;
  return (ctx, rt) => {
    const parts: RunPart[] = compiled.map((part, index) => ({
      key: part.key,
      path: part.path,
      ...(part.name === undefined ? {} : { name: part.name }),
      evaluate: (override?: Context) => part.run(override === undefined ? ctx : handed(ctx, override), rt),
      ...handledPart(grants?.[index], (kinds, clauses) => handling(ctx, kinds, clauses, rt, (inner) => part.run(inner, rt))),
    }));
    return fn({
      kind,
      typePath,
      doc,
      value: hasParts ? fill(parts) : doc.value,
      data,
      parts,
      context: ctx,
      place,
      machine,
      resolve: (path, options) => rt.resolve(ctx, path, options),
      effect: (effectKind, payload) => rt.runEffect(ctx, effectKind, payload, place),
      all: (list, options) => rt.all(list.map((part) => () => part.evaluate()), options),
      fill: refill,
    });
  };
}

/**
 * This function gives the context at the root of an evaluation. It is the context of the host, with the world of
 * the machine when the context has none. The host gives the capabilities, thus the root has the grant of each one
 * (CAP.NARROW-CODE). The list of the host is also the epoch of the grant (CAP.NARROW-KEPT). The root has no field of
 * the epoch, thus it has the shape of a context before K120 (K154). An evaluation and `verifyReads` share it.
 *
 * The function reads the epoch of the context one time, and one test keeps a context that is already a root (K169).
 *
 * @param machine - The machine.
 * @param ctx - The context of the host.
 * @returns The context at the root.
 */
export function rootContext(machine: Machine, ctx: Context): Context {
  const epoch = (ctx as Granted)[EPOCH];
  if (ctx.world !== null && (ctx as Granted)[GRANT] === ctx.caps && (epoch === undefined || epoch === ctx.caps)) return ctx;
  const world = ctx.world === null ? worldThing(machine.world) : ctx.world;
  if (epoch === undefined) {
    const root: Granted = { ...ctx, world, [GRANT]: ctx.caps };
    return root;
  }
  // A context of the kernel as the context of the host gets the list of the host as its epoch.
  const root: Granted = { ...ctx, world, [GRANT]: ctx.caps, [EPOCH]: ctx.caps };
  return root;
}

/** The count of the keys of a root context without extra fields: the roots, the capabilities and the grant. */
const ROOT_KEYS = 6;

/**
 * This function gives the function that makes the root context of a position (PLAN.EACH): the root of the list of
 * positions with another `self`. The grant and the epoch stay, because each position has the capabilities of the host.
 *
 * The function reads the fields of the root one time. A root with only the fields of the kernel gives each position in
 * one object literal, which is faster than a spread. A root with another field gives a spread, thus no field gets lost.
 *
 * @param root - The root context of the list.
 * @returns The function that gives the context of a position.
 */
function positionsOf(root: Context): (self: unknown) => Context {
  const { event, names, world, caps } = root;
  const plain = Reflect.ownKeys(root).length === ROOT_KEYS && ["self", "event", "names", "world", "caps", GRANT].every((key) => Object.hasOwn(root, key));
  if (!plain) return (self) => ({ ...root, self });
  return (self): Granted => ({ self, event, names, world, caps, [GRANT]: caps });
}

/**
 * This function compiles a document into a plan. The ladder, the kinds and the parts are known after it. A plan
 * evaluates many times. A document that does not compile gives a plan that fails with the reason, when it evaluates.
 *
 * The verb of the options goes up the ladder at each document, and each part evaluates with the same verb. The
 * default verb is `eval`. A plan of another verb, for example `format`, evaluates, runs and traces as a plan of
 * `eval` does (VERB.PREPARE).
 *
 * @param machine - The world and the code of the evaluators.
 * @param doc - The document, as JSON.
 * @param options - The type of a bare root value, a trace and the verb.
 * @returns The plan.
 */
export function prepare(machine: Machine, doc: unknown, options: PrepareOptions = {}): Plan {
  return planOf(machine, doc, options, undefined);
}

/**
 * This function gives the most objects with parts that a compilation of a machine can compile again (PLAN.SHARED-WORK).
 * A small `maxWork` limits the closures of an evaluation. It must not stop the compilation of a usual document. The
 * package does not export the function.
 *
 * @param machine - The machine.
 * @returns The field `maxWork` of the machine, or `WORK_LIMIT` when it is larger.
 */
export function compileLimit(machine: Machine): number {
  return Math.max(machine.maxWork ?? WORK_LIMIT, WORK_LIMIT);
}

/**
 * This function is `prepare` with a limit of its own for the compilations again (PLAN.SHARED-WORK). The tests use it:
 * a compilation up to the usual limit takes seconds. The package does not export it.
 *
 * @param machine - The world and the code of the evaluators.
 * @param doc - The document, as JSON.
 * @param options - The options of `prepare`.
 * @param maxAgain - The most objects with parts that can compile again.
 * @param watch - The watch of the parts, for a counting plan (TUNE.COUNT).
 * @returns The plan.
 */
export function prepareWithin(machine: Machine, doc: unknown, options: PrepareOptions, maxAgain: number, watch?: PartWatch): Plan {
  return planOf(machine, doc, options, watch, maxAgain);
}

/**
 * This function is `prepare` with a watch of the parts (TUNE.COUNT). The entry `/tune` uses it, and the main entry does
 * not export it.
 */
export function prepareWatched(machine: Machine, doc: unknown, options: PrepareOptions, watch: PartWatch | undefined): Plan {
  return planOf(machine, doc, options, watch);
}

function planOf(machine: Machine, doc: unknown, options: PrepareOptions, watch: PartWatch | undefined, maxAgain = compileLimit(machine)): Plan {
  const verb = options.verb ?? "eval";
  const noAnswer: Answer = verb === "eval" ? NO_ANSWER : { verb, error: "no-answer", steps: [] };
  const traced = options.trace === true;
  const fold = !traced && options.fold !== false;
  const fixed = fold ? fixedNamesOf(options.fixed?.names) : undefined;
  const guards = options.guards === undefined || options.guards.length === 0 ? undefined : new Map(options.guards.map((each) => [guardKey(each.place), each.type]));
  const c: Compiler = { machine, traced, maxDepth: machine.maxDepth ?? 1000, verb, noAnswer, fold, fixed, guards, watch, regions: traced || watch !== undefined ? undefined : options.regions, seen: new Map(), again: 0, maxAgain, watching: 0, deepest: 0, placed: false };
  let root: Compiled;
  try {
    root = watched(c, regioned(c, compileNode(c, doc, [], options.declaredType, 0)), []);
  } catch (error) {
    // Counters keep the code of each place apart. Past the limit, the plan has no counters, and its result stays (TUNE.SAME).
    if (watch !== undefined && c.again > maxAgain) return planOf(machine, doc, options, undefined, maxAgain);
    root = broken(c, doc, [], options.declaredType, error);
  }
  const code = c.keeps === true ? endingCode(root.code) : root.code;
  return c.counts === true ? new CountingPlan(machine, c.traced, code, root.run) : new CompiledPlan(machine, c.traced, code, root.run);
}

/**
 * This function gives the code of a plan with a document that can use its runtime after the end of the evaluation. The
 * code marks that end (WORK.KEEPS). Each other plan has no such step, thus the count adds nothing to a read.
 *
 * @param code - The code of the root.
 * @returns The code that marks the end.
 */
function endingCode(code: Code): Code {
  return (ctx, rt) => {
    const result = code(ctx, rt);
    const session = rt as Session;
    session.top ??= session;
    return result;
  };
}

/**
 * The object of a plan (PLAN.LEAN). The code of `evaluate` and `run` is on the class, thus a plan keeps only its
 * machine and its compiled code. A plan makes its compiled root and the steps of a run at their first use.
 */
class CompiledPlan implements Plan {
  /*
   * The constructor writes each field one time, and the class declares the fields with `declare`. A field that a class
   * defines first as `undefined` and then writes again is not constant for V8, and the code of an evaluation then
   * loads it at each call.
   */
  declare readonly machine: Machine;
  declare readonly traced: boolean;
  /** The code of the root document. */
  declare readonly code: Code;
  /** The steps of a run of the root document. `undefined` gives `runOf(code)` at the first `run`. */
  declare private steps: RunCode | undefined;
  /** The compiled root, after the first read of `root`. */
  declare private part: CompiledPart | undefined;

  constructor(machine: Machine, traced: boolean, code: Code, steps: RunCode | undefined) {
    this.machine = machine;
    this.traced = traced;
    this.code = code;
    this.steps = steps;
    this.part = undefined;
  }

  get root(): CompiledPart {
    return (this.part ??= { key: "", path: [], code: this.code, run: this.runCode() });
  }

  /** This function gives the steps of a run of the root document. */
  runCode(): RunCode {
    return (this.steps ??= runOf(this.code));
  }

  evaluate(context: Context = makeContext(), evalOptions?: EvalOptions): Result {
    const machine = this.machine;
    const ctx = rootContext(machine, context);
    const s = new Session(machine, ctx.caps, false, this.traced, evalOptions?.perform, undefined, evalOptions?.effects, readingOf(evalOptions?.reads, ctx));
    return this.code(ctx, s);
  }

  evaluateEach(positions: readonly unknown[], context: Context = makeContext(), evalOptions: EvalOptions = {}): readonly Result[] {
    const { machine, code, traced } = this;
    const { perform, effects, reads } = evalOptions;
    const at = positionsOf(rootContext(machine, context));
    const results: Result[] = [];
    // One runtime serves each position while it stays as new. A trace, a mock and a list need one for each position.
    const shares = !traced && perform === undefined && effects === undefined && reads === undefined;
    let shared: Session | undefined;
    for (let index = 0; index < positions.length; index += 1) {
      const ctx = at(positions[index]);
      const s = shared ?? new Session(machine, ctx.caps, false, traced, perform, undefined, effects, readingOf(reads, ctx));
      results.push(code(ctx, s));
      shared = shares && s.fresh ? s : undefined;
    }
    return results;
  }

  run(context: Context = makeContext(), runOptions: PlanRunOptions = {}): Promise<Result> {
    const machine = this.machine;
    const ctx = rootContext(machine, context);
    const s = new Session(machine, ctx.caps, true, this.traced, runOptions.perform, undefined, undefined, readingOf(runOptions.reads, ctx));
    return driveWaiting(s, this.runCode()(ctx, s), runOptions.signal).finally(() => {
      s.top = s;
    });
  }
}

/**
 * A plan with a document that can add work or apply a closure. Its evaluation has its own count in `RUNNING`
 * (WORK.CALLER). The mark is a class and not a field, thus each other plan keeps its code and its size (WORK.QUIET,
 * PLAN.LEAN).
 */
class CountingPlan extends CompiledPlan {
  /*
   * This is the hot path of a formula. Thus it has the lines of `counting` without a closure, and the lines of the
   * parent without a call of `super`. The count is open only around the code of the plan. With the call of `super` in the
   * `try`, V8 compiled the preparation of the context as its own function, and a formula was slower.
   */
  override evaluate(context: Context = makeContext(), evalOptions?: EvalOptions): Result {
    const machine = this.machine;
    const ctx = rootContext(machine, context);
    const s = new Session(machine, ctx.caps, false, this.traced, evalOptions?.perform, undefined, evalOptions?.effects, readingOf(evalOptions?.reads, ctx));
    const outer = RUNNING.machine;
    const spent = RUNNING.work;
    RUNNING.machine = machine;
    RUNNING.work = 0;
    try {
      return this.code(ctx, s);
    } finally {
      RUNNING.machine = outer;
      RUNNING.work = spent;
    }
  }
}

/**
 * This function makes a cache of plans for one machine. A document object compiles one time. Use it only for
 * documents that do not change after they are made. The plan of a compilation with a stack overflow depends on the
 * depth of the stack. Thus the cache does not keep that plan (PLAN.CACHE-OVERFLOW, D208).
 *
 * @param machine - The machine.
 * @param options - The options of each compilation.
 * @returns A function that gives the plan of a document.
 */
export function planner(machine: Machine, options: PrepareOptions = {}): (doc: unknown) => Plan {
  const objects = new WeakMap<object, Plan>();
  const values = new Map<unknown, Plan>();
  return (doc) => {
    if (typeof doc === "object" && doc !== null) {
      let plan = objects.get(doc);
      if (plan === undefined) {
        const before = overflowCount();
        plan = prepare(machine, doc, options);
        if (overflowCount() === before) objects.set(doc, plan);
      }
      return plan;
    }
    // A map treats -0 and 0 as one key, so -0 gets its own plan each time.
    if (Object.is(doc, -0)) return prepare(machine, doc, options);
    let plan = values.get(doc);
    if (plan === undefined) {
      const before = overflowCount();
      plan = prepare(machine, doc, options);
      if (overflowCount() !== before) return plan;
      if (values.size > 1000) values.clear();
      values.set(doc, plan);
    }
    return plan;
  };
}

function record(s: Session, result: Result): Run {
  const root = s.holder?.children[0];
  if (root === undefined) throw new Error("The evaluation made no trace.");
  return { result, trace: root as TraceNode, effects: s.effects, time: s.tick };
}

/**
 * This function evaluates a document, and records each evaluation in a trace.
 *
 * The verb of the options goes up the ladder for each document. The default verb is `eval`. The kind of the document
 * tells where its parts are. The evaluator gets each part sealed: it can evaluate the part, and it cannot read its
 * value.
 *
 * A failure gives an error value, and the function does not throw. The function records each effect in its order,
 * and the host does not do it. A mock can answer each effect at once (RUN.MOCK).
 *
 * @param machine - The world and the code of the evaluators.
 * @param doc - The document, as JSON.
 * @param context - The names and the capabilities at the root.
 * @param options - The type of a bare root value, or the options: that type, the mock of the host, the verb and a list for the reads.
 * @returns The result, the trace and the effects in their order.
 */
export function evaluate(machine: Machine, doc: unknown, context: Context = makeContext(), options?: string | EvaluateOptions): Run {
  const given: EvaluateOptions = typeof options === "string" ? { declaredType: options } : (options ?? {});
  const declaredType = given.declaredType;
  const plan = prepare(machine, doc, {
    trace: true,
    ...(declaredType === undefined ? {} : { declaredType }),
    ...(given.verb === undefined ? {} : { verb: given.verb }),
    ...(given.guards === undefined ? {} : { guards: given.guards }),
  });
  const ctx = rootContext(machine, context);
  const s = new Session(machine, ctx.caps, false, true, given.perform, undefined, undefined, readingOf(given.reads, ctx));
  return record(s, counting(s, machine, () => (plan as CompiledPlan).code(ctx, s)));
}

/**
 * This function runs a document: an evaluation in which the host does each effect. A runner waits for its
 * parts and for its effects, thus a step can read the result of the step before. The part of the run before the
 * first wait happens at once, in the call. The run records a trace.
 *
 * @param machine - The world, the evaluators and the runners.
 * @param doc - The document, as JSON.
 * @param context - The names and the capabilities at the root.
 * @param options - The host code that does the effects, the type of a bare root value, a signal, the verb and a list for the reads.
 * @returns The result, the trace and the effects in their order, when the run ends.
 */
export async function run(machine: Machine, doc: unknown, context: Context = makeContext(), options: RunOptions = {}): Promise<Run> {
  const plan = prepare(machine, doc, {
    trace: true,
    ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }),
    ...(options.guards === undefined ? {} : { guards: options.guards }),
    ...(options.verb === undefined ? {} : { verb: options.verb }),
  });
  const ctx = rootContext(machine, context);
  const s = new Session(machine, ctx.caps, true, true, options.perform, undefined, undefined, readingOf(options.reads, ctx));
  const result = await driveWaiting(s, (plan as CompiledPlan).runCode()(ctx, s), options.signal);
  s.top = s;
  return record(s, result);
}

/**
 * This function finds a node of a trace by its path.
 *
 * @param trace - The root of the trace.
 * @param path - The keys from the root.
 * @returns The first evaluation at that path, or `undefined` when the document did not evaluate.
 */
export function nodeAt(trace: TraceNode, path: readonly Key[]): TraceNode | undefined {
  const want = path.map(String);
  let node: TraceNode | undefined = trace;
  let at = 0;
  while (node !== undefined && at < want.length) {
    const here: TraceNode = node;
    node = here.children.find((child) => {
      const tail = child.path.slice(here.path.length);
      return tail.length > 0 && tail.every((key, index) => key === want[at + index]);
    });
    if (node !== undefined) at += node.path.length - here.path.length;
  }
  return node;
}

/**
 * This function lists the nodes of a trace in the order of their start.
 *
 * @param trace - The root of the trace.
 * @returns Each node, the root first.
 */
export function flatten(trace: TraceNode): readonly TraceNode[] {
  const out: TraceNode[] = [];
  const stack: TraceNode[] = [trace];
  while (stack.length > 0) {
    const node = stack.pop() as TraceNode;
    out.push(node);
    for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index] as TraceNode);
  }
  return out.sort((a, b) => a.enter - b.enter);
}

/**
 * This function lists the errors of a trace: each node whose result is an error and whose parts did not fail
 * the same way. These nodes are where each error started.
 *
 * @param trace - The root of the trace.
 * @returns The errors, in the order of their start.
 */
export function failures(trace: TraceNode): readonly EvalError[] {
  return flatten(trace)
    .filter((node) => !node.result.ok && !node.children.some((child) => !child.result.ok && child.result.error === (node.result as { error: EvalError }).error))
    .map((node) => (node.result as { readonly error: EvalError }).error);
}

/** The type of a document as a reference: re-exported for the compilers. */
export type { TypeRef };
