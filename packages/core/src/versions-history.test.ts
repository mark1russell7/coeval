import { runModel, step, type Step } from "@mark1russell7/rigor-testkit/model";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canRedo, canUndo, type EditHistory, historyOf, isDirty, mapHistory, markSaved, recordEdit, redo, undo } from "./versions.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/*
 * The model of the edit history: one line of documents and a cursor on it. The implementation keeps three lists (past,
 * present and future). After each step of a random sequence, the two must give the same documents.
 */

/** The implementation under test, and the clock of the edits. */
interface Sut {
  history: EditHistory<number>;
  now: number;
}

/** The model: the line of documents, the cursor, the clean document, and the group and the time of the last edit. */
interface Model {
  line: number[];
  index: number;
  clean: number;
  group: string | undefined;
  at: number | undefined;
  readonly limit: number;
}

const WINDOW = 1000;

/** This function removes the oldest documents of the model while the cursor has more than `limit` documents before it. */
function trim(model: Model): void {
  while (model.index > model.limit) {
    model.line.shift();
    model.index -= 1;
  }
}

const edit = (value: number, group: string | undefined, gap: number): Step<Sut, Model> =>
  step(`edit ${String(value)} group ${group ?? "none"} after ${String(gap)} ms`, (sut, model) => {
    sut.now += gap;
    sut.history = recordEdit(sut.history, value, { group, at: sut.now, window: WINDOW });
    if (Object.is(model.line[model.index], value)) return;
    const joins = group !== undefined && group === model.group && model.at !== undefined && sut.now - model.at <= WINDOW;
    model.line = model.line.slice(0, model.index + 1);
    if (joins) model.line[model.index] = value;
    else {
      model.line.push(value);
      model.index += 1;
    }
    model.group = group;
    model.at = sut.now;
    trim(model);
  });

const undoStep: Step<Sut, Model> = step("undo", (sut, model) => {
  sut.history = undo(sut.history);
  if (model.index > 0) {
    model.index -= 1;
    model.group = undefined;
    model.at = undefined;
  }
});

const redoStep: Step<Sut, Model> = step("redo", (sut, model) => {
  sut.history = redo(sut.history);
  if (model.index < model.line.length - 1) {
    model.index += 1;
    model.group = undefined;
    model.at = undefined;
    trim(model);
  }
});

const save = (value: number | undefined): Step<Sut, Model> =>
  step(value === undefined ? "save" : `save as ${String(value)}`, (sut, model) => {
    sut.history = value === undefined ? markSaved(sut.history) : markSaved(sut.history, value);
    if (value !== undefined) model.line[model.index] = value;
    model.clean = model.line[model.index] as number;
    model.group = undefined;
    model.at = undefined;
  });

const steps: fc.Arbitrary<Step<Sut, Model>> = fc.oneof(
  { arbitrary: fc.tuple(fc.integer({ min: 0, max: 5 }), fc.constantFrom(undefined, "a", "b"), fc.constantFrom(0, 400, 1500)).map(([value, group, gap]) => edit(value, group, gap)), weight: 4 },
  { arbitrary: fc.constant(undoStep), weight: 2 },
  { arbitrary: fc.constant(redoStep), weight: 2 },
  { arbitrary: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }).map(save), weight: 1 },
);

/** This function compares the implementation with the model. */
function check(sut: Sut, model: Model): void {
  const { history } = sut;
  expect(history.present).toBe(model.line[model.index]);
  expect(history.past).toEqual(model.line.slice(0, model.index));
  expect(history.future).toEqual(model.line.slice(model.index + 1));
  expect(history.past.length).toBeLessThanOrEqual(model.limit);
  expect(canUndo(history)).toBe(model.index > 0);
  expect(canRedo(history)).toBe(model.index < model.line.length - 1);
  expect(isDirty(history)).toBe(!Object.is(model.line[model.index], model.clean));
}

describe("the edit history (model)", () => {
  it.each([1, 3, 100])("agrees with a line of documents and a cursor, with a limit of %i", async (limit) => {
    await runModel<Sut, Model>({
      create: () => ({ sut: { history: historyOf(0, limit), now: 0 }, model: { line: [0], index: 0, clean: 0, group: undefined, at: undefined, limit } }),
      steps,
      check,
      maxSteps: 60,
      numRuns: scaled(300),
      parameters: { seed: seedAt(1212) },
    });
  });
});

describe("the edit history (laws)", () => {
  const docs = fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 12 });
  const build = (values: readonly number[]): EditHistory<number> => values.reduce((history, value) => recordEdit(history, value), historyOf(-1));

  it("an undo after a redo, and a redo after an undo, give the same document", async () => {
    await fc.assert(
      fc.property(docs, fc.nat(12), (values, back) => {
        let history = build(values);
        for (let n = 0; n < back; n += 1) history = undo(history);
        if (canRedo(history)) expect(undo(redo(history)).present).toBe(history.present);
        if (canUndo(history)) expect(redo(undo(history)).present).toBe(history.present);
      }),
      { seed: seedAt(1212), numRuns: scaled(300) },
    );
  });

  it("an undo of each edit gives the opened document, and it is clean", async () => {
    await fc.assert(
      fc.property(docs, (values) => {
        let history = build(values);
        while (canUndo(history)) history = undo(history);
        expect(history.present).toBe(-1);
        expect(isDirty(history)).toBe(false);
      }),
      { seed: seedAt(1212), numRuns: scaled(300) },
    );
  });

  it("an edit removes each document of redo", () => {
    const history = recordEdit(undo(build([1, 2, 3])), 7);
    expect(history.future).toEqual([]);
    expect(redo(history)).toBe(history);
    expect(history.past).toEqual([-1, 1, 2]);
  });

  it("edits of one group in the time window are one step, and a save starts a new step", () => {
    const typed = ["a", "ab", "abc"].reduce((history, value, index) => recordEdit(history, value, { group: "name", at: index * 300 }), historyOf(""));
    expect(typed.past).toEqual([""]);
    expect(undo(typed).present).toBe("");
    const late = recordEdit(typed, "abcd", { group: "name", at: 5000 });
    expect(late.past).toEqual(["", "abc"]);
    const saved = markSaved(typed);
    expect(isDirty(saved)).toBe(false);
    expect(recordEdit(saved, "abcd", { group: "name", at: 700 }).past).toEqual(["", "abc"]);
  });

  it("a change of each document is no edit: undo, redo and the saved document stay in their places", async () => {
    await fc.assert(
      fc.property(docs, fc.nat(12), fc.nat(12), (values, saveAt, back) => {
        // Each document is an object, thus two documents are the same only when they are one value.
        let history = historyOf<{ readonly value: number }>({ value: -1 });
        values.forEach((value, index) => {
          history = recordEdit(history, { value });
          if (index === saveAt) history = markSaved(history);
        });
        for (let n = 0; n < back; n += 1) history = undo(history);
        const moved = mapHistory(history, ({ value }) => ({ value: value + 100 }));
        const plus = (list: readonly { readonly value: number }[]) => list.map(({ value }) => ({ value: value + 100 }));
        expect(moved.past).toEqual(plus(history.past));
        expect(moved.future).toEqual(plus(history.future));
        expect([moved.present]).toEqual(plus([history.present]));
        expect(isDirty(moved)).toBe(isDirty(history));
        let [a, b] = [moved, history];
        while (canUndo(b)) {
          [a, b] = [undo(a), undo(b)];
          expect(isDirty(a)).toBe(isDirty(b));
        }
      }),
      { seed: seedAt(1218), numRuns: scaled(300) },
    );
  });

  it("an edit to the present document is no edit", () => {
    const history = historyOf({ a: 1 });
    expect(recordEdit(history, history.present)).toBe(history);
  });
});
