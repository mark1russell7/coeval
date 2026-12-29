// The large values of a run record for a view: the list, the words and the text.
import { sha256Hex } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { BLOB_FIELDS, type RunBlobs, type RunEntry, blobRecords, memoryStore } from "./index.ts";
import { runBlobText, runBlobWords, runBlobsOf } from "./views.ts";

const id = (letter: string): string => letter.repeat(64);
const entry = (type: string, at: string, fields: Record<string, unknown> = {}, blob = id("a")): Record<string, unknown> => ({ type, ...fields, blobs: [{ at, id: blob, bytes: 70_000 }] });

describe("runBlobsOf", () => {
  it("gives each value one time, with the words of each of its places", () => {
    const entries = [
      entry("start", "/inputs"),
      entry("effect-end", "/outcome/value", { at: "build/test@2/do" }, id("b")),
      { type: "lease" },
      entry("step-end", "/value", { instance: "build/test" }, id("b")),
      entry("end", "/outputs", {}, id("b")),
      entry("end", "/outputs", {}, id("b")),
    ];
    expect(runBlobsOf(entries)).toEqual([
      { id: id("a"), bytes: 70_000, places: ["the inputs of the run"] },
      { id: id("b"), bytes: 70_000, places: ["the answer of the step build/test", "the value of the step build/test", "the outputs of the run"] },
    ]);
  });

  it("has words for each place that the runner moves to the blob store", () => {
    const places = Object.entries(BLOB_FIELDS).flatMap(([type, fields]) => (fields ?? []).map((field) => [type, `/${field.join("/")}`] as const));
    expect(places.length).toBeGreaterThan(5);
    for (const [type, at] of places) expect([type, at, runBlobsOf([entry(type, at)])[0]?.places]).not.toEqual([type, at, ["a value of the run"]]);
  });

  it("reads the record that the runner writes", async () => {
    const kept = new Map<string, Uint8Array>();
    const blobs: RunBlobs = { put: async (bytes) => (kept.set(sha256Hex(bytes), bytes), { id: sha256Hex(bytes) }), get: async (one) => kept.get(one) };
    const inner = memoryStore();
    await blobRecords(inner, blobs).append("r", 0, { type: "job-end", instance: "build", status: "succeeded", outputs: { text: "x".repeat(70_000) }, time: 0 } as unknown as RunEntry);
    expect(runBlobsOf(await inner.read("r"))).toEqual([{ id: [...kept.keys()][0], bytes: [...kept.values()][0]?.byteLength, places: ["the outputs of the job build"] }]);
  });

  it("leaves out an entry with no list and a bad reference, and names an unknown place", () => {
    expect(runBlobsOf([null, "x", { type: "end", blobs: "x" }, { type: "end", blobs: [null, { at: "/outputs" }] }])).toEqual([]);
    expect(runBlobsOf([entry("later", "/new")])[0]?.places).toEqual(["a value of the run"]);
    expect(runBlobsOf([entry("constructor", "")])[0]?.places).toEqual(["a value of the run"]);
    expect(runBlobsOf([entry("rows", "/rows")])[0]?.places).toEqual(["the rows of the job"]);
  });
});

describe("the words and the text of a value", () => {
  it("tells the places and the size", () => {
    expect(runBlobWords({ id: id("a"), bytes: 131_072, places: ["the inputs of the run", "the outputs of the run"] })).toBe("The inputs of the run, the outputs of the run (128 KiB)");
  });

  it("shows a text as it is and each other value as JSON, and counts what it leaves out", () => {
    expect(runBlobText("a\nb")).toEqual({ text: "a\nb", more: 0 });
    expect(runBlobText({ a: 1 })).toEqual({ text: '{\n  "a": 1\n}', more: 0 });
    expect(runBlobText("abcdef", 4)).toEqual({ text: "abcd", more: 2 });
    expect(runBlobText(undefined)).toEqual({ text: "", more: 0 });
  });
});
