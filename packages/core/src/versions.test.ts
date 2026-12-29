import { behaviorCheck } from "@mark1russell7/rigor-testkit/behavior";
import { err, ok } from "@mark1russell7/optional";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  changeWords,
  conflictOf,
  decide,
  decideProblemText,
  firstChanges,
  inverseOf,
  proposalId,
  proposalProblems,
  readProposal,
  readVersion,
  replayAt,
  replayProblemText,
  versionId,
  versionProblems,
} from "./versions.ts";
import { type Change, type Doc, docArb, records, stepsOf } from "./versions.test-support.ts";
import { scaled, seedAt } from "./corpus.test-support.ts";

describe("the laws of the versions", () => {
  it("[VER.REPLAY] the replay of the diffs gives each document, for the versions in any order", async () => {
    await fc.assert(
      fc.property(
        fc.array(docArb, { maxLength: 8 }).chain((docs) => fc.tuple(fc.constant(docs), fc.shuffledSubarray(stepsOf(docs), { minLength: docs.length }))),
        ([docs, shuffled]) => {
          expect(replayAt(records, shuffled, 0)).toEqual(ok({}));
          docs.forEach((doc, n) => expect(replayAt(records, shuffled, n + 1)).toEqual(ok(doc)));
        },
      ),
      { seed: seedAt(20261207), numRuns: scaled(200) },
    );
  });

  it("[VER.INVERSE] the apply of changes and then of their inverse gives the first document again", async () => {
    await fc.assert(
      fc.property(docArb, docArb, (before, after) => {
        const changes = records.diff(before, after);
        const inverse = inverseOf(records, before, changes);
        if (inverse.tag === "err") throw new Error("The changes of a diff fit their document.");
        expect(records.apply(after, inverse.value)).toEqual(ok(before));
        // The inverse of the inverse does the changes again.
        const again = inverseOf(records, after, inverse.value);
        expect(again.tag === "ok" ? records.apply(before, again.value) : again).toEqual(ok(after));
      }),
      { seed: seedAt(20261229), numRuns: scaled(200) },
    );
    // A diff has one change for each key. These lists also write a key two times, and they write the value that a key has.
    const key = fc.constantFrom("a", "b", "c");
    const change: fc.Arbitrary<Change> = fc.oneof(fc.record({ op: fc.constant("set" as const), key, value: fc.integer({ min: 0, max: 2 }) }), fc.record({ op: fc.constant("remove" as const), key }));
    let repeated = 0;
    await fc.assert(
      fc.property(docArb, fc.array(change, { maxLength: 8 }), (before, drawn) => {
        const changes: Change[] = [];
        for (const one of drawn) if (records.apply(before, [...changes, one]).tag === "ok") changes.push(one);
        if (new Set(changes.map((one) => one.key)).size < changes.length) repeated++;
        const [after, inverse] = [records.apply(before, changes), inverseOf(records, before, changes)];
        if (after.tag === "err" || inverse.tag === "err") throw new Error("Each change of the list fits its document.");
        expect(records.apply(after.value, inverse.value)).toEqual(ok(before));
      }),
      { seed: seedAt(20261230), numRuns: scaled(200) },
    );
    expect(repeated).toBeGreaterThan(scaled(200) / 4);
    expect(inverseOf(records, { a: 1 }, [{ op: "remove", key: "b" }])).toEqual(err([{ key: "b", text: "removes an unknown key" }]));
  });

  it("[VER.KEEP-ALL] a decide that keeps each change is the apply of the changes", async () => {
    const inputs = await fc.sample(fc.tuple(docArb, docArb), { seed: seedAt(1207), numRuns: scaled(150) });
    const viaDecide = ([now, target]: readonly [Doc, Doc]) => {
      const changes = records.diff(now, target);
      const decision = decide(records, { version: 1, doc: now }, { base: 1, changes }, changes.keys());
      return decision.tag === "ok" ? ok(decision.value.doc) : decision;
    };
    const viaApply = ([now, target]: readonly [Doc, Doc]) => records.apply(now, records.diff(now, target));
    const result = behaviorCheck(viaDecide, viaApply, { inputs });
    expect(result.firstDifference).toBeUndefined();
    expect(result.equal).toBe(inputs.length);
  });

  it("[VER.KEEP-NONE] a decide that keeps no change gives the head document and makes no version", async () => {
    await fc.assert(
      fc.property(docArb, docArb, (now, target) => {
        const changes = records.diff(now, target);
        const decision = decide(records, { version: 1, doc: now }, { base: 1, changes }, []);
        expect(decision.tag).toBe("ok");
        if (decision.tag !== "ok") return;
        expect(decision.value.doc).toBe(now);
        expect(decision.value.kept).toEqual([]);
        expect(decision.value.changes).toEqual([]);
        expect(decision.value.decisions).toEqual(changes.map(() => "dropped"));
      }),
      { seed: seedAt(7), numRuns: scaled(150) },
    );
  });

  it("[VER.FIRST] the first changes rebuild the document from the empty document", async () => {
    await fc.assert(
      fc.property(docArb, (doc) => {
        expect(replayAt(records, [{ version: 1, changes: firstChanges(records, doc) }], 1)).toEqual(ok(doc));
      }),
      { seed: seedAt(12), numRuns: scaled(100) },
    );
  });
});

describe("the problems of a replay", () => {
  const steps = stepsOf([{ a: 1 }, { a: 1, b: 2 }, { b: 2 }]);

  it("names a missing version", () => {
    const replay = replayAt(records, [steps[0]!, steps[2]!], 3);
    expect(replay).toEqual(err({ kind: "missing", version: 2 }));
    if (replay.tag === "err") expect(replayProblemText(records, replay.error)).toBe("version 2 is missing");
  });

  it("names a version with two documents, and ignores the versions after the asked version", () => {
    expect(replayAt(records, [...steps, steps[1]!], 3)).toEqual(err({ kind: "twice", version: 2 }));
    expect(replayAt(records, [steps[0]!, { version: 7, changes: [] }, { version: 7, changes: [] }], 1)).toEqual(ok({ a: 1 }));
  });

  it("refuses a version that is not an integer of 0 or more", () => {
    for (const version of [-1, 1.5, Number.NaN]) {
      const replay = replayAt(records, steps, version);
      expect(replay.tag).toBe("err");
      if (replay.tag === "err") expect(replayProblemText(records, replay.error)).toMatch(/is not an integer of 0 or more/);
    }
  });

  it("names the version whose changes do not fit, with the words of the algebra", () => {
    const replay = replayAt(records, [{ version: 1, changes: [{ op: "remove", key: "z" }] }], 1);
    expect(replay.tag === "err" && replayProblemText(records, replay.error)).toBe("version 1: z removes an unknown key");
  });

  it("reads the result, because the changes come from a store", () => {
    const replay = replayAt(records, [{ version: 1, changes: [{ op: "set", key: "a", value: Number.POSITIVE_INFINITY }] }], 1);
    expect(replay.tag === "err" && replayProblemText(records, replay.error)).toBe("a is not a finite number");
  });
});

describe("the words of the changes", () => {
  it("gives each change the document before it", () => {
    const changes: Change[] = [
      { op: "set", key: "a", value: 1 },
      { op: "set", key: "a", value: 2 },
      { op: "remove", key: "q" },
      { op: "remove", key: "a" },
    ];
    expect(changeWords(records, {}, changes)).toEqual(["add a = 1", "change a to 2", "remove q", "remove a"]);
  });
});

describe("the decide", () => {
  const changes: Change[] = [
    { op: "set", key: "a", value: 1 },
    { op: "remove", key: "b" },
  ];

  const empty = { version: 1, doc: {} };

  it("keeps some changes and applies them to the head document", () => {
    const decision = decide(records, { version: 2, doc: { b: 5 } }, { base: 2, changes }, [1]);
    expect(decision).toEqual(ok({ doc: {}, kept: [changes[1]], decisions: ["dropped", "kept"], changes: [{ op: "remove", key: "b" }] }));
  });

  it("makes no version when the kept changes change nothing", () => {
    const decision = decide(records, { version: 2, doc: { a: 1 } }, { base: 2, changes }, [0]);
    expect(decision.tag === "ok" && decision.value.changes).toEqual([]);
  });

  it("refuses a decided proposal, a wrong position and kept changes that do not fit", () => {
    const decided = decide(records, empty, { base: 1, changes, decided: { at: "2026-12-07T15:00:00Z", by: "owner", version: null } }, [0]);
    expect(decided.tag === "err" && decideProblemText(records, decided.error)).toBe("the proposal is decided");
    const wrong = decide(records, empty, { base: 1, changes }, [5, -1, 0]);
    expect(wrong.tag === "err" && decideProblemText(records, wrong.error)).toBe("the proposal has 2 changes, so -1, 5 is not a position");
    const misfit = decide(records, empty, { base: 1, changes }, [0, 1]);
    expect(misfit.tag === "err" && decideProblemText(records, misfit.error)).toBe("the kept changes do not fit the head document: b removes an unknown key");
  });
});

describe("the conflict rule", () => {
  it("gives CONFLICT when the head version is not the version that the write read", () => {
    expect(conflictOf(3, 3)).toBeUndefined();
    expect(conflictOf(2, 3)).toEqual({ code: "CONFLICT", read: 2, head: 3 });
    expect(conflictOf(4, 3)).toEqual({ code: "CONFLICT", read: 4, head: 3 });
  });
});

describe("the checks of the documents", () => {
  const version = { id: versionId("s1", 2), subject: "s1", version: 2, at: "2026-12-07T15:00:00Z", by: "owner", changes: [{ op: "set", key: "a", value: 1 }] };
  const proposal = {
    id: proposalId("s1", 1),
    subject: "s1",
    number: 1,
    base: 2,
    at: "2026-12-07T15:00:00Z",
    by: "helper",
    note: "add a",
    changes: [{ op: "set", key: "a", value: 1 }],
    decisions: ["open"],
  };

  it("accepts good documents, and gives the ids of the documents", () => {
    expect(versionId("s1", 2)).toBe("s1-v2");
    expect(proposalId("s1", 1)).toBe("s1-p1");
    expect(versionProblems(version)).toEqual([]);
    expect(proposalProblems(proposal)).toEqual([]);
    expect(proposalProblems({ ...proposal, decided: { at: "2026-12-07T16:00:00Z", by: "owner", version: null } })).toEqual([]);
    expect(readVersion(version)).toEqual(ok(version));
    expect(readProposal(proposal)).toEqual(ok(proposal));
  });

  it("gives the path of each bad field", () => {
    expect(versionProblems({ ...version, id: "x", at: "soon", changes: [{ op: "set" }, 3] }, { isChange: records.isChange })).toEqual([
      { path: "/id", text: "must be <subject>-v<version>" },
      { path: "/at", text: "must be a time" },
      { path: "/changes/1", text: "is not a change" },
    ]);
    expect(proposalProblems({ ...proposal, base: 0, changes: [], decided: { at: "x", by: "", version: 0 } })).toEqual([
      { path: "/base", text: "must be an integer of 1 or more" },
      { path: "/changes", text: "must have one change or more" },
      { path: "/decisions", text: "must have one decision (open, kept or dropped) for each change" },
      { path: "/decided/at", text: "must be a time" },
      { path: "/decided/by", text: "must be a text that is not empty" },
      { path: "/decided/version", text: "must be an integer of 1 or more, or null" },
    ]);
    expect(versionProblems([])).toEqual([{ path: "", text: "the version must be a JSON object" }]);
    expect(readProposal("x").tag).toBe("err");
  });

  it("reads the subject from the field that the host names", () => {
    const board = { id: "b1-v1", board: "b1", version: 1, at: "2026-12-07T15:00:00Z", by: "owner", changes: [] };
    expect(versionProblems(board, { subject: "board" })).toEqual([]);
    expect(versionProblems(board)).toEqual([{ path: "/subject", text: "must be a text that is not empty" }]);
    const read = readVersion<Change, "board">(board, { subject: "board" });
    expect(read.tag === "ok" && read.value.board).toBe("b1");
  });
});
