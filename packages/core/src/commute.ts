import type { Cap } from "./deref.ts";
import type { Json, Key } from "./doc.ts";
import { type EffectsOptions, EACH_CAP, reaching } from "./effects.ts";
import { type Machine, partCaps, permits } from "./evaluate.ts";
import { factsOf } from "./facts.ts";
import type { EffectUse, StepSpec } from "./order.ts";
import { type PartSlot, headerName, partsOf, pathMatches, rulesCover, splitParts, valueAt } from "./parts.ts";
import { type DocVisit, walk } from "./static.ts";
import { type Kind, type World, lookupKind } from "./world.ts";

/*
 * The equations of effects (S4, R2 P6, D298). The contract of an effect kind declares which effects commute with it.
 * The functions here read the declarations and the documents, and `order.ts` drops the edges between the steps whose
 * effects commute. Each unknown thing keeps the written order: a kind without a declaration, a computed key, code that
 * no contract describes.
 */

/** This function gives the plain data at a path of the document of an effect. The result of a part is not known before the run. */
function dataAt(kind: Kind, use: EffectUse, path: readonly Key[]): string | number | boolean | undefined {
  if (use.value === undefined) return undefined;
  const split = splitParts(kind.parts, use.value);
  if (!split.ok) return undefined;
  const inPart = split.parts.some((part) => part.path.length <= path.length && pathMatches(part.path, path.slice(0, part.path.length)));
  if (inPart) return undefined;
  const at = valueAt(use.value, path);
  return typeof at === "string" || typeof at === "number" || typeof at === "boolean" ? at : undefined;
}

/** This function tells if two known values name different things. A text and a number can name the same key in a store. */
function apart(a: string | number | boolean | undefined, b: string | number | boolean | undefined): boolean {
  return a !== undefined && typeof a === typeof b && a !== b;
}

/** This function tells if the contract of the first effect declares that it commutes with the second effect. */
function declares(world: World, a: EffectUse, b: EffectUse): boolean {
  const found = lookupKind(world, a.kind);
  if (!found.ok) return false;
  const other = lookupKind(world, b.kind);
  return (found.kind.commutes ?? []).some((rule) => {
    if (!permits([rule.with], b.kind)) return false;
    const path = rule.apart;
    return path === undefined || (other.ok && apart(dataAt(found.kind, a, path), dataAt(other.kind, b, path)));
  });
}

/**
 * This function tells if two effects commute (EFFECT.COMMUTE, S4, D298). They commute when the contract of one of the
 * two kinds declares it in the field `commutes`. A rule with `apart` needs plain data at its path in both documents,
 * and the two values must be different.
 *
 * @param world - The world of the effect kinds.
 * @param a - The first effect.
 * @param b - The second effect.
 * @returns `true` when the order of the two effects changes nothing.
 */
export function effectsCommute(world: World, a: EffectUse, b: EffectUse): boolean {
  return declares(world, a, b) || declares(world, b, a);
}

/**
 * This function makes the relation of the steps that commute, for `effectEdges`, `isAllowedOrder` and `layers`
 * (ORDER.COMMUTE). Two steps commute when each effect of one commutes with each effect of the other. A step without
 * the field `effects` commutes with no step that has an effect.
 *
 * @param world - The world of the effect kinds.
 * @returns The relation.
 */
export function stepsCommute(world: World): (a: StepSpec, b: StepSpec) => boolean {
  return (a, b) => a.effects !== undefined && b.effects !== undefined && usesCommute(world, a.effects, b.effects) === undefined;
}

/** This function gives the first two effects of two lists that do not commute. */
function usesCommute(world: World, a: readonly EffectUse[], b: readonly EffectUse[]): readonly [EffectUse, EffectUse] | undefined {
  for (const first of a) for (const second of b) if (!effectsCommute(world, first, second)) return [first, second];
  return undefined;
}

/** This function gives the effects of a document as uses. A use has the value of its document when the document has the kind of the effect. */
function usesOf(machine: Machine, doc: unknown, options: EffectsOptions): readonly EffectUse[] {
  return reaching(machine, doc, options).map(({ kind, visit }) => {
    const own = visit.typePath;
    const same = own !== undefined && own.length === kind.length && own.every((key, index) => String(key) === String(kind[index]));
    return same ? { kind, value: visit.doc.value } : { kind };
  });
}

/**
 * This function tells if a part has code that its contracts do not describe. Such code is an unknown kind, an own entry,
 * a clock, or a kind that declares neither `pure` nor an effect. It can read each name, and it can cause an unknown effect.
 */
function isOpaque(machine: Machine, part: PartSlot, options: EffectsOptions): boolean {
  let opaque = false;
  walk(
    machine.world,
    part.item,
    ({ kind, doc, declared }: DocVisit) => {
      if (kind === undefined || (!declared && doc.own !== undefined)) opaque = true;
      else if (kind.pure !== true && (kind.effects === undefined || kind.effects.length === 0)) opaque = true;
    },
    options.declaredType === undefined ? {} : { declaredType: options.declaredType },
  );
  return opaque || factsOf(machine, part.item, options.declaredType === undefined ? {} : { declaredType: options.declaredType }).volatile;
}

/** What the scope rules of a kind give each part from the parts before it. */
interface Sequence {
  /** The names that each part gets new from the part before it, for example `last`. */
  readonly fixed: ReadonlySet<string>;
  /** `true` when the name in the header of a part is a name for the later parts. */
  readonly headers: boolean;
  /** `true` when a rule takes the names from another place. A read of a name then follows each earlier part. */
  readonly other: boolean;
}

function sequenceOf(kind: Kind | undefined): Sequence {
  const fixed = new Set<string>();
  let headers = false;
  let other = false;
  for (const { names, sequential } of kind?.scope ?? []) {
    if (sequential !== true) continue;
    if ("headers" in names) headers = true;
    else if ("fixed" in names) for (const name of names.fixed) fixed.add(name);
    else other = true;
  }
  return { fixed, headers, other };
}

/**
 * This function gives the parts of a document as steps, for the functions of `order.ts` (ORDER.STEPS, S4, D298). The
 * name of a step is the path of its part, for example `0`. The step reads each earlier step whose result it uses. Such
 * a read has the name in the header of that step, or a fixed name, for example `last`. The field `effects` has the
 * declared effects of the part that can reach the host.
 *
 * A step that the contracts do not describe reads each earlier step, and it has an effect with no list. Thus it keeps
 * its place. The function examines the document alone, without the handlers and the capabilities around it.
 *
 * @param machine - The world and its contracts.
 * @param doc - The document, for example a sequence.
 * @param options - The type of a bare root value and the capabilities at the root.
 * @returns The steps, in the written order. A document without a readable value has no step.
 */
export function stepsOf(machine: Machine, doc: unknown, options: EffectsOptions = {}): readonly StepSpec[] {
  const own = partsOf(machine.world, doc, options.declaredType);
  if (!own.ok || !own.split.ok) return [];
  const { kind, split } = own;
  const sequence = sequenceOf(kind);
  const ids: string[] = [];
  // The last step with each name in its header.
  const named = new Map<string, string>();
  return split.parts.map((part) => {
    const typed = part.of === undefined ? {} : { declaredType: part.of };
    const caps = partCaps(kind?.caps, part.path, options.caps ?? EACH_CAP);
    const opaque = isOpaque(machine, part, typed);
    const reads = new Set<string>();
    const all = (): void => {
      for (const id of ids) reads.add(id);
    };
    if (opaque) all();
    else {
      const previous = ids[ids.length - 1];
      for (const read of factsOf(machine, part.item, typed).reads) {
        if (read.root !== "names") continue;
        const name = read.keys[0];
        if (name === undefined || sequence.other) all();
        else if (previous !== undefined && sequence.fixed.has(String(name))) reads.add(previous);
        else if (sequence.headers) {
          const from = named.get(String(name));
          if (from !== undefined) reads.add(from);
        }
      }
    }
    const effects = usesOf(machine, part.item, { ...typed, caps });
    const step: StepSpec = opaque ? { id: part.key, reads: [...reads], effect: true } : { id: part.key, reads: [...reads], effect: effects.length > 0, effects };
    const name = headerName(part.item);
    if (name !== undefined) named.set(name, part.key);
    ids.push(part.key);
    return step;
  });
}

/** Two parts that run at the same time, with two effects that do not commute (EFFECT.CONFLICT). */
export interface EffectConflict {
  /** The keys from the root document to the document that holds the two parts. */
  readonly place: readonly Key[];
  /** The keys from the root JSON value to that document. */
  readonly at: readonly Key[];
  /** The paths of the two parts in the value of the document, in the written order. */
  readonly parts: readonly [first: readonly Key[], second: readonly Key[]];
  /** The kinds of the two effects, as texts with dots. */
  readonly effects: readonly [first: string, second: string];
  readonly reason: string;
}

/**
 * This function finds the parts that run at the same time and whose effects do not commute (EFFECT.CONFLICT, S4,
 * D298). The order of such effects depends on the host, thus two runs can leave the host in different states. The
 * field `parallel` of a contract names the parts that the code of the kind runs at the same time.
 *
 * Each pair of parts gives at most one conflict, for its first two effects that do not commute. An effect that a
 * handler around the document answers has the clauses of the handler as its meaning, thus it commutes with nothing.
 *
 * @param machine - The world and its contracts.
 * @param doc - The document, as JSON.
 * @param options - The type of a bare root value and the capabilities at the root.
 * @returns The conflicts, in the order of the document.
 */
export function effectConflicts(machine: Machine, doc: unknown, options: EffectsOptions = {}): readonly EffectConflict[] {
  const out: EffectConflict[] = [];
  walk(
    machine.world,
    doc,
    (v) => {
      const { kind } = v;
      const rules = kind?.parallel;
      if (kind === undefined || rules === undefined) return;
      const value = v.doc.value as Json;
      const split = splitParts(kind.parts, value);
      if (!split.ok) return;
      const handled: readonly Cap[] = v.handled ?? [];
      const covered = split.parts
        .filter((part) => rulesCover(rules, kind.parts, value, part.path))
        .map((part) => ({
          part,
          uses: usesOf(machine, part.item, { ...(part.of === undefined ? {} : { declaredType: part.of }), caps: [...partCaps(kind.caps, part.path, v.caps ?? EACH_CAP), ...handled] }),
        }))
        .filter(({ uses }) => uses.length > 0);
      covered.forEach(({ part, uses }, index) => {
        for (const later of covered.slice(index + 1)) {
          const pair = handled.length > 0 ? handledPair(machine.world, handled, uses, later.uses) : usesCommute(machine.world, uses, later.uses);
          if (pair === undefined) continue;
          const effects = [pair[0].kind.join("."), pair[1].kind.join(".")] as const;
          out.push({
            place: v.place,
            at: v.at,
            parts: [part.path, later.part.path],
            effects,
            reason: `The parts ${part.key} and ${later.part.key} run at the same time, and no contract declares that their effects ${effects[0]} and ${effects[1]} commute here.`,
          });
        }
      });
    },
    { caps: options.caps ?? EACH_CAP, ...(options.declaredType === undefined ? {} : { declaredType: options.declaredType }) },
  );
  return out;
}

/** This function gives the first two effects that do not commute below a handler. An effect that the handler answers commutes with nothing. */
function handledPair(world: World, handled: readonly Cap[], a: readonly EffectUse[], b: readonly EffectUse[]): readonly [EffectUse, EffectUse] | undefined {
  for (const first of a) {
    for (const second of b) if (permits(handled, first.kind) || permits(handled, second.kind) || !effectsCommute(world, first, second)) return [first, second];
  }
  return undefined;
}
