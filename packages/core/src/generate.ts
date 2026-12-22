import { type Json, type Key, docEquals, isEnvelope, typePath } from "./doc.ts";
import { type AttributeDeclaration, type CapsRule, type Kind, type ScopeRule, type Shape, type World, type WorldEntry, isAlias, isKind, isNamespace, lookupKind } from "./world.ts";
import { pathMatches } from "./parts.ts";
import { capKeys } from "./evaluate.ts";
import { mulberry32 } from "@mark1russell7/rigor-generators";
import { ROOTS, type Root } from "./deref.ts";

/** A source of random numbers with a seed. The same seed gives the same numbers. */
export interface Random {
  /** This function gives a number from 0 up to 1, without 1. */
  next(): number;
  /** This function gives a whole number from 0 up to `below`, without `below`. */
  int(below: number): number;
  /** This function gives `true` with the chance `p`. */
  chance(p: number): boolean;
  /** This function gives one item of a list that is not empty. */
  pick<T>(items: readonly T[]): T;
}

/**
 * This function makes a source of random numbers with a seed. The numbers come from `mulberry32` of
 * `@mark1russell7/rigor-generators` (K248, D191). The draws `int`, `chance` and `pick` keep the rules of the core.
 *
 * @param seed - The seed: a whole number.
 * @returns The source.
 */
export function random(seed: number): Random {
  const next = mulberry32(seed);
  const int = (below: number): number => Math.floor(next() * below);
  return { next, int, chance: (p) => next() < p, pick: (items) => items[int(items.length)] as never };
}

/** The texts and numbers that `generate` draws from. A list that is absent or empty has the default. */
export interface GenerateAlphabet {
  /** The names that a scope rule binds, and the headers of parts. */
  readonly names?: readonly string[];
  /** The keys of maps and of JSON records. */
  readonly fields?: readonly string[];
  /** The texts of labels and of JSON values. */
  readonly texts?: readonly string[];
  /** The numbers of JSON values. */
  readonly numbers?: readonly number[];
}

/** The options of `generate`. */
export interface GenerateOptions {
  /** The seed. The same seed and the same options give the same document. */
  readonly seed: number;
  /** The types that a document can have. The default is `typesOf(world)`. A namespace with a fallback needs its keys here. */
  readonly types?: readonly (readonly Key[])[];
  /** The type of a bare root value. */
  readonly declaredType?: string;
  /** The names that the host binds at the root. */
  readonly names?: readonly string[];
  /** The deepest nesting of documents. The default is 4. */
  readonly maxDepth?: number;
  /** The most documents in one document. The default is 24. */
  readonly maxSize?: number;
  /** The most parts of a list or a map: a whole number, 0 or more. The default is 3. */
  readonly maxWidth?: number;
  /** The texts and numbers of the document. */
  readonly alphabet?: GenerateAlphabet;
  /** The chance of a malformed choice at each document. The default is 0.05. */
  readonly malformed?: number;
  /**
   * This function gives the data of a document of a type without parts, for example a number for the kind `number`.
   *
   * @param type - The keys of the type.
   * @param random - The source of random numbers.
   * @returns The data, or `undefined` for a random JSON value.
   */
  readonly data?: (type: readonly Key[], random: Random) => Json | undefined;
  /**
   * This function gives the types to prefer for a part, for example a function for the field `fn` of `call`.
   *
   * @param type - The keys of the type of the parent.
   * @param path - The path of the part in the value of the parent.
   * @returns The types, or `undefined` for no preference.
   */
  readonly hints?: (type: readonly Key[], path: readonly Key[]) => readonly (readonly Key[])[] | undefined;
  /** The evaluator names for own entries. The default is none. */
  readonly own?: readonly string[];
  /** The keys for the steps of a path after its root and its name. */
  readonly keys?: readonly Key[];
  /** The roots that a path can start at. The default is each root. */
  readonly roots?: readonly Root[];
  /** The most steps of a path after its root and its name. The default is 2. */
  readonly steps?: number;
  /**
   * This function gives the full paths that a reference in a part prefers, for example `["self", "parent", "width"]`
   * (GEN.TREES). A reference takes one of them with a chance of 0.9. The paths also hold for the documents in the
   * part, until a part in it gives its own paths.
   *
   * @param type - The keys of the type of the parent.
   * @param path - The path of the part in the value of the parent.
   * @returns The paths, or `undefined` for the paths of the parent.
   */
  readonly paths?: (type: readonly Key[], path: readonly Key[]) => readonly (readonly Json[])[] | undefined;
}

/**
 * This function lists the types of a world: each kind and each alias, also in a namespace. A namespace with a
 * fallback gives no types, because each key names a kind.
 *
 * @param world - The world.
 * @returns The keys of each type.
 */
export function typesOf(world: World): readonly (readonly Key[])[] {
  const out: (readonly Key[])[] = [];
  const visit = (entries: Readonly<Record<string, WorldEntry>>, prefix: readonly Key[]): void => {
    for (const key of Object.keys(entries)) {
      const entry = entries[key];
      if (isKind(entry) || isAlias(entry)) out.push([...prefix, key]);
      else if (isNamespace(entry)) visit(entry.kinds, [...prefix, key]);
    }
  };
  visit(world.kinds, []);
  return out;
}

const NAMES = ["a", "b", "x", "n", "last", "__proto__"] as const;
const FIELDS = ["a", "b", "c", "1", "__proto__"] as const;
const TEXTS = ["", "a", "text", "0"] as const;
const LABELS = ["", "a", "label"] as const;
const NUMBERS = [0, 1, 2, -1, 0.5, 1e21] as const;
const KEYS: readonly Key[] = ["a", "b", "x", 0, 1, "0", "length", "type", "value", "parent"];

/** This function tells if a kind can be a leaf: it needs no part. */
function leafKind(kind: Kind | undefined): boolean {
  const shape = kind?.parts;
  return shape === undefined || shape.shape === "none" || shape.shape === "list" || shape.shape === "map" || shape.shape === "text" || shape.shape === "number" || shape.shape === "one";
}

/** A position of a document: the type that it declares, the kinds that it permits, the names that it sees and its depth. */
interface Position {
  readonly declared: string | undefined;
  readonly kinds: readonly (readonly Key[])[] | undefined;
  readonly names: readonly string[];
  readonly depth: number;
  readonly hint: readonly (readonly Key[])[] | undefined;
  /** The paths that a reference prefers. */
  readonly paths: readonly (readonly Json[])[] | undefined;
}

/** A capability rule that gives the parts the kinds of the clauses of its document (CAP.GRANT). */
type Grant = Extract<CapsRule, { readonly rule: "grant" }>;

/**
 * This function lists the effect kinds that the types of a generator declare, each kind one time and as keys. The
 * clauses of a handler answer these kinds (GEN.CLAUSES).
 */
function effectKindsOf(world: World, types: readonly (readonly Key[])[]): readonly (readonly string[])[] {
  const out = new Map<string, readonly string[]>();
  for (const type of types) {
    const found = lookupKind(world, type);
    const effects = found.ok ? (found.kind.effects ?? []) : [];
    for (const kind of effects === "type" ? [type.map(String)] : effects.map(capKeys)) out.set(JSON.stringify(kind), kind);
  }
  return [...out.values()];
}

/** The names that the scope rules of one document bind, and the parts that see them. */
interface Scope {
  readonly rules: readonly ScopeRule[];
  /** The names of each rule, or the names of the headers so far for a rule `headers`. */
  readonly names: string[][];
  /** The number of parts that each rule covered so far. */
  readonly covered: number[];
  /** The capability rules `grant` of the kind: they name the kinds that its clauses answer. */
  readonly grants: readonly Grant[];
  /** The effect kinds of the clauses so far. */
  readonly ops: Json[];
  /** The data of a source of names, by its path as one text. */
  readonly sources: Map<string, { readonly keys: readonly string[] } | { readonly list: readonly string[] } | { readonly text: string }>;
}

/**
 * This function builds a random document for a world from the contracts of its kinds. It reads the shapes of the
 * parts, the declared types, the permitted kinds and the names that the scope rules bind. Some choices are malformed
 * on purpose, for example an unknown kind or an unknown name under a namespace with a fallback. Other examples are a
 * value without its shape, a bare value without a type and a name that nothing binds. The depth and the size have
 * limits.
 *
 * @param world - The world.
 * @param options - The seed, the types, the limits and the data of the leaves.
 * @returns The document, as JSON.
 */
export function generate(world: World, options: GenerateOptions): unknown {
  const rng = random(options.seed);
  const types = options.types ?? typesOf(world);
  const maxDepth = options.maxDepth ?? 4;
  const maxSize = options.maxSize ?? 24;
  const maxWidth = options.maxWidth ?? 3;
  const { alphabet = {} } = options;
  const some = <T>(items: readonly T[] | undefined, usual: readonly T[]): readonly T[] => (items === undefined || items.length === 0 ? usual : items);
  const nameList = some(alphabet.names, NAMES);
  const fieldList = some(alphabet.fields, FIELDS);
  const textList = some(alphabet.texts, TEXTS);
  const labelList = some(alphabet.texts, LABELS);
  const numberList = some(alphabet.numbers, NUMBERS);
  const malformed = options.malformed ?? 0.05;
  const keys = options.keys ?? KEYS;
  const steps = options.steps ?? 2;
  const roots: readonly Root[] = options.roots ?? ROOTS;
  // A kind with the verb step walks a step document. With a default of step, each other kind walks one too (GEN.STEPS).
  const defaultStep = Object.hasOwn(world.defaults, "step");
  const stepTypes = types.filter((type) => {
    const found = lookupKind(world, type);
    return found.ok && (defaultStep || Object.hasOwn(found.kind.verbs, "step"));
  });
  // A name under each namespace with a fallback that no evaluator knows, for example ["ops", "nope"].
  const unknownNames: readonly (readonly Key[])[] = Object.keys(world.kinds)
    .filter((key) => {
      const entry = world.kinds[key];
      return isNamespace(entry) && entry.fallback !== undefined;
    })
    .map((key) => [key, "nope"]);
  const effectKinds = effectKindsOf(world, types);
  // A part under the clauses of a handler prefers a kind that causes an effect, thus the clauses have work.
  const effectTypes = types.filter((type) => {
    const found = lookupKind(world, type);
    return found.ok && found.kind.effects !== undefined && found.kind.effects.length > 0;
  });
  let size = 0;

  const kindOf = (type: readonly Key[]): Kind | undefined => {
    const found = lookupKind(world, type);
    return found.ok ? found.kind : undefined;
  };

  const anyJson = (depth = 0): Json => {
    const roll = rng.int(depth > 1 ? 6 : 8);
    if (roll === 0) return null;
    if (roll === 1) return rng.chance(0.5);
    if (roll === 2) return rng.pick(numberList);
    if (roll === 3) return rng.pick(textList);
    if (roll === 4) return rng.int(10);
    if (roll === 5) return rng.pick(nameList);
    if (roll === 6) return Array.from({ length: rng.int(3) }, () => anyJson(depth + 1));
    const out: Record<string, Json> = {};
    for (let index = rng.int(3); index > 0; index -= 1) Object.defineProperty(out, rng.pick(fieldList), { value: anyJson(depth + 1), enumerable: true, writable: true, configurable: true });
    return out;
  };

  const dataOf = (type: readonly Key[]): Json => options.data?.(type, rng) ?? anyJson();

  const renderType = (type: readonly Key[]): Json => {
    const roll = rng.next();
    if (roll < 0.06) return { type: "ref", value: ["world", ...type] };
    if (type.length === 1 && roll < 0.8) return type[0] as Json;
    return [...type];
  };

  const permitted = (type: readonly Key[], kinds: readonly (readonly Key[])[] | undefined): boolean =>
    kinds === undefined || kinds.some((kind) => kind.length <= type.length && kind.every((key, index) => String(key) === String(type[index])));

  const pickName = (names: readonly string[]): string => (names.length === 0 || rng.chance(malformed) ? rng.pick(["unbound", "zz"]) : rng.pick(names));

  const someNames = (): string[] => {
    const out = new Set<string>();
    for (let index = 1 + rng.int(2); index > 0; index -= 1) out.add(rng.pick(nameList));
    return [...out];
  };

  const envelope = (type: readonly Key[], value: Json, header?: string): Json => {
    const out: Record<string, Json> = { type: renderType(type), value };
    if (header !== undefined) out["name"] = header;
    if (options.own !== undefined && options.own.length > 0 && rng.chance(0.03)) {
      const code = rng.pick(options.own);
      // The code of a kind binds the names of its scope rules (C7). An own entry of other code does not, thus a kind
      // with scope rules gets no own entry (GEN.CONTRACTS). The draws stay, thus each other document stays the same.
      if ((kindOf(type)?.scope ?? []).length === 0) out["own"] = { eval: code };
    }
    return out;
  };

  /**
   * A path from a root (D10). It uses the names in scope, and sometimes a step document. The kind of a step document
   * has the verb `step`, or the default of the world for `step` serves it.
   */
  const pathFor = (pos: Position, refKind: Kind | undefined): Json => {
    if (rng.chance(malformed)) return rng.pick<Json>(["names", [], { names: "a" }, ["nowhere", "a"]]);
    if (pos.paths !== undefined && pos.paths.length > 0 && rng.chance(0.9)) return [...rng.pick(pos.paths)];
    const others = roots.filter((name) => name !== "names");
    const named = roots.includes("names") && pos.names.length > 0 && (others.length === 0 || rng.chance(0.75));
    const root = named || others.length === 0 ? "names" : rng.pick(others);
    const path: Json[] = [root];
    if (root === "names") path.push(pickName(pos.names));
    if (root === "world") path.push(String(rng.pick(types)[0]));
    for (let index = rng.int(steps + 1); index > 0; index -= 1) {
      if (stepTypes.length > 0 && rng.chance(0.2)) {
        const type = rng.pick(stepTypes);
        const kind = kindOf(type);
        // With a deep shape of the kind ref, the value of a step document can hold parts.
        const value = refKind?.parts?.shape === "deep" && kind?.parts !== undefined ? valueOf(kind.parts, [], { ...pos, depth: pos.depth + 1 }, emptyScope()) : dataOf(type);
        path.push({ type: renderType(type), value });
      } else {
        path.push(rng.pick(keys) as Json);
      }
    }
    return path;
  };

  const emptyScope = (): Scope => ({ rules: [], names: [], covered: [], grants: [], ops: [], sources: new Map() });

  /**
   * The effect kind of a clause (GEN.CLAUSES): a kind that the types declare, or a kind above it, as a text or as
   * keys. It can be the kind of an earlier clause of the same handler. Then the first clause must answer the effect.
   */
  const opFor = (scope: Scope): Json => {
    if (rng.chance(malformed)) return rng.pick<Json>([3, null, ["a", null]]);
    const again = scope.ops.length > 0 && rng.chance(0.3);
    const kind = effectKinds.length === 0 ? ["a"] : rng.pick(effectKinds);
    const above = rng.chance(0.3) ? kind.slice(0, rng.int(kind.length)) : kind;
    // A key with a dot has no form as one text, and the text of no keys names the kind of one empty key.
    const asText = above.length > 0 && !above.some((key) => key.includes(".")) && rng.chance(0.5);
    const op: Json = again ? rng.pick(scope.ops) : asText ? above.join(".") : [...above];
    scope.ops.push(op);
    return op;
  };

  /** This function decides the names of the scope rules before the parts, so that each part knows what it sees. */
  const scopeOf = (kind: Kind): Scope => {
    const rules = kind.scope ?? [];
    const grants = (kind.caps ?? []).filter((rule) => rule.rule === "grant");
    const scope: Scope = { rules, names: [], covered: rules.map(() => 0), grants, ops: [], sources: new Map() };
    for (const rule of rules) {
      const source = rule.names;
      let names: string[] = [];
      if ("fixed" in source) names = [...source.fixed];
      else if ("keysAt" in source) {
        names = someNames();
        scope.sources.set(source.keysAt.join("."), { keys: names });
      } else if ("listAt" in source) {
        names = someNames();
        scope.sources.set(source.listAt.join("."), { list: rng.chance(malformed) ? [...names, ...names] : names });
      } else if ("textAt" in source) {
        names = [rng.pick(nameList)];
        scope.sources.set(source.textAt.join("."), { text: names[0] as string });
      }
      scope.names.push(names);
    }
    return scope;
  };

  /** The names that a part sees from the scope rules of its parent. A rule `sequential` shows only earlier names. */
  const seenBy = (scope: Scope, path: readonly Key[]): { readonly names: readonly string[]; readonly headers: boolean } => {
    const names: string[] = [];
    let headers = false;
    scope.rules.forEach((rule, index) => {
      if (!rule.in.some((pattern) => pathMatches(path, pattern))) return;
      const ruleNames = scope.names[index] ?? [];
      if ("headers" in rule.names) headers = true;
      if (rule.sequential !== true || "headers" in rule.names || (scope.covered[index] ?? 0) > 0) names.push(...ruleNames);
    });
    return { names, headers };
  };

  /** This function records the part at a path, and the header name that it got, for the rules that cover it. */
  const saw = (scope: Scope, path: readonly Key[], part: Json): void => {
    const header = isEnvelope(part) && typeof (part as { readonly name?: unknown }).name === "string" ? (part as { readonly name: string }).name : undefined;
    scope.rules.forEach((rule, index) => {
      if (!rule.in.some((pattern) => pathMatches(path, pattern))) return;
      scope.covered[index] = (scope.covered[index] ?? 0) + 1;
      if ("headers" in rule.names && header !== undefined) scope.names[index]?.push(header);
    });
  };

  const partAt = (pos: Position, scope: Scope, path: readonly Key[], spec: Extract<Shape, { readonly shape: "term" }> | { readonly shape: "term"; readonly of?: string }, parentType: readonly Key[] | undefined): Json => {
    const seen = seenBy(scope, path);
    const header = seen.headers && rng.chance(0.5) ? rng.pick(nameList) : undefined;
    const handled = scope.grants.some((rule) => rule.in === undefined || rule.in.some((pattern) => pathMatches(path, pattern)));
    const part = docAt(
      {
        declared: spec.of,
        kinds: "kinds" in spec ? spec.kinds : undefined,
        names: seen.names.length === 0 ? pos.names : [...pos.names, ...seen.names],
        depth: pos.depth + 1,
        hint: (parentType === undefined ? undefined : options.hints?.(parentType, path)) ?? (handled ? effectTypes : undefined),
        paths: (parentType === undefined ? undefined : options.paths?.(parentType, path)) ?? pos.paths,
      },
      header,
    );
    saw(scope, path, part);
    return part;
  };

  /** This function builds a value of a shape (SHAPE.*). A part is a document at the next depth. */
  const valueOf = (shape: Shape | undefined, path: readonly Key[], pos: Position, scope: Scope, type?: readonly Key[]): Json => {
    const source = scope.sources.get(path.join("."));
    if (source !== undefined && "list" in source) return [...source.list];
    if (source !== undefined && "text" in source) return source.text;
    const term = (of: string | undefined): { readonly shape: "term"; readonly of?: string } => (of === undefined ? { shape: "term" } : { shape: "term", of });
    const small = (): number => (pos.depth >= maxDepth ? 0 : size >= maxSize ? rng.int(Math.min(2, maxWidth + 1)) : rng.int(maxWidth + 1));
    // The value at the path from of a rule grant names the effect kind of a clause. The record around it is the clause.
    const within = (steps: number): boolean => scope.grants.some((rule) => rule.from.length > steps && pathMatches(path, rule.from.slice(0, rule.from.length - steps)));
    if ((shape === undefined || shape.shape === "none") && within(0)) return opFor(scope);
    if (shape === undefined || shape.shape === "none") return path.length === 0 && type !== undefined ? dataOf(type) : anyJson();
    switch (shape.shape) {
      case "term":
        return partAt(pos, scope, path, shape, type);
      case "list": {
        const items = Array.from({ length: within(2) && maxWidth > 0 ? 1 + rng.int(Math.min(3, maxWidth)) : small() }, (_, index) => valueOf(shape.item ?? term(shape.of), [...path, index], pos, scope, type));
        if (shape.distinct !== true || rng.chance(malformed)) return items;
        return items.filter((item, index) => !items.slice(0, index).some((before) => docEquals(before, item)));
      }
      case "map": {
        const out: Record<string, Json> = {};
        const names = source !== undefined && "keys" in source ? source.keys : Array.from({ length: small() }, () => rng.pick(fieldList));
        for (const key of names) Object.defineProperty(out, key, { value: valueOf(shape.item ?? term(shape.of), [...path, key], pos, scope, type), enumerable: true, writable: true, configurable: true });
        return out;
      }
      case "record": {
        const named: Readonly<Record<string, Shape>> = Array.isArray(shape.fields)
          ? Object.fromEntries((shape.fields as readonly string[]).map((name) => [name, term(shape.of)]))
          : (shape.fields as Readonly<Record<string, Shape>>);
        const fieldKeys = new Set<string>(shape.required);
        const free = Object.keys(named).filter((name) => !fieldKeys.has(name));
        // The parts of a clause are alternatives, for example do and abort of handle. Thus a clause gets one of them.
        if (within(1) && free.length > 0 && !rng.chance(malformed)) fieldKeys.add(rng.pick(free));
        else for (const name of Object.keys(named)) if (rng.chance(0.75)) fieldKeys.add(name);
        if (shape.closed !== true && shape.rest === undefined && rng.chance(0.15)) fieldKeys.add("extra");
        const ordered = rng.chance(0.2) ? [...fieldKeys].reverse() : [...fieldKeys];
        const out: Record<string, Json> = {};
        for (const key of ordered) {
          if (rng.chance(malformed / 2) && (shape.required ?? []).includes(key)) continue;
          const fieldShape = Object.hasOwn(named, key) ? named[key] : shape.rest;
          Object.defineProperty(out, key, { value: valueOf(fieldShape, [...path, key], pos, scope, type), enumerable: true, writable: true, configurable: true });
        }
        if (shape.closed === true && rng.chance(malformed)) out["stray"] = 1;
        return out;
      }
      case "deep":
        return rng.chance(0.5)
          ? [partAt(pos, scope, [...path, 0], term(shape.of), type), anyJson()]
          : { at: partAt(pos, scope, [...path, "at"], term(shape.of), type), data: anyJson() };
      case "text":
        return rng.chance(malformed) ? 1 : rng.pick(labelList);
      case "number": {
        if (rng.chance(malformed)) return "1";
        const low = shape.min ?? -2;
        const value = low + rng.int(5) + (shape.whole === true ? 0 : rng.pick([0, 0.5]));
        return shape.max !== undefined && value > shape.max ? shape.max : value;
      }
      case "one":
        return rng.chance(malformed) ? "other" : (rng.pick(shape.values) as Json);
    }
  };

  /**
   * A malformed document: an unknown kind, or an unknown name under a namespace with a fallback. It can also be a
   * bad shape, a bare value without a type, or a bad reference.
   */
  const brokenAt = (pos: Position): Json => {
    const roll = rng.int(5);
    if (roll === 0 && unknownNames.length > 0 && rng.chance(0.5)) {
      // The fallback kind answers the name, and its evaluator does not know it, for example an unknown operation.
      const type = rng.pick(unknownNames);
      const kind = kindOf(type);
      return envelope(type, kind?.parts === undefined ? dataOf(type) : valueOf(kind.parts, [], pos, scopeOf(kind), type));
    }
    if (roll === 0) return { type: rng.pick<Json>(["nothing", ["no", "such"]]), value: 1 };
    if (roll === 1) return pos.declared === undefined ? rng.pick<Json>([7, "bare", [1]]) : { type: "ref", value: ["names", "unbound"] };
    if (roll === 2) {
      const shaped = types.filter((type) => kindOf(type)?.parts !== undefined);
      if (shaped.length > 0) return envelope(rng.pick(shaped), rng.pick<Json>([7, "x", null]));
    }
    if (roll === 3) return { type: "ref", value: rng.pick<Json>([["names", "unbound"], ["nowhere"], "names"]) };
    return { type: rng.pick(types) as Json, value: anyJson() };
  };

  const docAt = (pos: Position, header?: string): Json => {
    size += 1;
    const leaf = pos.depth >= maxDepth || size >= maxSize;
    if (rng.chance(malformed)) return brokenAt(pos);
    if (pos.declared !== undefined && rng.chance(leaf ? 0.7 : 0.3)) {
      const bare = dataOf([pos.declared]);
      // A bare value with the form of an envelope is a document of its own type, and the position must permit that type.
      if (!isEnvelope(bare) || permitted(typePath(bare.type) ?? [], pos.kinds)) return bare;
    }
    let candidates = types.filter((type) => permitted(type, pos.kinds) && (!leaf || leafKind(kindOf(type))));
    if (pos.hint !== undefined && rng.chance(0.6)) {
      const hinted = candidates.filter((type) => pos.hint?.some((hint) => hint.length === type.length && hint.every((key, index) => key === type[index])));
      if (hinted.length > 0) candidates = hinted;
    }
    if (candidates.length === 0) candidates = [...types];
    const type = rng.pick(candidates);
    const kind = kindOf(type);
    if (type.length === 1 && type[0] === "ref") return envelope(type, pathFor(pos, kind), header);
    const value = kind === undefined ? dataOf(type) : valueOf(kind.parts, [], pos, scopeOf(kind), type);
    return envelope(type, value, header);
  };

  return docAt({ declared: options.declaredType, kinds: undefined, names: options.names ?? [], depth: 0, hint: undefined, paths: undefined });
}

/** The rung that an equation of a generated tree contract answers (GEN.TREES). */
export type GeneratedRung = "equations" | "down" | "at" | "default" | "higher";

/** The place of an equation in a generated tree contract: its attribute and its rung. */
export interface GeneratedEquation {
  readonly attribute: string;
  readonly rung: GeneratedRung;
  /** This value is true when the attribute declares `circular`. */
  readonly circular: boolean;
}

/** The options of `generateTreeKinds`. */
export interface TreeKindOptions {
  /** The seed. The same seed and the same options give the same kinds. */
  readonly seed: number;
  /** The number of kinds, without the kind of the generated subtrees. The default is 3. */
  readonly count?: number;
  /** The `limit` of each circular attribute. The default is no limit in the declaration. */
  readonly limit?: number;
  /**
   * This function changes each equation, for example to a document that counts its evaluations.
   *
   * @param term - The equation.
   * @param at - The attribute and the rung of the equation.
   * @returns The new equation.
   */
  readonly wrap?: (term: Json, at: GeneratedEquation) => Json;
}

/** The kinds of `generateTreeKinds`, and the options of `generate` for documents of them. */
export interface GeneratedTreeKinds {
  /** The kinds, by their names. A world with the standard kinds takes them (`STD_WORLD`). */
  readonly kinds: Readonly<Record<string, Kind>>;
  /** The options of `generate` for a world with these kinds. */
  readonly options: Omit<GenerateOptions, "seed">;
}

const numberTerm = (value: number): Json => ({ type: "number", value });
const boolTerm = (value: boolean): Json => ({ type: "bool", value });
const refTerm = (...path: readonly Json[]): Json => ({ type: "ref", value: [...path] });
const addTerm = (...items: readonly Json[]): Json => ({ type: "add", value: [...items] });
const greaterTerm = (a: Json, b: Json): Json => ({ type: "greater", value: [a, b] });
const ifTerm = (test: Json, then: Json, otherwise: Json): Json => ({ type: "if", value: { test, then, else: otherwise } });
const orTerm = (a: Json, b: Json): Json => ifTerm(a, boolTerm(true), b);
const andTerm = (a: Json, b: Json): Json => ifTerm(a, b, boolTerm(false));
const largerTerm = (a: Json, b: Json): Json => ifTerm(greaterTerm(a, b), a, b);

/** The name of the kind of the subtrees that the rung `higher` generates. */
const GENERATED_LEAF = "treeLeaf";

/**
 * This function makes random kinds of the decorated tree with tree contracts (GEN.TREES). Each kind gives the same
 * attributes, and the seed picks the rung and the equation of each of them. The contracts use each table of
 * `TreeContract`, and each field of `AttributeDeclaration`.
 *
 * The attributes have levels, and an equation reads only lower levels, its ancestors or an earlier sibling. Thus the
 * equations alone have no cycle of plain attributes:
 *
 * 1. `a` and `b` are own parts with a default, and `e` is an equation over them.
 * 2. `d` comes from `down` of the parent, and `c` is a copy of the parent.
 * 3. `f` is a fold over the children, and `t` is a collection of the subtree.
 * 4. `k` is circular. It reads no circular attribute, or it counts to a small number with its own value. `h` is a
 *    generated subtree, and the attribute `z` can come from it. The attribute `w` has a parameter, and `p` is a plain
 *    attribute that reads `w` or `k`. Both become larger with `k`.
 * 5. `r`, `s` and `m` are circular. They read each other in the node, its parent and its children. Each equation is
 *    monotone in them, and each of them has a finite number of values. Thus they always have a least fixed point.
 * 6. `q` is a plain attribute that reads the circular attributes. The parts `x` and `y` of a document read each of these
 *    attributes, and no equation reads them.
 *
 * @param options - The seed, the number of kinds, the limit of the circular attributes and a change of each equation.
 * @returns The kinds, and the options of `generate` for them.
 */
export function generateTreeKinds(options: TreeKindOptions): GeneratedTreeKinds {
  const rng = random(options.seed);
  const names = Array.from({ length: options.count ?? 3 }, (_, index) => `tree${index}`);
  const small = (): Json => numberTerm(rng.int(4));
  const own = (name: string): Json => refTerm("self", name);
  const step = (): Json => ({ type: ["tree", "at"], value: { attr: "w", args: { n: rng.int(3) } } });
  /** This function reads one of the attributes, or it gives a small number. */
  const oneOf = (attributes: readonly string[]): Json => (rng.chance(0.15) ? small() : own(rng.pick(attributes)));
  /** This function gives a number that does not become smaller when one of the attributes becomes larger. */
  const risingOf = (attributes: readonly string[]): Json => {
    const roll = rng.int(3);
    if (roll === 0) return oneOf(attributes);
    return (roll === 1 ? addTerm : largerTerm)(oneOf(attributes), oneOf(attributes));
  };
  /** This function gives a random term of a number over the attributes. */
  const numericTermOf = (attributes: readonly string[]): Json => {
    if (rng.chance(0.25)) return ifTerm(greaterTerm(oneOf(attributes), small()), oneOf(attributes), oneOf(attributes));
    return risingOf(attributes);
  };
  const LOW = ["a", "b", "e"] as const;
  const MIDDLE = [...LOW, "d", "c"] as const;
  const HIGH = [...MIDDLE, "f", "t"] as const;

  const kindOf = (leaf: boolean): Kind => {
    const equations: Record<string, Json> = {};
    const down: Record<string, Json> = {};
    const attributes: Record<string, AttributeDeclaration> = {};
    const circular = (start: Json): Pick<AttributeDeclaration, "circular"> => ({ circular: options.limit === undefined ? { start } : { start, limit: options.limit } });
    const put = (term: Json, attribute: string, rung: GeneratedRung): Json => options.wrap?.(term, { attribute, rung, circular: "krsm".includes(attribute) }) ?? term;
    const equation = (name: string, term: Json): void => {
      equations[name] = put(term, name, "equations");
    };
    const otherwise = (name: string, term: Json): Json => put(term, name, "default");

    // Level 1. A bare number in a contract gets the type of the parts of the kind.
    attributes["a"] = { default: rng.int(4) };
    attributes["b"] = { default: otherwise("b", small()) };
    equation("e", numericTermOf(["a", "b"]));
    // Level 2. A first child has no earlier sibling. A generated node has no index, thus its kind has an equation.
    const index = refTerm("names", "index");
    const before = rng.chance(0.5) ? addTerm(refTerm("names", "prev", "d"), small()) : numericTermOf(LOW);
    down["d"] = put(rng.chance(0.3) ? addTerm(refTerm("names", "child", "a"), numericTermOf(LOW)) : ifTerm(greaterTerm(index, numberTerm(0)), before, numericTermOf([...LOW, "d"])), "d", "down");
    attributes["d"] = { default: otherwise("d", small()) };
    if (leaf) equation("d", numericTermOf(LOW));
    attributes["c"] = { copy: true, default: otherwise("c", small()) };
    if (rng.chance(0.4)) equation("c", numericTermOf(LOW));
    // Level 3. A collection adds the numbers of the subtree, or it takes the largest one.
    const combine = (): Json => (rng.chance(0.5) ? addTerm(refTerm("names", "acc"), refTerm("names", "item")) : largerTerm(refTerm("names", "acc"), refTerm("names", "item")));
    attributes["f"] = { fold: { unit: numberTerm(0), combine: combine() } };
    if (rng.chance(0.4)) equation("f", numericTermOf(MIDDLE));
    attributes["t"] = { collect: { unit: numberTerm(0), combine: combine() } };
    const contributes = rng.chance(0.8) ? { t: numericTermOf(MIDDLE) } : {};
    // Level 4.
    attributes["k"] = circular(0);
    // One form counts one step in each round. Thus the plain attributes that read it change from round to round.
    equation("k", rng.chance(0.5) ? numericTermOf(HIGH) : ifTerm(greaterTerm(own("k"), small()), own("k"), addTerm(own("k"), numberTerm(1))));
    const inner = [...HIGH, "k"] as const;
    const again = refTerm("self", { type: ["tree", "at"], value: { attr: "w", args: { n: 0 } } });
    const at = { w: { params: ["n"], equation: put(ifTerm(greaterTerm(refTerm("names", "n"), numberTerm(1)), addTerm(again, small()), addTerm(refTerm("names", "n"), own("k"), risingOf(HIGH))), "w", "at") } };
    const forwards = !leaf && rng.chance(0.6);
    if (!leaf) {
      const value = { a: refTerm("self", "parent", rng.pick(HIGH)), ...(rng.chance(0.5) ? { b: rng.int(4) } : {}) };
      attributes["h"] = { higher: put({ type: ["tree", "quote"], value: { type: GENERATED_LEAF, value } }, "h", "higher") };
    }
    if (!forwards) equation("z", numericTermOf(HIGH));
    equation("p", addTerm(rng.chance(0.5) ? refTerm("self", step()) : own("k"), oneOf(HIGH)));
    // Level 5. A test prefers the plain attributes p and w, thus the equations of one round read them more than one time.
    const test = (): Json => greaterTerm(rng.chance(0.4) ? own("p") : rng.chance(0.4) ? refTerm("self", step()) : oneOf([...inner, "z"]), small());
    const truth = (): Json => rng.pick([own("r"), own("s"), greaterTerm(own("m"), small()), test(), test()]);
    const join = (): Json => {
      const parts = [truth(), truth(), truth()] as const;
      return rng.chance(0.5) ? orTerm(parts[0], rng.chance(0.5) ? andTerm(parts[1], parts[2]) : orTerm(parts[1], parts[2])) : andTerm(parts[0], orTerm(parts[1], parts[2]));
    };
    attributes["r"] = { copy: true, default: otherwise("r", rng.chance(0.5) ? own("s") : boolTerm(false)), ...circular(false) };
    if (rng.chance(0.5)) equation("r", join());
    else if (rng.chance(0.5)) down["r"] = put(orTerm(own("r"), join()), "r", "down");
    attributes["s"] = { fold: { unit: boolTerm(false), combine: orTerm(refTerm("names", "acc"), refTerm("names", "item")) }, ...circular(false) };
    if (rng.chance(0.6)) equation("s", join());
    const low = rng.int(3);
    attributes["m"] = circular(0);
    equation("m", ifTerm(rng.pick([own("r"), own("s"), join()]), numberTerm(low + rng.int(3)), numberTerm(low)));
    // Level 6.
    equation("q", ifTerm(rng.pick([own("r"), own("s")]), addTerm(own("m"), oneOf([...inner, "p", "z"])), oneOf([...inner, "m", "p"])));
    // A part with the name of an attribute hides its other rungs.
    const hidden = rng.pick(["c", "d", "f"]);
    const term: Shape = { shape: "term", of: "number" };
    return {
      verbs: { eval: "tree.node" },
      parts: { shape: "record", fields: { a: term, b: term, ...(rng.chance(0.5) ? { [hidden]: term } : {}), x: term, y: term, children: { shape: "term", kinds: [["list"]] } }, rest: term },
      caps: [{ rule: "mask" }],
      pure: true,
      lazy: [{}],
      reads: ["self"],
      tree: { equations, down, attributes, contributes, at, ...(forwards ? { forwards: "h" } : {}) },
    };
  };

  const kinds: Record<string, Kind> = Object.fromEntries(names.map((name) => [name, kindOf(false)]));
  kinds[GENERATED_LEAF] = kindOf(true);
  const nodes = names.map((name) => [name]);
  // The parts x and y read each attribute, and no equation reads them. Each other part reads only its ancestors.
  const each = [...HIGH, "k", "z", "p", "r", "s", "m", "q", step()] as const;
  const free = each.flatMap((name): (readonly Json[])[] => [["self", name], ["self", name], ["self", name], ["self", "parent", name], ["self", "children", 0, name], ["self", "h", name]]);
  const above = MIDDLE.map((name): readonly Json[] => ["self", "parent", name]);
  // An item of the list children that is not a node has the node of the list as its self.
  const inList = LOW.map((name): readonly Json[] => ["self", name]);
  const isTree = (type: readonly Key[]): boolean => type.length === 1 && Object.hasOwn(kinds, String(type[0]));
  return {
    kinds,
    options: {
      types: [...nodes, ...nodes, ["list"], ["ref"], ["ref"], ["ref"], ["add"], ["number"], ["number"]],
      roots: ["self"],
      keys: ["a", "b", "children", "parent", 0],
      data: (type, draw) => (type[0] === "number" ? draw.int(4) : undefined),
      hints: (type, path) => (type[0] === "list" ? nodes : !isTree(type) || path[0] === "children" ? undefined : path[0] === "x" || path[0] === "y" ? [["ref"]] : [["number"], ["ref"]]),
      paths: (type, path) => (!isTree(type) ? undefined : path[0] === "x" || path[0] === "y" ? free : path[0] === "b" ? [...above, ["self", "a"]] : path[0] === "children" ? inList : above),
      maxDepth: 6,
      maxSize: 30,
    },
  };
}
