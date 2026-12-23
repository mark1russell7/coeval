import { type Board, type BoardChange, type BoardProblem, type BoardShape, boardChanges, emptyBoard } from "@mark1russell7/board";
import { err, ok, type Result } from "@mark1russell7/optional";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type ChangeAlgebra, changeWords, decide, decideProblemText, rebaseOf } from "./versions.ts";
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
function staleLaw<D, C, P>(algebra: ChangeAlgebra<D, C, P>, docs: fc.Arbitrary<D>): number {
  let merged = 0;
  fc.assert(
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
  it("[VER.STALE] a decide never gives another document than the replay on the base with no mark, for changes by key", () => {
    expect(staleLaw(records, docArb)).toBeGreaterThan(floorOf(50));
  });

  it("[VER.STALE] the law holds for changes by position, which can change the wrong item", () => {
    expect(staleLaw(lists, listArb)).toBeGreaterThan(floorOf(50));
  });

  it("[VER.STALE] the law holds for the change algebra of a board", () => {
    expect(staleLaw<Board, BoardChange, BoardProblem>(boardChanges, boardArb)).toBeGreaterThan(floorOf(50));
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

  it("refuses a proposal whose base is not a version up to the head", () => {
    const changes = records.diff({}, { a: 1 });
    for (const base of [3, 0, 1.5, Number.NaN]) {
      const decision = decide(records, { version: 2, doc: {} }, { base, changes }, [0]);
      expect(decision).toEqual(err({ kind: "base", base, head: 2 }));
      if (decision.tag === "err") expect(decideProblemText(records, decision.error)).toBe(`the base ${base} is not a version from 1 to the head version 2`);
    }
  });
});
