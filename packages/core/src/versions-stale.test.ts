import { type Board, type BoardChange, type BoardProblem, type BoardShape, boardChanges, emptyBoard } from "@mark1russell7/board";
import { err, ok, type Result } from "@mark1russell7/optional";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type ChangeAlgebra, changeWords, changesThatMeet, decide, decideProblemText, rebaseOf } from "./versions.ts";
import { docArb, records } from "./versions.test-support.ts";
import { floorOf, scaled, seedAt } from "./corpus.test-support.ts";

/*
 * A proposal on an old base (D270). The three algebras have a different address of a change: a key, a position and an
 * id. The board algebra is the real one of its package.
 */

/** A change of a list by position. Such a change can fit a newer list and still change the wrong item. */
type ItemChange = { readonly op: "insert"; readonly index: number; readonly item: string } | { readonly op: "remove"; readonly index: number };

const lists: ChangeAlgebra<readonly string[], ItemChange, string> = {
  empty: () => [],
  diff: (before, after) => {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
    let end = 0;
    while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
    const removed = before.slice(start, before.length - end).map((): ItemChange => ({ op: "remove", index: start }));
    const inserted = after.slice(start, after.length - end).map((item, n): ItemChange => ({ op: "insert", index: start + n, item }));
    return [...removed, ...inserted];
  },
  apply: (doc, changes): Result<readonly string[], readonly string[]> => {
    const next = [...doc];
    for (const change of changes) {
      if (change.index > next.length || (change.op === "remove" && change.index === next.length)) return err([`no position ${change.index}`]);
      if (change.op === "remove") next.splice(change.index, 1);
      else next.splice(change.index, 0, change.item);
    }
    return ok(next);
  },
  read: (data) => (Array.isArray(data) ? ok(data as readonly string[]) : err(["is not a list"])),
  changeText: (change, before) => (change.op === "remove" ? `remove ${before[change.index] ?? "no item"}` : `insert ${change.item}`),
  problemText: (problem) => problem,
};

const listArb: fc.Arbitrary<readonly string[]> = fc.uniqueArray(fc.constantFrom("a", "b", "c", "d", "e"), { maxLength: 5 });

const box = (id: string, x: number, text: string): BoardShape => ({ id, layer: "main", kind: "box", rect: { x, y: 0, w: 40, h: 20 }, outline: "rect", text });

const boardArb: fc.Arbitrary<Board> = fc
  .record({
    title: fc.constantFrom("Plan", "Draft"),
    shapes: fc.uniqueArray(fc.tuple(fc.constantFrom("s1", "s2", "s3", "s4"), fc.integer({ min: 0, max: 3 }), fc.constantFrom("one", "two")), {
      maxLength: 4,
      selector: ([id]) => id,
    }),
  })
  .map(({ title, shapes }) => ({ ...emptyBoard(title), shapes: shapes.map(([id, x, text]) => box(id, x * 100, text)) }));

/** The law of a proposal on an old base, and the count of the decides that merged into a moved head. */
async function staleLaw<D, C, P>(algebra: ChangeAlgebra<D, C, P>, docs: fc.Arbitrary<D>): Promise<number> {
  let merged = 0;
  await fc.assert(
    fc.property(docs, docs, docs, fc.integer({ min: 1, max: 9 }), fc.integer({ min: 0, max: 3 }), (base, target, moved, version, later) => {
      const changes = algebra.diff(base, target);
      const head = { version: version + later, doc: later === 0 ? base : moved };
      const onBase = algebra.apply(base, changes);
      const decision = decide(algebra, head, { base: version, changes }, changes.keys());
      if (decision.tag === "err") {
        // A conflict is good. A proposal on the head version always fits.
        expect(later).toBeGreaterThan(0);
        return;
      }
      const { doc, rebased } = decision.value;
      // A result with no mark is the replay of the changes on their base.
      if (rebased === undefined) expect(ok(doc)).toEqual(onBase);
      if (later === 0) expect(rebased).toBeUndefined();
      else {
        merged += 1;
        expect(rebased).toEqual({ base: version, head: version + later, words: changeWords(algebra, head.doc, changes) });
        expect(rebased).toEqual(rebaseOf(algebra, head, { base: version, changes }));
      }
    }),
    { seed: seedAt(20261221), numRuns: scaled(400) },
  );
  return merged;
}

describe("a proposal on an old base", () => {
  it("[VER.STALE] a decide never gives another document than the replay on the base with no mark, for changes by key", async () => {
    expect(await staleLaw(records, docArb)).toBeGreaterThan(floorOf(50));
  });

  it("[VER.STALE] the law holds for changes by position, which can change the wrong item", async () => {
    expect(await staleLaw(lists, listArb)).toBeGreaterThan(floorOf(50));
  });

  it("[VER.STALE] the law holds for the change algebra of a board", async () => {
    expect(await staleLaw<Board, BoardChange, BoardProblem>(boardChanges, boardArb)).toBeGreaterThan(floorOf(50));
  });

  it("shows the changes against the head document, so a person sees the item that a change now removes", () => {
    const base = ["a", "b"];
    const proposal = { base: 1, changes: lists.diff(base, ["b"]) };
    expect(changeWords(lists, base, proposal.changes)).toEqual(["remove a"]);
    const head = { version: 2, doc: ["b"] };
    expect(rebaseOf(lists, head, proposal)).toEqual({ base: 1, head: 2, words: ["remove b"] });
    const decision = decide(lists, head, proposal, [0]);
    expect(decision.tag === "ok" && decision.value).toMatchObject({ doc: [], rebased: { base: 1, head: 2, words: ["remove b"] } });
  });

  it("shows that an old change of a board moves a shape back", () => {
    const base: Board = { ...emptyBoard("Plan"), shapes: [box("s1", 0, "one")] };
    const head: Board = { ...base, shapes: [box("s1", 300, "one")] };
    const changes = boardChanges.diff(base, { ...base, shapes: [box("s1", 0, "two")] });
    expect(changeWords(boardChanges, base, changes)).toEqual(["changed a box"]);
    expect(rebaseOf(boardChanges, { version: 5, doc: head }, { base: 4, changes })?.words).toEqual(["moved a box"]);
  });

  it("marks a decide that keeps no change too, and gives the words of each change of the proposal", () => {
    const changes = records.diff({}, { a: 1, b: 2 });
    const decision = decide(records, { version: 3, doc: { a: 7 } }, { base: 2, changes }, []);
    expect(decision.tag === "ok" && decision.value).toMatchObject({ doc: { a: 7 }, changes: [], rebased: { base: 2, head: 3, words: ["change a to 1", "add b = 2"] } });
  });

  it("gives words for a value that is not a change, and a decide with it on an old base gives a problem", () => {
    const strict: typeof lists = { ...lists, isChange: (value) => typeof (value as { index?: unknown } | null)?.index === "number", apply: (doc, all) => (all.some((one) => one === null) ? err(["is not a change"]) : lists.apply(doc, all)) };
    const changes = [null as unknown as ItemChange, { op: "insert" as const, index: 0, item: "z" }];
    expect(changeWords(strict, ["a"], changes)).toEqual(["a value that is not a change", "insert z"]);
    expect(decide(strict, { version: 2, doc: ["a"] }, { base: 1, changes }, [0, 1], ["b"])).toEqual(err({ kind: "misfit", problems: ["is not a change"] }));
    expect(changesThatMeet(strict, ["b"], ["a"], changes)).toContain(0);
  });

  it("refuses a proposal whose base is not a version up to the head", () => {
    const changes = records.diff({}, { a: 1 });
    for (const base of [3, 0, 1.5, Number.NaN]) {
      const decision = decide(records, { version: 2, doc: {} }, { base, changes }, [0]);
      expect(decision).toEqual(err({ kind: "base", base, head: 2 }));
      if (decision.tag === "err") expect(decideProblemText(records, decision.error)).toBe(`the base ${base} is not a version from 1 to the head version 2`);
    }
  });
});

/** The keys of a record that an algebra by key changes. This rule by hand is the ground truth of `changesThatMeet`. */
const keyOf = (change: unknown): string => String((change as { readonly key?: unknown }).key);

describe("the changes that meet a later edit", () => {
  it("[VER.MEET] names a change by key only when a later edit has the same key, and gives another value or removes the key before it", async () => {
    let met = 0;
    let free = 0;
    await fc.assert(
      fc.property(docArb, docArb, docArb, (base, target, head) => {
        const changes = records.diff(base, target);
        const later = new Map(records.diff(base, head).map((change) => [keyOf(change), change]));
        const expected = changes.flatMap((change, at) => (later.has(keyOf(change)) && (change.op === "remove" || target[keyOf(change)] !== head[keyOf(change)]) ? [at] : []));
        expect(changesThatMeet(records, base, head, changes)).toEqual(expected);
        met += expected.length;
        free += changes.length - expected.length;
      }),
      { seed: seedAt(20261225), numRuns: scaled(400) },
    );
    expect(met).toBeGreaterThan(floorOf(50));
    expect(free).toBeGreaterThan(floorOf(50));
  });

  it("[VER.MEET] a change with no mark keeps its effect and each later edit, for changes by position and for a board", async () => {
    const law = <D, C, P>(algebra: ChangeAlgebra<D, C, P>, docs: fc.Arbitrary<D>): Promise<void> =>
      fc.assert(
        fc.property(docs, docs, docs, (base, target, head) => {
          const changes = algebra.diff(base, target);
          const meets = changesThatMeet(algebra, base, head, changes);
          const clear = changes.filter((_change, at) => !meets.includes(at));
          const [mine, onHead] = [algebra.apply(base, clear), algebra.apply(head, clear)];
          const after = mine.tag === "ok" ? algebra.apply(mine.value, algebra.diff(base, head)) : mine;
          if (after.tag === "err" || onHead.tag === "err") throw new Error("A change with no mark does not fit.");
          expect(algebra.diff(after.value, onHead.value)).toEqual([]);
        }),
        { seed: seedAt(20261226), numRuns: scaled(400) },
      );
    await law(lists, listArb);
    await law<Board, BoardChange, BoardProblem>(boardChanges, boardArb);
  });

  it("marks the change that puts an old value back, and not its neighbour", () => {
    const base: Board = { ...emptyBoard("Plan"), shapes: [box("s1", 0, "one"), box("s2", 0, "one")] };
    const head: Board = { ...base, shapes: [box("s1", 300, "one"), box("s2", 0, "one")] };
    const changes = boardChanges.diff(base, { ...base, shapes: [box("s1", 0, "two"), box("s2", 0, "two")] });
    expect(changes).toHaveLength(2);
    const mark = rebaseOf(boardChanges, { version: 2, doc: head }, { base: 1, changes }, base);
    expect(mark?.meets?.map((at) => changeWords(boardChanges, head, changes)[at])).toEqual(["moved a box"]);
    const decision = decide(boardChanges, { version: 2, doc: head }, { base: 1, changes }, [1], base);
    expect(decision.tag === "ok" && decision.value.rebased).toEqual(mark);
    // With no document of the base version, the mark has no list. A host must not read that as "no change meets an edit".
    expect(rebaseOf(boardChanges, { version: 2, doc: head }, { base: 1, changes })).not.toHaveProperty("meets");
  });

  it("marks a change that needs a marked change, and no change when both sides make the same edit", () => {
    expect(changesThatMeet(lists, ["a"], ["a", "b"], lists.diff(["a"], ["a", "c"]))).toEqual([0]);
    expect(changesThatMeet(records, { a: 1 }, { a: 2 }, records.diff({ a: 1 }, { a: 2 }))).toEqual([]);
    const grow: readonly ItemChange[] = [{ op: "insert", index: 1, item: "b" }, { op: "insert", index: 2, item: "c" }];
    expect(changesThatMeet(lists, ["a"], [], grow)).toEqual([0, 1]);
    expect(changesThatMeet(lists, ["a"], ["a"], grow)).toEqual([]);
  });
});
