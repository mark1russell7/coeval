import { type Key, isKey } from "./doc.ts";
import { type Context, type Root, type Thing, THING, type HostThing, isHostThing, isRef, resolve } from "./deref.ts";
import type { Machine } from "./evaluate.ts";
import { type DocFacts, type StaticRead, factsOf } from "./facts.ts";
import type { NodeEdge } from "./schedule.ts";
import { type DocVisit, equationsOf, walk } from "./static.ts";
import { type World, equationType } from "./world.ts";

/*
 * The edges that references in data give a graph of nodes (S1d, D289). The static facts belong to a document, thus
 * they do not show a reference in the data of the host. This file follows each static read into that data. It
 * evaluates no node: it only reads the context of each node and the literals of its document.
 */

/** A node, for the search of its edges through data. */
export interface DataNode {
  /** The document of the node. */
  readonly doc: unknown;
  /** The static facts of the document. */
  readonly facts: DocFacts;
  /** The edges of the static facts. */
  readonly edges: readonly NodeEdge[];
}

/** The place of a document or of a read: it gives the place of an edge through data. */
interface Origin {
  readonly place: readonly Key[];
  readonly at: readonly Key[];
}

/** A reference in data, with the place in the document of the node that can read it. */
interface Held {
  readonly ref: { readonly value: readonly unknown[] };
  readonly origin: Origin;
}

/** What a read of the data of the host finds. */
interface Found {
  /** The node that a reference on the path leads to, with the field. */
  readonly node?: { readonly to: string | undefined; readonly field: readonly Key[] };
  /** The references in the value that the path reaches. */
  readonly refs: readonly Held["ref"][];
  /** `true` when the read used the root `self`, thus another node can find something else. */
  readonly own: boolean;
}

const NO_REFS: readonly Held["ref"][] = /* @__PURE__ */ Object.freeze([]);

/** This function gives the text of a path of keys, or the object itself for a path with a step document. Two references with the same key read the same data. */
function keyOf(ref: Held["ref"]): unknown {
  return ref.value.every((step) => isKey(step)) ? JSON.stringify(ref.value) : ref;
}

/**
 * This function gives each reference in a value, with its own stack. A host thing gives its value, as a read of the
 * whole thing gives it. A host thing that throws gives no reference, because the read of an evaluation fails too.
 *
 * @param value - The value.
 * @param skip - The documents that are not data: the parts of a document.
 */
function refsIn(value: unknown, skip?: ReadonlySet<unknown>): readonly Held["ref"][] {
  if (typeof value !== "object" || value === null) return NO_REFS;
  const out: Held["ref"][] = [];
  const seen = new Set<unknown>();
  const todo: unknown[] = [value];
  while (todo.length > 0) {
    let here = todo.pop();
    if (typeof here !== "object" || here === null || seen.has(here)) continue;
    seen.add(here);
    if (skip?.has(here) === true) continue;
    try {
      if (isHostThing(here)) {
        here = here.toJson();
        if (typeof here !== "object" || here === null || seen.has(here)) continue;
        seen.add(here);
      }
      if (isRef(here)) out.push(here);
      const parts: readonly unknown[] = Array.isArray(here) ? here : Object.values(here as object);
      // The last part goes on the stack first, thus the references come in the order of the data.
      for (let index = parts.length - 1; index >= 0; index -= 1) if (typeof parts[index] === "object") todo.push(parts[index]);
    } catch {
      continue;
    }
  }
  return out.length === 0 ? NO_REFS : out;
}

/** This function gives each reference in the literals of a document, and of the equations of its tree kinds. A part of a document is not data. */
function literalRefs(world: World, doc: unknown, declaredType: string | undefined): readonly Held[] {
  const out: Held[] = [];
  const kinds = new Set<unknown>();
  const scan = (term: unknown, type: string | undefined, equation: Origin | undefined): void => {
    const visits: DocVisit[] = [];
    walk(world, term, (v) => void visits.push(v), type === undefined ? {} : { declaredType: type });
    const parts = new Set<unknown>(visits.map((v) => v.doc));
    for (const v of visits) {
      const origin = equation ?? { place: v.place, at: v.at };
      for (const ref of refsIn(v.doc.value, parts)) out.push({ ref, origin });
      const kind = v.kind;
      if (kind?.tree === undefined || kinds.has(kind)) continue;
      kinds.add(kind);
      for (const { term: inner } of equationsOf(kind)) scan(inner, equationType(kind), origin);
    }
  };
  scan(doc, declaredType, undefined);
  return out;
}

/** The thing at the root `world` of a search. It keeps the last node and field that a path reached, and it has no value. */
function probe(visit: (keys: readonly Key[]) => void, keys: readonly Key[] = []): HostThing {
  const next = (more: readonly Key[]): HostThing => {
    const all = [...keys, ...more];
    visit(all);
    return probe(visit, all);
  };
  return { [THING]: true, label: "nodes", deref: (key) => next([key]), toJson: () => null, resolve: (more) => ({ thing: next(more) }) };
}

/**
 * This function makes the search of the edges through data for one machine. It keeps the references of the literals
 * and the facts of each reference, thus a change of data costs only the reads of the data.
 *
 * @param machine - The world and the code.
 * @param declaredType - The type of a bare root value.
 * @returns A function that gives the edges of each node: the static edges first, then the edges through data.
 */
export function dataEdges(
  machine: Machine,
  declaredType: string | undefined,
): (nodes: ReadonlyMap<string, DataNode>, contextOf: (id: string) => Context) => ReadonlyMap<string, readonly NodeEdge[]> {
  const literals = new WeakMap<object, readonly Held[]>();
  const facts = new WeakMap<object, readonly StaticRead[]>();

  const literalsOf = (doc: unknown): readonly Held[] => {
    if (typeof doc !== "object" || doc === null) return [];
    let found = literals.get(doc);
    if (found === undefined) literals.set(doc, (found = literalRefs(machine.world, doc, declaredType)));
    return found;
  };
  const readsOf = (ref: Held["ref"]): readonly StaticRead[] => {
    let found = facts.get(ref);
    if (found === undefined) facts.set(ref, (found = factsOf(machine, ref).reads));
    return found;
  };

  return (nodes, contextOf) => {
    // A machine with plain data follows no reference (`Navigator.plain`).
    if (machine.plain === true) return new Map([...nodes].map(([id, node]) => [id, node.edges]));
    // What a read finds is the same for each node, when it does not use the root self.
    const shared = new Map<string, Found>();
    const follow = (context: Context, root: Root, keys: readonly Key[]): Found => {
      const text = JSON.stringify([root, ...keys]);
      const known = shared.get(text);
      if (known !== undefined) return known;
      let own = false;
      let node: Found["node"];
      const world = probe((reached) => {
        node = { to: String(reached[0]), field: reached.slice(1) };
      });
      const self = context.self;
      const spied: Context = {
        ...context,
        world,
        get self(): Thing {
          own = true;
          return self;
        },
      };
      let refs = NO_REFS;
      try {
        const got = resolve(machine, spied, [root, ...keys], { hops: false });
        if (got.ok && got.thing === world) node = { to: undefined, field: [] };
        else if (got.ok && node === undefined) refs = refsIn(got.thing);
      } catch {
        // The code of the host threw. The read of an evaluation fails too, thus it reaches no node after this point.
      }
      const found: Found = { ...(node === undefined ? {} : { node }), refs, own };
      if (!own) shared.set(text, found);
      return found;
    };

    const out = new Map<string, NodeEdge[]>();
    const contexts = new Map<string, Context>();
    // The references of a node that read its self. A reader of the node resolves them with its own self.
    const held = new Map<string, Map<unknown, Held["ref"]>>();
    const readers = new Map<string, Map<string, Origin>>();
    const wholes = new Map<string, Origin>();
    // The target and the field of each edge of a node, and `false` when an eager edge has them.
    const known = new Map<string, Map<string, boolean>>();
    const offered = new Map<string, Set<unknown>>();
    const todo: { readonly id: string; readonly held: Held }[] = [];

    /** This function notes that a node reads another node. The reader can then follow the references of the value. */
    const link = (id: string, to: string | undefined, origin: Origin): void => {
      const give = (from: string): void => {
        for (const ref of held.get(from)?.values() ?? []) todo.push({ id, held: { ref, origin } });
      };
      if (to === undefined) {
        if (wholes.has(id)) return;
        wholes.set(id, origin);
        for (const from of held.keys()) give(from);
        return;
      }
      let mine = readers.get(to);
      if (mine === undefined) readers.set(to, (mine = new Map()));
      if (mine.has(id)) return;
      mine.set(id, origin);
      give(to);
    };

    const add = (id: string, to: string | undefined, field: readonly Key[], lazy: boolean, read: StaticRead): void => {
      const list = out.get(id) as NodeEdge[];
      const seen = known.get(id) as Map<string, boolean>;
      const text = JSON.stringify([to ?? null, ...field]);
      // An eager edge shows the read of a lazy edge too.
      const before = seen.get(text);
      if (before === false || before === lazy) return;
      seen.set(text, lazy);
      list.push({ to, field, lazy, read, data: true });
      link(id, to, read);
    };

    for (const [id, node] of nodes) {
      out.set(id, [...node.edges]);
      contexts.set(id, contextOf(id));
      offered.set(id, new Set());
      const texts = new Map<string, boolean>();
      for (const edge of node.edges) {
        const text = JSON.stringify([edge.to ?? null, ...edge.field]);
        texts.set(text, edge.lazy && texts.get(text) !== false);
      }
      known.set(id, texts);
    }
    for (const [id, node] of nodes) {
      for (const edge of node.edges) link(id, edge.to, edge.read);
      for (const read of node.facts.reads) {
        if (read.root === "world") continue;
        const found = follow(contexts.get(id) as Context, read.root, read.keys);
        // An address does not read the value at its end, thus its edge is only possible.
        if (found.node !== undefined) add(id, found.node.to, found.node.field, read.lazy || read.address, read);
        for (const ref of found.refs) todo.push({ id, held: { ref, origin: read } });
      }
      for (const each of literalsOf(node.doc)) todo.push({ id, held: each });
    }

    // The list grows in its loop: each new edge and each new reference can lead to more.
    for (const { id, held: each } of todo) {
      const { ref, origin } = each;
      const key = keyOf(ref);
      const seen = offered.get(id) as Set<unknown>;
      if (seen.has(key)) continue;
      seen.add(key);
      let own = false;
      // Only a later step or another node follows a reference inside a value, thus each edge of it is possible.
      for (const read of readsOf(ref)) {
        const placed: StaticRead = { ...read, lazy: true, place: origin.place, at: origin.at };
        if (read.root === "world") {
          const first = read.keys[0];
          add(id, first === undefined ? undefined : String(first), read.keys.slice(1), true, placed);
          continue;
        }
        const found = follow(contexts.get(id) as Context, read.root, read.keys);
        own ||= found.own;
        if (found.node !== undefined) add(id, found.node.to, found.node.field, true, placed);
        for (const next of found.refs) todo.push({ id, held: { ref: next, origin } });
      }
      if (!own) continue;
      let mine = held.get(id);
      if (mine === undefined) held.set(id, (mine = new Map()));
      mine.set(key, ref);
      for (const [reader, place] of readers.get(id) ?? []) todo.push({ id: reader, held: { ref, origin: place } });
      for (const [reader, place] of wholes) todo.push({ id: reader, held: { ref, origin: place } });
    }
    return out;
  };
}
