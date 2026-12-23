/**
 * The starters of a workspace (D366): how a workflow becomes a starter, with its blanks. A starter of a workspace is data
 * in the store of the host. This module has no React.
 */
import { getIn, setIn } from "@mark1russell7/workflow";
import type { Path } from "./model.ts";
import { type StarterBlank, marksIn } from "../starters.ts";
import type { OpenStarter } from "./starters.ts";
import { type SavedMode, type SavedStarter, savedId, secretValuesIn } from "./store.ts";

/** The most characters of a value that the form offers as a blank. A longer text is a script or a prompt. */
const LONGEST_VALUE = 200;

/** The form of a mark that a person wrote in the workflow: some words in angle brackets. */
const MARK = /<[a-z][a-z0-9 _.-]{0,59}>/gi;

/** A value of the workflow that can be a blank of the starter. */
export interface BlankChoice {
  /** The mark of the blank, for example `<repository folder>`. */
  readonly mark: string;
  readonly label: string;
  readonly hint: string;
  /** The value that the mark replaces. With no value, the workflow holds the mark already. */
  readonly value?: string;
  /** The places of the value, or of the mark. */
  readonly paths: readonly Path[];
}

/** A blank that a person selected, with the words of the person. */
export type SelectedBlank = StarterBlank & Pick<BlankChoice, "value" | "paths">;

/** This function gives the words of a field name, for example `repository folder` for `repositoryFolder`. */
const wordsOf = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "")
    .join(" ");

const sentence = (words: string): string => `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;

/** This function gives each text of a value with its path. An expression (`type` and `value`) is not a text of the person. */
function textsIn(value: unknown, at: Path): readonly (readonly [Path, string])[] {
  if (typeof value === "string") return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => textsIn(item, [...at, index]));
  if (value === null || typeof value !== "object" || "type" in value) return [];
  return Object.entries(value).flatMap(([key, item]) => textsIn(item, [...at, key]));
}

/** This function gives the texts that a person typed in the steps: the inputs of a procedure, or the field `with` of an action. */
function stepTexts(doc: unknown): readonly (readonly [Path, string])[] {
  const jobs = getIn(doc, ["value", "jobs"]);
  if (jobs === null || typeof jobs !== "object") return [];
  return Object.keys(jobs).flatMap((job) => {
    const steps = getIn(doc, ["value", "jobs", job, "value", "steps"]);
    if (!Array.isArray(steps)) return [];
    return steps.flatMap((step: unknown, index) => {
      const type = getIn(step, ["value", "do", "type"]);
      const github = Array.isArray(type) && type[0] === "github";
      const inputs: Path = ["value", "do", "value", ...(github ? ["with"] : [])];
      return textsIn(getIn(step, inputs), ["value", "jobs", job, "value", "steps", index, ...inputs]);
    });
  });
}

/**
 * This function gives the values of a workflow that can be blanks.
 * - First each mark that the workflow holds already. A mark of the open starter keeps its words.
 * - Then each short text of the inputs of the steps. The same text at two places is one choice, and it gets one mark.
 */
export function blankChoices(doc: unknown, known: readonly StarterBlank[] = []): readonly BlankChoice[] {
  // The name of a field can also have this form. Only a text that holds the mark counts.
  const marks = [...new Set(JSON.stringify(doc ?? null).match(MARK) ?? [])].filter((mark) => marksIn(doc, mark).length > 0);
  const choices: BlankChoice[] = marks.map((mark) => {
    const blank = known.find((one) => one.mark === mark);
    return { mark, label: blank?.label ?? sentence(mark.slice(1, -1)), hint: blank?.hint ?? "", paths: marksIn(doc, mark) };
  });
  const byText = new Map<string, Path[]>();
  for (const [path, text] of stepTexts(doc)) {
    if (text.trim() === "" || text.length > LONGEST_VALUE || text.includes("\n") || marks.some((mark) => text.includes(mark))) continue;
    byText.set(text, [...(byText.get(text) ?? []), path]);
  }
  const taken = new Set(marks);
  for (const [value, paths] of byText) {
    const words = wordsOf(String((paths[0] ?? []).findLast((key) => typeof key === "string") ?? "")) || "value";
    let mark = `<${words}>`;
    for (let count = 2; taken.has(mark); count += 1) mark = `<${words} ${String(count)}>`;
    taken.add(mark);
    choices.push({ mark, label: sentence(mark.slice(1, -1)), hint: "", value, paths });
  }
  return choices;
}

/** The words of the person in the form of a new starter. */
export interface StarterForm {
  readonly title: string;
  readonly summary: string;
  readonly blanks: readonly SelectedBlank[];
}

/** The facts of the builder for a new starter. */
export interface StarterPlace {
  readonly mode: SavedMode;
  readonly workspace: string;
  readonly now: Date;
  /** The starters of the workspace. A starter with the same title keeps its id, thus the save replaces it. */
  readonly saved: readonly SavedStarter[];
}

/** This function finds the starter with this title. Capital letters and spaces at the ends make no difference. */
export function starterWithTitle(saved: readonly SavedStarter[], title: string): SavedStarter | undefined {
  const key = title.trim().toLowerCase();
  return key === "" ? undefined : saved.find((one) => one.title.trim().toLowerCase() === key);
}

/**
 * This function makes the starter of a workspace from the open workflow, or gives the reason that it cannot.
 * Each value that a person selected becomes its mark. The starter does not keep the hashes of the catalogs.
 * They are facts of the workflow at its save, not of a new workflow from the starter.
 */
export function starterOf(doc: unknown, form: StarterForm, place: StarterPlace): { readonly ok: true; readonly starter: SavedStarter } | { readonly ok: false; readonly why: string } {
  const title = form.title.trim();
  if (title === "") return { ok: false, why: "Give the starter a title." };
  const unnamed = form.blanks.find((blank) => blank.label.trim() === "");
  if (unnamed !== undefined) return { ok: false, why: `Give the blank ${unnamed.mark} a name.` };
  let next = doc;
  for (const blank of form.blanks) if (blank.value !== undefined) for (const path of blank.paths) next = setIn(next, path, blank.mark);
  if (getIn(next, ["value", "catalogs"]) !== undefined) {
    const { catalogs: _hashes, ...value } = getIn(next, ["value"]) as Readonly<Record<string, unknown>>;
    next = setIn(next, ["value"], value);
  }
  const starter: SavedStarter = {
    id: starterWithTitle(place.saved, title)?.id ?? savedId(title, place.now),
    title,
    summary: form.summary.trim(),
    mode: place.mode,
    workspace: place.workspace,
    updated: place.now.toISOString(),
    doc: next,
    blanks: form.blanks.map((blank) => ({ mark: blank.mark, label: blank.label.trim(), hint: blank.hint.trim() })),
  };
  // The whole team reads a starter, thus the check reads its words too.
  const secret = secretValuesIn({ title: starter.title, summary: starter.summary, blanks: starter.blanks, doc: next })[0];
  if (secret !== undefined) return { ok: false, why: `${secret.at} holds ${secret.kind}. Make this value a blank, or put the name of a secret there.` };
  return { ok: true, starter };
}

/** This function gives a saved starter in the shape that the builder opens. */
export const openStarterOf = (saved: SavedStarter): OpenStarter => ({
  id: `workspace:${saved.id}`,
  title: saved.title,
  summary: saved.summary,
  source: { kind: "document", mode: saved.mode, doc: saved.doc },
  blanks: saved.blanks,
});
