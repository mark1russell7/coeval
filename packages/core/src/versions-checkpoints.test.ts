import { behaviorCheck } from "@mark1russell7/rigor-testkit/behavior";
import { type Board, boardChanges, emptyBoard } from "@mark1russell7/board";
import { err, ok } from "@mark1russell7/optional";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ChangeAlgebra,
  CHECKPOINT_EVERY,
  checkpointDrift,
  checkpointId,
  checkpointProblems,
  type DocAt,
  isCheckpointVersion,
  nearestCheckpoint,
  readCheckpoint,
  replayAt,
  replayProblemText,
} from "./versions.ts";
import { type Change, type Doc, docArb, type Problem, records, stepsOf } from "./versions.test-support.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

/** The checkpoints of a list of documents: one after each `every` versions. */
const checkpointsOf = <D>(docs: readonly D[], every: number): DocAt<D>[] =>
  docs.flatMap((doc, n) => (isCheckpointVersion(n + 1, every) ? [{ version: n + 1, doc }] : []));

/** This function gives the algebra of the records with a count of the diffs that it applied. */
function counted(): { readonly algebra: ChangeAlgebra<Doc, Change, Problem>; readonly applied: () => number } {
  let count = 0;
  return {
    algebra: {
      ...records,
      apply: (doc, changes) => {
        count += 1;
        return records.apply(doc, changes);
      },
    },
    applied: () => count,
  };
}

const historyArb = fc.record({ docs: fc.array(docArb, { minLength: 1, maxLength: 30 }), every: fc.integer({ min: 1, max: 7 }), at: fc.nat(30) });

describe("the replay from a checkpoint", () => {
  it("[VER.CHECKPOINT] a replay from a checkpoint gives the same document as the full replay", async () => {
    const inputs = await fc.sample(historyArb, { seed: seedAt(20261221), numRuns: scaled(300) });
    const versionOf = (at: number, docs: readonly Doc[]): number => at % (docs.length + 1);
    const result = behaviorCheck(
      ({ docs, every, at }: (typeof inputs)[number]) => replayAt(records, stepsOf(docs), versionOf(at, docs), checkpointsOf(docs, every)),
      ({ docs, at }: (typeof inputs)[number]) => replayAt(records, stepsOf(docs), versionOf(at, docs)),
      { inputs },
    );
    expect(result.firstDifference).toBeUndefined();
    expect(result.equal).toBe(inputs.length);
  });

  it("[VER.CHECKPOINT] a replay applies fewer than `every` diffs, and reads no version up to the checkpoint", async () => {
    await fc.assert(
      fc.property(historyArb, ({ docs, every }) => {
        const checkpoints = checkpointsOf(docs, every);
        const from = nearestCheckpoint(checkpoints, docs.length)?.version ?? 0;
        const { algebra, applied } = counted();
        // The host loads only the versions after the checkpoint.
        const after = stepsOf(docs).filter((step) => step.version > from);
        expect(replayAt(algebra, after, docs.length, checkpoints)).toEqual(ok(docs.at(-1)));
        expect(applied()).toBe(docs.length - from);
        expect(applied()).toBeLessThan(every);
      }),
      { seed: seedAt(20261221), numRuns: scaled(300) },
    );
  });

  it("[VER.CHECKPOINT] holds for the change algebra of a board", () => {
    const boards: Board[] = Array.from({ length: 9 }, (_, n) => ({
      ...emptyBoard(`Plan ${Math.floor(n / 2)}`),
      shapes: [{ id: `s${n % 3}`, layer: "main", kind: "box", rect: { x: n * 10, y: 0, w: 40, h: 20 }, outline: "rect" }],
    }));
    const steps = boards.map((board, n) => ({ version: n + 1, changes: boardChanges.diff(boards[n - 1] ?? boardChanges.empty(), board) }));
    for (let version = 1; version <= boards.length; version += 1) {
      const replay = replayAt(boardChanges, steps, version, checkpointsOf(boards, 4));
      expect(replay).toEqual(ok(boards[version - 1]));
      expect(replay).toEqual(replayAt(boardChanges, steps, version));
    }
  });

  it("ignores a checkpoint after the asked version, and takes the latest of the others", () => {
    const checkpoints = [{ version: 6 }, { version: 2 }, { version: 4 }, { version: Number.NaN }, { version: 0 }];
    expect(nearestCheckpoint(checkpoints, 5)).toEqual({ version: 4 });
    expect(nearestCheckpoint(checkpoints, 6)).toEqual({ version: 6 });
    expect(nearestCheckpoint(checkpoints, 1)).toBeUndefined();
  });

  it("names a checkpoint whose document is bad, and a version after the checkpoint that is missing", () => {
    const steps = stepsOf([{ a: 1 }, { a: 2 }, { a: 3 }]);
    const bad = replayAt(records, steps, 3, [{ version: 2, doc: { a: Number.NaN } }]);
    expect(bad).toEqual(err({ kind: "checkpoint", version: 2, problems: [{ key: "a", text: "is not a finite number" }] }));
    if (bad.tag === "err") expect(replayProblemText(records, bad.error)).toBe("the checkpoint of version 2: a is not a finite number");
    expect(replayAt(records, [steps[0]!, steps[1]!], 3, [{ version: 1, doc: { a: 1 } }])).toEqual(err({ kind: "missing", version: 3 }));
  });

  it("makes a checkpoint after each `every` versions, and none for a wrong number", () => {
    expect([1, 2, 3, 4, 5, 6].filter((version) => isCheckpointVersion(version, 3))).toEqual([3, 6]);
    expect(isCheckpointVersion(CHECKPOINT_EVERY)).toBe(true);
    expect(isCheckpointVersion(CHECKPOINT_EVERY - 1)).toBe(false);
    expect([isCheckpointVersion(0), isCheckpointVersion(4, 0), isCheckpointVersion(4, 1.5), isCheckpointVersion(2.5, 1)]).toEqual([false, false, false, false]);
  });
});

describe("the drift of a checkpoint", () => {
  it("[VER.CHECKPOINT-DRIFT] gives no change for a checkpoint of the replay, and the changes for another document", async () => {
    await fc.assert(
      fc.property(historyArb, docArb, ({ docs, every }, other) => {
        const checkpoints = checkpointsOf(docs, every);
        for (const checkpoint of checkpoints) expect(checkpointDrift(records, stepsOf(docs), checkpoint, checkpoints)).toEqual(ok([]));
        const version = docs.length;
        // A bad checkpoint does not check itself: the replay starts before it.
        const wrong = { version, doc: other };
        expect(checkpointDrift(records, stepsOf(docs), wrong, [...checkpoints, wrong])).toEqual(ok(records.diff(docs.at(-1)!, other)));
      }),
      { seed: seedAt(20261221), numRuns: scaled(150) },
    );
  });

  it("gives the problem of the replay", () => {
    expect(checkpointDrift(records, [], { version: 1, doc: {} })).toEqual(err({ kind: "missing", version: 1 }));
  });

  it("[VER.CHECKPOINT-DRIFT] gives the problem of a checkpoint whose document is bad", () => {
    const steps = stepsOf([{}]);
    for (const doc of [null, 5, [], { a: Number.NaN }]) {
      const drift = checkpointDrift(records, steps, { version: 1, doc: doc as unknown as Doc });
      expect(drift.tag === "err" ? drift.error.kind : drift).toBe("checkpoint");
    }
  });
});

describe("the checks of a checkpoint document", () => {
  const checkpoint = { id: checkpointId("s1", 100), subject: "s1", version: 100, at: "2026-12-21T19:00:00Z", doc: { a: 1 } };

  it("accepts a good document", () => {
    expect(checkpoint.id).toBe("s1-c100");
    expect(checkpointProblems(records, checkpoint)).toEqual([]);
    expect(readCheckpoint(records, checkpoint)).toEqual(ok(checkpoint));
    const { subject: _subject, ...rest } = checkpoint;
    expect(checkpointProblems(records, { ...rest, board: "s1" }, { subject: "board" })).toEqual([]);
  });

  it("gives the path of each bad field, and reads the document with the algebra", () => {
    expect(checkpointProblems(records, { ...checkpoint, id: "s1-v100", at: "soon", doc: { a: "x" } })).toEqual([
      { path: "/id", text: "must be <subject>-c<version>" },
      { path: "/at", text: "must be a time" },
      { path: "/doc", text: "a is not a finite number" },
    ]);
    expect(checkpointProblems(records, { ...checkpoint, subject: "", version: 0 })).toEqual([
      { path: "/subject", text: "must be a text that is not empty" },
      { path: "/version", text: "must be an integer of 1 or more" },
    ]);
    expect(checkpointProblems(records, 3)).toEqual([{ path: "", text: "the checkpoint must be a JSON object" }]);
    expect(readCheckpoint(records, { ...checkpoint, doc: null })).toEqual(err([{ path: "/doc", text: " is not a record" }]));
  });
});
