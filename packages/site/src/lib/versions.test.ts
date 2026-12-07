import { describe, expect, it } from "vitest";
import { OTHER_SAVES, START_DOC, decideProposal, docAt, editDraft, fieldChanges, headOf, isFieldChange, loadHead, otherSave, proposeDraft, saveDraft, startState, toggleKeep, type VersionsState } from "./versions.ts";

const doc = (state: VersionsState, version: number): unknown => {
  const out = docAt(state, version);
  return "doc" in out ? out.doc : out.problem;
};

describe("the change algebra of the field document", () => {
  it("[VER.FIRST] the first changes of the start document replay to it", () => {
    const state = startState();
    expect(headOf(state)).toBe(1);
    expect(doc(state, 1)).toEqual(START_DOC);
    expect(doc(state, 0)).toEqual({});
  });

  it("removes each gone field first, then sets each new or changed field", () => {
    const changes = fieldChanges.diff({ a: "1", b: "2", c: "3" }, { c: "4", d: "5" });
    expect(changes).toEqual([
      { op: "remove", key: "a" },
      { op: "remove", key: "b" },
      { op: "set", key: "c", value: "4" },
      { op: "set", key: "d", value: "5" },
    ]);
    expect(fieldChanges.apply({ a: "1", b: "2", c: "3" }, changes)).toEqual({ tag: "ok", value: { c: "4", d: "5" } });
  });

  it("refuses the removal of a field that is not there, so a stale change does not pass in silence", () => {
    const out = fieldChanges.apply({ a: "1" }, [{ op: "remove", key: "b" }]);
    expect(out.tag).toBe("err");
    if (out.tag === "err") expect(out.error.map(fieldChanges.problemText)).toEqual(['the field "b" is not in the document, so it cannot be removed']);
  });

  it("gives the words of each change against the document before it", () => {
    const before = { day: "Saturday" };
    expect(fieldChanges.changeText({ op: "set", key: "day", value: "Sunday" }, before)).toBe('change "day" from "Saturday" to "Sunday"');
    expect(fieldChanges.changeText({ op: "set", key: "food", value: "bread" }, before)).toBe('add "food" as "bread"');
    expect(fieldChanges.changeText({ op: "remove", key: "day" }, before)).toBe('remove "day" (it was "Saturday")');
  });

  it("reads only an object of good keys with texts, and knows each change", () => {
    expect(fieldChanges.read({ title: "x" }).tag).toBe("ok");
    for (const data of [null, [], "x", { Title: "x" }, { "": "x" }, { a: 1 }]) expect(fieldChanges.read(data).tag).toBe("err");
    expect(isFieldChange({ op: "set", key: "a", value: "b" })).toBe(true);
    expect(isFieldChange({ op: "remove", key: "a" })).toBe(true);
    for (const value of [{ op: "set", key: "a" }, { op: "remove", key: "a", value: "b" }, { op: "move", key: "a" }, { op: "set", key: "A", value: "b" }, null]) expect(isFieldChange(value)).toBe(false);
  });
});

describe("the steps of the versions diagram", () => {
  it("[VER.REPLAY] the replay at each version gives the document of that save", () => {
    let state = startState();
    const saved: unknown[] = [START_DOC];
    for (const draft of [{ ...START_DOC, day: "Monday" }, { title: "Picnic", day: "Monday" }, { title: "Lunch", day: "Monday", food: "soup" }]) {
      state = saveDraft(editDraft(state, draft));
      saved.push(draft);
    }
    expect(headOf(state)).toBe(4);
    saved.forEach((draft, n) => expect(doc(state, n + 1)).toEqual(draft));
    expect(state.versions[2]?.words).toEqual(['remove "place" (it was "the park")']);
  });

  it("a save with no change makes no version", () => {
    const state = saveDraft(startState());
    expect(headOf(state)).toBe(1);
    expect(state.last).toEqual({ kind: "nothing" });
  });

  it("a save after the head moved gives CONFLICT and writes nothing, and a load of the head clears it", () => {
    let state = otherSave(editDraft(startState(), { ...START_DOC, title: "Lunch" }));
    expect(headOf(state)).toBe(2);
    state = saveDraft(state);
    expect(state.last).toEqual({ kind: "conflict", conflict: { code: "CONFLICT", read: 1, head: 2 }, what: "save" });
    expect(headOf(state)).toBe(2);
    state = saveDraft(editDraft(loadHead(state), { ...START_DOC, day: "Sunday", title: "Lunch" }));
    expect(state.last).toEqual({ kind: "saved", version: 3 });
    expect(doc(state, 3)).toEqual({ title: "Lunch", day: "Sunday", place: "the park" });
  });

  it("the other person changes the head in turn, and skips a change that is already there", () => {
    let state = startState();
    for (let n = 0; n < OTHER_SAVES.length; n++) state = otherSave(state);
    expect(doc(state, headOf(state))).toEqual({ title: "Picnic at noon", day: "Sunday", food: "bread and fruit" });
    expect(state.versions.map((version) => version.by)).toEqual(["you", "another person", "another person", "another person", "another person"]);
    // The second round finds each set already there and the field "place" gone, so it saves no version.
    for (let n = 0; n < OTHER_SAVES.length; n++) state = otherSave(state);
    expect(headOf(state)).toBe(5);
  });

  it("[VER.KEEP-ALL] a decide that keeps each change gives the apply of the changes to the head", () => {
    const draft = { title: "Lunch", day: "Saturday", food: "soup" };
    let state = proposeDraft(editDraft(startState(), draft));
    expect(state.proposal?.words).toEqual(['remove "place" (it was "the park")', 'change "title" from "Picnic" to "Lunch"', 'add "food" as "soup"']);
    expect(state.draft).toEqual(START_DOC);
    state = decideProposal(state);
    expect(state.last).toEqual({ kind: "decided", version: 2, kept: 3, dropped: 0 });
    expect(doc(state, 2)).toEqual(draft);
  });

  it("a decide keeps only the kept changes", () => {
    let state = proposeDraft(editDraft(startState(), { title: "Lunch", day: "Saturday", food: "soup" }));
    state = decideProposal(toggleKeep(state, 0));
    expect(state.last).toEqual({ kind: "decided", version: 2, kept: 2, dropped: 1 });
    expect(doc(state, 2)).toEqual({ title: "Lunch", day: "Saturday", place: "the park", food: "soup" });
  });

  it("[VER.KEEP-NONE] a decide that keeps no change makes no version", () => {
    let state = proposeDraft(editDraft(startState(), { ...START_DOC, day: "Friday" }));
    state = decideProposal(toggleKeep(state, 0));
    expect(state.last).toEqual({ kind: "decided", version: null, kept: 0, dropped: 1 });
    expect(headOf(state)).toBe(1);
    expect(state.proposal).toBeUndefined();
  });

  it("a decide after the head moved gives CONFLICT, because the words of the changes are stale", () => {
    let state = proposeDraft(editDraft(startState(), { ...START_DOC, day: "Friday" }));
    state = decideProposal(otherSave(state));
    expect(state.last).toEqual({ kind: "conflict", conflict: { code: "CONFLICT", read: 1, head: 2 }, what: "decide" });
    expect(headOf(state)).toBe(2);
    expect(state.proposal).toBeDefined();
  });

  it("a save of a draft with a bad key gives the problem and writes nothing", () => {
    const state = saveDraft(editDraft(startState(), { ...START_DOC, "Bad key": "x" }));
    expect(state.last).toEqual({ kind: "problem", text: 'the field "Bad key" is not a key of 1 to 24 small letters, digits or dashes' });
    expect(headOf(state)).toBe(1);
  });
});
