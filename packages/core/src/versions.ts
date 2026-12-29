/**
 * The entry `/versions`: document versions and proposals, generic over the change algebra of a document type.
 *
 * A version document holds the changes from the version before. The replay applies them in order. A checkpoint document
 * holds the whole document at one version, so a replay starts at the nearest checkpoint (D271). A proposal holds changes
 * against one base version, with one decision for each change. The decide applies the kept changes to the head document.
 * When the head moved after the base, the result says so, with the words of the changes against the head document (D270).
 * The entry has no I/O and no store: a host keeps the documents in its own collections.
 */

import { err, ok, type Result } from "@mark1russell7/optional";

/**
 * The change algebra of a document type. The core of the versions knows a document only through these functions.
 * The type is structural, so a package gives its algebra as a plain object with no import of this entry.
 */
export interface ChangeAlgebra<D, C, P = unknown> {
  /** This function gives the document before version 1. */
  readonly empty: () => D;
  /** This function gives the changes from `before` to `after`. Their apply to `before` gives `after`. */
  readonly diff: (before: D, after: D) => readonly C[];
  /** This function applies the changes in order, or gives the problems of the first change that does not fit. */
  readonly apply: (doc: D, changes: readonly C[]) => Result<D, readonly P[]>;
  /** This function reads a document from data, or gives its problems. */
  readonly read: (data: unknown) => Result<D, readonly P[]>;
  /**
   * This function gives the words of one change for a person. `before` is the document that the change applies to. The
   * words read the target of the change from `before`. Thus a change by position names the item that it changes in `before`.
   */
  readonly changeText: (change: C, before: D) => string;
  /** This function gives the words of one problem for a person. */
  readonly problemText: (problem: P) => string;
  /** This function tells if a value has the form of a change. With no function, each object is a change. */
  readonly isChange?: ((value: unknown) => boolean) | undefined;
}

/** The decision of the owner for one change of a proposal. */
export type ProposalDecision = "open" | "kept" | "dropped";

/** The decisions of a proposal, in a fixed order. */
export const PROPOSAL_DECISIONS: readonly ProposalDecision[] = ["open", "kept", "dropped"];

/** The part of a version that the replay needs: its number and the changes from the version before. */
export interface VersionStep<C> {
  readonly version: number;
  readonly changes: readonly C[];
}

/** A document and its version number. */
export interface DocAt<D> {
  readonly version: number;
  readonly doc: D;
}

/** The fields of a version document, with the subject in the field `subject`. */
export interface VersionFields<C> extends VersionStep<C> {
  /** `<subject>-v<version>`. */
  readonly id: string;
  readonly at: string;
  /** The id of the sender of the save. */
  readonly by: string;
}

/** A version document. The key `K` names the field of the subject, for example `board`. */
export type VersionDoc<C, K extends string = "subject"> = VersionFields<C> & { readonly [key in K]: string };

/** The fields of a checkpoint document: the whole document at one version. A host can make it again from the versions. */
export interface CheckpointFields<D> extends DocAt<D> {
  /** `<subject>-c<version>`. */
  readonly id: string;
  /** The time when the host made the checkpoint. */
  readonly at: string;
}

/** A checkpoint document. The key `K` names the field of the subject, for example `board`. */
export type CheckpointDoc<D, K extends string = "subject"> = CheckpointFields<D> & { readonly [key in K]: string };

/** The end of a proposal: who decided, when, and the version that the kept changes made (null when they made none). */
export interface ProposalEnd {
  readonly at: string;
  readonly by: string;
  readonly version: number | null;
}

/** The fields of a proposal document, with the subject in the field `subject`. */
export interface ProposalFields<C> {
  /** `<subject>-p<number>`. */
  readonly id: string;
  /** The number of the proposal: 1 for the first proposal of the subject. */
  readonly number: number;
  /** The version that the changes apply to. */
  readonly base: number;
  readonly at: string;
  /** The id of the sender of the proposal. */
  readonly by: string;
  /** The words of the proposal for the person. */
  readonly note: string;
  readonly changes: readonly C[];
  /** One decision for each change, in the order of the changes. */
  readonly decisions: readonly ProposalDecision[];
  /** The end of the proposal. An open proposal has no end. */
  readonly decided?: ProposalEnd | undefined;
}

/** A proposal document. The key `K` names the field of the subject, for example `board`. */
export type ProposalDoc<C, K extends string = "subject"> = ProposalFields<C> & { readonly [key in K]: string };

/** This function gives the id of the document of a version. */
export function versionId(subject: string, version: number): string {
  return `${subject}-v${version}`;
}

/** This function gives the id of the document of a checkpoint. */
export function checkpointId(subject: string, version: number): string {
  return `${subject}-c${version}`;
}

/** This function gives the id of the document of a proposal. */
export function proposalId(subject: string, number: number): string {
  return `${subject}-p${number}`;
}

/** The changes of version 1: the changes from the empty document to `doc`. */
export function firstChanges<D, C, P>(algebra: ChangeAlgebra<D, C, P>, doc: D): readonly C[] {
  return algebra.diff(algebra.empty(), doc);
}

/** The count of versions from one checkpoint to the next, when the host gives no number. */
export const CHECKPOINT_EVERY = 100;

/** This function tells if a host makes a checkpoint after this version: one after each `every` versions. */
export function isCheckpointVersion(version: number, every: number = CHECKPOINT_EVERY): boolean {
  return Number.isSafeInteger(version) && version >= 1 && Number.isSafeInteger(every) && every >= 1 && version % every === 0;
}

/**
 * This function gives the latest checkpoint at or before a version, or `undefined`. A replay to that version needs only
 * the version documents after this checkpoint, thus a host loads only these.
 */
export function nearestCheckpoint<T extends { readonly version: number }>(checkpoints: readonly T[], version: number): T | undefined {
  let nearest: T | undefined;
  for (const checkpoint of checkpoints) {
    if (Number.isSafeInteger(checkpoint.version) && checkpoint.version >= 1 && checkpoint.version <= version && checkpoint.version > (nearest?.version ?? 0)) nearest = checkpoint;
  }
  return nearest;
}

/** A problem of a replay. */
export type ReplayProblem<P> =
  /** The asked version is not an integer of 0 or more. */
  | { readonly kind: "range"; readonly version: number }
  /** A version from 1 to the asked version has no document. */
  | { readonly kind: "missing"; readonly version: number }
  /** Two documents have the same version number. */
  | { readonly kind: "twice"; readonly version: number }
  /** The changes of a version do not fit the document before it. */
  | { readonly kind: "misfit"; readonly version: number; readonly problems: readonly P[] }
  /** The document of the checkpoint that the replay starts from is not a good document. */
  | { readonly kind: "checkpoint"; readonly version: number; readonly problems: readonly P[] }
  /** The document after the changes is not a good document. */
  | { readonly kind: "bad"; readonly problems: readonly P[] };

/** This function gives the words of a problem of a replay. */
export function replayProblemText<D, C, P>(algebra: ChangeAlgebra<D, C, P>, problem: ReplayProblem<P>): string {
  switch (problem.kind) {
    case "range":
      return `the version ${problem.version} is not an integer of 0 or more`;
    case "missing":
      return `version ${problem.version} is missing`;
    case "twice":
      return `version ${problem.version} has more than one document`;
    case "misfit":
      return `version ${problem.version}: ${problem.problems.map(algebra.problemText).join("; ")}`;
    case "checkpoint":
      return `the checkpoint of version ${problem.version}: ${problem.problems.map(algebra.problemText).join("; ")}`;
    case "bad":
      return problem.problems.map(algebra.problemText).join("; ");
  }
}

/**
 * This function gives the document at a version from the version documents of the subject, in any order.
 * It starts from the nearest checkpoint at or before `version`, or from the empty document when there is none. Then it
 * applies the changes of each later version up to `version` in order. It does not read the versions before the start.
 * The checkpoint and the result go through the reader of the algebra, because they come from a store.
 */
export function replayAt<D, C, P>(algebra: ChangeAlgebra<D, C, P>, versions: readonly VersionStep<C>[], version: number, checkpoints: readonly DocAt<D>[] = []): Result<D, ReplayProblem<P>> {
  if (!Number.isSafeInteger(version) || version < 0) return err({ kind: "range", version });
  const start = nearestCheckpoint(checkpoints, version);
  const from = start?.version ?? 0;
  const byNumber = new Map<number, VersionStep<C>>();
  for (const step of versions) {
    if (step.version <= from || step.version > version) continue;
    if (byNumber.has(step.version)) return err({ kind: "twice", version: step.version });
    byNumber.set(step.version, step);
  }
  let doc = algebra.empty();
  if (start !== undefined) {
    const read = algebra.read(start.doc);
    if (read.tag === "err") return err({ kind: "checkpoint", version: from, problems: read.error });
    doc = read.value;
  }
  for (let n = from + 1; n <= version; n++) {
    const step = byNumber.get(n);
    if (step === undefined) return err({ kind: "missing", version: n });
    const next = algebra.apply(doc, step.changes);
    if (next.tag === "err") return err({ kind: "misfit", version: n, problems: next.error });
    doc = next.value;
  }
  const read = algebra.read(doc);
  return read.tag === "ok" ? read : err({ kind: "bad", problems: read.error });
}

/**
 * This function checks a checkpoint against the versions. It gives the changes from the replay to the document of the
 * checkpoint, and an empty list for a good checkpoint. The replay starts at an earlier checkpoint, or from the empty document.
 * The reader of the algebra reads the document of the checkpoint first, and a bad document gives the problem `checkpoint`.
 */
export function checkpointDrift<D, C, P>(
  algebra: ChangeAlgebra<D, C, P>,
  versions: readonly VersionStep<C>[],
  checkpoint: DocAt<D>,
  checkpoints: readonly DocAt<D>[] = [],
): Result<readonly C[], ReplayProblem<P>> {
  const earlier = checkpoints.filter((other) => other.version < checkpoint.version);
  const replay = replayAt(algebra, versions, checkpoint.version, earlier);
  if (replay.tag === "err") return replay;
  const read = algebra.read(checkpoint.doc);
  return read.tag === "ok" ? ok(algebra.diff(replay.value, read.value)) : err({ kind: "checkpoint", version: checkpoint.version, problems: read.error });
}

/**
 * This function gives the changes that undo `changes` on the document `before`. It gives the problems when the changes do
 * not fit. The apply of `changes` and then of the inverse gives `before` again (VER.INVERSE).
 *
 * The inverse is the diff back from the new document. Thus an algebra needs no inverse of each kind of change.
 *
 * @param algebra - The change algebra. The function reads its `apply` and its `diff`.
 * @param before - The document before the changes.
 * @param changes - The changes to undo.
 */
export function inverseOf<D, C, P>(algebra: Pick<ChangeAlgebra<D, C, P>, "apply" | "diff">, before: D, changes: readonly C[]): Result<readonly C[], readonly P[]> {
  const after = algebra.apply(before, changes);
  return after.tag === "ok" ? ok(algebra.diff(after.value, before)) : after;
}

/** The words of a value in a list of changes that does not have the form of a change. */
const NO_CHANGE = "a value that is not a change";

/**
 * This function gives the words of each change of a list, for a person. Each change gets the document before it:
 * `before`, then each change before it. A change that does not fit leaves the document as it is. A list comes from a
 * store or from a program, thus a value that is not a change also gets words. The algebra does not read that value.
 */
export function changeWords<D, C, P>(algebra: ChangeAlgebra<D, C, P>, before: D, changes: readonly C[]): readonly string[] {
  let doc = before;
  return changes.map((change) => {
    if (algebra.isChange?.(change) === false) return NO_CHANGE;
    const words = algebra.changeText(change, doc);
    const next = algebra.apply(doc, [change]);
    if (next.tag === "ok") doc = next.value;
    return words;
  });
}

/** The part of a proposal that the decide needs. */
export interface DecideProposal<C> {
  /** The version that the changes apply to. */
  readonly base: number;
  readonly changes: readonly C[];
  readonly decided?: ProposalEnd | undefined;
}

/** The mark of a proposal on an old base: the head version is later than the base version. */
export interface Rebase {
  /** The version that the changes were made against. */
  readonly base: number;
  /** The head version, which the kept changes apply to. */
  readonly head: number;
  /** The words of each change of the proposal, against the head document. */
  readonly words: readonly string[];
  /**
   * The positions of the changes that meet a later edit of the same part of the document, in order. The mark has this
   * list only when the host gives the document of the base version.
   */
  readonly meets?: readonly number[] | undefined;
}

/**
 * This function gives the positions of the changes that meet a later edit. `base` is the document that the changes were
 * made against, and `head` is the document with the later edits.
 *
 * A change and the later edits are free of each other when their order has no effect on the document (D396). Each other
 * change meets an edit: it does not fit the head, it goes over an edit, or an edit goes over it. A change that needs a
 * change which meets an edit also meets it. When both sides give a part the same value, they do not meet.
 *
 * An algebra with changes by position can also mark a change that is free: an insert moves the later positions. Thus a
 * mark tells a person to look, and a change with no mark is free.
 */
export function changesThatMeet<D, C, P>(algebra: ChangeAlgebra<D, C, P>, base: D, head: D, changes: readonly C[]): readonly number[] {
  const later = algebra.diff(base, head);
  if (later.length === 0) return [];
  const meets: number[] = [];
  // The base with the free changes so far, and the head with the same changes.
  let [before, after] = [base, head];
  changes.forEach((change, at) => {
    const mine = algebra.isChange?.(change) === false ? undefined : algebra.apply(before, [change]);
    const [first, last] = mine?.tag === "ok" ? [algebra.apply(mine.value, later), algebra.apply(after, [change])] : [];
    if (mine?.tag === "ok" && first?.tag === "ok" && last?.tag === "ok" && algebra.diff(first.value, last.value).length === 0) [before, after] = [mine.value, last.value];
    else meets.push(at);
  });
  return meets;
}

/**
 * This function tells if the head moved after the base of a proposal. It gives the words of each change against the head
 * document, or `undefined` when the base is the head version. A host shows these words before the person decides.
 *
 * With `baseDoc`, the document of the base version, the mark also names each change that meets a later edit
 * (`changesThatMeet`). A host gets this document from `replayAt`.
 */
export function rebaseOf<D, C, P>(algebra: ChangeAlgebra<D, C, P>, head: DocAt<D>, proposal: Pick<DecideProposal<C>, "base" | "changes">, baseDoc?: D): Rebase | undefined {
  const { base, changes } = proposal;
  if (base === head.version) return undefined;
  const words = changeWords(algebra, head.doc, changes);
  return { base, head: head.version, words, ...(baseDoc === undefined ? {} : { meets: changesThatMeet(algebra, baseDoc, head.doc, changes) }) };
}

/** The result of a decide. */
export interface Decision<D, C> {
  /** The document after the kept changes. It is the head document when the decide keeps no change. */
  readonly doc: D;
  /** The kept changes, in the order of the proposal. */
  readonly kept: readonly C[];
  /** One decision for each change of the proposal: kept or dropped. */
  readonly decisions: readonly ProposalDecision[];
  /** The changes of the new version: the diff from the head document. An empty list makes no version. */
  readonly changes: readonly C[];
  /** The mark of a proposal on an old base. A proposal on the head version has no mark. */
  readonly rebased?: Rebase | undefined;
}

/** A problem of a decide. */
export type DecideProblem<P> =
  /** The proposal has an end. */
  | { readonly kind: "decided" }
  /** A position to keep is not a position of a change. */
  | { readonly kind: "position"; readonly positions: readonly number[]; readonly count: number }
  /** The base of the proposal is not a version from 1 to the head version. */
  | { readonly kind: "base"; readonly base: number; readonly head: number }
  /** The kept changes do not fit the head document, or give a bad document. Nothing changes. */
  | { readonly kind: "misfit"; readonly problems: readonly P[] };

/** This function gives the words of a problem of a decide. */
export function decideProblemText<D, C, P>(algebra: ChangeAlgebra<D, C, P>, problem: DecideProblem<P>): string {
  switch (problem.kind) {
    case "decided":
      return "the proposal is decided";
    case "position":
      return `the proposal has ${problem.count} changes, so ${problem.positions.join(", ")} is not a position`;
    case "base":
      return `the base ${problem.base} is not a version from 1 to the head version ${problem.head}`;
    case "misfit":
      return `the kept changes do not fit the head document: ${problem.problems.map(algebra.problemText).join("; ")}`;
  }
}

/**
 * This function keeps the changes at the positions `keep` and drops the others.
 * The kept changes apply to the head document, not to the base version of the proposal. When the head moved after the
 * base, the result has the mark `rebased`. The new document can then differ from the document that the proposal showed.
 * A decide that keeps no change, or whose changes change nothing, makes no version.
 *
 * With `baseDoc`, the document of the base version, the mark also names each change that meets a later edit.
 */
export function decide<D, C, P>(algebra: ChangeAlgebra<D, C, P>, head: DocAt<D>, proposal: DecideProposal<C>, keep: Iterable<number>, baseDoc?: D): Result<Decision<D, C>, DecideProblem<P>> {
  if (proposal.decided !== undefined) return err({ kind: "decided" });
  const { base } = proposal;
  if (!Number.isSafeInteger(base) || base < 1 || base > head.version) return err({ kind: "base", base, head: head.version });
  const count = proposal.changes.length;
  const positions = new Set(keep);
  const wrong = [...positions].filter((n) => !Number.isSafeInteger(n) || n < 0 || n >= count).sort((a, b) => a - b);
  if (wrong.length > 0) return err({ kind: "position", positions: wrong, count });
  const kept = proposal.changes.filter((_change, n) => positions.has(n));
  const decisions = proposal.changes.map((_change, n): ProposalDecision => (positions.has(n) ? "kept" : "dropped"));
  const rebased = rebaseOf(algebra, head, proposal, baseDoc);
  const mark = rebased === undefined ? {} : { rebased };
  if (kept.length === 0) return ok({ doc: head.doc, kept, decisions, changes: [], ...mark });
  const applied = algebra.apply(head.doc, kept);
  const after = applied.tag === "ok" ? algebra.read(applied.value) : applied;
  if (after.tag === "err") return err({ kind: "misfit", problems: after.error });
  return ok({ doc: after.value, kept, decisions, changes: algebra.diff(head.doc, after.value), ...mark });
}

/** The answer to a write that read an old version: the version that it read, and the head version. */
export interface VersionConflict {
  readonly code: "CONFLICT";
  readonly read: number;
  readonly head: number;
}

/**
 * This function applies the conflict rule. A write names the version that it read. When the head version is not that
 * version, the write gives `CONFLICT`, and the writer reads again. A good write gives `undefined`.
 */
export function conflictOf(read: number, head: number): VersionConflict | undefined {
  return read === head ? undefined : { code: "CONFLICT", read, head };
}

/** A bad field of a document: a JSON Pointer to the field, and the words of its problem. */
export interface FieldProblem {
  readonly path: string;
  readonly text: string;
}

/** The options of the checks of a document. */
export interface DocCheckOptions<K extends string = "subject"> {
  /** The name of the field of the subject. The default is `subject`. */
  readonly subject?: K;
  /** This function tells if a value has the form of a change. The default accepts each object. */
  readonly isChange?: ((value: unknown) => boolean) | undefined;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTime = (value: unknown): value is string => typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));
const isDecision = (value: unknown): value is ProposalDecision => PROPOSAL_DECISIONS.includes(value as ProposalDecision);

/** This function escapes a field name for a JSON Pointer (RFC 6901). */
function pointer(...parts: readonly (string | number)[]): string {
  return parts.map((part) => `/${String(part).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

function changeProblems(value: unknown, isChange: (value: unknown) => boolean, atLeastOne: boolean): FieldProblem[] {
  if (!Array.isArray(value)) return [{ path: pointer("changes"), text: "must be a list of changes" }];
  if (atLeastOne && value.length === 0) return [{ path: pointer("changes"), text: "must have one change or more" }];
  const out: FieldProblem[] = [];
  value.forEach((change, n) => {
    if (!isChange(change)) out.push({ path: pointer("changes", n), text: "is not a change" });
  });
  return out;
}

const anyObject = (value: unknown): boolean => isObject(value);

/** This function gives the problems of a version document, one for each bad field. It does not apply the changes. */
export function versionProblems<K extends string = "subject">(data: unknown, options: DocCheckOptions<K> = {}): readonly FieldProblem[] {
  if (!isObject(data)) return [{ path: "", text: "the version must be a JSON object" }];
  const key = options.subject ?? "subject";
  const out: FieldProblem[] = [];
  const subject = data[key];
  if (!isText(subject)) out.push({ path: pointer(key), text: "must be a text that is not empty" });
  if (!isCount(data["version"])) out.push({ path: pointer("version"), text: "must be an integer of 1 or more" });
  if (isText(subject) && isCount(data["version"]) && data["id"] !== versionId(subject, data["version"])) out.push({ path: pointer("id"), text: `must be <${key}>-v<version>` });
  if (!isTime(data["at"])) out.push({ path: pointer("at"), text: "must be a time" });
  if (!isText(data["by"])) out.push({ path: pointer("by"), text: "must be a text that is not empty" });
  out.push(...changeProblems(data["changes"], options.isChange ?? anyObject, false));
  return out;
}

/** This function gives the problems of a checkpoint document, one for each bad field. The algebra reads the document in the field `doc`. */
export function checkpointProblems<D, C, P, K extends string = "subject">(algebra: ChangeAlgebra<D, C, P>, data: unknown, options: Pick<DocCheckOptions<K>, "subject"> = {}): readonly FieldProblem[] {
  if (!isObject(data)) return [{ path: "", text: "the checkpoint must be a JSON object" }];
  const key = options.subject ?? "subject";
  const out: FieldProblem[] = [];
  const subject = data[key];
  if (!isText(subject)) out.push({ path: pointer(key), text: "must be a text that is not empty" });
  if (!isCount(data["version"])) out.push({ path: pointer("version"), text: "must be an integer of 1 or more" });
  if (isText(subject) && isCount(data["version"]) && data["id"] !== checkpointId(subject, data["version"])) out.push({ path: pointer("id"), text: `must be <${key}>-c<version>` });
  if (!isTime(data["at"])) out.push({ path: pointer("at"), text: "must be a time" });
  const read = algebra.read(data["doc"]);
  if (read.tag === "err") out.push({ path: pointer("doc"), text: read.error.map(algebra.problemText).join("; ") });
  return out;
}

/** This function gives the problems of a proposal document, one for each bad field. It does not apply the changes. */
export function proposalProblems<K extends string = "subject">(data: unknown, options: DocCheckOptions<K> = {}): readonly FieldProblem[] {
  if (!isObject(data)) return [{ path: "", text: "the proposal must be a JSON object" }];
  const key = options.subject ?? "subject";
  const out: FieldProblem[] = [];
  const subject = data[key];
  if (!isText(subject)) out.push({ path: pointer(key), text: "must be a text that is not empty" });
  if (!isCount(data["number"])) out.push({ path: pointer("number"), text: "must be an integer of 1 or more" });
  if (isText(subject) && isCount(data["number"]) && data["id"] !== proposalId(subject, data["number"])) out.push({ path: pointer("id"), text: `must be <${key}>-p<number>` });
  if (!isCount(data["base"])) out.push({ path: pointer("base"), text: "must be an integer of 1 or more" });
  if (!isTime(data["at"])) out.push({ path: pointer("at"), text: "must be a time" });
  if (!isText(data["by"])) out.push({ path: pointer("by"), text: "must be a text that is not empty" });
  if (typeof data["note"] !== "string") out.push({ path: pointer("note"), text: "must be a text" });
  const changes = data["changes"];
  out.push(...changeProblems(changes, options.isChange ?? anyObject, true));
  const decisions = data["decisions"];
  if (!Array.isArray(decisions) || !decisions.every(isDecision) || !Array.isArray(changes) || decisions.length !== changes.length) {
    out.push({ path: pointer("decisions"), text: "must have one decision (open, kept or dropped) for each change" });
  }
  const end = data["decided"];
  if (end !== undefined) {
    if (!isObject(end)) out.push({ path: pointer("decided"), text: "must be { at, by, version }" });
    else {
      if (!isTime(end["at"])) out.push({ path: pointer("decided", "at"), text: "must be a time" });
      if (!isText(end["by"])) out.push({ path: pointer("decided", "by"), text: "must be a text that is not empty" });
      if (end["version"] !== null && !isCount(end["version"])) out.push({ path: pointer("decided", "version"), text: "must be an integer of 1 or more, or null" });
    }
  }
  return out;
}

/** This function gives the version document of the data, or the problems of each bad field. */
export function readVersion<C, K extends string = "subject">(data: unknown, options: DocCheckOptions<K> = {}): Result<VersionDoc<C, K>, readonly FieldProblem[]> {
  const problems = versionProblems(data, options);
  return problems.length > 0 ? err(problems) : ok(data as VersionDoc<C, K>);
}

/** This function gives the checkpoint document of the data, or the problems of each bad field. */
export function readCheckpoint<D, C, P, K extends string = "subject">(algebra: ChangeAlgebra<D, C, P>, data: unknown, options: Pick<DocCheckOptions<K>, "subject"> = {}): Result<CheckpointDoc<D, K>, readonly FieldProblem[]> {
  const problems = checkpointProblems(algebra, data, options);
  return problems.length > 0 ? err(problems) : ok(data as CheckpointDoc<D, K>);
}

/** This function gives the proposal document of the data, or the problems of each bad field. */
export function readProposal<C, K extends string = "subject">(data: unknown, options: DocCheckOptions<K> = {}): Result<ProposalDoc<C, K>, readonly FieldProblem[]> {
  const problems = proposalProblems(data, options);
  return problems.length > 0 ? err(problems) : ok(data as ProposalDoc<C, K>);
}

/**
 * The edit history of one open document: the documents that undo and redo give back, and the document of the last save.
 * The history keeps whole documents, not changes. A document type with no change algebra thus gets undo too. Two documents
 * are the same document only when they are the same value (`Object.is`). Thus an undo back to the saved document is clean.
 */
export interface EditHistory<D> {
  /** The documents before the present document, the oldest first. */
  readonly past: readonly D[];
  /** The open document. */
  readonly present: D;
  /** The documents that redo gives back, the next one first. */
  readonly future: readonly D[];
  /** The document of the last save or load. The present document is clean when it is this document. */
  readonly clean: D;
  /** The maximum number of documents in `past`. An older document goes out. */
  readonly limit: number;
  /** The group of the last edit. A next edit of the same group in the time window joins it. */
  readonly group?: string | undefined;
  /** The time of the last edit, in milliseconds. */
  readonly at?: number | undefined;
}

/** The options of an edit: its group and its time. Edits of one group in the time window are one step of undo. */
export interface EditOptions {
  /** The group of the edit, for example one field. An edit with no group is always a new step. */
  readonly group?: string | undefined;
  /** The time of the edit, in milliseconds. */
  readonly at?: number | undefined;
  /** The time window of a group, in milliseconds. The default is 1000. */
  readonly window?: number | undefined;
}

/** The number of documents that an edit history keeps for undo, when the caller gives no limit. */
export const EDIT_HISTORY_LIMIT = 100;

/** This function gives the edit history of a document that a person opens: no undo, no redo, and the document is clean. */
export function historyOf<D>(doc: D, limit: number = EDIT_HISTORY_LIMIT): EditHistory<D> {
  return { past: [], present: doc, future: [], clean: doc, limit: Math.max(1, Math.floor(limit)) };
}

/**
 * This function adds an edit to the history. The edit removes each document of redo. An edit that gives the present
 * document is no edit. An edit of the group of the last edit, in its time window, replaces the present document and adds
 * no step.
 */
export function recordEdit<D>(history: EditHistory<D>, next: D, options: EditOptions = {}): EditHistory<D> {
  if (Object.is(next, history.present)) return history;
  const { group, at } = options;
  const window = options.window ?? 1000;
  const joins =
    group !== undefined && group === history.group && at !== undefined && history.at !== undefined && at >= history.at && at - history.at <= window;
  const past = joins ? history.past : [...history.past, history.present].slice(-history.limit);
  return { ...history, past, present: next, future: [], group, at };
}

/** This function tells if the history has a document for undo. */
export function canUndo<D>(history: EditHistory<D>): boolean {
  return history.past.length > 0;
}

/** This function tells if the history has a document for redo. */
export function canRedo<D>(history: EditHistory<D>): boolean {
  return history.future.length > 0;
}

/** This function gives back the document before the present one. With no document for undo, the history stays the same. */
export function undo<D>(history: EditHistory<D>): EditHistory<D> {
  if (history.past.length === 0) return history;
  const before = history.past[history.past.length - 1] as D;
  return { ...history, past: history.past.slice(0, -1), present: before, future: [history.present, ...history.future], group: undefined, at: undefined };
}

/** This function gives back the document that the last undo took away. With no document for redo, the history stays the same. */
export function redo<D>(history: EditHistory<D>): EditHistory<D> {
  if (history.future.length === 0) return history;
  const [next, ...rest] = history.future;
  return { ...history, past: [...history.past, history.present].slice(-history.limit), present: next as D, future: rest, group: undefined, at: undefined };
}

/**
 * This function marks a save. The saved document becomes the present document and the clean document. A save can
 * change the document, for example with the hashes of its catalogs. The next edit is a new step.
 */
export function markSaved<D>(history: EditHistory<D>, saved: D = history.present): EditHistory<D> {
  return { ...history, present: saved, clean: saved, group: undefined, at: undefined };
}

/**
 * This function changes each document of the history, for example for a move of the open document to another place. The
 * change is not an edit: it adds no step of undo, and a clean document stays clean. Each document changes one time only.
 */
export function mapHistory<D>(history: EditHistory<D>, change: (doc: D) => D): EditHistory<D> {
  const changed = new Map<D, D>();
  const of = (doc: D): D => {
    if (!changed.has(doc)) changed.set(doc, change(doc));
    return changed.get(doc) as D;
  };
  return { ...history, past: history.past.map(of), present: of(history.present), future: history.future.map(of), clean: of(history.clean) };
}

/** This function tells if the present document has changes after the last save or load. */
export function isDirty<D>(history: EditHistory<D>): boolean {
  return !Object.is(history.present, history.clean);
}
