import { behaviorCheck } from "@mark1russell7/rigor-testkit/behavior";
import { err, ok, type Result } from "@mark1russell7/optional";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type ChangeAlgebra,
  changeWords,
  conflictOf,
  decide,
  decideProblemText,
  firstChanges,
  proposalId,
  proposalProblems,
  readProposal,
  readVersion,
  replayAt,
  replayProblemText,
  type VersionStep,
  versionId,
  versionProblems,
} from "./versions.ts";

/* The algebra of the tests: a document is a record of numbers. A change sets or removes one key. */

type Doc = Readonly<Record<string, number>>;
type Change = { readonly op: "set"; readonly key: string; readonly value: number } | { readonly op: "remove"; readonly key: string };
type Problem = { readonly key: string; readonly text: string };

const has = (doc: Doc, key: string): boolean => Object.hasOwn(doc, key);

const records: ChangeAlgebra<Doc, Change, Problem> = {
  empty: () => ({}),
  diff: (before, after) => {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    const out: Change[] = [];
    for (const key of keys) {
      if (!has(after, key)) out.push({ op: "remove", key });
      else if (!has(before, key) || before[key] !== after[key]) out.push({ op: "set", key, value: after[key]! });
    }
    return out;
  },
  apply: (doc, changes): Result<Doc, readonly Problem[]> => {
    const next: Record<string, number> = { ...doc };
    for (const change of changes) {
      if (change.op === "remove") {
        if (!has(next, change.key)) return err([{ key: change.key, text: "removes an unknown key" }]);
        delete next[change.key];
      } else next[change.key] = change.value;
    }
    return ok(next);
  },
  read: (data): Result<Doc, readonly Problem[]> => {
    if (typeof data !== "object" || data === null || Array.isArray(data)) return err([{ key: "", text: "is not a record" }]);
    const bad = Object.entries(data).filter(([, value]) => typeof value !== "number" || !Number.isFinite(value));
    return bad.length > 0 ? err(bad.map(([key]) => ({ key, text: "is not a finite number" }))) : ok(data as Doc);
  },
  changeText: (change, before) => (change.op === "remove" ? `remove ${change.key}` : has(before, change.key) ? `change ${change.key} to ${change.value}` : `add ${change.key} = ${change.value}`),
  problemText: (problem) => `${problem.key} ${problem.text}`,
  isChange: (value) => typeof value === "object" && value !== null && ((value as { op?: unknown }).op === "set" || (value as { op?: unknown }).op === "remove"),
};

const docArb: fc.Arbitrary<Doc> = fc.dictionary(fc.constantFrom("a", "b", "c", "d", "e"), fc.integer({ min: -9, max: 9 }), { maxKeys: 5 });

/** The version steps of a list of documents: version n holds the changes from document n - 1 to document n. */
function stepsOf(docs: readonly Doc[]): VersionStep<Change>[] {
  let before: Doc = records.empty();
  return docs.map((doc, n) => {
    const step = { version: n + 1, changes: records.diff(before, doc) };
    before = doc;
    return step;
  });
}

describe("the laws of the versions", () => {
  it("[VER.REPLAY] the replay of the diffs gives each document, for the versions in any order", () => {
    fc.assert(
      fc.property(
        fc.array(docArb, { maxLength: 8 }).chain((docs) => fc.tuple(fc.constant(docs), fc.shuffledSubarray(stepsOf(docs), { minLength: docs.length }))),
        ([docs, shuffled]) => {
          expect(replayAt(records, shuffled, 0)).toEqual(ok({}));
          docs.forEach((doc, n) => expect(replayAt(records, shuffled, n + 1)).toEqual(ok(doc)));
        },
      ),
      { seed: 20261207, numRuns: 200 },
    );
  });

  it("[VER.KEEP-ALL] a decide that keeps each change is the apply of the changes", () => {
    const inputs = fc.sample(fc.tuple(docArb, docArb), { seed: 1207, numRuns: 150 });
    const viaDecide = ([now, target]: readonly [Doc, Doc]) => {
      const changes = records.diff(now, target);
      const decision = decide(records, now, { changes }, changes.keys());
      return decision.tag === "ok" ? ok(decision.value.doc) : decision;
    };
    const viaApply = ([now, target]: readonly [Doc, Doc]) => records.apply(now, records.diff(now, target));
    const result = behaviorCheck(viaDecide, viaApply, { inputs });
    expect(result.firstDifference).toBeUndefined();
    expect(result.equal).toBe(inputs.length);
  });

  it("[VER.KEEP-NONE] a decide that keeps no change gives the document of now and makes no version", () => {
    fc.assert(
      fc.property(docArb, docArb, (now, target) => {
        const changes = records.diff(now, target);
        const decision = decide(records, now, { changes }, []);
        expect(decision.tag).toBe("ok");
        if (decision.tag !== "ok") return;
        expect(decision.value.doc).toBe(now);
        expect(decision.value.kept).toEqual([]);
        expect(decision.value.changes).toEqual([]);
        expect(decision.value.decisions).toEqual(changes.map(() => "dropped"));
      }),
      { seed: 7, numRuns: 150 },
    );
  });

  it("[VER.FIRST] the first changes rebuild the document from the empty document", () => {
    fc.assert(
      fc.property(docArb, (doc) => {
        expect(replayAt(records, [{ version: 1, changes: firstChanges(records, doc) }], 1)).toEqual(ok(doc));
      }),
      { seed: 12, numRuns: 100 },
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

  it("keeps some changes and applies them to the document of now", () => {
    const decision = decide(records, { b: 5 }, { changes }, [1]);
    expect(decision).toEqual(ok({ doc: {}, kept: [changes[1]], decisions: ["dropped", "kept"], changes: [{ op: "remove", key: "b" }] }));
  });

  it("makes no version when the kept changes change nothing", () => {
    const decision = decide(records, { a: 1 }, { changes }, [0]);
    expect(decision.tag === "ok" && decision.value.changes).toEqual([]);
  });

  it("refuses a decided proposal, a wrong position and kept changes that do not fit", () => {
    const decided = decide(records, {}, { changes, decided: { at: "2026-12-07T15:00:00Z", by: "owner", version: null } }, [0]);
    expect(decided.tag === "err" && decideProblemText(records, decided.error)).toBe("the proposal is decided");
    const wrong = decide(records, {}, { changes }, [5, -1, 0]);
    expect(wrong.tag === "err" && decideProblemText(records, wrong.error)).toBe("the proposal has 2 changes, so -1, 5 is not a position");
    const misfit = decide(records, {}, { changes }, [0, 1]);
    expect(misfit.tag === "err" && decideProblemText(records, misfit.error)).toBe("the kept changes do not fit the document of now: b removes an unknown key");
  });
});

describe("the conflict rule", () => {
  it("gives CONFLICT when the version of now is not the version that the write read", () => {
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
