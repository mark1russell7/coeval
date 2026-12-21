import { changeWords, conflictOf, decide, decideProblemText, firstChanges, replayAt, replayProblemText, type ChangeAlgebra, type VersionConflict, type VersionStep } from "@mark1russell7/coeval/versions";

/** A small document of the diagram: named fields, each with a text. */
export type Fields = Readonly<Record<string, string>>;

/** One change of a field document. A change names its field by its key, so it does not depend on an order. */
export type FieldChange = { readonly op: "set"; readonly key: string; readonly value: string } | { readonly op: "remove"; readonly key: string };

/** One problem of a field document, with the key of its field. */
export interface FieldProblem {
  readonly key: string;
  readonly text: string;
}

type Outcome = ReturnType<ChangeAlgebra<Fields, FieldChange, FieldProblem>["apply"]>;

const good = (value: Fields): Outcome => ({ tag: "ok", value });
const bad = (error: readonly FieldProblem[]): Outcome => ({ tag: "err", error });

/** The longest key of a field. */
export const KEY_LIMIT = 24;

/** This function tells if a text is a good key of a field: 1 to 24 letters, digits or dashes, with a letter first. */
export function isFieldKey(key: string): boolean {
  return key.length <= KEY_LIMIT && /^[a-z][a-z0-9-]*$/u.test(key);
}

/** This function tells if a value is a change of a field document. */
export function isFieldChange(value: unknown): value is FieldChange {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const change = value as Readonly<Record<string, unknown>>;
  if (typeof change["key"] !== "string" || !isFieldKey(change["key"])) return false;
  if (change["op"] === "set") return typeof change["value"] === "string" && Object.keys(change).length === 3;
  return change["op"] === "remove" && Object.keys(change).length === 2;
}

/**
 * The change algebra of a field document. The diagram gives it to the entry `/versions`, as each document type does.
 *
 * - The diff removes each field that is gone, in the order of the keys, then sets each new or changed field.
 * - The apply of a removal of a field that is not there gives a problem. Thus a stale removal does not pass in silence.
 */
export const fieldChanges: ChangeAlgebra<Fields, FieldChange, FieldProblem> = Object.freeze({
  empty: (): Fields => ({}),
  diff: (before: Fields, after: Fields): readonly FieldChange[] => {
    const gone = Object.keys(before)
      .filter((key) => !(key in after))
      .sort()
      .map((key): FieldChange => ({ op: "remove", key }));
    const set = Object.entries(after)
      .filter(([key, value]) => before[key] !== value)
      .map(([key, value]): FieldChange => ({ op: "set", key, value }));
    return [...gone, ...set];
  },
  apply: (doc: Fields, changes: readonly FieldChange[]): Outcome => {
    const next: Record<string, string> = { ...doc };
    const problems: FieldProblem[] = [];
    for (const change of changes) {
      if (change.op === "set") next[change.key] = change.value;
      else if (change.key in next) delete next[change.key];
      else problems.push({ key: change.key, text: "is not in the document, so it cannot be removed" });
    }
    return problems.length > 0 ? bad(problems) : good(next);
  },
  read: (data: unknown): Outcome => {
    if (typeof data !== "object" || data === null || Array.isArray(data)) return bad([{ key: "", text: "the document must be a JSON object" }]);
    const problems: FieldProblem[] = [];
    for (const [key, value] of Object.entries(data)) {
      if (!isFieldKey(key)) problems.push({ key, text: "is not a key of 1 to 24 small letters, digits or dashes" });
      if (typeof value !== "string") problems.push({ key, text: "must have a text" });
    }
    return problems.length > 0 ? bad(problems) : good(data as Fields);
  },
  changeText: (change: FieldChange, before: Fields): string => {
    const was = before[change.key];
    if (change.op === "remove") return was === undefined ? `remove "${change.key}"` : `remove "${change.key}" (it was "${was}")`;
    return was === undefined ? `add "${change.key}" as "${change.value}"` : `change "${change.key}" from "${was}" to "${change.value}"`;
  },
  problemText: (problem: FieldProblem): string => (problem.key === "" ? problem.text : `the field "${problem.key}" ${problem.text}`),
  isChange: isFieldChange,
});

/** The document of version 1. */
export const START_DOC: Fields = { title: "Picnic", day: "Saturday", place: "the park" };

/** The saves of another person, in turn. Each one changes the head in a different way. */
export const OTHER_SAVES: readonly (readonly FieldChange[])[] = [
  [{ op: "set", key: "day", value: "Sunday" }],
  [{ op: "set", key: "food", value: "bread and fruit" }],
  [{ op: "remove", key: "place" }],
  [{ op: "set", key: "title", value: "Picnic at noon" }],
];

/** One saved version: its changes, the document after them, and who saved it. */
export interface SavedVersion extends VersionStep<FieldChange> {
  readonly by: "you" | "another person";
  /** The words of each change, against the document before it. */
  readonly words: readonly string[];
}

/** One proposal. It has its changes against a base version, and one choice for each change. */
export interface Proposal {
  readonly number: number;
  readonly base: number;
  readonly changes: readonly FieldChange[];
  readonly words: readonly string[];
  readonly keep: readonly boolean[];
}

/** The last event of the diagram, as the panel of the result tells it. */
export type VersionsEvent =
  | { readonly kind: "saved"; readonly version: number }
  | { readonly kind: "nothing" }
  | { readonly kind: "conflict"; readonly conflict: VersionConflict; readonly what: "save" | "decide" }
  | { readonly kind: "decided"; readonly version: number | null; readonly kept: number; readonly dropped: number }
  | { readonly kind: "problem"; readonly text: string };

/** The state of the diagram. Each step below gives a new state and keeps the old one. */
export interface VersionsState {
  readonly versions: readonly SavedVersion[];
  /** The text of each field in the editor. */
  readonly draft: Fields;
  /** The version that the editor read. A save checks it against the head. */
  readonly read: number;
  readonly proposal: Proposal | undefined;
  /** The count of proposals so far. */
  readonly proposals: number;
  /** The count of the saves of another person so far. */
  readonly others: number;
  readonly last: VersionsEvent | undefined;
}

/** This function gives the number of the head version. */
export function headOf(state: VersionsState): number {
  return state.versions.length;
}

/**
 * This function gives the document at a version, by the replay of the entry `/versions`.
 *
 * @returns The document, or the text of the problem of the replay.
 */
export function docAt(state: VersionsState, version: number): { readonly doc: Fields } | { readonly problem: string } {
  const out = replayAt(fieldChanges, state.versions, version);
  return out.tag === "ok" ? { doc: out.value } : { problem: replayProblemText(fieldChanges, out.error) };
}

function headDoc(state: VersionsState): Fields {
  const out = docAt(state, headOf(state));
  if ("problem" in out) throw new TypeError(`The head of the diagram does not replay: ${out.problem}`);
  return out.doc;
}

function withVersion(state: VersionsState, changes: readonly FieldChange[], by: SavedVersion["by"]): readonly SavedVersion[] {
  const version = headOf(state) + 1;
  return [...state.versions, { version, changes, by, words: changeWords(fieldChanges, headDoc(state), changes) }];
}

/** This function gives the first state: version 1 holds the first changes of `START_DOC`, and the editor reads it. */
export function startState(): VersionsState {
  const changes = firstChanges(fieldChanges, START_DOC);
  const versions: SavedVersion[] = [{ version: 1, changes, by: "you", words: changeWords(fieldChanges, fieldChanges.empty(), changes) }];
  return { versions, draft: START_DOC, read: 1, proposal: undefined, proposals: 0, others: 0, last: undefined };
}

/** This function puts a new draft in the editor. The read version does not change. */
export function editDraft(state: VersionsState, draft: Fields): VersionsState {
  return { ...state, draft };
}

/** This function loads the head into the editor, so the next save reads the head. */
export function loadHead(state: VersionsState): VersionsState {
  return { ...state, draft: headDoc(state), read: headOf(state), last: undefined };
}

/**
 * This function saves the draft as a new version. The save carries the version that the editor read.
 * When the head moved after that read, the save gives `CONFLICT` and writes nothing (the rule of `conflictOf`).
 */
export function saveDraft(state: VersionsState): VersionsState {
  const conflict = conflictOf(state.read, headOf(state));
  if (conflict !== undefined) return { ...state, last: { kind: "conflict", conflict, what: "save" } };
  const checked = fieldChanges.read(state.draft);
  if (checked.tag === "err") return { ...state, last: { kind: "problem", text: checked.error.map(fieldChanges.problemText).join("; ") } };
  const changes = fieldChanges.diff(headDoc(state), state.draft);
  if (changes.length === 0) return { ...state, last: { kind: "nothing" } };
  const versions = withVersion(state, changes, "you");
  return { ...state, versions, read: versions.length, last: { kind: "saved", version: versions.length } };
}

/** This function saves the next change of another person on the head. The editor keeps its draft and its read version. */
export function otherSave(state: VersionsState): VersionsState {
  const head = headDoc(state);
  const planned = OTHER_SAVES[state.others % OTHER_SAVES.length] ?? [];
  // A planned removal of a field that is gone is no change, so the other person skips it.
  const changes = planned.filter((change) => change.op === "set" ? head[change.key] !== change.value : change.key in head);
  const others = state.others + 1;
  if (changes.length === 0) return { ...state, others, last: { kind: "nothing" } };
  const versions = withVersion(state, changes, "another person");
  return { ...state, versions, others, last: { kind: "saved", version: versions.length } };
}

/** This function makes a proposal of the draft against the head. Each change starts as kept. The editor loads the head. */
export function proposeDraft(state: VersionsState): VersionsState {
  const head = headDoc(state);
  const changes = fieldChanges.diff(head, state.draft);
  if (changes.length === 0) return { ...state, last: { kind: "nothing" } };
  const number = state.proposals + 1;
  const proposal: Proposal = { number, base: headOf(state), changes, words: changeWords(fieldChanges, head, changes), keep: changes.map(() => true) };
  return { ...state, proposal, proposals: number, draft: head, read: headOf(state), last: undefined };
}

/** This function turns the choice of one change of the proposal: keep or drop. */
export function toggleKeep(state: VersionsState, position: number): VersionsState {
  const proposal = state.proposal;
  if (proposal === undefined) return state;
  return { ...state, proposal: { ...proposal, keep: proposal.keep.map((keep, n) => (n === position ? !keep : keep)) } };
}

/**
 * This function decides the proposal with the `decide` of the entry `/versions`.
 *
 * - When the head moved after the base of the proposal, the decide gives `CONFLICT`. The words of the changes are stale then.
 * - The kept changes make one new version. A decide that keeps no change makes no version.
 */
export function decideProposal(state: VersionsState): VersionsState {
  const proposal = state.proposal;
  if (proposal === undefined) return state;
  const conflict = conflictOf(proposal.base, headOf(state));
  if (conflict !== undefined) return { ...state, last: { kind: "conflict", conflict, what: "decide" } };
  const keep = proposal.keep.flatMap((kept, n) => (kept ? [n] : []));
  const out = decide(fieldChanges, { version: headOf(state), doc: headDoc(state) }, { base: proposal.base, changes: proposal.changes }, keep);
  if (out.tag === "err") return { ...state, last: { kind: "problem", text: decideProblemText(fieldChanges, out.error) } };
  const dropped = proposal.changes.length - out.value.kept.length;
  if (out.value.changes.length === 0) return { ...state, proposal: undefined, last: { kind: "decided", version: null, kept: out.value.kept.length, dropped } };
  const versions = withVersion(state, out.value.changes, "you");
  const head = versions.length;
  return { ...state, versions, proposal: undefined, draft: out.value.doc, read: head, last: { kind: "decided", version: head, kept: out.value.kept.length, dropped } };
}

/** This function drops a proposal that the head left behind, so the reader can make it again on the head. */
export function dropProposal(state: VersionsState): VersionsState {
  return { ...state, proposal: undefined, last: undefined };
}
