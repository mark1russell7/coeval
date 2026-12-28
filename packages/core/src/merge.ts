import { type Key, docEquals, isRecord } from "./doc.ts";
import type { DerefCode, Walker } from "./deref.ts";
import type { Evaluator, Machine, Runner } from "./evaluate.ts";
import { type Domain, type ValueType, STD_DOMAINS } from "./types.ts";
import { type Kind, type World, type WorldEntry, isAlias, isKind, isNamespace } from "./world.ts";

/** The keys from a part of a merge to one of its entries, for example `["kinds", "ref"]`. */
export type MergePath = readonly Key[];

/** The entries of one kind of another part (COMPOSE.EXTEND-VERB). */
export interface VerbEntries {
  /**
   * The path of the kind, as `replaces` names it, for example `["kinds", "ref"]`, `["kinds", "ops", "kinds", "mul"]`,
   * `["kinds", "ops", "fallback"]` or `["fallback"]`.
   */
  readonly kind: MergePath;
  /** The evaluator names, by verb, as in `verbs` of a kind. */
  readonly verbs: Readonly<Record<string, string>>;
}

/**
 * A world as a part of a merge. Each field is optional. `replaces` names the paths of the entries that this part
 * replaces, for example `["kinds", "ref"]` or `["defaults", "view"]`. The result of a merge has no `replaces`, no
 * `verbs` and no `extends`.
 */
export interface WorldPart {
  readonly kinds?: Readonly<Record<string, WorldEntry>>;
  readonly defaults?: Readonly<Record<string, string>>;
  readonly fallback?: Kind;
  /** The verbs that this part owns. A part can add an entry of such a verb to a kind of another part. */
  readonly verbs?: readonly string[];
  /** The entries that this part adds to kinds. The merge adds them after each part (COMPOSE.EXTEND-VERB). */
  readonly extends?: readonly VerbEntries[];
  readonly replaces?: readonly MergePath[];
}

/**
 * A machine as a part of a merge. Each field is optional. `replaces` names paths in the machine, for example
 * `["evaluators", "formula.op"]` or `["world", "kinds", "ref"]`. The paths in `world.replaces` start at the world.
 */
export interface MachinePart extends Omit<Partial<Machine>, "world"> {
  readonly world?: WorldPart;
  readonly replaces?: readonly MergePath[];
}

/**
 * One conflict of a merge. `path` is the path of the entry, as `replaces` names it. Thus the same path in the
 * `replaces` of the later part resolves the conflict. `parts` gives the indices of the two parts, the earlier first.
 */
export interface MergeConflict {
  readonly path: MergePath;
  readonly parts: readonly [number, number];
  readonly reason: string;
}

/** The exception of a merge with conflicts. It lists each conflict of the merge, not only the first. */
export class MergeError extends Error {
  readonly conflicts: readonly MergeConflict[];

  /**
   * This constructor makes the exception.
   *
   * @param conflicts - The conflicts, in the order that the merge found them.
   */
  constructor(conflicts: readonly MergeConflict[]) {
    const lines = conflicts.map((item) => `At ${JSON.stringify(item.path)}, the parts ${item.parts[0]} and ${item.parts[1]}: ${item.reason}`);
    super(`The merge has ${conflicts.length === 1 ? "1 conflict" : `${conflicts.length} conflicts`}. ${lines.join(" ")}`);
    this.name = "MergeError";
    this.conflicts = conflicts;
  }
}

type Known = NonNullable<Machine["known"]>;
type Facts = NonNullable<Machine["facts"]>;

const NONE: ReadonlySet<string> = /* @__PURE__ */ new Set();
/** The verbs that the kernel reads. Thus no language owns them (COMPOSE.PIRACY). */
const KERNEL_VERBS: ReadonlySet<string> = /* @__PURE__ */ new Set(["eval", "deref", "step"]);

function keyOf(path: MergePath): string {
  return JSON.stringify(path.map(String));
}

/** This function sets an own data property. An assignment to the key `__proto__` changes the prototype. */
function setOwn<T>(target: Record<string, T>, key: string, value: T): void {
  if (key === "__proto__") Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  else target[key] = value;
}

function own<T>(table: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * This function gives a copy of a JSON value without the fields whose value is `undefined`, as JSON writes it. A copy
 * goes into its place empty, and its items come later. Thus no depth uses the stack, and a cycle stays a cycle.
 */
function defined(value: unknown): unknown {
  const copies = new Map<object, unknown>();
  const open: (() => void)[] = [];
  const copy = (item: unknown): unknown => {
    if (!Array.isArray(item) && !isRecord(item)) return item;
    const known = copies.get(item);
    if (known !== undefined) return known;
    const out: unknown[] | Record<string, unknown> = Array.isArray(item) ? [] : {};
    copies.set(item, out);
    open.push(() => {
      if (Array.isArray(item)) for (const one of item) (out as unknown[]).push(copy(one));
      else for (const key of Object.keys(item)) if (item[key] !== undefined) setOwn(out as Record<string, unknown>, key, copy(item[key]));
    });
    return out;
  };
  const root = copy(value);
  for (let fill = open.pop(); fill !== undefined; fill = open.pop()) fill();
  return root;
}

/** Two values are the same when they are equal by `docEquals`. A function and a host value are equal only to themselves. */
function same(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || docEquals(defined(a), defined(b));
}

/**
 * Two domains are the same when they are one object. They are also the same when they have the same test `is`,
 * parents, summary, steps, codec, list of values, samples and covers. Thus two languages that give one test under one name give one
 * domain. Two codecs are the same when they have the same functions `encode` and `decode` (D80).
 *
 * Two domains with a content id are the same when they have one id and the same parents, steps and covers. Only those
 * three fields change in an extension (`extendDomain`), and the id covers each other field (TYPE.CONTENT-ID).
 */
function sameDomain(a: Domain, b: Domain): boolean {
  if (a === b) return true;
  const ids = idsOf(a, b);
  if (ids !== undefined && ids[0] !== ids[1]) return false;
  const one = ids !== undefined;
  // The type names each field of Domain, thus a new field fails the check of types until the merge compares it (K180).
  const fields: { readonly [K in keyof Domain]-?: boolean } = {
    // Two ids that are not equal gave their answer before this record.
    id: true,
    is: one || a.is === b.is,
    under: same(a.under ?? [], b.under ?? []),
    summary: one || a.summary === b.summary,
    steps: same(a.steps ?? {}, b.steps ?? {}),
    codec: one || same(a.codec ?? null, b.codec ?? null),
    values: one || same(a.values ?? null, b.values ?? null),
    samples: one || same(a.samples ?? null, b.samples ?? null),
    covers: same(a.covers ?? [], b.covers ?? []),
  };
  return Object.values(fields).every(Boolean);
}

/** This function tells if a domain has a content id. An empty text is no id. */
function hasId(domain: Domain): domain is Domain & { readonly id: string } {
  return typeof domain.id === "string" && domain.id !== "";
}

/** This function gives the content ids of two domains, or `undefined` when one of them has no id. */
function idsOf(a: Domain, b: Domain): readonly [string, string] | undefined {
  return hasId(a) && hasId(b) ? [a.id, b.id] : undefined;
}

/** This function gives the reason of a conflict of two domains. Two content ids are in it (TYPE.CONTENT-ID). */
function domainClash(a: Domain, b: Domain): string {
  const ids = idsOf(a, b);
  if (ids === undefined) return "Two parts give two different domains for this base type.";
  if (ids[0] === ids[1]) return `Two parts extend the domain with the content id ${ids[0]} in two different ways.`;
  return `Two parts give two different domains for this base type, with the content ids ${ids[0]} and ${ids[1]}.`;
}

/**
 * This function gives the domain that stays when two domains are the same. A domain with a content id wins over a domain
 * with none. Thus a domain with no id between two parts does not hide an id from the parts after it (TYPE.CONTENT-ID).
 */
function domainOfBoth(earlier: Domain, later: Domain): Domain {
  return !hasId(earlier) && hasId(later) ? later : earlier;
}

/** What `extendDomain` adds to a domain: more parents, the types of more steps, and more covers. */
export interface DomainExtension {
  /** The names of the parents to add. A member of the domain then also passes the test of each new parent. */
  readonly under?: readonly string[];
  /** The types of the steps to add. A step with the key of an earlier step replaces its type. */
  readonly steps?: Readonly<Record<string, ValueType>>;
  /**
   * The covers to add (TYPE.FITS-COVER, D85). A cover that the domain has already does not change. The language that
   * adds a cover keeps it true, because `fits` trusts it.
   */
  readonly covers?: readonly (readonly string[])[];
}

/**
 * This function makes a part of a merge that adds parents, steps or covers to a domain of an earlier part
 * (TYPE.PARENTS). An example is a domain of another language. The part reads the domain from the merge before it
 * (`prev`). It gives a copy with the same test, summary, codec, list of values and samples, and it names
 * `["domains", name]` in `replaces` (D17).
 * A domain of the kernel that the earlier parts do not name comes from `STD_DOMAINS`.
 *
 * An extension does not change the codec. Thus each member keeps its document (D80).
 *
 * A new parent adds its test to the domain (TYPE.MEMBER). Thus `fits` stays sound, but a value that fails the test of
 * the parent is no longer a member. The language that adds the parent keeps the signatures of the other language
 * true. A new parent of a domain in a cover of another domain can make that cover false (D85). A name without a
 * domain gives an empty part, and `typeIssues` reports each use of that name.
 *
 * @param name - The name of the domain.
 * @param more - The parents, the steps and the covers to add.
 * @returns The part, as a function of the merge before it.
 */
export function extendDomain(name: string, more: DomainExtension): (prev: Machine) => MachinePart {
  return (prev) => {
    const found = own(prev.domains, name) ?? own(STD_DOMAINS, name);
    if (typeof found !== "object" || found === null || typeof found.is !== "function") return {};
    // A domain can be an instance of a class, thus the copy reads each field by its name.
    const under = [...(found.under ?? [])];
    for (const parent of more.under ?? []) if (parent !== name && !under.includes(parent)) under.push(parent);
    const steps = { ...found.steps, ...more.steps };
    const covers = [...(found.covers ?? [])];
    for (const cover of more.covers ?? []) if (!covers.some((each) => same(each, cover))) covers.push([...cover]);
    // The type names each field of Domain, thus a new field fails the check of types until the copy reads it (K180).
    const fields: { readonly [K in keyof Domain]-?: Domain[K] | undefined } = {
      is: found.is,
      // An extension does not change the fields that the id covers (TYPE.CONTENT-ID).
      id: found.id,
      under: under.length === 0 ? undefined : under,
      summary: found.summary,
      steps: Object.keys(steps).length === 0 ? undefined : steps,
      // A new parent only adds a test, thus each member keeps its document (D80).
      codec: found.codec,
      // A new parent only adds a test, thus the list of values stays complete (TYPE.FITS-FINITE).
      values: found.values,
      // A sample outside the new line does not count, thus the samples stay (D99).
      samples: found.samples,
      // A new parent only adds a test, thus each cover stays true (TYPE.FITS-COVER). A new cover is a claim of the extension.
      covers: covers.length === 0 ? undefined : covers,
    };
    const domain: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) domain[key] = value;
    const domains: Record<string, Domain> = {};
    setOwn(domains, name, domain as unknown as Domain);
    return { domains, replaces: [["domains", name]] };
  };
}

/** Two lists of roots are the same when they hold the same roots, in any order. */
function sameRoots(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return same(a, b);
  return same([...new Set(a.map(String))].sort(), [...new Set(b.map(String))].sort());
}

/** The record of a merge: the conflicts, and the part that gave each entry. */
class Merger {
  readonly conflicts: MergeConflict[] = [];
  private readonly sources = new Map<string, number>();

  /** This method gives the part that gave the entry at a path, or the entry nearest above it. */
  sourceOf(path: MergePath): number {
    for (let length = path.length; length >= 0; length -= 1) {
      const found = this.sources.get(keyOf(path.slice(0, length)));
      if (found !== undefined) return found;
    }
    return 0;
  }

  /** This method records the part that gives a new entry. */
  give(path: MergePath, part: number): void {
    this.sources.set(keyOf(path), part);
  }

  /** This method records the part that replaces an entry, and forgets the parts of each entry below it. */
  replace(path: MergePath, part: number): void {
    const below = `${keyOf(path).slice(0, -1)},`;
    for (const key of [...this.sources.keys()]) if (key.startsWith(below)) this.sources.delete(key);
    this.give(path, part);
  }

  clash(path: MergePath, part: number, reason: string): void {
    this.conflicts.push({ path, parts: [this.sourceOf(path), part], reason });
  }
}

/**
 * This function merges one entry of a table into the table. A new entry joins the table. A path in `replaces` gives
 * the later entry. Two entries that are the same give one entry: the earlier one, or the one that `stay` gives. Each other pair
 * is a conflict.
 */
function mergeLeaf<T>(
  m: Merger,
  table: Record<string, T>,
  key: string,
  later: T | undefined,
  path: MergePath,
  part: number,
  replaces: ReadonlySet<string>,
  equal: (a: T, b: T) => boolean,
  reason: string | ((a: T, b: T) => string),
  stay: (earlier: T, later: T) => T = (first) => first,
): void {
  if (later === undefined) return;
  const earlier = own(table, key);
  if (earlier === undefined) {
    setOwn(table, key, later);
    m.give(path, part);
  } else if (replaces.has(keyOf(path))) {
    setOwn(table, key, later);
    m.replace(path, part);
  } else if (!equal(earlier, later)) {
    m.clash(path, part, typeof reason === "string" ? reason : reason(earlier, later));
  } else if (stay(earlier, later) !== earlier) {
    setOwn(table, key, later);
    m.give(path, part);
  }
}

function what(entry: WorldEntry): string {
  if (isKind(entry)) return "a kind";
  if (isAlias(entry)) return "an alias";
  return isNamespace(entry) ? "a namespace" : "an entry";
}

function mergeFallback(m: Merger, earlier: Kind | undefined, later: Kind | undefined, path: MergePath, part: number, replaces: ReadonlySet<string>): Kind | undefined {
  const table: Record<string, Kind> = earlier === undefined ? {} : { fallback: earlier };
  mergeLeaf(m, table, "fallback", later, path, part, replaces, same, "Two parts give two different fallback kinds.");
  return table["fallback"];
}

function mergeEntries(m: Merger, into: Record<string, WorldEntry>, from: Readonly<Record<string, WorldEntry>>, path: MergePath, part: number, replaces: ReadonlySet<string>): void {
  for (const key of Object.keys(from)) {
    const later = from[key];
    if (later === undefined) continue;
    const at = [...path, key];
    const earlier = own(into, key);
    if (earlier === undefined) {
      setOwn(into, key, later);
      m.give(at, part);
    } else {
      setOwn(into, key, mergeEntry(m, earlier, later, at, part, replaces));
    }
  }
}

/** This function merges two entries at one path. Two namespaces merge key by key, and their fallbacks merge too. */
function mergeEntry(m: Merger, earlier: WorldEntry, later: WorldEntry, path: MergePath, part: number, replaces: ReadonlySet<string>): WorldEntry {
  if (replaces.has(keyOf(path))) {
    m.replace(path, part);
    return later;
  }
  if (same(earlier, later)) return earlier;
  if (isNamespace(earlier) && isNamespace(later)) {
    const kinds: Record<string, WorldEntry> = { ...earlier.kinds };
    mergeEntries(m, kinds, later.kinds, [...path, "kinds"], part, replaces);
    const fallback = mergeFallback(m, earlier.fallback, later.fallback, [...path, "fallback"], part, replaces);
    return fallback === undefined ? { kinds } : { kinds, fallback };
  }
  const a = what(earlier);
  const b = what(later);
  m.clash(path, part, a === b ? `Two parts give two different ${a === "an alias" ? "aliases" : "kinds"}.` : `One part gives ${a}, and the other part gives ${b}.`);
  return earlier;
}

/** One entry of `extends`, with what the merge knows from its part. */
interface VerbEntry {
  readonly kind: MergePath;
  readonly verb: string;
  readonly code: string;
  readonly path: MergePath;
  readonly part: number;
  /** The part owns the verb, or it gives the kind. Thus the entry is not piracy. */
  readonly allowed: boolean;
  readonly replaced: boolean;
}

interface WorldDraft {
  readonly kinds: Record<string, WorldEntry>;
  readonly defaults: Record<string, string>;
  fallback?: Kind;
  /** The part that owns each verb. */
  readonly owners: Map<string, WorldPart>;
  readonly entries: VerbEntry[];
}

function worldDraft(): WorldDraft {
  return { kinds: {}, defaults: {}, owners: new Map(), entries: [] };
}

interface KindTable {
  readonly kinds: Readonly<Record<string, WorldEntry>>;
  readonly fallback?: Kind;
}

/**
 * This function gives a copy of a table with a change to the kind at a path, as `replaces` names the path. It gives
 * `undefined` when no kind is at the path. An alias is not a kind.
 */
function changeKind<T extends KindTable>(table: T, path: MergePath, change: (kind: Kind) => Kind): T | undefined {
  const [first, key, ...rest] = path;
  if (String(first) === "fallback" && key === undefined) return table.fallback === undefined ? undefined : { ...table, fallback: change(table.fallback) };
  if (String(first) !== "kinds" || key === undefined) return undefined;
  const entry = own(table.kinds, String(key));
  const next = rest.length === 0 ? (isKind(entry) ? change(entry) : undefined) : isNamespace(entry) ? changeKind(entry, rest, change) : undefined;
  if (next === undefined) return undefined;
  const kinds = { ...table.kinds };
  setOwn(kinds, String(key), next);
  return { ...table, kinds };
}

/**
 * This function adds the entries of `extends` to the kinds of a draft. A later part can give the kind, thus this step
 * reads the whole draft. Without `m`, it reports no conflict: a function part sees the entries of the parts before it.
 */
function addVerbs(draft: WorldDraft, m?: Merger): KindTable {
  let table: KindTable = draft.fallback === undefined ? { kinds: draft.kinds } : { kinds: draft.kinds, fallback: draft.fallback };
  for (const entry of draft.entries) {
    if (!entry.allowed && !entry.replaced) {
      m?.clash(entry.path, entry.part, "A part adds a verb that it does not own to a kind that it does not give.");
      continue;
    }
    const next = changeKind(table, entry.kind, (kind) => {
      const verbs: Record<string, string> = { ...kind.verbs };
      const earlier = own(verbs, entry.verb);
      if (earlier === undefined) m?.give(entry.path, entry.part);
      else if (entry.replaced) m?.replace(entry.path, entry.part);
      else if (earlier !== entry.code) m?.clash(entry.path, entry.part, "Two parts give two different evaluators for this verb of this kind.");
      if (earlier === undefined || entry.replaced) setOwn(verbs, entry.verb, entry.code);
      return { ...kind, verbs };
    });
    if (next !== undefined) table = next;
    else if (!entry.replaced) m?.clash(entry.path, entry.part, "A part adds a verb to a path without a kind.");
  }
  return table;
}

function worldOf(draft: WorldDraft, m?: Merger): World {
  const table = addVerbs(draft, m);
  const world = { kinds: { ...table.kinds }, defaults: { ...draft.defaults } };
  return table.fallback === undefined ? world : { ...world, fallback: table.fallback };
}

/** This function records the verbs that a part owns, and the entries that it adds to kinds. */
function mergeVerbs(m: Merger, draft: WorldDraft, part: WorldPart, index: number, replaces: ReadonlySet<string>, base: MergePath): void {
  const owned = part.verbs ?? [];
  for (const verb of owned) {
    const path = [...base, "verbs", verb];
    const owner = draft.owners.get(verb);
    if (replaces.has(keyOf(path))) {
      draft.owners.set(verb, part);
      m.replace(path, index);
    } else if (KERNEL_VERBS.has(verb)) {
      m.clash(path, index, "The kernel owns this verb.");
    } else if (owner === undefined) {
      draft.owners.set(verb, part);
      m.give(path, index);
    } else if (!same(owner, part)) {
      m.clash(path, index, "Two parts own this verb.");
    }
  }
  const table: KindTable = part.fallback === undefined ? { kinds: part.kinds ?? {} } : { kinds: part.kinds ?? {}, fallback: part.fallback };
  for (const { kind, verbs } of part.extends ?? []) {
    const gives = changeKind(table, kind, (found) => found) !== undefined;
    for (const verb of Object.keys(verbs)) {
      const code = verbs[verb];
      if (code === undefined) continue;
      const path = [...base, ...kind, "verbs", verb];
      draft.entries.push({ kind, verb, code, path, part: index, allowed: gives || owned.includes(verb), replaced: replaces.has(keyOf(path)) });
    }
  }
}

function mergeWorldInto(m: Merger, draft: WorldDraft, part: WorldPart | undefined, index: number, replaces: ReadonlySet<string>, base: MergePath): void {
  if (part === undefined) return;
  if (part.kinds !== undefined) mergeEntries(m, draft.kinds, part.kinds, [...base, "kinds"], index, replaces);
  const defaults = part.defaults ?? {};
  for (const verb of Object.keys(defaults)) {
    mergeLeaf(m, draft.defaults, verb, defaults[verb], [...base, "defaults", verb], index, replaces, Object.is, "Two parts give two different defaults for this verb.");
  }
  const fallback = mergeFallback(m, draft.fallback, part.fallback, [...base, "fallback"], index, replaces);
  if (fallback !== undefined) draft.fallback = fallback;
  mergeVerbs(m, draft, part, index, replaces, base);
}

/**
 * This function merges worlds into one world, in the order of the parts. It does not change a part.
 *
 * - Two entries that are equal by `docEquals` give one entry.
 * - Two namespaces merge key by key, at each depth. Their fallbacks merge as each other entry.
 * - The defaults merge verb by verb, and the world keeps one fallback.
 * - Each other pair of entries at one path is a conflict, unless the later part names the path in `replaces`.
 *   Then the later entry wins, with no merge below it.
 * - The entries of `extends` join their kinds after each part, thus the order of the parts does not change them. A
 *   verb that a part does not own on a kind that it does not give is a conflict (COMPOSE.PIRACY).
 *
 * A part can be a function of the merge of the parts before it (`prev`, as an overlay of Nix). Thus a part can read
 * the entry that it replaces.
 *
 * @param parts - The worlds, or functions that give a world from the merge before them.
 * @returns The world. It has no `replaces`.
 * @throws {MergeError} The merge has a conflict. The error lists each conflict.
 */
export function mergeWorlds(...parts: readonly (WorldPart | ((prev: World) => WorldPart))[]): World {
  const m = new Merger();
  const draft = worldDraft();
  parts.forEach((input, index) => {
    const part = typeof input === "function" ? input(worldOf(draft)) : input;
    mergeWorldInto(m, draft, part, index, new Set((part.replaces ?? []).map(keyOf)), []);
  });
  const world = worldOf(draft, m);
  if (m.conflicts.length > 0) throw new MergeError(m.conflicts);
  return world;
}

/** The fields of a machine that merge by their own rules. Each other field is one value, or a conflict. */
const TABLES = /* @__PURE__ */ new Set(["world", "evaluators", "runners", "derefs", "walkers", "domains", "known", "facts", "replaces"]);

interface MachineDraft {
  readonly world: WorldDraft;
  readonly evaluators: Record<string, Evaluator>;
  runners?: Record<string, Runner>;
  derefs?: Record<string, DerefCode>;
  walkers?: Record<string, Walker>;
  domains?: Record<string, Domain>;
  readonly hooks: { readonly part: number; readonly known: Known }[];
  readonly factHooks: { readonly part: number; readonly facts: Facts }[];
  /** The last part that replaced the code of each evaluator name. */
  readonly replaced: Map<string, number>;
  readonly rest: Record<string, unknown>;
  readonly parts: MachinePart[];
}

/**
 * This function composes the hooks `known` in the order of their parts. The first answer that is not `true` wins. A
 * hook does not answer for an evaluator name whose code a later part replaces.
 */
function composeKnown(hooks: readonly { readonly part: number; readonly known: Known }[], replaced: ReadonlyMap<string, number>): Known | undefined {
  const first = hooks[0];
  if (first === undefined) return undefined;
  if (hooks.length === 1 && replaced.size === 0) return first.known;
  const list = [...hooks];
  const last = new Map(replaced);
  return (path, evaluator) => {
    const after = last.get(evaluator);
    for (const hook of list) {
      if (after !== undefined && hook.part < after) continue;
      const answer = hook.known(path, evaluator);
      if (answer !== true) return answer;
    }
    return true;
  };
}

/**
 * This function composes the hooks `facts` in the order of their parts. The first answer that is not `undefined`
 * wins. A hook does not answer for a name whose code a later part replaces (D24).
 */
function composeFacts(hooks: readonly { readonly part: number; readonly facts: Facts }[], replaced: ReadonlyMap<string, number>): Facts | undefined {
  const first = hooks[0];
  if (first === undefined) return undefined;
  if (hooks.length === 1 && replaced.size === 0) return first.facts;
  const list = [...hooks];
  const last = new Map(replaced);
  return (path, code) => {
    const after = last.get(code);
    for (const hook of list) {
      if (after !== undefined && hook.part < after) continue;
      const answer = hook.facts(path, code);
      if (answer !== undefined) return answer;
    }
    return undefined;
  };
}

function machineOf(draft: MachineDraft, m?: Merger): Machine {
  const known = composeKnown(draft.hooks, draft.replaced);
  const facts = composeFacts(draft.factHooks, draft.replaced);
  return {
    ...draft.rest,
    world: worldOf(draft.world, m),
    evaluators: { ...draft.evaluators },
    ...(draft.runners === undefined ? {} : { runners: { ...draft.runners } }),
    ...(draft.derefs === undefined ? {} : { derefs: { ...draft.derefs } }),
    ...(draft.walkers === undefined ? {} : { walkers: { ...draft.walkers } }),
    ...(draft.domains === undefined ? {} : { domains: { ...draft.domains } }),
    ...(known === undefined ? {} : { known }),
    ...(facts === undefined ? {} : { facts }),
  };
}

/** This function merges the evaluators and the runners of a part. The evaluator and the runner of a name are its code. */
function mergeCode(m: Merger, draft: MachineDraft, part: MachinePart, index: number, replaces: ReadonlySet<string>): void {
  if (part.runners !== undefined) draft.runners ??= {};
  const names = new Set([...Object.keys(part.evaluators ?? {}), ...Object.keys(part.runners ?? {})]);
  for (const name of names) {
    const evaluator = own(part.evaluators, name);
    const runner = own(part.runners, name);
    if (evaluator === undefined && runner === undefined) continue;
    const evaluatorPath = ["evaluators", name];
    const runnerPath = ["runners", name];
    if (replaces.has(keyOf(evaluatorPath)) || replaces.has(keyOf(runnerPath))) {
      // The part replaces the code of the name: the evaluator and the runner of the earlier parts go.
      if (evaluator === undefined) delete draft.evaluators[name];
      else setOwn(draft.evaluators, name, evaluator);
      if (runner !== undefined) setOwn((draft.runners ??= {}), name, runner);
      else if (draft.runners !== undefined) delete draft.runners[name];
      m.replace(evaluatorPath, index);
      m.replace(runnerPath, index);
      draft.replaced.set(name, index);
      continue;
    }
    mergeLeaf(m, draft.evaluators, name, evaluator, evaluatorPath, index, NONE, Object.is, "Two parts give two different evaluators for this name.");
    if (runner !== undefined) mergeLeaf(m, (draft.runners ??= {}), name, runner, runnerPath, index, NONE, Object.is, "Two parts give two different runners for this name.");
  }
}

/** A runner hides the evaluator of its name. Thus a name with a runner and an evaluator needs one part that gives both. */
function checkHidden(m: Merger, draft: MachineDraft): void {
  const runners = draft.runners ?? {};
  for (const name of Object.keys(runners)) {
    const runner = runners[name];
    const evaluator = own(draft.evaluators, name);
    if (runner === undefined || evaluator === undefined) continue;
    if (draft.parts.some((part) => own(part.evaluators, name) === evaluator && own(part.runners, name) === runner)) continue;
    const a = m.sourceOf(["evaluators", name]);
    const b = m.sourceOf(["runners", name]);
    m.conflicts.push({
      path: ["runners", name],
      parts: [Math.min(a, b), Math.max(a, b)],
      reason: "The runner of one part hides the evaluator of the other part, because a runner wins over an evaluator of its name.",
    });
  }
}

/**
 * This function merges machines into one machine, in the order of the parts. It does not change a part.
 *
 * - The worlds merge with the rules of `mergeWorlds`. The paths of their conflicts start with `"world"`.
 * - The tables `evaluators`, `runners`, `derefs` and `walkers` merge name by name. A function is equal only to itself.
 * - The table `domains` merges name by name. Two domains with the same test, parents and summary give one domain (D22).
 * - The evaluator and the runner of a name are its code. A replacement of the name replaces both.
 * - A runner hides the evaluator of its name. Thus one part must give both, or the merge gives a conflict.
 * - The hooks `known` compose in the order of the parts. A hook does not answer for a name that a later part replaces.
 *   The hooks `facts` compose the same way, and the first answer that is not `undefined` wins.
 * - Each other field, for example `permits`, `adopt`, `roots`, `plain`, `maxDepth` or `maxWork`, is one value. Two different
 *   values are a conflict. An absent field has no value.
 *
 * A conflict stops the merge, unless the later part names its path in `replaces`. A part can be a function of the
 * merge of the parts before it (`prev`, as an overlay of Nix). Thus a part can wrap the code that it replaces.
 *
 * @param parts - The machines, or functions that give a machine from the merge before them.
 * @returns The machine.
 * @throws {MergeError} The merge has a conflict. The error lists each conflict.
 */
export function mergeMachines(...parts: readonly (MachinePart | ((prev: Machine) => MachinePart))[]): Machine {
  const m = new Merger();
  const draft: MachineDraft = { world: worldDraft(), evaluators: {}, hooks: [], factHooks: [], replaced: new Map(), rest: {}, parts: [] };
  parts.forEach((input, index) => {
    const part = typeof input === "function" ? input(machineOf(draft)) : input;
    draft.parts.push(part);
    const replaces = new Set([...(part.replaces ?? []), ...(part.world?.replaces ?? []).map((path) => ["world", ...path])].map(keyOf));
    mergeWorldInto(m, draft.world, part.world, index, replaces, ["world"]);
    mergeCode(m, draft, part, index, replaces);
    if (part.derefs !== undefined) {
      const derefs = (draft.derefs ??= {});
      for (const name of Object.keys(part.derefs)) mergeLeaf(m, derefs, name, part.derefs[name], ["derefs", name], index, replaces, Object.is, "Two parts give two different deref codes for this name.");
    }
    if (part.walkers !== undefined) {
      const walkers = (draft.walkers ??= {});
      for (const name of Object.keys(part.walkers)) mergeLeaf(m, walkers, name, part.walkers[name], ["walkers", name], index, replaces, Object.is, "Two parts give two different walkers for this name.");
    }
    if (part.domains !== undefined) {
      const domains = (draft.domains ??= {});
      for (const name of Object.keys(part.domains)) mergeLeaf(m, domains, name, part.domains[name], ["domains", name], index, replaces, sameDomain, domainClash, domainOfBoth);
    }
    if (part.known !== undefined && !draft.hooks.some((hook) => hook.known === part.known)) draft.hooks.push({ part: index, known: part.known });
    if (part.facts !== undefined && !draft.factHooks.some((hook) => hook.facts === part.facts)) draft.factHooks.push({ part: index, facts: part.facts });
    const fields = part as Readonly<Record<string, unknown>>;
    for (const key of Object.keys(fields)) {
      if (TABLES.has(key)) continue;
      mergeLeaf(m, draft.rest, key, fields[key], [key], index, replaces, key === "roots" ? sameRoots : same, `Two parts give two different values for ${key}.`);
    }
  });
  checkHidden(m, draft);
  const machine = machineOf(draft, m);
  if (m.conflicts.length > 0) throw new MergeError(m.conflicts);
  return machine;
}

/** This function removes the entry at a path from a table of entries. It gives the same table when no entry is there. */
function removeEntry(entries: Readonly<Record<string, WorldEntry>>, path: readonly Key[]): Readonly<Record<string, WorldEntry>> {
  const [first, ...rest] = path;
  if (first === undefined) return entries;
  const key = String(first);
  const entry = own(entries, key);
  if (entry === undefined) return entries;
  let next: WorldEntry | undefined;
  if (rest.length > 0) {
    if (!isNamespace(entry)) return entries;
    if (rest.length === 1 && String(rest[0]) === "fallback") {
      if (entry.fallback === undefined) return entries;
      next = { kinds: entry.kinds };
    } else {
      if (String(rest[0]) !== "kinds") return entries;
      const kinds = removeEntry(entry.kinds, rest.slice(1));
      if (kinds === entry.kinds) return entries;
      next = entry.fallback === undefined ? { kinds } : { kinds, fallback: entry.fallback };
    }
  }
  const out: Record<string, WorldEntry> = { ...entries };
  if (next === undefined) delete out[key];
  else setOwn(out, key, next);
  return out;
}

/**
 * This function removes entries from a world, for a language that restricts another language. A path names an entry
 * as `replaces` names it, for example `["kinds", "fn"]`, `["kinds", "ops", "kinds", "mul"]`,
 * `["kinds", "ops", "fallback"]`, `["defaults", "view"]` or `["fallback"]`. A path that names no entry changes
 * nothing. The function does not change the world.
 *
 * A removed kind gives `#KIND?`, also through an alias to it. A namespace without its fallback knows only its own keys.
 * A world without its fallback is closed.
 *
 * @param world - The world.
 * @param paths - The paths of the entries to remove.
 * @returns The world without the entries.
 */
export function restrictWorld(world: World, paths: readonly MergePath[]): World {
  let kinds = world.kinds;
  const defaults: Record<string, string> = { ...world.defaults };
  let fallback = world.fallback;
  for (const path of paths) {
    const [first, ...rest] = path.map(String);
    if (first === "kinds") kinds = removeEntry(kinds, rest);
    else if (first === "defaults" && rest.length === 1) delete defaults[rest[0] as string];
    else if (first === "fallback" && rest.length === 0) fallback = undefined;
  }
  const out = { kinds: { ...kinds }, defaults };
  return fallback === undefined ? out : { ...out, fallback };
}

/** The tables of the code of a machine, as the paths of a restriction name them. */
const CODE_TABLES = ["evaluators", "runners", "derefs", "walkers", "domains"] as const;

/**
 * This function removes entries from a machine, for a language that restricts another language. A path names an
 * entry as `replaces` names it:
 *
 * - A path that starts with `"world"` removes an entry of the world, with the rules of `restrictWorld`.
 * - `["evaluators", name]` or `["runners", name]` removes the code of the name: its evaluator and its runner.
 * - `["derefs", name]`, `["walkers", name]` and `["domains", name]` remove one entry of their tables.
 *
 * A path that names no entry changes nothing. The function does not change the machine. An own entry names an
 * evaluator directly, thus only a machine without the code of a name refuses each document that names it.
 *
 * @param machine - The machine.
 * @param paths - The paths of the entries to remove.
 * @returns The machine without the entries.
 */
export function restrictMachine(machine: Machine, paths: readonly MergePath[]): Machine {
  const world = paths.filter((path) => String(path[0]) === "world").map((path) => path.slice(1));
  const tables: Record<(typeof CODE_TABLES)[number], Record<string, unknown> | undefined> = {
    evaluators: { ...machine.evaluators },
    runners: machine.runners === undefined ? undefined : { ...machine.runners },
    derefs: machine.derefs === undefined ? undefined : { ...machine.derefs },
    walkers: machine.walkers === undefined ? undefined : { ...machine.walkers },
    domains: machine.domains === undefined ? undefined : { ...machine.domains },
  };
  for (const path of paths) {
    const [table, name, ...rest] = path.map(String);
    if (name === undefined || rest.length > 0 || !(CODE_TABLES as readonly (string | undefined)[]).includes(table)) continue;
    // The evaluator and the runner of a name are its code, as for a replacement (MACHINE.RUNNER).
    const from = table === "evaluators" || table === "runners" ? ["evaluators", "runners"] : [table as string];
    for (const key of from) {
      const entries = tables[key as (typeof CODE_TABLES)[number]];
      if (entries !== undefined) delete entries[name];
    }
  }
  return {
    ...machine,
    world: world.length === 0 ? machine.world : restrictWorld(machine.world, world),
    evaluators: tables.evaluators as Machine["evaluators"],
    ...(tables.runners === undefined ? {} : { runners: tables.runners as NonNullable<Machine["runners"]> }),
    ...(tables.derefs === undefined ? {} : { derefs: tables.derefs as NonNullable<Machine["derefs"]> }),
    ...(tables.walkers === undefined ? {} : { walkers: tables.walkers as NonNullable<Machine["walkers"]> }),
    ...(tables.domains === undefined ? {} : { domains: tables.domains as NonNullable<Machine["domains"]> }),
  };
}
