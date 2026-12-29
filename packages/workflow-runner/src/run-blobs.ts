/**
 * The large values of a run record for a view: which values a run has in the blob store, and their words (D397).
 *
 * - `blobRecords` moves a large value to the blob store. The entry then has `null` at the place of the value. Its field
 *   `blobs` has a reference with the place, the id and the count of bytes.
 * - `runBlobsOf` gives each large value of a run one time, with the words of each of its places.
 * - A host that gives a value to a reader reads this list first. An id that the list does not have opens nothing.
 */
import { isRecord, numberOf, textOf } from "@mark1russell7/optional/read";
import { BYTES_1024, formatOnScale, quantity } from "@mark1russell7/quantity";
import { stepOfAddress } from "./run-calls.ts";

/** One large value of a run. */
export interface RunBlob {
  /** The id of the blob: the SHA-256 of its bytes. */
  readonly id: string;
  readonly bytes: number;
  /** The places of the value in the run, for example "the answer of the step build/test". Two places with the same value have one blob. */
  readonly places: readonly string[];
}

/** The words of a step or a job of an entry. An entry with no name gives the words with no name. */
const named = (words: string, name: string | undefined): string => (name === undefined ? words : `${words} ${name}`);

/** This function gives the step instance of an entry of a call. The address of the call also has the number of the try. */
const stepOf = (entry: unknown): string | undefined => {
  const at = textOf(entry, "at");
  return at === undefined ? undefined : stepOfAddress(at);
};

/** The words of the places, by the type of the entry and the JSON Pointer of the value. */
const PLACES: Readonly<Record<string, (entry: unknown) => string>> = {
  "start/doc": () => "the workflow document of the run",
  "start/inputs": () => "the inputs of the run",
  "start/trigger/data": () => "the data of the start",
  "rows/rows": (entry) => named("the rows of the job", textOf(entry, "job")),
  "effect-start/payload": (entry) => named("the inputs of the step", stepOf(entry)),
  "effect-end/outcome/value": (entry) => named("the answer of the step", stepOf(entry)),
  "step-end/value": (entry) => named("the value of the step", textOf(entry, "instance")),
  "job-end/outputs": (entry) => named("the outputs of the job", textOf(entry, "instance")),
  "end/outputs": () => "the outputs of the run",
};

/** This function gives the large values that the stored entries of a run name, in the order of the entries. It leaves out a bad reference. */
export function runBlobsOf(entries: readonly unknown[]): RunBlob[] {
  const found = new Map<string, { readonly id: string; readonly bytes: number; readonly places: string[] }>();
  for (const entry of entries) {
    const refs = isRecord(entry) ? entry["blobs"] : undefined;
    if (!Array.isArray(refs)) continue;
    for (const ref of refs) {
      const id = textOf(ref, "id");
      if (id === undefined) continue;
      const place = `${textOf(entry, "type") ?? ""}${textOf(ref, "at") ?? ""}`;
      const words = (Object.hasOwn(PLACES, place) ? PLACES[place] : undefined)?.(entry) ?? "a value of the run";
      const known = found.get(id);
      if (known === undefined) found.set(id, { id, bytes: numberOf(ref, "bytes") ?? 0, places: [words] });
      else if (!known.places.includes(words)) known.places.push(words);
    }
  }
  return [...found.values()];
}

/** This function gives the words of a large value for a button: its places and its size. */
export function runBlobWords(blob: RunBlob): string {
  const words = blob.places.join(", ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} (${formatOnScale(quantity(blob.bytes, "B"), BYTES_1024)})`;
}

/** The largest text of a value that the run view shows. A longer text makes the page slow. */
export const RUN_BLOB_SHOWN: number = 200_000;

/** This function gives the text of a value for the run view, and the count of the characters that it leaves out. */
export function runBlobText(value: unknown, limit: number = RUN_BLOB_SHOWN): { readonly text: string; readonly more: number } {
  const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
  return { text: text.slice(0, limit), more: Math.max(0, text.length - limit) };
}
